import {
  CANONICAL_ID_COLUMN,
  FUZZY_PAIRS_PER_MS,
  FUZZY_PASS_OVERHEAD_MS,
  INTERNAL_COLUMN,
  JOINED_BASEMAP_COLUMN,
  JOINED_BASEMAP_COLUMNS,
  MAX_FUZZY_AUTO_PAIRS,
  MAX_FUZZY_RANKING_SAMPLE,
  MAX_JOIN_BUCKET_LIST_VALUES
} from '$lib/features/commons/constants/data.constants';
import { LogCategory, logger } from '$lib/features/commons/utils/logger';
import { FUZZY_SEARCH } from '$lib/features/commons/constants/detection.constants';
import {
  escapeIdentifier,
  escapeSqlString
} from '$lib/features/commons/utils/sanitize.utils';
import {
  PERF_PHASE,
  perfMark,
  perfMeasure
} from '$lib/features/commons/utils/perf-marks.utils';
import {
  DataValidationError,
  DuckDBError
} from '$lib/features/commons/pipeline.errors';
import * as m from '$lib/paraglide/messages';
import { basemapService } from '$lib/features/map/services/basemap.service.svelte';
import { isOSMBasemap } from '$lib/features/map/services/osm-tile.service';
import type {
  BasemapMetadata,
  JoinQuality
} from '$lib/features/map/types/basemap.types';
import { getLocale } from '$lib/paraglide/runtime';
import type { Table } from 'apache-arrow/Arrow';
import { addGeoArrowMetadata } from '$lib/features/map/services/read-geoparquet-arrow.service';
import type { DuckDBDataset, FinalizeJoinResult } from '../types';
import { buildFilterWhereClause } from './filter-ops';
import { getFiltersMap } from './state.svelte';
import type {
  JoinCandidate,
  JoinedEntity,
  JoinMapping
} from '$lib/features/commons/types/data-tab.types';
import { detectGPSColumns } from './gps-ops';
import { isGeometryColumnName } from '../utils/geometry-column.utils';
import { selectBasemapJoinKeyColumns } from '../utils/basemap-join-key-columns.utils';
import { CATALOG_ATTRIBUTES_TABLE } from './geo-detection-ops';

export type { FinalizeJoinResult };

export interface DuckDBClientForJoin {
  query(sql: string, options?: { format?: string }): Promise<unknown>;
}

/**
 * 'auto' scores the unmatched residual only while it fits in
 * MAX_FUZZY_AUTO_PAIRS; 'full' ignores the budget and is what the user-triggered
 * pass runs.
 */
export type FuzzyPassMode = 'auto' | 'full';

export interface JoinFuzzyPassEstimate {
  /** Distinct unmatched candidates the fuzzy phase would have to score. */
  candidates: number;
  /** Distinct target names each candidate is scored against. */
  targetNames: number;
  estimatedMs: number;
  /** false when the automatic pass was skipped, so suggestions are missing. */
  withinBudget: boolean;
  /** true once the user-triggered full pass has run for this column. */
  fullPassRequested: boolean;
}

export function estimateFuzzyPassMs(
  candidates: number,
  targetNames: number
): number {
  if (candidates <= 0 || targetNames <= 0) return 0;
  return Math.round(
    FUZZY_PASS_OVERHEAD_MS + (candidates * targetNames) / FUZZY_PAIRS_PER_MS
  );
}

interface InformationSchemaColumn {
  column_name: string;
  data_type: string;
}

export function getBasemapAttributesId(basemap: BasemapMetadata): string {
  return basemap.file.replace(/\.(parquet|geojson)$/i, '');
}

/**
 * What a column is joined to: the rows of `attributesTable` whose `basemap`
 * column equals `id`. The catalog keeps every basemap in `basemap_attributes`;
 * a table-to-table join builds its own table of the same shape, so both are
 * graded by the same SQL.
 */
export interface JoinTarget {
  attributesTable: string;
  id: string;
}

/** Only the table is read from the joined dataset. */
type JoinSource = Pick<DuckDBDataset, 'tableName'>;

function toCatalogJoinTarget(basemap: BasemapMetadata): JoinTarget {
  return {
    attributesTable: CATALOG_ATTRIBUTES_TABLE,
    id: getBasemapAttributesId(basemap)
  };
}

const SIMILARITY_CACHE_PREFIX = '__similarity_cache__';
const GRADED_CACHE_PREFIX = '__join_graded__';
const MAX_SIMILARITY_CACHE_ENTRIES = 4;
const MAX_GRADED_CACHE_ENTRIES = 4;
const MAX_EXACT_MATCHES_PER_CANDIDATE_BASEMAP = 50;
const FUZZY_SCORE_CUTOFF = FUZZY_SEARCH.SCORE_CUTOFF;

interface SimilarityCacheEntry {
  tableName: string;
  geoColumn: string;
  attributesTable: string;
  cacheTableName: string;
  fuzzyMode: FuzzyPassMode;
}

// Insertion-ordered Map used as an LRU: reads re-insert, oldest entry evicts.
const similarityCacheEntries = new Map<string, SimilarityCacheEntry>();
const pendingSimilarityCacheBuilds = new Map<
  string,
  { fuzzyMode: FuzzyPassMode; promise: Promise<string> }
>();

/**
 * Columns whose owner asked for the unbounded fuzzy pass. Sticky on purpose:
 * every later rebuild of that cache — including after a correction drops it —
 * must keep honouring the request, otherwise the suggestions the user waited
 * for would silently vanish on the next stats refresh.
 */
const fullFuzzyPassRequests = new Set<string>();
// Basemap values the user picked for source values, per column. They stand in
// for the scored matches, so the source data keeps its own values.
const joinCorrectionsByColumn = new Map<string, Record<string, string>>();

function getColumnKey(
  datasetTable: string,
  geoColumn: string,
  attributesTable: string = CATALOG_ATTRIBUTES_TABLE
): string {
  const columnKey = `${datasetTable}::${geoColumn}`;
  return attributesTable === CATALOG_ATTRIBUTES_TABLE
    ? columnKey
    : `${columnKey}::${attributesTable}`;
}

/**
 * Rows a similarity cache reads. Grading, suggestions and the fuzzy pass follow
 * the table filters, so their counts describe the rows the user sees; the
 * finalized join covers the full table, so lifting a filter later does not
 * reveal rows left without geometry.
 */
export type JoinRowScope = 'filtered' | 'full';

function resolveJoinRowFilter(
  datasetTable: string,
  scope: JoinRowScope
): string | null {
  if (scope === 'full') return null;
  return buildFilterWhereClause(getFiltersMap().get(datasetTable));
}

function getSimilarityCacheBuildKey(
  datasetTable: string,
  geoColumn: string,
  rowFilter: string | null,
  attributesTable: string
): string {
  const columnKey = getColumnKey(datasetTable, geoColumn, attributesTable);
  return rowFilter ? `${columnKey}::${rowFilter}` : columnKey;
}

function hashSimilarityCacheKey(buildKey: string): string {
  let hash = 5381;
  for (let index = 0; index < buildKey.length; index++) {
    hash = ((hash << 5) + hash + buildKey.charCodeAt(index)) | 0;
  }
  return (hash >>> 0).toString(36);
}

function getSimilarityCacheTableName(
  datasetTable: string,
  geoColumn: string,
  buildKey: string
): string {
  // The hash keeps names unique when sanitization collapses distinct keys.
  const sanitized = `${datasetTable}__${geoColumn}`
    .replace(/[^a-zA-Z0-9_]/g, '_')
    .slice(0, 80);
  const hash = hashSimilarityCacheKey(buildKey);
  return `${SIMILARITY_CACHE_PREFIX}${sanitized}_${hash}`;
}

function dropTempTable(tableName: string, duck?: DuckDBClientForJoin): void {
  if (!duck) return;
  // The facade throws synchronously before init; temp tables die with the engine.
  try {
    void duck
      .query(`DROP TABLE IF EXISTS "${escapeIdentifier(tableName)}"`)
      .catch(() => undefined);
  } catch {
    return;
  }
}

/**
 * Graded rows keyed by the similarity cache table that produced them, so a
 * dropped or rebuilt cache takes its derived gradings with it. Insertion-ordered
 * as an LRU, like similarityCacheEntries.
 */
const gradedCacheEntries = new Map<string, string>();
const pendingGradedBuilds = new Map<string, Promise<string>>();

function getGradedCacheKey(
  cacheTableName: string,
  basemapId: string,
  excludedValues: string[]
): string {
  const exclusions = JSON.stringify([...excludedValues].sort());
  return `${cacheTableName}::${basemapId}::${hashSimilarityCacheKey(exclusions)}`;
}

function getGradedCacheTableName(basemapId: string, gradedKey: string): string {
  // Named after the basemap only: embedding the cache table name would make
  // every graded table read as a similarity cache table.
  const sanitized = basemapId.replace(/[^a-zA-Z0-9_]/g, '_').slice(0, 80);
  return `${GRADED_CACHE_PREFIX}${sanitized}_${hashSimilarityCacheKey(gradedKey)}`;
}

function invalidateGradedCache(
  cacheTableName?: string,
  duck?: DuckDBClientForJoin
): void {
  const prefix = cacheTableName ? `${cacheTableName}::` : '';
  for (const [key, tableName] of gradedCacheEntries) {
    if (prefix && !key.startsWith(prefix)) continue;
    gradedCacheEntries.delete(key);
    dropTempTable(tableName, duck);
  }
}

/** Drop the similarity rows built against a target table about to change. */
function invalidateJoinTargetCaches(
  attributesTable: string,
  duck: DuckDBClientForJoin
): void {
  for (const [key, entry] of similarityCacheEntries) {
    if (entry.attributesTable !== attributesTable) continue;
    similarityCacheEntries.delete(key);
    invalidateGradedCache(entry.cacheTableName, duck);
    dropTempTable(entry.cacheTableName, duck);
  }
}

/** Invalidate cached similarity rows after source-value mutations. */
export function invalidateSimilarityCache(
  datasetTableName?: string,
  duck?: DuckDBClientForJoin
): void {
  for (const [key, entry] of similarityCacheEntries) {
    if (datasetTableName && entry.tableName !== datasetTableName) continue;
    similarityCacheEntries.delete(key);
    invalidateGradedCache(entry.cacheTableName, duck);
    dropTempTable(entry.cacheTableName, duck);
  }
}

/**
 * Jaro-Winkler score for one candidate/target pair.
 *
 * The prefix weighting makes 'korea north' score closer to 'korea rep' than to
 * 'north korea', so word-sorted forms are compared too; the 0.99 factor keeps a
 * reordered hit below an exact match so it stays in the to-verify bucket.
 * When both forms are already word-sorted the second term is exactly 0.99 x the
 * first, so GREATEST can only return the first and skipping it is lossless.
 */
function buildFuzzyScoreExpression(
  sourceAlias: string,
  targetAlias: string
): string {
  const direct = `jaro_winkler_similarity(${sourceAlias}.normalized_name, ${targetAlias}.normalized, ${FUZZY_SCORE_CUTOFF})`;
  const reordered = `jaro_winkler_similarity(${sourceAlias}.normalized_sorted, ${targetAlias}.normalized_sorted, ${FUZZY_SCORE_CUTOFF})`;
  return `CASE
    WHEN ${sourceAlias}.normalized_sorted = ${sourceAlias}.normalized_name
      AND ${targetAlias}.normalized_sorted = ${targetAlias}.normalized
    THEN ${direct}
    ELSE GREATEST(${direct}, 0.99 * ${reordered})
  END`;
}

/**
 * Distinct catalog names to score against, restricted to the basemaps an exact
 * match already made plausible; with no exact match anywhere, every basemap.
 * Scoring distinct normalized values and re-expanding to attribute rows is
 * lossless and ~4x smaller.
 */
function buildTargetNamesCte(
  candidateBasemapsCte: string,
  attributesTable: string = CATALOG_ATTRIBUTES_TABLE
): string {
  return `SELECT
      normalized,
      array_to_string(list_sort(string_split(normalized, ' ')), ' ') AS normalized_sorted
    FROM (
      SELECT DISTINCT ba.normalized
      FROM "${escapeIdentifier(attributesTable)}" ba
      WHERE NOT EXISTS (SELECT 1 FROM ${candidateBasemapsCte})
         OR ba.basemap IN (SELECT basemap FROM ${candidateBasemapsCte})
    )`;
}

/** Build or reuse the cross-basemap similarity temp table. */
async function ensureSimilarityCached(
  dataset: JoinSource,
  geoColumn: string,
  Duck: DuckDBClientForJoin,
  scope: JoinRowScope = 'filtered',
  attributesTable: string = CATALOG_ATTRIBUTES_TABLE
): Promise<string> {
  const rowFilter = resolveJoinRowFilter(dataset.tableName, scope);
  const buildKey = getSimilarityCacheBuildKey(
    dataset.tableName,
    geoColumn,
    rowFilter,
    attributesTable
  );
  const cacheTableName = getSimilarityCacheTableName(
    dataset.tableName,
    geoColumn,
    buildKey
  );
  const fuzzyMode: FuzzyPassMode = fullFuzzyPassRequests.has(
    getColumnKey(dataset.tableName, geoColumn, attributesTable)
  )
    ? 'full'
    : 'auto';

  const cachedEntry = similarityCacheEntries.get(buildKey);
  if (cachedEntry) {
    // A cache built under the budget holds no suggestions for a residual the
    // user has since asked to score, so a mode change is a miss, not a hit.
    const reusable = cachedEntry.fuzzyMode === fuzzyMode;
    // Rebuild if DuckDB dropped the temp table externally.
    const check = reusable
      ? ((await Duck.query(
          `SELECT table_name FROM information_schema.tables WHERE table_name = '${escapeSqlString(cachedEntry.cacheTableName)}'`,
          { format: 'array' }
        )) as Array<{ table_name: string }>)
      : [];

    if (check.length > 0) {
      similarityCacheEntries.delete(buildKey);
      similarityCacheEntries.set(buildKey, cachedEntry);
      return cachedEntry.cacheTableName;
    }
    similarityCacheEntries.delete(buildKey);
    // The rebuilt cache holds different rows under the same name.
    invalidateGradedCache(cachedEntry.cacheTableName, Duck);
  }

  const pendingBuild = pendingSimilarityCacheBuilds.get(buildKey);
  if (pendingBuild) {
    if (pendingBuild.fuzzyMode === fuzzyMode) return pendingBuild.promise;
    // Both modes write the same table name, so let the in-flight one land
    // before overwriting it rather than racing it.
    await pendingBuild.promise.catch(() => undefined);
  }

  const buildPromise = (async () => {
    perfMark(PERF_PHASE.SIMILARITY_CACHE);
    if (attributesTable === CATALOG_ATTRIBUTES_TABLE) {
      await ensureBasemapAttributesLoaded(Duck);
    }

    const escapedGeoCol = escapeIdentifier(geoColumn);
    const escapedCacheTable = escapeIdentifier(cacheTableName);
    const escapedAttributesTable = escapeIdentifier(attributesTable);
    const correctionRows = Object.entries(
      attributesTable === CATALOG_ATTRIBUTES_TABLE
        ? (joinCorrectionsByColumn.get(
            getColumnKey(dataset.tableName, geoColumn)
          ) ?? {})
        : {}
    )
      .map(
        ([original, corrected]) =>
          `('${escapeSqlString(original)}', '${escapeSqlString(corrected)}')`
      )
      .join(', ');

    // Build the similarity cache in two phases:
    // Phase 1: exact match via equi-join on pre-normalized text (hash join, O(n+m)).
    //          Cap rows per source value and basemap so broad codes such as
    //          department ids cannot cache every commune sharing the same attribute.
    // Phase 2: fuzzy Jaro-Winkler (FUZZY_SCORE_CUTOFF) only on residual unmatched candidates
    //          — bounded because unmatched large code datasets would otherwise cross-join every
    //          source value with every basemap attribute on the browser main thread.
    // Normalization is pre-computed once in the candidates CTE to avoid
    // redundant computation inside the join/cross-join.
    await Duck.query(`
      CREATE OR REPLACE TEMP TABLE "${escapedCacheTable}" AS
      WITH source_raw AS (
        SELECT
          CAST("${escapedGeoCol}" AS VARCHAR) as original_name,
          normalize_text_join(CAST("${escapedGeoCol}" AS VARCHAR)) as normalized_name
        FROM "${escapeIdentifier(dataset.tableName)}"
        WHERE "${escapedGeoCol}" IS NOT NULL${rowFilter ? ` AND (${rowFilter})` : ''}
      ),
      source_data AS (
        SELECT
          original_name,
          normalized_name,
          COUNT(*) OVER (PARTITION BY normalized_name) as source_dup_count
        FROM source_raw
      ),
      candidates AS (
        SELECT DISTINCT original_name, source_dup_count, normalized_name
        FROM source_data
      ),
      corrections AS (
        ${
          correctionRows
            ? `SELECT * FROM (VALUES ${correctionRows}) AS k(original_name, corrected)`
            : 'SELECT NULL::VARCHAR AS original_name, NULL::VARCHAR AS corrected WHERE FALSE'
        }
      ),
      -- A corrected value matches the basemap value the user picked, exactly,
      -- instead of what scoring finds.
      corrected_matches AS (
        SELECT
          c.original_name,
          c.source_dup_count,
          1.0 AS match_score,
          'exact' AS typo_match,
          ba.id AS match_id,
          ba.raw AS match_raw,
          ba.variant AS match_variant,
          ba.basemap AS match_basemap,
          ba.basemap_count AS match_basemap_count
        FROM candidates c
        JOIN corrections k ON k.original_name = c.original_name
        JOIN "${escapedAttributesTable}" ba ON ba.raw = k.corrected
        QUALIFY ROW_NUMBER() OVER (
          PARTITION BY c.original_name, ba.basemap
          ORDER BY ba.id, ba.variant
        ) = 1
      ),
      uncorrected AS (
        SELECT * FROM candidates
        WHERE original_name NOT IN (SELECT original_name FROM corrections)
      ),
      -- Phase 1: exact match via equi-join (hash join)
      exact_raw AS (
        SELECT
          c.original_name,
          c.source_dup_count,
          1.0 AS match_score,
          'exact' AS typo_match,
          ba.id AS match_id,
          ba.raw AS match_raw,
          ba.variant AS match_variant,
          ba.basemap AS match_basemap,
          ba.basemap_count AS match_basemap_count,
          ROW_NUMBER() OVER (
            PARTITION BY c.original_name, ba.basemap
            ORDER BY ba.id
          ) AS exact_rank
        FROM uncorrected c
        JOIN "${escapedAttributesTable}" ba ON c.normalized_name = ba.normalized
      ),
      exact_matches AS (
        SELECT
          original_name,
          source_dup_count,
          match_score,
          typo_match,
          match_id,
          match_raw,
          match_variant,
          match_basemap,
          match_basemap_count
        FROM exact_raw
        WHERE exact_rank <= ${MAX_EXACT_MATCHES_PER_CANDIDATE_BASEMAP}
      ),
      -- Phase 2: fuzzy Jaro-Winkler only for candidates without any exact match
      unmatched AS (
        SELECT c.*
        FROM uncorrected c
        WHERE NOT EXISTS (
          SELECT 1 FROM exact_matches e WHERE e.original_name = c.original_name
        )
      ),
      unmatched_count AS (
        SELECT COUNT(*) AS count FROM unmatched
      ),
      source_code_signals AS (
        SELECT is_code_column(normalized_name, original_name) AS is_code
        FROM candidates
      ),
      candidate_basemaps AS (
        SELECT DISTINCT match_basemap AS basemap FROM exact_matches
      ),
      distinct_attributes AS (
        ${buildTargetNamesCte('candidate_basemaps', attributesTable)}
      ),
      -- The budget is on candidates x target names, not candidates: scoring is
      -- a cross join, so a fixed candidate cap would make this step slower as
      -- the catalog grows. Still all-or-nothing by design — a partial residual
      -- would hand suggestions to an arbitrary subset of the values.
      bounded_unmatched AS (
        SELECT u.*
        FROM unmatched u, unmatched_count c, source_code_signals s
        WHERE (${fuzzyMode === 'full' ? 'TRUE' : `c.count * (SELECT COUNT(*) FROM distinct_attributes) <= ${MAX_FUZZY_AUTO_PAIRS}`})
          AND NOT s.is_code
      ),
      sorted_unmatched AS (
        SELECT
          u.*,
          array_to_string(list_sort(string_split(u.normalized_name, ' ')), ' ') AS normalized_sorted
        FROM bounded_unmatched u
      ),
      fuzzy_scored AS (
        SELECT
          u.original_name,
          u.source_dup_count,
          da.normalized,
          ${buildFuzzyScoreExpression('u', 'da')} AS match_score
        FROM sorted_unmatched u, distinct_attributes da
      ),
      fuzzy_matches AS (
        SELECT
          f.original_name,
          f.source_dup_count,
          f.match_score,
          'partial' AS typo_match,
          ba.id AS match_id,
          ba.raw AS match_raw,
          ba.variant AS match_variant,
          ba.basemap AS match_basemap,
          ba.basemap_count AS match_basemap_count
        FROM fuzzy_scored f
        JOIN "${escapedAttributesTable}" ba ON ba.normalized = f.normalized
        WHERE f.match_score > 0
      ),
      all_matches AS (
        SELECT * FROM corrected_matches
        UNION ALL
        SELECT * FROM exact_matches
        UNION ALL
        SELECT * FROM fuzzy_matches
      )
      SELECT
        c.original_name,
        c.source_dup_count,
        m.match_id,
        m.match_raw,
        m.match_variant,
        m.match_score,
        m.typo_match,
        m.match_basemap,
        m.match_basemap_count
      FROM candidates c
      LEFT JOIN all_matches m ON c.original_name = m.original_name
    `);

    similarityCacheEntries.delete(buildKey);
    similarityCacheEntries.set(buildKey, {
      tableName: dataset.tableName,
      geoColumn,
      attributesTable,
      cacheTableName,
      fuzzyMode
    });

    while (similarityCacheEntries.size > MAX_SIMILARITY_CACHE_ENTRIES) {
      const oldest = similarityCacheEntries.entries().next();
      if (oldest.done) break;
      const [oldestKey, oldestEntry] = oldest.value;
      similarityCacheEntries.delete(oldestKey);
      invalidateGradedCache(oldestEntry.cacheTableName, Duck);
      await Duck.query(
        `DROP TABLE IF EXISTS "${escapeIdentifier(oldestEntry.cacheTableName)}"`
      ).catch(() => undefined);
    }

    perfMeasure(PERF_PHASE.SIMILARITY_CACHE);
    return cacheTableName;
  })();

  pendingSimilarityCacheBuilds.set(buildKey, {
    fuzzyMode,
    promise: buildPromise
  });

  try {
    return await buildPromise;
  } finally {
    if (pendingSimilarityCacheBuilds.get(buildKey)?.promise === buildPromise) {
      pendingSimilarityCacheBuilds.delete(buildKey);
    }
  }
}

/**
 * What the fuzzy phase did, or would have to do, for this column. Reads the
 * similarity cache and the catalog only — it never scores anything, so it is
 * cheap enough to call on every stats refresh.
 */
async function fetchFuzzyPassEstimate(
  dataset: JoinSource,
  geoColumn: string,
  cacheTableName: string,
  Duck: DuckDBClientForJoin,
  attributesTable: string
): Promise<JoinFuzzyPassEstimate> {
  const columnKey = getColumnKey(dataset.tableName, geoColumn, attributesTable);
  const escapedCache = escapeIdentifier(cacheTableName);

  const rows = (await Duck.query(
    `WITH candidate_basemaps AS (
       SELECT DISTINCT match_basemap AS basemap
       FROM "${escapedCache}"
       WHERE typo_match = 'exact'
     ),
     unmatched AS (
       SELECT original_name
       FROM "${escapedCache}"
       GROUP BY original_name
       HAVING COUNT(match_id) = 0
     )
     SELECT
       (SELECT COUNT(*) FROM unmatched) AS candidates,
       (SELECT COUNT(DISTINCT ba.normalized)
        FROM "${escapeIdentifier(attributesTable)}" ba
        WHERE NOT EXISTS (SELECT 1 FROM candidate_basemaps)
           OR ba.basemap IN (SELECT basemap FROM candidate_basemaps)
       ) AS target_names`,
    { format: 'array' }
  )) as Array<{ candidates: number; target_names: number }>;

  const candidates = Number(rows[0]?.candidates ?? 0);
  const targetNames = Number(rows[0]?.target_names ?? 0);
  const fullPassRequested = fullFuzzyPassRequests.has(columnKey);

  return {
    candidates,
    targetNames,
    estimatedMs: estimateFuzzyPassMs(candidates, targetNames),
    withinBudget:
      fullPassRequested || candidates * targetNames <= MAX_FUZZY_AUTO_PAIRS,
    fullPassRequested
  };
}

export async function estimateJoinFuzzyPass(
  dataset: JoinSource,
  geoColumn: string,
  Duck: DuckDBClientForJoin,
  attributesTable: string = CATALOG_ATTRIBUTES_TABLE
): Promise<JoinFuzzyPassEstimate> {
  const cacheTableName = await ensureSimilarityCached(
    dataset,
    geoColumn,
    Duck,
    'filtered',
    attributesTable
  );
  return fetchFuzzyPassEstimate(
    dataset,
    geoColumn,
    cacheTableName,
    Duck,
    attributesTable
  );
}

/**
 * Score the residual the automatic pass left out, on explicit user request.
 * Sticky for the column: later rebuilds keep the full scope.
 *
 * Not interruptible. DuckDB WASM runs single-threaded, and the worker does not
 * yield inside the cross join, so `cancelPendingQuery` only rejects once the
 * statement has finished anyway: measured 10 091 ms for an abort requested at
 * 400 ms into a 10 266 ms pass. Cancelling would just discard work already
 * paid for, so the pass runs to completion and keeps its result.
 */
export async function runFullFuzzyPass(
  dataset: JoinSource,
  geoColumn: string,
  Duck: DuckDBClientForJoin,
  attributesTable: string = CATALOG_ATTRIBUTES_TABLE
): Promise<void> {
  const columnKey = getColumnKey(dataset.tableName, geoColumn, attributesTable);
  fullFuzzyPassRequests.add(columnKey);
  try {
    await ensureSimilarityCached(
      dataset,
      geoColumn,
      Duck,
      'filtered',
      attributesTable
    );
  } catch (error) {
    // A failed pass leaves no suggestions, so the request must not stick or
    // every later refresh would silently pay for the unbounded scope.
    fullFuzzyPassRequests.delete(columnKey);
    throw error;
  }
}

type JoinBucketStatus =
  'matched' | 'check' | 'ambiguous' | 'not_found' | 'duplicate';

function buildExcludedValuesFilter(excludedValues: string[]): string {
  if (excludedValues.length === 0) return '';
  const list = excludedValues
    .map((value) => `'${escapeSqlString(value)}'`)
    .join(', ');
  return `WHERE c.original_name NOT IN (${list})`;
}

// Exclusions filter the graded output only: claimed-id semantics must keep seeing excluded values.
function buildJoinGradingCtes(
  cacheTableName: string,
  basemapId: string,
  excludedValues: string[]
): string {
  const escapedCache = escapeIdentifier(cacheTableName);
  const escapedBasemapId = escapeSqlString(basemapId);

  return `WITH basemap_matches AS (
      SELECT *
      FROM "${escapedCache}"
      WHERE match_basemap = '${escapedBasemapId}'
        AND match_id IS NOT NULL
    ),
    -- IDs already claimed by an unambiguous exact match (1 candidate has score=1
    -- and maps to exactly 1 basemap id). These are "taken" and must not appear
    -- as suggestions for partial/ambiguous rows.
    exact_claimed_ids AS (
      SELECT MIN(match_id) AS match_id
      FROM basemap_matches
      WHERE typo_match = 'exact'
      GROUP BY original_name
      HAVING COUNT(DISTINCT match_id) = 1
    ),
    -- For non-exact rows, exclude candidates whose id is already claimed
    filtered_matches AS (
      SELECT bm.*
      FROM basemap_matches bm
      WHERE bm.typo_match = 'exact'
      UNION ALL
      SELECT bm.*
      FROM basemap_matches bm
      WHERE bm.typo_match != 'exact'
        AND bm.match_id NOT IN (SELECT match_id FROM exact_claimed_ids)
    ),
    -- One candidate per matched raw value (best-scoring row wins), ordered like
    -- ranked_join in applyCachedJoinAssociation so candidates[0] is the value
    -- the finalized join will actually apply.
    candidate_rows AS (
      SELECT
        original_name,
        match_id,
        match_raw,
        match_variant,
        match_score,
        typo_match,
        ROW_NUMBER() OVER (
          PARTITION BY original_name, match_raw
          ORDER BY match_score DESC, match_id, match_variant
        ) AS raw_rank
      FROM filtered_matches
    ),
    candidate_lists AS (
      SELECT
        original_name,
        list(
          {id: match_id, name: match_raw, score: match_score, type: typo_match, variant: match_variant}
          ORDER BY match_score DESC, match_id, match_raw
        ) as candidates
      FROM candidate_rows
      WHERE raw_rank = 1
      GROUP BY original_name
    ),
    best_matches AS (
      SELECT
        original_name,
        max(match_score) as best_score,
        count(DISTINCT CASE WHEN typo_match = 'exact' THEN match_id END) as distinct_exact_id_count
      FROM filtered_matches
      GROUP BY original_name
    ),
    all_candidates AS (
      SELECT DISTINCT original_name, source_dup_count
      FROM "${escapedCache}"
    ),
    graded AS (
      SELECT
        c.original_name,
        c.source_dup_count,
        CASE
          WHEN c.source_dup_count > 1 THEN 'duplicate'
          WHEN bm.best_score IS NULL THEN 'not_found'
          WHEN bm.best_score = 1 AND bm.distinct_exact_id_count = 1 THEN 'matched'
          WHEN bm.best_score = 1 AND bm.distinct_exact_id_count > 1 THEN 'ambiguous'
          ELSE 'check'
        END as status
      FROM all_candidates c
      LEFT JOIN best_matches bm ON c.original_name = bm.original_name
      ${buildExcludedValuesFilter(excludedValues)}
    )`;
}

/**
 * Materialize the graded rows once per (cache, basemap, exclusions). Counts,
 * bucket lists, the joined page and the joined value list all consume the same
 * chain, so re-inlining it per query re-ran the whole window/aggregate stack —
 * six times per basemap selection, byte-identical each time.
 */
async function ensureGradedMaterialized(
  cacheTableName: string,
  basemapId: string,
  Duck: DuckDBClientForJoin,
  excludedValues: string[]
): Promise<string> {
  const gradedKey = getGradedCacheKey(
    cacheTableName,
    basemapId,
    excludedValues
  );
  const gradedTableName = getGradedCacheTableName(basemapId, gradedKey);

  if (gradedCacheEntries.has(gradedKey)) {
    gradedCacheEntries.delete(gradedKey);
    gradedCacheEntries.set(gradedKey, gradedTableName);
    return gradedTableName;
  }

  const pendingBuild = pendingGradedBuilds.get(gradedKey);
  if (pendingBuild) {
    return pendingBuild;
  }

  const buildPromise = (async () => {
    perfMark(PERF_PHASE.JOIN_GRADING);
    const gradingCtes = buildJoinGradingCtes(
      cacheTableName,
      basemapId,
      excludedValues
    );

    await Duck.query(`
      CREATE OR REPLACE TEMP TABLE "${escapeIdentifier(gradedTableName)}" AS
      ${gradingCtes}
      SELECT
        g.original_name,
        g.source_dup_count,
        g.status,
        cl.candidates
      FROM graded g
      LEFT JOIN candidate_lists cl ON g.original_name = cl.original_name
    `);

    gradedCacheEntries.set(gradedKey, gradedTableName);

    while (gradedCacheEntries.size > MAX_GRADED_CACHE_ENTRIES) {
      const oldest = gradedCacheEntries.entries().next();
      if (oldest.done) break;
      const [oldestKey, oldestTable] = oldest.value;
      if (oldestKey === gradedKey) break;
      gradedCacheEntries.delete(oldestKey);
      await Duck.query(
        `DROP TABLE IF EXISTS "${escapeIdentifier(oldestTable)}"`
      ).catch(() => undefined);
    }

    perfMeasure(PERF_PHASE.JOIN_GRADING);
    return gradedTableName;
  })();

  pendingGradedBuilds.set(gradedKey, buildPromise);

  try {
    return await buildPromise;
  } finally {
    if (pendingGradedBuilds.get(gradedKey) === buildPromise) {
      pendingGradedBuilds.delete(gradedKey);
    }
  }
}

/** Derive one basemap's join quality from cached similarity rows, aggregated in SQL. */
async function deriveJoinQualityFromCache(
  cacheTableName: string,
  basemapId: string,
  Duck: DuckDBClientForJoin,
  excludedValues: string[]
): Promise<JoinQuality> {
  const gradedTable = escapeIdentifier(
    await ensureGradedMaterialized(
      cacheTableName,
      basemapId,
      Duck,
      excludedValues
    )
  );

  const countRows = (await Duck.query(
    `SELECT status, COUNT(*) AS cnt
    FROM "${gradedTable}"
    GROUP BY status`,
    { format: 'array' }
  )) as Array<{ status: JoinBucketStatus; cnt: number }>;

  const counts: Record<JoinBucketStatus, number> = {
    matched: 0,
    check: 0,
    ambiguous: 0,
    not_found: 0,
    duplicate: 0
  };
  for (const row of countRows ?? []) {
    counts[row.status] = Number(row.cnt);
  }

  const listRows = (await Duck.query(
    `SELECT status, original_name, candidates
    FROM (
      SELECT
        status,
        original_name,
        candidates,
        ROW_NUMBER() OVER (
          PARTITION BY status
          ORDER BY original_name
        ) AS bucket_rank
      FROM "${gradedTable}"
      WHERE status IN ('check', 'ambiguous', 'duplicate', 'not_found')
    )
    WHERE status IN ('check', 'ambiguous')
       OR bucket_rank <= ${MAX_JOIN_BUCKET_LIST_VALUES}
    ORDER BY original_name`,
    { format: 'array' }
  )) as Array<{
    status: Exclude<JoinBucketStatus, 'matched'>;
    original_name: string;
    candidates: RawJoinCandidate[] | null;
  }>;

  const joinMappings: JoinMapping[] = [];
  const duplicateEntities: string[] = [];
  const unrecognizedEntities: string[] = [];

  for (const row of listRows ?? []) {
    if (row.status === 'duplicate') {
      duplicateEntities.push(row.original_name);
      continue;
    }
    if (row.status === 'not_found') {
      unrecognizedEntities.push(row.original_name);
      continue;
    }

    const candidates = (row.candidates ?? []).map(toJoinCandidate);
    joinMappings.push({
      dataValue: row.original_name,
      basemapOptions: candidates.map((candidate) => candidate.name),
      selectedMapping: candidates.length > 0 ? candidates[0].name : '',
      candidates
    });
  }

  const quality: JoinQuality = {
    joinedCount: counts.matched,
    toVerifyCount: counts.check + counts.ambiguous,
    duplicateCount: counts.duplicate,
    unrecognizedCount: counts.not_found,
    totalEntities:
      counts.matched +
      counts.check +
      counts.ambiguous +
      counts.duplicate +
      counts.not_found,
    joinMappings,
    duplicateEntities,
    unrecognizedEntities,
    duplicateLines: []
  };

  return quality;
}

interface RawJoinCandidate {
  id: string;
  name: string;
  score: number;
  type: 'exact' | 'partial';
  variant: string | null;
}

function toJoinCandidate(raw: RawJoinCandidate): JoinCandidate {
  return {
    id: raw.id,
    name: raw.name,
    score: Number(raw.score),
    type: raw.type,
    variant: raw.variant ?? null
  };
}

export interface JoinGradingOptions {
  excludedValues?: string[];
}

export interface JoinedEntitiesPageOptions extends JoinGradingOptions {
  offset: number;
  limit: number;
}

/** One page of the joined bucket, ordered by source value. */
export async function getJoinedEntitiesPage(
  dataset: DuckDBDataset,
  basemap: BasemapMetadata,
  geoColumn: string,
  Duck: DuckDBClientForJoin,
  options: JoinedEntitiesPageOptions
): Promise<JoinedEntity[]> {
  await ensureBasemapHasAttributes(getBasemapAttributesId(basemap), Duck);
  return getTargetJoinedEntitiesPage(
    dataset,
    toCatalogJoinTarget(basemap),
    geoColumn,
    Duck,
    options
  );
}

async function resolveGradedTable(
  dataset: JoinSource,
  target: JoinTarget,
  geoColumn: string,
  Duck: DuckDBClientForJoin,
  excludedValues: string[]
): Promise<string> {
  const cacheTableName = await ensureSimilarityCached(
    dataset,
    geoColumn,
    Duck,
    'filtered',
    target.attributesTable
  );
  return ensureGradedMaterialized(
    cacheTableName,
    target.id,
    Duck,
    excludedValues
  );
}

export async function getTargetJoinedEntitiesPage(
  dataset: JoinSource,
  target: JoinTarget,
  geoColumn: string,
  Duck: DuckDBClientForJoin,
  options: JoinedEntitiesPageOptions
): Promise<JoinedEntity[]> {
  const gradedTable = escapeIdentifier(
    await resolveGradedTable(
      dataset,
      target,
      geoColumn,
      Duck,
      options.excludedValues ?? []
    )
  );

  const rows = (await Duck.query(
    `SELECT original_name, candidates
    FROM "${gradedTable}"
    WHERE status = 'matched'
    ORDER BY original_name
    LIMIT ${Math.max(0, Math.trunc(options.limit))}
    OFFSET ${Math.max(0, Math.trunc(options.offset))}`,
    { format: 'array' }
  )) as Array<{
    original_name: string;
    candidates: RawJoinCandidate[] | null;
  }>;

  return (rows ?? []).map((row) => {
    const candidates = (row.candidates ?? []).map(toJoinCandidate);
    const basemapValue =
      candidates.length > 0 ? candidates[0].name : row.original_name;
    const otherIdentifiers = candidates
      .map((candidate) => candidate.name)
      .filter((name) => name !== basemapValue && name !== row.original_name);
    return {
      dataValue: row.original_name,
      basemapValue,
      otherIdentifiers
    };
  });
}

/**
 * Every unrecognized source value. The synthesis lists at most
 * MAX_JOIN_BUCKET_LIST_VALUES of them; "ignore all" needs the whole bucket.
 */
export async function getUnrecognizedValues(
  dataset: DuckDBDataset,
  basemap: BasemapMetadata,
  geoColumn: string,
  Duck: DuckDBClientForJoin,
  options: JoinGradingOptions = {}
): Promise<string[]> {
  await ensureBasemapHasAttributes(getBasemapAttributesId(basemap), Duck);
  const gradedTable = escapeIdentifier(
    await resolveGradedTable(
      dataset,
      toCatalogJoinTarget(basemap),
      geoColumn,
      Duck,
      options.excludedValues ?? []
    )
  );
  const rows = (await Duck.query(
    `SELECT original_name FROM "${gradedTable}"
     WHERE status = 'not_found'
     ORDER BY original_name`,
    { format: 'array' }
  )) as Array<{ original_name: string }>;
  return (rows ?? []).map((row) => row.original_name);
}

/** Every basemap value already consumed by the joined bucket (combo dedup). */
export async function getJoinedBasemapValues(
  dataset: DuckDBDataset,
  basemap: BasemapMetadata,
  geoColumn: string,
  Duck: DuckDBClientForJoin,
  options: JoinGradingOptions = {}
): Promise<string[]> {
  await ensureBasemapHasAttributes(getBasemapAttributesId(basemap), Duck);
  return getTargetJoinedValues(
    dataset,
    toCatalogJoinTarget(basemap),
    geoColumn,
    Duck,
    options
  );
}

export async function getTargetJoinedValues(
  dataset: JoinSource,
  target: JoinTarget,
  geoColumn: string,
  Duck: DuckDBClientForJoin,
  options: JoinGradingOptions = {}
): Promise<string[]> {
  const gradedTable = escapeIdentifier(
    await resolveGradedTable(
      dataset,
      target,
      geoColumn,
      Duck,
      options.excludedValues ?? []
    )
  );

  const rows = (await Duck.query(
    `SELECT DISTINCT (candidates[1]).name AS value
    FROM "${gradedTable}"
    WHERE status = 'matched'
      AND candidates IS NOT NULL`,
    { format: 'array' }
  )) as Array<{ value: string | null }>;

  return (rows ?? []).flatMap((row) => (row.value ? [row.value] : []));
}

/**
 * What the finalized join leaves on one basemap entity: one row joined,
 * joined through a value to verify (`check` or `ambiguous`), several rows on
 * the same entity, or no row at all.
 */
export type JoinTerritoryStatus = 'matched' | 'check' | 'duplicate' | 'no_data';

export interface JoinTerritoryStatusOptions extends JoinGradingOptions {
  /**
   * Associations picked and not applied yet, by source value: the value joins
   * that basemap value instead, or nothing when it is empty.
   */
  pendingMappings?: Record<string, string>;
}

export interface JoinTerritoryStatusRow {
  territoryId: string;
  territoryName: string;
  status: JoinTerritoryStatus;
  rowCount: number;
  /** Distinct source values joined to the entity, first ones only. */
  dataValues: string[];
  valueCount: number;
}

const MAX_TERRITORY_DATA_VALUES = 3;

/**
 * Grade every entity of the joined basemap from the finalized table. Like the
 * finalization it reads the whole table, so lifting a table filter changes
 * nothing on the map; values to verify come from the grading the join panel
 * shows.
 */
export async function getJoinTerritoryStatuses(
  dataset: DuckDBDataset,
  basemap: BasemapMetadata,
  geoColumn: string,
  Duck: DuckDBClientForJoin,
  options: JoinTerritoryStatusOptions = {}
): Promise<JoinTerritoryStatusRow[]> {
  const basemapId = getBasemapAttributesId(basemap);
  const pendingRows = Object.entries(options.pendingMappings ?? {})
    .map(
      ([dataValue, basemapValue]) =>
        `('${escapeSqlString(dataValue)}', '${escapeSqlString(basemapValue)}')`
    )
    .join(', ');
  await ensureBasemapHasAttributes(basemapId, Duck);

  const cacheTableName = await ensureSimilarityCached(
    dataset,
    geoColumn,
    Duck,
    'full'
  );
  const gradedTable = await ensureGradedMaterialized(
    cacheTableName,
    basemapId,
    Duck,
    options.excludedValues ?? []
  );

  const escapedDataset = escapeIdentifier(dataset.tableName);
  const escapedGeoColumn = escapeIdentifier(geoColumn);
  const escapedIdColumn = escapeIdentifier(JOINED_BASEMAP_COLUMN.ID);

  const rows = (await Duck.query(
    `WITH territories AS (
      SELECT DISTINCT CAST(id AS VARCHAR) AS territory_id
      FROM "${escapeIdentifier(CATALOG_ATTRIBUTES_TABLE)}"
      WHERE basemap = '${escapeSqlString(basemapId)}' AND id IS NOT NULL
    ),
    display_names AS (
      ${buildDisplayNamesQuery(
        CATALOG_ATTRIBUTES_TABLE,
        basemapId,
        getBasemapDisplayVariants(basemap)
      )}
    ),
    pending AS (
      ${
        pendingRows
          ? `SELECT * FROM (VALUES ${pendingRows}) AS p(data_value, basemap_value)`
          : 'SELECT NULL::VARCHAR AS data_value, NULL::VARCHAR AS basemap_value WHERE FALSE'
      }
    ),
    pending_targets AS (
      SELECT p.data_value, MIN(CAST(a.id AS VARCHAR)) AS territory_id
      FROM pending p
      LEFT JOIN "${escapeIdentifier(CATALOG_ATTRIBUTES_TABLE)}" a
        ON a.basemap = '${escapeSqlString(basemapId)}' AND a.raw = p.basemap_value
      GROUP BY p.data_value
    ),
    joined_rows AS (
      SELECT
        CASE
          WHEN pt.data_value IS NOT NULL THEN pt.territory_id
          ELSE CAST(t."${escapedIdColumn}" AS VARCHAR)
        END AS territory_id,
        CAST(t."${escapedGeoColumn}" AS VARCHAR) AS data_value,
        g.status AS value_status
      FROM "${escapedDataset}" t
      LEFT JOIN "${escapeIdentifier(gradedTable)}" g
        ON CAST(t."${escapedGeoColumn}" AS VARCHAR) = g.original_name
      LEFT JOIN pending_targets pt
        ON CAST(t."${escapedGeoColumn}" AS VARCHAR) = pt.data_value
      WHERE CASE
        WHEN pt.data_value IS NOT NULL THEN pt.territory_id IS NOT NULL
        ELSE t."${escapedIdColumn}" IS NOT NULL
      END
    ),
    per_territory AS (
      SELECT
        territory_id,
        COUNT(*) AS row_count,
        bool_or(value_status IN ('check', 'ambiguous')) AS needs_check,
        list(DISTINCT data_value ORDER BY data_value) AS data_values
      FROM joined_rows
      GROUP BY territory_id
    )
    SELECT
      t.territory_id,
      COALESCE(CAST(n.raw AS VARCHAR), t.territory_id) AS territory_name,
      CASE
        WHEN p.territory_id IS NULL THEN 'no_data'
        WHEN p.row_count > 1 THEN 'duplicate'
        WHEN p.needs_check THEN 'check'
        ELSE 'matched'
      END AS status,
      COALESCE(p.row_count, 0) AS row_count,
      COALESCE(p.data_values[1:${MAX_TERRITORY_DATA_VALUES}], []) AS data_values,
      COALESCE(len(p.data_values), 0) AS value_count
    FROM territories t
    LEFT JOIN display_names n ON CAST(n.id AS VARCHAR) = t.territory_id
    LEFT JOIN per_territory p ON p.territory_id = t.territory_id
    ORDER BY t.territory_id`,
    { format: 'array' }
  )) as Array<{
    territory_id: string;
    territory_name: string;
    status: JoinTerritoryStatus;
    row_count: number | bigint;
    data_values: string[] | null;
    value_count: number | bigint;
  }>;

  return (rows ?? []).map((row) => ({
    territoryId: row.territory_id,
    territoryName: row.territory_name,
    status: row.status,
    rowCount: Number(row.row_count),
    dataValues: (row.data_values ?? []).filter(
      (value): value is string => value !== null
    ),
    valueCount: Number(row.value_count)
  }));
}

/** Per-basemap similarity scores; candidate share and basemap share use different scales. */
export interface JoinSynthesisResult {
  basemap: string;
  /** null when the catalog metadata carries no entity count for the basemap. */
  shareBasemap: number | null;
  shareCandidate: number;
}

interface BasemapMatchCountRow {
  basemap: string;
  basemap_count: number | null;
  matched_candidates: number;
}

interface SampledBasemapRanking {
  rows: BasemapMatchCountRow[];
  sampleSize: number;
}

interface BasemapMatchTally {
  basemapCount: number | null;
  matchedCandidates: number;
}

/**
 * Rank basemaps on a bounded sample of the residual the budget left unscored.
 *
 * Ranking is an aggregate, so it does not need every candidate: measured on
 * 1 000 commune typos, a 300-candidate sample keeps the top two basemaps
 * identical and only permutes near-tied regional subsets. Without this the
 * over-budget case ranks nothing at all whenever no value matches exactly,
 * which is exactly when naming the right basemap matters most.
 */
async function fetchSampledBasemapRanking(
  escapedCache: string,
  Duck: DuckDBClientForJoin
): Promise<SampledBasemapRanking> {
  const sampleSizes = (await Duck.query(
    `WITH unmatched AS (
       SELECT original_name
       FROM "${escapedCache}"
       GROUP BY original_name
       HAVING COUNT(match_id) = 0
     )
     SELECT LEAST(COUNT(*), ${MAX_FUZZY_RANKING_SAMPLE}) AS sample_size
     FROM unmatched`,
    { format: 'array' }
  )) as Array<{ sample_size: number }>;

  const rows = (await Duck.query(
    `WITH candidate_basemaps AS (
      SELECT DISTINCT match_basemap AS basemap
      FROM "${escapedCache}"
      WHERE typo_match = 'exact'
    ),
    unmatched AS (
      SELECT original_name
      FROM "${escapedCache}"
      GROUP BY original_name
      HAVING COUNT(match_id) = 0
    ),
    sampled AS (
      SELECT
        original_name,
        normalize_text_join(original_name) AS normalized_name,
        array_to_string(
          list_sort(string_split(normalize_text_join(original_name), ' ')), ' '
        ) AS normalized_sorted
      FROM unmatched
      ORDER BY original_name
      LIMIT ${MAX_FUZZY_RANKING_SAMPLE}
    ),
    distinct_attributes AS (
      ${buildTargetNamesCte('candidate_basemaps')}
    ),
    scored AS (
      SELECT
        u.original_name,
        da.normalized,
        ${buildFuzzyScoreExpression('u', 'da')} AS match_score
      FROM sampled u, distinct_attributes da
    ),
    matched AS (
      SELECT DISTINCT s.original_name, ba.basemap, ba.basemap_count
      FROM scored s
      JOIN basemap_attributes ba ON ba.normalized = s.normalized
      WHERE s.match_score > 0
    )
    SELECT
      basemap,
      MAX(basemap_count) AS basemap_count,
      COUNT(DISTINCT original_name) AS matched_candidates
    FROM matched
    GROUP BY basemap`,
    { format: 'array' }
  )) as BasemapMatchCountRow[];

  return { rows, sampleSize: Number(sampleSizes[0]?.sample_size ?? 0) };
}

/** Compute per-basemap synthesis metrics from cached similarity rows. */
export async function computeJoinSynthesis(
  dataset: DuckDBDataset,
  geoColumn: string,
  Duck: DuckDBClientForJoin
): Promise<JoinSynthesisResult[]> {
  const cacheTableName = await ensureSimilarityCached(dataset, geoColumn, Duck);

  const escapedCache = escapeIdentifier(cacheTableName);

  // The total lives in its own statement: when nothing matches at all the
  // grouped query returns no rows, and a scalar carried on those rows would
  // come back as a zero denominator.
  const totals = (await Duck.query(
    `SELECT COUNT(DISTINCT original_name) AS total_candidates
     FROM "${escapedCache}"`,
    { format: 'array' }
  )) as Array<{ total_candidates: number }>;
  const totalCandidates = Number(totals[0]?.total_candidates ?? 0);

  const rows = (await Duck.query(
    `WITH matched AS (
      SELECT DISTINCT
        original_name,
        match_basemap,
        match_basemap_count
      FROM "${escapedCache}"
      WHERE match_id IS NOT NULL
    )
    SELECT
      match_basemap AS basemap,
      MAX(match_basemap_count) AS basemap_count,
      COUNT(DISTINCT original_name) AS matched_candidates
    FROM matched
    GROUP BY match_basemap`,
    { format: 'array' }
  )) as BasemapMatchCountRow[];
  const tallies = new Map<string, BasemapMatchTally>();
  for (const row of rows ?? []) {
    tallies.set(row.basemap, {
      basemapCount:
        row.basemap_count === null ? null : Number(row.basemap_count),
      matchedCandidates: Number(row.matched_candidates)
    });
  }

  const estimate = await fetchFuzzyPassEstimate(
    dataset,
    geoColumn,
    cacheTableName,
    Duck,
    CATALOG_ATTRIBUTES_TABLE
  );

  if (!estimate.withinBudget && estimate.candidates > 0) {
    const sampled = await fetchSampledBasemapRanking(escapedCache, Duck);
    // Scale the sample back up to the residual it stands for, so a basemap
    // reached only through fuzzy matches is not under-reported next to one
    // reached through exact matches on every candidate.
    const scale =
      sampled.sampleSize > 0 ? estimate.candidates / sampled.sampleSize : 0;
    for (const row of sampled.rows) {
      const scaled = Number(row.matched_candidates) * scale;
      const existing = tallies.get(row.basemap);
      if (existing) {
        // Exact-matched and unmatched candidates are disjoint sets, so the
        // counts add without double counting.
        existing.matchedCandidates += scaled;
        continue;
      }
      tallies.set(row.basemap, {
        basemapCount:
          row.basemap_count === null ? null : Number(row.basemap_count),
        matchedCandidates: scaled
      });
    }
  }

  return [...tallies.entries()]
    .map(([basemap, tally]) => ({
      basemap,
      shareBasemap:
        tally.basemapCount === null || tally.basemapCount === 0
          ? null
          : tally.matchedCandidates / tally.basemapCount,
      shareCandidate:
        totalCandidates > 0
          ? (tally.matchedCandidates / totalCandidates) * 100
          : 0
    }))
    .sort((left, right) => right.shareCandidate - left.shareCandidate);
}

async function ensureBasemapAttributesLoaded(
  Duck: DuckDBClientForJoin
): Promise<void> {
  const tableCheck = (await Duck.query(
    `SELECT table_name FROM information_schema.tables WHERE table_name = 'basemap_attributes'`,
    { format: 'array' }
  )) as Array<{ table_name: string }>;

  if (!tableCheck || tableCheck.length === 0) {
    await basemapService.ensureAttributesLoaded();

    const recheck = (await Duck.query(
      `SELECT table_name FROM information_schema.tables WHERE table_name = 'basemap_attributes'`,
      { format: 'array' }
    )) as Array<{ table_name: string }>;

    if (!recheck || recheck.length === 0) {
      throw new DuckDBError(m.error_basemap_attributes_load(), undefined, {
        tableName: 'basemap_attributes'
      });
    }
  }
}

async function getJoinColumnExcludeClause(
  tableName: string,
  Duck: DuckDBClientForJoin
): Promise<string> {
  const columnsToExclude = [...JOINED_BASEMAP_COLUMNS];
  const existingColumns = (await Duck.query(
    `SELECT column_name FROM information_schema.columns
     WHERE table_name = '${escapeSqlString(tableName)}'
     AND column_name IN (${columnsToExclude.map((column) => `'${column}'`).join(', ')})`,
    { format: 'array' }
  )) as Array<{ column_name: string }>;

  if (existingColumns.length === 0) {
    return '';
  }

  const excludeList = existingColumns
    .map((row) => `"${escapeIdentifier(row.column_name)}"`)
    .join(', ');

  return `EXCLUDE (${excludeList})`;
}

async function generateAttributesForBasemap(
  basemapId: string,
  Duck: DuckDBClientForJoin
): Promise<boolean> {
  try {
    const geometryTable =
      await basemapService.loadGeometryIntoDuckDB(basemapId);

    const escapedBasemapId = escapeSqlString(basemapId);
    const escapedGeomTable = escapeIdentifier(geometryTable);

    const columnsResult = (await Duck.query(
      `SELECT column_name, data_type FROM information_schema.columns WHERE table_name = '${escapeSqlString(geometryTable)}'`,
      { format: 'array' }
    )) as Array<{ column_name: string; data_type: string }>;

    if (!columnsResult || columnsResult.length === 0) return false;

    const textColumns = columnsResult.filter((col) => {
      const type = col.data_type.toUpperCase();
      if (
        !type.includes('VARCHAR') &&
        !type.includes('TEXT') &&
        !type.includes('STRING')
      )
        return false;
      if (/^(geom|geometry|wkb_geometry|the_geom)$/i.test(col.column_name))
        return false;
      return true;
    });

    const candidateColumns = selectBasemapJoinKeyColumns(
      textColumns.map((col) => col.column_name)
    );

    const countResult = (await Duck.query(
      `SELECT COUNT(*) as total FROM "${escapedGeomTable}"`,
      { format: 'array' }
    )) as Array<{ total: number }>;
    const totalCount = Number(countResult?.[0]?.total ?? 0);

    if (totalCount === 0) return false;

    const unionQueries = candidateColumns.map((columnName) => {
      const safeColName = escapeIdentifier(columnName);
      const safeVariantName = escapeSqlString(columnName);
      return `
        SELECT DISTINCT
          "${safeColName}" as raw,
          "${safeColName}" as id,
          '${safeVariantName}' as variant,
          normalize_text_join(CAST("${safeColName}" AS VARCHAR)) as normalized,
          '${escapedBasemapId}' as basemap,
          ${totalCount} as basemap_count
        FROM "${escapedGeomTable}"
        WHERE "${safeColName}" IS NOT NULL
      `;
    });

    await Duck.query(`
      INSERT INTO basemap_attributes
      ${unionQueries.join('\nUNION ALL\n')}
    `);

    return true;
  } catch (error) {
    logger.error(
      'Failed to generate attributes for basemap',
      LogCategory.DATA,
      { basemapId, error }
    );
    return false;
  }
}

export async function computeJoinStats(
  dataset: DuckDBDataset,
  basemap: BasemapMetadata,
  geoColumn: string,
  Duck: DuckDBClientForJoin,
  options: JoinGradingOptions = {}
): Promise<JoinQuality> {
  // Generate basemap attributes when needed.
  await ensureBasemapHasAttributes(getBasemapAttributesId(basemap), Duck);

  return computeTargetJoinStats(
    dataset,
    toCatalogJoinTarget(basemap),
    geoColumn,
    Duck,
    options
  );
}

export async function computeTargetJoinStats(
  dataset: JoinSource,
  target: JoinTarget,
  geoColumn: string,
  Duck: DuckDBClientForJoin,
  options: JoinGradingOptions = {}
): Promise<JoinQuality> {
  // One similarity cache covers every target of the attributes table.
  const cacheTableName = await ensureSimilarityCached(
    dataset,
    geoColumn,
    Duck,
    'filtered',
    target.attributesTable
  );

  const quality = await deriveJoinQualityFromCache(
    cacheTableName,
    target.id,
    Duck,
    options.excludedValues ?? []
  );

  if (quality.duplicateCount > 0) {
    const rowFilter = resolveJoinRowFilter(dataset.tableName, 'filtered');
    const escapedTable = escapeIdentifier(dataset.tableName);
    const escapedGeoCol = escapeIdentifier(geoColumn);
    const dupValues = quality.duplicateEntities
      .map((value) => `'${escapeSqlString(value)}'`)
      .join(', ');

    if (dupValues) {
      const hasRowId = (await Duck.query(
        `SELECT column_name FROM information_schema.columns WHERE table_name = '${escapeSqlString(dataset.tableName)}' AND column_name = '${INTERNAL_COLUMN.ID}'`,
        { format: 'array' }
      )) as Array<{ column_name: string }>;

      const idCol = hasRowId.length > 0 ? `"${INTERNAL_COLUMN.ID}"` : 'rowid';

      const dupRows = (await Duck.query(
        `SELECT "${escapedGeoCol}" as dataValue, array_agg(${idCol} ORDER BY ${idCol}) as lines FROM "${escapedTable}" WHERE "${escapedGeoCol}" IN (${dupValues})${rowFilter ? ` AND (${rowFilter})` : ''} GROUP BY "${escapedGeoCol}" HAVING COUNT(*) > 1`,
        { format: 'array' }
      )) as Array<{ dataValue: string; lines: number[] }>;

      quality.duplicateLines = dupRows;
    }
  }

  return quality;
}

const TABLE_JOIN_TARGET_PREFIX = '__join_target__';

export interface TableJoinTargetInput {
  targetTableName: string;
  targetColumn: string;
}

/**
 * Attributes of a table-to-table join, built from one column of the target
 * table. Every distinct value is both the name and the id, so two spellings
 * that normalize alike are graded ambiguous, as two catalog ids would be.
 * Rebuilding drops the similarity rows scored against the previous content.
 */
export async function prepareTableJoinTarget(
  Duck: DuckDBClientForJoin,
  input: TableJoinTargetInput
): Promise<JoinTarget> {
  const id = `${input.targetTableName}::${input.targetColumn}`;
  const attributesTable = `${TABLE_JOIN_TARGET_PREFIX}${hashSimilarityCacheKey(id)}`;
  const escapedColumn = escapeIdentifier(input.targetColumn);

  invalidateJoinTargetCaches(attributesTable, Duck);
  await Duck.query(`
    CREATE OR REPLACE TEMP TABLE "${escapeIdentifier(attributesTable)}" AS
    WITH target_values AS (
      SELECT DISTINCT CAST("${escapedColumn}" AS VARCHAR) AS raw
      FROM "${escapeIdentifier(input.targetTableName)}"
      WHERE "${escapedColumn}" IS NOT NULL
    )
    SELECT
      raw,
      raw AS id,
      '${escapeSqlString(input.targetColumn)}' AS variant,
      normalize_text_join(raw) AS normalized,
      '${escapeSqlString(id)}' AS basemap,
      (SELECT COUNT(*) FROM target_values) AS basemap_count
    FROM target_values
  `);

  return { attributesTable, id };
}

/** Every value of the target, for manual correction. */
export async function getJoinTargetValues(
  Duck: DuckDBClientForJoin,
  target: JoinTarget
): Promise<string[]> {
  const rows = (await Duck.query(
    `SELECT DISTINCT raw
     FROM "${escapeIdentifier(target.attributesTable)}"
     WHERE basemap = '${escapeSqlString(target.id)}'
     ORDER BY raw`,
    { format: 'array' }
  )) as Array<{ raw: string }>;
  return rows.map((row) => row.raw);
}

export interface EnrichedTableInput extends TableJoinTargetInput {
  sourceTableName: string;
  sourceColumn: string;
  /** Source columns copied onto the target rows. */
  sourceColumns: string[];
  /** Names a copied column that collides with a target column. */
  sourceLabel: string;
  /** Source value replaced by the target value it is joined to. */
  corrections: Record<string, string>;
  /** Source values left out of the join. */
  excludedValues: string[];
  enrichedTableName: string;
}

export interface JoinedColumnName {
  column: string;
  alias: string;
}

/**
 * A copied column keeps its name unless the target already has it, in which
 * case it is named after its file. DuckDB compares identifiers without case.
 */
export function resolveJoinedColumnNames(
  targetColumns: readonly string[],
  sourceColumns: readonly string[],
  sourceLabel: string
): JoinedColumnName[] {
  const taken = new Set(targetColumns.map((column) => column.toLowerCase()));
  return sourceColumns.map((column) => {
    let alias = column;
    if (taken.has(alias.toLowerCase())) {
      const base = `${column} (${sourceLabel})`;
      alias = base;
      for (let index = 2; taken.has(alias.toLowerCase()); index++) {
        alias = `${base} ${index}`;
      }
    }
    taken.add(alias.toLowerCase());
    return { column, alias };
  });
}

/**
 * Copy of the target table with the source columns joined on, one source row
 * per normalized value. Corrections and exclusions apply to the source value
 * only, so the source table is never rewritten. Returns the name each copied
 * column got.
 */
export async function createEnrichedTable(
  Duck: DuckDBClientForJoin,
  input: EnrichedTableInput
): Promise<JoinedColumnName[]> {
  const targetColumns = (await Duck.query(
    `SELECT column_name FROM information_schema.columns
     WHERE table_name = '${escapeSqlString(input.targetTableName)}'`,
    { format: 'array' }
  )) as Array<{ column_name: string }>;
  const names = resolveJoinedColumnNames(
    targetColumns.map((row) => row.column_name),
    input.sourceColumns,
    input.sourceLabel
  );
  const sourceValue = `CAST(e."${escapeIdentifier(input.sourceColumn)}" AS VARCHAR)`;
  const corrections = Object.entries(input.corrections);
  const correctedValue =
    corrections.length === 0
      ? sourceValue
      : `CASE
          ${corrections
            .map(
              ([original, corrected]) =>
                `WHEN ${sourceValue} = '${escapeSqlString(original)}' THEN '${escapeSqlString(corrected)}'`
            )
            .join('\n          ')}
          ELSE ${sourceValue}
        END`;
  const exclusion =
    input.excludedValues.length === 0
      ? ''
      : `WHERE ${sourceValue} NOT IN (${input.excludedValues
          .map((value) => `'${escapeSqlString(value)}'`)
          .join(', ')})`;
  const columns = names.map(({ column, alias }) => ({
    source: `"${escapeIdentifier(column)}"`,
    alias: `"${escapeIdentifier(alias)}"`
  }));

  await Duck.query(`
    CREATE TABLE "${escapeIdentifier(input.enrichedTableName)}" AS
    WITH enrichment_source AS (
      SELECT
        ${correctedValue} AS __khartis_join_value,
        ${columns.map(({ source, alias }) => `e.${source} AS ${alias}`).join(',\n        ')}
      FROM "${escapeIdentifier(input.sourceTableName)}" e
      ${exclusion}
    ),
    enrichment_unique AS (
      SELECT
        normalize_text_join(__khartis_join_value) AS join_key,
        ${columns.map(({ alias }) => `any_value(source.${alias}) AS ${alias}`).join(',\n        ')}
      FROM enrichment_source source
      GROUP BY 1
    )
    SELECT g.*, ${columns.map(({ alias }) => `e.${alias}`).join(', ')}
    FROM "${escapeIdentifier(input.targetTableName)}" g
    LEFT JOIN enrichment_unique e
    ON normalize_text_join(CAST(g."${escapeIdentifier(input.targetColumn)}" AS VARCHAR)) = e.join_key
  `);

  return names;
}

/** Ensure a basemap has generated attribute rows before matching. */
async function ensureBasemapHasAttributes(
  basemapId: string,
  Duck: DuckDBClientForJoin
): Promise<void> {
  await ensureBasemapAttributesLoaded(Duck);

  const escapedBasemapId = escapeSqlString(basemapId);
  const attributeCount = (await Duck.query(
    `SELECT COUNT(*) as cnt FROM basemap_attributes WHERE basemap = '${escapedBasemapId}'`,
    { format: 'array' }
  )) as Array<{ cnt: number }>;

  if (!attributeCount?.[0]?.cnt || attributeCount[0].cnt === 0) {
    const generated = await generateAttributesForBasemap(basemapId, Duck);
    if (!generated) {
      throw new DataValidationError(
        m.error_no_attributes_basemap({ basemapId }),
        'basemapId',
        { basemapId }
      );
    }

    const recheck = (await Duck.query(
      `SELECT COUNT(*) as cnt FROM basemap_attributes WHERE basemap = '${escapedBasemapId}'`,
      { format: 'array' }
    )) as Array<{ cnt: number }>;

    if (!recheck?.[0]?.cnt || recheck[0].cnt === 0) {
      throw new DuckDBError(
        m.error_no_attributes_basemap_generated({ basemapId }),
        undefined,
        { basemapId, tableName: 'basemap_attributes' }
      );
    }

    // New basemap attributes must be included in future cache builds.
    invalidateSimilarityCache(undefined, Duck);
  }
}

/** Return manual-correction values for one basemap. */
export async function getBasemapAttributeValues(
  basemap: BasemapMetadata,
  Duck: DuckDBClientForJoin
): Promise<string[]> {
  const basemapId = getBasemapAttributesId(basemap);
  await ensureBasemapHasAttributes(basemapId, Duck);

  const escapedBasemapId = escapeSqlString(basemapId);
  const displayVariants = getBasemapDisplayVariants(basemap);
  const displayOrder =
    displayVariants.length > 0
      ? `CASE ${displayVariants
          .map(
            (variant, index) =>
              `WHEN variant = '${escapeSqlString(variant)}' THEN ${index}`
          )
          .join(' ')} ELSE ${displayVariants.length} END,`
      : '';
  const rows = (await Duck.query(
    `WITH source AS (
       SELECT
         raw,
         COALESCE(id, raw) AS entity_id,
         variant,
         ROW_NUMBER() OVER () AS source_order
       FROM basemap_attributes
       WHERE basemap = '${escapedBasemapId}' AND raw IS NOT NULL
     ),
     ranked AS (
       SELECT
         raw,
         ROW_NUMBER() OVER (
           PARTITION BY entity_id
           ORDER BY ${displayOrder} source_order
         ) AS rank
       FROM source
     )
     SELECT raw
     FROM ranked
     WHERE rank = 1
     ORDER BY raw`,
    { format: 'array' }
  )) as Array<{ raw: string }>;

  return rows.map((r) => r.raw);
}

/** Each basemap entity's display name in the interface locale, by id. */
export async function getBasemapDisplayNames(
  basemap: BasemapMetadata,
  Duck: DuckDBClientForJoin
): Promise<Map<string, string>> {
  const basemapId = getBasemapAttributesId(basemap);
  await ensureBasemapHasAttributes(basemapId, Duck);

  const rows = (await Duck.query(
    `SELECT CAST(id AS VARCHAR) AS id, CAST(raw AS VARCHAR) AS name
     FROM (${buildDisplayNamesQuery(
       CATALOG_ATTRIBUTES_TABLE,
       basemapId,
       getBasemapDisplayVariants(basemap)
     )})
     WHERE id IS NOT NULL`,
    { format: 'array' }
  )) as Array<{ id: string; name: string }>;

  return new Map((rows ?? []).map((row) => [row.id, row.name]));
}

export interface BasemapAlias {
  value: string;
  variant: string | null;
}

const FALLBACK_DISPLAY_VARIANTS: Record<'fr' | 'en', string[]> = {
  fr: ['name_fren', 'name_engl'],
  en: ['name_engl', 'name_fren']
};

type DisplayLocale = 'fr' | 'en';

function getInterfaceDisplayLocale(): DisplayLocale {
  return getLocale() === 'fr' ? 'fr' : 'en';
}

function getBasemapDisplayVariants(
  basemap: BasemapMetadata,
  locale: DisplayLocale = getInterfaceDisplayLocale()
): string[] {
  const configured =
    locale === 'fr'
      ? [basemap.display_id_fr, basemap.display_id_en]
      : [basemap.display_id_en, basemap.display_id_fr];

  const variants = [
    ...configured.filter((variant): variant is string => Boolean(variant)),
    ...FALLBACK_DISPLAY_VARIANTS[locale]
  ];

  return variants.filter(
    (variant, index) => variants.indexOf(variant) === index
  );
}

/**
 * Return aliases keyed by every raw value variant for manual correction.
 * `values` restricts the result to the entities those raw values name.
 */
export async function getBasemapAttributeAliasesByValue(
  basemap: BasemapMetadata,
  Duck: DuckDBClientForJoin,
  values?: readonly string[]
): Promise<Record<string, BasemapAlias[]>> {
  if (values?.length === 0) return {};
  const basemapId = getBasemapAttributesId(basemap);
  await ensureBasemapHasAttributes(basemapId, Duck);

  const escapedBasemapId = escapeSqlString(basemapId);
  const entityFilter = values
    ? `AND COALESCE(id, raw) IN (
         SELECT COALESCE(id, raw)
         FROM basemap_attributes
         WHERE basemap = '${escapedBasemapId}'
           AND raw IN (${values.map((value) => `'${escapeSqlString(value)}'`).join(', ')})
       )`
    : '';

  const rows = (await Duck.query(
    `WITH source AS (
       SELECT
         raw,
         variant,
         COALESCE(id, raw) AS entity_id,
         ROW_NUMBER() OVER () AS rn
       FROM basemap_attributes
       WHERE basemap = '${escapedBasemapId}' ${entityFilter}
     )
     SELECT raw, variant, entity_id, rn
     FROM source
     WHERE raw IS NOT NULL
     ORDER BY entity_id, rn`,
    { format: 'array' }
  )) as Array<{
    raw: string;
    variant: string | null;
    entity_id: string;
    rn: number;
  }>;

  const groups = new Map<string, BasemapAlias[]>();
  for (const row of rows) {
    if (!row.raw || !row.entity_id) continue;
    let bucket = groups.get(row.entity_id);
    if (!bucket) {
      bucket = [];
      groups.set(row.entity_id, bucket);
    }
    bucket.push({ value: row.raw, variant: row.variant ?? null });
  }

  const result: Record<string, BasemapAlias[]> = {};
  for (const row of rows) {
    if (!row.raw) continue;
    if (row.raw in result) continue;
    const bucket = groups.get(row.entity_id);
    if (!bucket) continue;
    const aliases = bucket.filter((entry) => entry.value !== row.raw);
    if (aliases.length > 0) result[row.raw] = aliases;
  }
  return result;
}

/**
 * Records the basemap values the user picked for source values of a column:
 * the next join reads them in place of the scored matches. A value corrected
 * to itself goes back to scoring. The source data is left untouched.
 */
export function applyJoinCorrections(
  dataset: DuckDBDataset,
  geoColumn: string,
  corrections: Record<string, string>,
  Duck: DuckDBClientForJoin
): void {
  const entries = Object.entries(corrections);
  if (entries.length === 0) return;

  const columnKey = getColumnKey(dataset.tableName, geoColumn);
  const merged = { ...(joinCorrectionsByColumn.get(columnKey) ?? {}) };
  for (const [original, corrected] of entries) {
    if (corrected === original) delete merged[original];
    else merged[original] = corrected;
  }
  joinCorrectionsByColumn.set(columnKey, merged);

  invalidateSimilarityCache(dataset.tableName, Duck);
}

/**
 * One display name per entity id: the display variant names the entity
 * whatever value matched it (a code, an alias); a basemap without one keeps the
 * matched value.
 */
function buildDisplayNamesQuery(
  attributesTable: string,
  basemapId: string,
  displayVariants: string[]
): string {
  const displayRank =
    displayVariants.length > 0
      ? `CASE ${displayVariants
          .map(
            (variant, index) =>
              `WHEN variant = '${escapeSqlString(variant)}' THEN ${index}`
          )
          .join(' ')} END`
      : 'NULL';

  return `SELECT id, raw
      FROM (
        SELECT id, raw, ${displayRank} AS display_rank
        FROM "${escapeIdentifier(attributesTable)}"
        WHERE basemap = '${escapeSqlString(basemapId)}' AND raw IS NOT NULL
      )
      WHERE display_rank IS NOT NULL
      QUALIFY ROW_NUMBER() OVER (PARTITION BY id ORDER BY display_rank, raw) = 1`;
}

async function applyCachedJoinAssociation(
  datasetTableName: string,
  geoColumn: string,
  basemapId: string,
  cacheTableName: string,
  Duck: DuckDBClientForJoin,
  excludedValues: string[],
  basemap: BasemapMetadata
): Promise<void> {
  const escapedDatasetTable = escapeIdentifier(datasetTableName);
  const escapedGeoColumn = escapeIdentifier(geoColumn);
  const escapedBasemapId = escapeSqlString(basemapId);
  const escapedCacheTable = escapeIdentifier(cacheTableName);
  const excludeClause = await getJoinColumnExcludeClause(
    datasetTableName,
    Duck
  );
  const excludedValuesClause =
    excludedValues.length > 0
      ? `AND original_name NOT IN (${excludedValues
          .map((value) => `'${escapeSqlString(value)}'`)
          .join(', ')})`
      : '';

  const interfaceNamesAlias =
    getInterfaceDisplayLocale() === 'fr' ? 'd_fr' : 'd_en';

  await Duck.query(`
    CREATE OR REPLACE TABLE "${escapedDatasetTable}" AS
    WITH display_names_fr AS (
      ${buildDisplayNamesQuery(CATALOG_ATTRIBUTES_TABLE, basemapId, getBasemapDisplayVariants(basemap, 'fr'))}
    ),
    display_names_en AS (
      ${buildDisplayNamesQuery(CATALOG_ATTRIBUTES_TABLE, basemapId, getBasemapDisplayVariants(basemap, 'en'))}
    ),
    all_basemap_matches AS (
      SELECT
        original_name AS geoname,
        match_id AS id,
        match_raw AS label,
        match_score AS score,
        typo_match
      FROM "${escapedCacheTable}"
      WHERE match_basemap = '${escapedBasemapId}'
        AND match_id IS NOT NULL
        ${excludedValuesClause}
    ),
    -- IDs claimed by unambiguous exact matches (one candidate → one basemap id)
    exact_claimed_ids AS (
      SELECT MIN(id) AS id
      FROM all_basemap_matches
      WHERE typo_match = 'exact'
      GROUP BY geoname
      HAVING COUNT(DISTINCT id) = 1
    ),
    -- Keep all exact rows; for partial rows, drop those whose id is already claimed
    eligible_matches AS (
      SELECT * FROM all_basemap_matches WHERE typo_match = 'exact'
      UNION ALL
      SELECT * FROM all_basemap_matches
      WHERE typo_match != 'exact'
        AND id NOT IN (SELECT id FROM exact_claimed_ids)
    ),
    ranked_join AS (
      SELECT *
      FROM eligible_matches
      QUALIFY ROW_NUMBER() OVER (
        PARTITION BY geoname
        ORDER BY score DESC, id, label
      ) = 1
      )
    SELECT
      t.* ${excludeClause},
      j.id AS "${JOINED_BASEMAP_COLUMN.ID}",
      j.label AS "${JOINED_BASEMAP_COLUMN.LABEL}",
      j.typo_match AS "${JOINED_BASEMAP_COLUMN.TYPO_MATCH}",
      COALESCE(${interfaceNamesAlias}.raw, j.label) AS "${JOINED_BASEMAP_COLUMN.NAME}",
      COALESCE(d_fr.raw, j.label) AS "${JOINED_BASEMAP_COLUMN.NAME_FR}",
      COALESCE(d_en.raw, j.label) AS "${JOINED_BASEMAP_COLUMN.NAME_EN}"
    FROM "${escapedDatasetTable}" t
    LEFT JOIN ranked_join j
      ON t."${escapedGeoColumn}" = j.geoname
    LEFT JOIN display_names_fr d_fr
      ON d_fr.id = j.id
    LEFT JOIN display_names_en d_en
      ON d_en.id = j.id
  `);
}

export interface FinalizeJoinOptions {
  excludedValues?: string[];
}

export async function finalizeJoin(
  dataset: DuckDBDataset,
  basemap: BasemapMetadata,
  geoColumn: string,
  Duck: DuckDBClientForJoin,
  options: FinalizeJoinOptions = {}
): Promise<FinalizeJoinResult> {
  if (isOSMBasemap(basemap)) {
    return finalizeGPSJoin(dataset, basemap);
  }

  // GPS mode with a catalog/custom basemap: no textual join needed
  if (!geoColumn && detectGPSColumns(dataset.columns, dataset.geoDetection)) {
    return finalizeGPSJoin(dataset, basemap);
  }

  if (geoColumn) {
    const columnExists = dataset.columns.some((c) => c.name === geoColumn);
    if (!columnExists) {
      throw new DataValidationError(
        m.error_column_not_found({
          geoColumn,
          columns: dataset.columns.map((c) => c.name).join(', ')
        }),
        geoColumn,
        {
          columns: dataset.columns.map((c) => c.name),
          datasetId: dataset.id,
          tableName: dataset.tableName
        }
      );
    }
  }

  perfMark(PERF_PHASE.JOIN_FINALIZE);
  const basemapId = getBasemapAttributesId(basemap);
  await ensureBasemapHasAttributes(basemapId, Duck);

  const cacheTableName = await ensureSimilarityCached(
    dataset,
    geoColumn,
    Duck,
    'full'
  );

  await applyCachedJoinAssociation(
    dataset.tableName,
    geoColumn,
    basemapId,
    cacheTableName,
    Duck,
    options.excludedValues ?? [],
    basemap
  );

  perfMeasure(PERF_PHASE.JOIN_FINALIZE);
  return {
    joinedBasemap: basemap.file,
    hasJoinKey: true,
    geoColumn,
    gpsMode: false,
    gpsColumns: undefined
  };
}

function finalizeGPSJoin(
  dataset: DuckDBDataset,
  basemap: BasemapMetadata
): FinalizeJoinResult {
  const gpsColumns = detectGPSColumns(dataset.columns, dataset.geoDetection);
  if (!gpsColumns) {
    throw new DataValidationError(
      m.error_gps_columns_not_found(),
      'gpsColumns',
      {
        datasetId: dataset.id,
        tableName: dataset.tableName
      }
    );
  }

  return {
    joinedBasemap: basemap.file,
    hasJoinKey: false,
    gpsMode: true,
    gpsColumns
  };
}

export async function getJoinedArrowTable(
  datasetTableName: string,
  basemapId: string,
  Duck: DuckDBClientForJoin,
  loadGeometryIntoDuckDB: (basemapId: string) => Promise<string>,
  getArrowTableDirect: (tableName: string) => Promise<Table>
): Promise<Table> {
  const geometryTable = await loadGeometryIntoDuckDB(basemapId);

  const sanitizedDataset = datasetTableName.replace(/[^a-zA-Z0-9_]/g, '_');
  const sanitizedBasemap = basemapId.replace(/[^a-zA-Z0-9_]/g, '_');
  const joinedView = `joined_${sanitizedDataset}_${sanitizedBasemap}`;
  const escapedDataset = escapeIdentifier(datasetTableName);
  const escapedGeometry = escapeIdentifier(geometryTable);

  const geometryTableColumns = (await Duck.query(
    `SELECT column_name, data_type FROM information_schema.columns
     WHERE table_name = '${escapeSqlString(geometryTable)}'`,
    { format: 'array' }
  )) as InformationSchemaColumn[];

  const geometryColumn = geometryTableColumns.find((column) =>
    isGeometryColumnName(column.column_name)
  );

  if (!geometryColumn) {
    throw new DataValidationError(
      m.error_no_geometry_column({ geometryTable }),
      'geometry',
      { geometryTable }
    );
  }

  const featureIdColumn = geometryTableColumns.find(
    (column) => column.column_name === INTERNAL_COLUMN.FEATURE_ID
  );
  const nativeIdColumn = geometryTableColumns.find(
    (column) =>
      column.column_name.toLowerCase() === CANONICAL_ID_COLUMN &&
      !isGeometryColumnName(column.column_name)
  );
  const escapedGeomCol = escapeIdentifier(geometryColumn.column_name);
  const escapedBasemapIdCol = escapeIdentifier(JOINED_BASEMAP_COLUMN.ID);

  const joinColumn = featureIdColumn ?? nativeIdColumn;

  if (joinColumn) {
    const escapedJoinCol = escapeIdentifier(joinColumn.column_name);
    await Duck.query(`
      CREATE OR REPLACE VIEW "${joinedView}" AS
      SELECT d.*, g."${escapedGeomCol}" AS geometry
      FROM "${escapedDataset}" d
      INNER JOIN "${escapedGeometry}" g
        ON CAST(d."${escapedBasemapIdCol}" AS VARCHAR) = CAST(g."${escapedJoinCol}" AS VARCHAR)
      WHERE g."${escapedGeomCol}" IS NOT NULL
    `);
  } else {
    const attrColumns = geometryTableColumns.filter((column) => {
      if (isGeometryColumnName(column.column_name)) {
        return false;
      }
      return ['VARCHAR', 'TEXT'].includes(column.data_type.toUpperCase());
    });

    const colList = attrColumns
      .map((c) => `"${escapeIdentifier(c.column_name)}"`)
      .join(', ');

    await Duck.query(`
      CREATE OR REPLACE VIEW "${joinedView}" AS
      WITH geom_unpivot AS (
        UNPIVOT "${escapedGeometry}"
        ON ${colList}
        INTO NAME _attr_col VALUE _attr_val
      )
      SELECT d.*, gu._geom_value AS geometry
      FROM "${escapedDataset}" d
      INNER JOIN (
        SELECT DISTINCT _attr_val, "${escapedGeomCol}" AS _geom_value
        FROM geom_unpivot
      ) gu
      ON CAST(d."${escapedBasemapIdCol}" AS VARCHAR) = CAST(gu._attr_val AS VARCHAR)
      WHERE gu._geom_value IS NOT NULL
    `);
  }

  let arrowTable = await getArrowTableDirect(joinedView);

  // The joined view contains a geometry column from the basemap, but DuckDB
  // does not propagate GeoArrow extension metadata through SQL VIEWs.
  // addGeoArrowMetadata detects the native GeoArrow struct type from the
  // Arrow field hierarchy and adds the required 'geo' schema metadata.
  arrowTable = addGeoArrowMetadata(arrowTable);

  return arrowTable;
}
