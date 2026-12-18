import * as crsOps from './crs-ops';
import {
  DataValidationError,
  DuckDBError
} from '$lib/features/commons/pipeline.errors';
import { INTERNAL_COLUMN } from '$lib/features/commons/constants/data.constants';
import type { GeoDetectionResult } from '$lib/features/commons/utils/geo-detection.utils';
import { LogCategory, logger } from '$lib/features/commons/utils/logger';
import { showError } from '$lib/features/commons/utils/notification.utils.svelte';
import { detectSemioType } from '$lib/features/commons/utils/semio-detector.utils';
import {
  extractGeoArrowMetadata,
  type ProcessedDataset
} from '$lib/features/data-pipeline';
import { isGeometryColumnType } from '../utils/geometry-column.utils';
import {
  persistenceRegistry,
  SavePriority
} from '$lib/features/project-management/core';
import * as m from '$lib/paraglide/messages';
import type {
  SerializedTableFilterRecord,
  SerializedTableFiltersState
} from '$lib/types/serialization.types';
import { basemapService } from '$lib/features/map/services/basemap.service.svelte';
import type {
  BasemapMetadata,
  JoinQuality
} from '$lib/features/map/types/basemap.types';
import type { JoinedEntity } from '$lib/features/commons/types/data-tab.types';
import type { Table } from 'apache-arrow/Arrow';
import { Duck, initDuckDB } from '../duck';
import {
  type AnalysisResult,
  type ArrowTableLike,
  type DataTableFilter,
  type DataTableFilterInput,
  type DuckDBDataset,
  type FilterStats,
  type GPSColumns,
  RefineOperation,
  type SearchStats
} from '../types';
import { matchesDuckDBError } from '../utils/duckdb-error.utils';

import * as arrowOps from './arrow-ops';
import * as columnOps from './column-ops';
import * as conversionOps from './conversion-ops';
import * as datasetOps from './dataset-ops';
import * as densityOps from './density-ops';
import { createFilterRecord } from './filter-ops';
import * as gpsOps from './gps-ops';
import * as joinOps from './join-ops';
import * as longFormatOps from './long-format-ops';
import * as state from './state.svelte';
import * as tableDataOps from './table-data-ops';
import { registerTableMutationCallback } from '../cache/cache-manager';
import * as geoDetectionOps from './geo-detection-ops';
import {
  sqlIdentifier,
  sqlString
} from '$lib/features/commons/utils/sql.utils';

export {
  RefineOperation,
  type AnalysisResult,
  type DataTableFilter,
  type DataTableFilterInput,
  type DuckDBDataset,
  type FilterStats
};

async function ensureInitialized(): Promise<void> {
  if (state.isInitialized()) return;
  await initialize();
}

const joinQueues = new Map<string, Promise<void>>();
const joinRequestCounters = new Map<string, number>();
let joinQueueGeneration = 0;

function nextJoinRequestId(datasetId: string): number {
  const nextRequestId = (joinRequestCounters.get(datasetId) ?? 0) + 1;
  joinRequestCounters.set(datasetId, nextRequestId);
  return nextRequestId;
}

function isCurrentJoinRequest(
  datasetId: string,
  requestId: number,
  generation: number
): boolean {
  return (
    generation === joinQueueGeneration &&
    joinRequestCounters.get(datasetId) === requestId
  );
}

function resetJoinRequestState(): void {
  joinQueueGeneration += 1;
  joinRequestCounters.clear();
  joinQueues.clear();
}

const EMPTY_FUZZY_PASS_ESTIMATE: joinOps.JoinFuzzyPassEstimate = {
  candidates: 0,
  targetNames: 0,
  estimatedMs: 0,
  withinBudget: true,
  fullPassRequested: false
};

async function isGeometryColumn(
  duck: typeof Duck,
  tableName: string,
  columnName: string
): Promise<boolean> {
  const tableInfo = await duck.describe_table(tableName);
  const columnIndex = tableInfo.name.indexOf(columnName);
  return (
    columnIndex !== -1 && isGeometryColumnType(tableInfo.type[columnIndex])
  );
}

async function initialize(): Promise<void> {
  if (state.isInitialized()) return;

  const existingPromise = state.getInitPromise();
  if (existingPromise) {
    await existingPromise;
    return;
  }

  const initPromise = (async () => {
    try {
      await initDuckDB();
      state.setInitialized(true);
    } catch (error) {
      state.setInitPromise(null);
      logger.error('Failed to initialize DuckDB', LogCategory.DUCKDB, error, {
        feature: 'duckdb',
        flow: 'orchestrator_initialize'
      });
      showError(m.error_duckdb_init_title(), m.error_duckdb_init_message());
      throw error;
    }
  })();

  state.setInitPromise(initPromise);
  await initPromise;
}

async function prefetchArrowMetadata(dataset: DuckDBDataset): Promise<void> {
  if (dataset.arrowTableWithMetadata) {
    return Promise.resolve();
  }

  const hasGeometryColumn = dataset.columns.some((column) => {
    const name = column.name.toLowerCase();
    return (
      name === INTERNAL_COLUMN.GEOM.toLowerCase() ||
      name === INTERNAL_COLUMN.GEOMETRY.toLowerCase()
    );
  });

  if (!hasGeometryColumn) {
    return Promise.resolve();
  }

  const prefetches = state.getMetadataPrefetches();
  const existing = prefetches.get(dataset.tableName);
  if (existing) {
    return existing;
  }

  const prefetchPromise = (async () => {
    try {
      const { arrowTableWithMetadata, geoArrowMetadata } =
        await arrowOps.createArrowTableWithMetadata(
          dataset.tableName,
          Duck,
          (table) => extractGeoArrowMetadata(table)
        );

      dataset.arrowTableWithMetadata = arrowTableWithMetadata;
      dataset.geoArrowMetadata = geoArrowMetadata || undefined;
    } catch (error) {
      logger.error(
        'Failed to prefetch Arrow table metadata',
        LogCategory.DUCKDB,
        error
      );
    } finally {
      prefetches.delete(dataset.tableName);
    }
  })();

  prefetches.set(dataset.tableName, prefetchPromise);
  return prefetchPromise;
}

const JOINED_ARROW_CACHE_MAX_ENTRIES = 4;
// Insertion-ordered Map used as an LRU, mirroring densityCache (density-ops.ts).
const joinedArrowCache: Map<string, Table> = new Map();

function evictOldestJoinedArrowEntry(): void {
  const oldestKey = joinedArrowCache.keys().next().value;
  if (!oldestKey) return;
  joinedArrowCache.delete(oldestKey);
}

function setJoinedArrowCacheEntry(key: string, table: Table): void {
  if (joinedArrowCache.has(key)) {
    joinedArrowCache.delete(key);
  } else if (joinedArrowCache.size >= JOINED_ARROW_CACHE_MAX_ENTRIES) {
    evictOldestJoinedArrowEntry();
  }
  joinedArrowCache.set(key, table);
}

function shouldIgnoreFinalizeJoinError(
  datasetId: string,
  expectedTableName: string,
  error: unknown
): boolean {
  if (!matchesDuckDBError(error, 'missing-table')) {
    return false;
  }

  const currentDataset = state.findDatasetByIdOrSourceFile(datasetId);
  return !currentDataset || currentDataset.tableName !== expectedTableName;
}

function joinedArrowCacheKey(
  datasetTableName: string,
  basemapId: string
): string {
  return `${datasetTableName}::${basemapId}`;
}

function invalidateJoinedArrowCacheForTable(tableName: string): void {
  const prefix = `${tableName}::`;
  for (const key of joinedArrowCache.keys()) {
    if (key.startsWith(prefix)) {
      joinedArrowCache.delete(key);
    }
  }
}

registerTableMutationCallback((tableName, _ctx, options) => {
  const dataset = state.getDatasetByTable(tableName);
  if (dataset) {
    dataset.arrowTableWithMetadata = undefined;
    dataset.geoArrowMetadata = undefined;
  }
  invalidateJoinedArrowCacheForTable(tableName);
  // Row/value mutations change which entities exist, so the cached join
  // similarity (used to grade joined/unrecognized buckets) is now stale.
  // Join finalization is the exception: it only appends __basemap_* columns
  // and leaves source values intact, so its similarity cache stays valid.
  if (!options.preserveJoinSimilarity) {
    joinOps.invalidateSimilarityCache(tableName, Duck ?? undefined);
  }
});

async function getRowCountInternal(tableName: string): Promise<number> {
  if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());
  return tableDataOps.getFilteredRowCount(tableName, Duck);
}

let pendingPersistedTableFilters: SerializedTableFiltersState | null = null;

function notifyTableFiltersPersistence(
  priority: keyof typeof SavePriority = 'DEBOUNCED'
): void {
  persistenceRegistry.notifyChange('tableFilters', SavePriority[priority]);
  state.bumpDatasetsVersion();
}

function serializePersistedTableFilters(): SerializedTableFiltersState {
  const filtersBySourceFileId = Object.fromEntries(
    state.getAllDatasets().flatMap((dataset) => {
      if (!dataset.sourceFileId) {
        return [];
      }

      const filters = state.getFilters(dataset.tableName).map((filter) => ({
        id: filter.id,
        column: filter.column,
        operator: filter.operator,
        value: filter.value,
        secondaryValue: filter.secondaryValue,
        limit: filter.limit
      }));

      return filters.length > 0 ? [[dataset.sourceFileId, filters]] : [];
    })
  ) as Record<string, SerializedTableFilterRecord[]>;

  return { filtersBySourceFileId };
}

function restorePersistedTableFilters(data: unknown): void {
  pendingPersistedTableFilters =
    (data as SerializedTableFiltersState | null) ?? {
      filtersBySourceFileId: {}
    };
}

function resolveColumnTypeName(
  dataset: { columns?: { name: string; type?: unknown }[] },
  columnName: string
): string | null {
  const type = dataset.columns?.find(
    (column) => column.name === columnName
  )?.type;
  return typeof type === 'string' ? type : null;
}

function applyPersistedTableFilters(): void {
  if (!pendingPersistedTableFilters) {
    return;
  }

  const filtersBySourceFileId =
    pendingPersistedTableFilters.filtersBySourceFileId ?? {};

  for (const dataset of state.getAllDatasets()) {
    if (!dataset.sourceFileId) {
      continue;
    }

    const serializedFilters = filtersBySourceFileId[dataset.sourceFileId] ?? [];
    const filters = serializedFilters.map((filter) =>
      createFilterRecord(
        dataset.tableName,
        {
          column: filter.column,
          // Without its type, a code column such as 2A compares as a number.
          columnType: resolveColumnTypeName(dataset, filter.column),
          operator: filter.operator,
          value: filter.value,
          secondaryValue: filter.secondaryValue,
          limit: filter.limit
        },
        filter.id
      )
    );

    state.setFilters(dataset.tableName, filters);
  }

  pendingPersistedTableFilters = serializePersistedTableFilters();
}

// The extent is reprojected row by row (about 1 s on 374 k polygons) and the
// basemap suggestions ask for it again each time the catalog grows.
const geometryExtentByTable = new Map<
  string,
  Promise<[number, number, number, number] | null>
>();
registerTableMutationCallback((table) => geometryExtentByTable.delete(table));

async function computeGeometryExtent(
  tableName: string,
  datasetId: string
): Promise<[number, number, number, number] | null> {
  try {
    const tableInfo = await Duck.describe_table(tableName);
    const geometryIndex = tableInfo.type.findIndex((type) =>
      isGeometryColumnType(type)
    );
    if (geometryIndex === -1) {
      return null;
    }
    const geometryColumn = tableInfo.name[geometryIndex];

    // The suggester ranks projections for a WGS84 bbox. Reproject the geometry
    // through PROJ (ST_Transform) when its source CRS is not already EPSG:4326,
    // keeping the bounds path on the bundled PROJ engine instead of the
    // hand-maintained proj4 definition list.
    const sourceCrs =
      tableInfo.type[geometryIndex].match(/\(\s*'([^']+)'\s*\)/)?.[1] ?? null;
    const geometryExpression =
      sourceCrs && !/^epsg:4326$/i.test(sourceCrs)
        ? `ST_Transform(${sqlIdentifier(geometryColumn)}, ${sqlString(
            sourceCrs
          )}, 'EPSG:4326', true)`
        : sqlIdentifier(geometryColumn);

    const rows = (await Duck.query(
      `WITH __extent_geom AS (
         SELECT ${geometryExpression} AS geom
         FROM ${sqlIdentifier(tableName)}
         WHERE ${sqlIdentifier(geometryColumn)} IS NOT NULL
       )
       SELECT
         MIN(ST_XMin(geom)) AS minx,
         MIN(ST_YMin(geom)) AS miny,
         MAX(ST_XMax(geom)) AS maxx,
         MAX(ST_YMax(geom)) AS maxy
       FROM __extent_geom`,
      { format: 'array' }
    )) as Array<{
      minx: number | null;
      miny: number | null;
      maxx: number | null;
      maxy: number | null;
    }>;
    const row = rows[0];
    if (
      !row ||
      row.minx == null ||
      row.miny == null ||
      row.maxx == null ||
      row.maxy == null
    ) {
      return null;
    }
    return [
      Number(row.minx),
      Number(row.miny),
      Number(row.maxx),
      Number(row.maxy)
    ];
  } catch (error) {
    logger.warn('Failed to compute geometry extent', LogCategory.DUCKDB, {
      error,
      flow: 'geometry_extent',
      extra: {
        datasetId,
        tableName
      }
    });
    return null;
  }
}

export const duckDBOrchestrator = {
  get datasetsVersion(): number {
    return state.getDatasetsVersion();
  },

  get isBatchProcessing(): boolean {
    return state.isBatchProcessing();
  },

  bumpDatasetsVersion: state.bumpDatasetsVersion,
  beginBatch: state.beginBatch,
  endBatch: state.endBatch,

  async invalidateAndReanalyse(tableName: string): Promise<void> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());
    Duck.invalidateTableCache(tableName);
    await Duck.analyse(tableName, { force: true });
    state.bumpDatasetsVersion();
  },

  initialize,

  async waitForInitialization(): Promise<void> {
    await ensureInitialized();
  },

  async registerExistingTable(
    tableName: string,
    sourceFileId: string,
    fileName: string,
    options?: {
      geoDetection?: GeoDetectionResult;
      preserveExistingJoinState?: boolean;
      preferredDatasetId?: string;
    }
  ): Promise<DuckDBDataset | null> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());

    return datasetOps.registerExistingTable(
      tableName,
      sourceFileId,
      fileName,
      Duck,
      {
        getRowCount: getRowCountInternal,
        prefetchArrowMetadata
      },
      options
    );
  },

  async updateDatasetTableName(
    sourceFileId: string,
    newTableName: string
  ): Promise<DuckDBDataset | null> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());

    return datasetOps.updateDatasetTableName(sourceFileId, newTableName, Duck, {
      getRowCount: getRowCountInternal,
      prefetchArrowMetadata
    });
  },

  getBasemapAttributesId: joinOps.getBasemapAttributesId,

  updateDatasetJoinInfo: datasetOps.updateDatasetJoinInfo,

  async getBasemapAttributeValues(basemap: BasemapMetadata): Promise<string[]> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());

    return joinOps.getBasemapAttributeValues(basemap, Duck);
  },

  async getBasemapDisplayNames(
    basemap: BasemapMetadata
  ): Promise<Map<string, string>> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());

    return joinOps.getBasemapDisplayNames(basemap, Duck);
  },

  async getBasemapAttributeAliasesByValue(
    basemap: BasemapMetadata,
    values?: readonly string[]
  ): Promise<Record<string, joinOps.BasemapAlias[]>> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());

    return joinOps.getBasemapAttributeAliasesByValue(basemap, Duck, values);
  },

  async computeJoinStats(
    datasetId: string,
    basemap: BasemapMetadata,
    geoColumn: string,
    options?: joinOps.JoinGradingOptions
  ): Promise<JoinQuality> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());

    const dataset = state.findDatasetByIdOrSourceFile(datasetId);
    if (!dataset) {
      throw new DataValidationError(m.error_dataset_not_found(), 'datasetId', {
        datasetId
      });
    }

    // Grading follows the table filters; finalization covers the full table
    // (see JoinRowScope).
    return joinOps.computeJoinStats(dataset, basemap, geoColumn, Duck, options);
  },

  async getJoinedEntitiesPage(
    datasetId: string,
    basemap: BasemapMetadata,
    geoColumn: string,
    options: joinOps.JoinedEntitiesPageOptions
  ): Promise<JoinedEntity[]> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());

    const dataset = state.findDatasetByIdOrSourceFile(datasetId);
    if (!dataset) {
      throw new DataValidationError(m.error_dataset_not_found(), 'datasetId', {
        datasetId
      });
    }

    return joinOps.getJoinedEntitiesPage(
      dataset,
      basemap,
      geoColumn,
      Duck,
      options
    );
  },

  async getUnrecognizedValues(
    datasetId: string,
    basemap: BasemapMetadata,
    geoColumn: string,
    options?: joinOps.JoinGradingOptions
  ): Promise<string[]> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());

    const dataset = state.findDatasetByIdOrSourceFile(datasetId);
    if (!dataset) {
      throw new DataValidationError(m.error_dataset_not_found(), 'datasetId', {
        datasetId
      });
    }

    return joinOps.getUnrecognizedValues(
      dataset,
      basemap,
      geoColumn,
      Duck,
      options
    );
  },

  async getJoinedBasemapValues(
    datasetId: string,
    basemap: BasemapMetadata,
    geoColumn: string,
    options?: joinOps.JoinGradingOptions
  ): Promise<string[]> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());

    const dataset = state.findDatasetByIdOrSourceFile(datasetId);
    if (!dataset) {
      throw new DataValidationError(m.error_dataset_not_found(), 'datasetId', {
        datasetId
      });
    }

    return joinOps.getJoinedBasemapValues(
      dataset,
      basemap,
      geoColumn,
      Duck,
      options
    );
  },

  async getJoinTerritoryStatuses(
    datasetId: string,
    basemap: BasemapMetadata,
    geoColumn: string,
    options?: joinOps.JoinTerritoryStatusOptions
  ): Promise<joinOps.JoinTerritoryStatusRow[]> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());

    const dataset = state.findDatasetByIdOrSourceFile(datasetId);
    if (!dataset) {
      throw new DataValidationError(m.error_dataset_not_found(), 'datasetId', {
        datasetId
      });
    }

    return joinOps.getJoinTerritoryStatuses(
      dataset,
      basemap,
      geoColumn,
      Duck,
      options
    );
  },

  async computeJoinSynthesis(
    datasetId: string,
    geoColumn: string
  ): Promise<joinOps.JoinSynthesisResult[]> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());

    const dataset = state.findDatasetByIdOrSourceFile(datasetId);
    if (!dataset) {
      throw new DataValidationError(m.error_dataset_not_found(), 'datasetId', {
        datasetId
      });
    }

    if (await isGeometryColumn(Duck, dataset.tableName, geoColumn)) {
      return [];
    }

    return joinOps.computeJoinSynthesis(dataset, geoColumn, Duck);
  },

  async estimateJoinFuzzyPass(
    datasetId: string,
    geoColumn: string
  ): Promise<joinOps.JoinFuzzyPassEstimate> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());

    const dataset = state.findDatasetByIdOrSourceFile(datasetId);
    if (!dataset) {
      throw new DataValidationError(m.error_dataset_not_found(), 'datasetId', {
        datasetId
      });
    }

    if (await isGeometryColumn(Duck, dataset.tableName, geoColumn)) {
      return EMPTY_FUZZY_PASS_ESTIMATE;
    }

    return joinOps.estimateJoinFuzzyPass(dataset, geoColumn, Duck);
  },

  async runFullFuzzyPass(datasetId: string, geoColumn: string): Promise<void> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());

    const dataset = state.findDatasetByIdOrSourceFile(datasetId);
    if (!dataset) {
      throw new DataValidationError(m.error_dataset_not_found(), 'datasetId', {
        datasetId
      });
    }

    return joinOps.runFullFuzzyPass(dataset, geoColumn, Duck);
  },

  /** Target of a table-to-table join; rebuild it when its table changes. */
  async prepareTableJoinTarget(
    input: joinOps.TableJoinTargetInput
  ): Promise<joinOps.JoinTarget> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());

    return joinOps.prepareTableJoinTarget(Duck, input);
  },

  async computeTableJoinStats(
    sourceTableName: string,
    sourceColumn: string,
    target: joinOps.JoinTarget,
    options?: joinOps.JoinGradingOptions
  ): Promise<JoinQuality> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());

    return joinOps.computeTargetJoinStats(
      { tableName: sourceTableName },
      target,
      sourceColumn,
      Duck,
      options
    );
  },

  async getTableJoinedEntitiesPage(
    sourceTableName: string,
    sourceColumn: string,
    target: joinOps.JoinTarget,
    options: joinOps.JoinedEntitiesPageOptions
  ): Promise<JoinedEntity[]> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());

    return joinOps.getTargetJoinedEntitiesPage(
      { tableName: sourceTableName },
      target,
      sourceColumn,
      Duck,
      options
    );
  },

  async getTableJoinedTargetValues(
    sourceTableName: string,
    sourceColumn: string,
    target: joinOps.JoinTarget,
    options?: joinOps.JoinGradingOptions
  ): Promise<string[]> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());

    return joinOps.getTargetJoinedValues(
      { tableName: sourceTableName },
      target,
      sourceColumn,
      Duck,
      options
    );
  },

  async getTableJoinTargetValues(
    target: joinOps.JoinTarget
  ): Promise<string[]> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());

    return joinOps.getJoinTargetValues(Duck, target);
  },

  async estimateTableJoinFuzzyPass(
    sourceTableName: string,
    sourceColumn: string,
    target: joinOps.JoinTarget
  ): Promise<joinOps.JoinFuzzyPassEstimate> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());

    return joinOps.estimateJoinFuzzyPass(
      { tableName: sourceTableName },
      sourceColumn,
      Duck,
      target.attributesTable
    );
  },

  async runTableFullFuzzyPass(
    sourceTableName: string,
    sourceColumn: string,
    target: joinOps.JoinTarget
  ): Promise<void> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());

    return joinOps.runFullFuzzyPass(
      { tableName: sourceTableName },
      sourceColumn,
      Duck,
      target.attributesTable
    );
  },

  async createEnrichedTable(
    input: joinOps.EnrichedTableInput
  ): Promise<joinOps.JoinedColumnName[]> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());

    return joinOps.createEnrichedTable(Duck, input);
  },

  async applyJoinCorrections(
    datasetId: string,
    geoColumn: string,
    corrections: Record<string, string>
  ): Promise<void> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());

    const dataset = state.findDatasetByIdOrSourceFile(datasetId);
    if (!dataset) {
      throw new DataValidationError(m.error_dataset_not_found(), 'datasetId', {
        datasetId
      });
    }

    joinOps.applyJoinCorrections(dataset, geoColumn, corrections, Duck);
  },

  async finalizeJoin(
    datasetId: string,
    basemap: BasemapMetadata,
    geoColumn: string,
    options?: joinOps.FinalizeJoinOptions
  ): Promise<void> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());

    const requestedDataset = state.findDatasetByIdOrSourceFile(datasetId);
    if (!requestedDataset) {
      throw new DataValidationError(m.error_dataset_not_found(), 'datasetId', {
        datasetId
      });
    }

    const targetDatasetId = requestedDataset.id;
    const targetTableName = requestedDataset.tableName;
    const requestId = nextJoinRequestId(targetDatasetId);
    const generation = joinQueueGeneration;
    const previous = joinQueues.get(targetDatasetId) ?? Promise.resolve();
    const runPromise = previous
      .catch(() => undefined)
      .then(async () => {
        if (!isCurrentJoinRequest(targetDatasetId, requestId, generation)) {
          return;
        }

        const dataset = state.getDatasetById(targetDatasetId);
        if (!dataset || dataset.tableName !== targetTableName) {
          return;
        }

        try {
          const result = await joinOps.finalizeJoin(
            dataset,
            basemap,
            geoColumn,
            Duck,
            options
          );

          if (!isCurrentJoinRequest(targetDatasetId, requestId, generation)) {
            return;
          }

          const currentDataset = state.getDatasetById(targetDatasetId);
          if (!currentDataset || currentDataset.tableName !== targetTableName) {
            return;
          }

          datasetOps.updateDatasetJoinInfo(currentDataset.id, result, {
            bumpVersion: false
          });
          state.bumpDatasetsVersion();
        } catch (error) {
          if (!isCurrentJoinRequest(targetDatasetId, requestId, generation)) {
            return;
          }

          if (
            shouldIgnoreFinalizeJoinError(datasetId, targetTableName, error)
          ) {
            return;
          }

          logger.error(
            'Failed to finalize join',
            LogCategory.DATA,
            {
              datasetId,
              basemap: basemap.file,
              error
            },
            { feature: 'data', flow: 'finalize_basemap_join' }
          );
          throw error;
        }
      });
    joinQueues.set(targetDatasetId, runPromise);

    try {
      await runPromise;
    } finally {
      if (joinQueues.get(targetDatasetId) === runPromise) {
        joinQueues.delete(targetDatasetId);
      }
    }
  },

  async computeDensityLevels(
    tableName: string,
    columnName: string,
    maxPoints: number = 100000
  ) {
    await ensureInitialized();
    return densityOps.computeDensityLevels(tableName, columnName, maxPoints);
  },

  async computeDensityLevelsFromJoin(
    basemapId: string,
    datasetTableName: string,
    dataColumn: string,
    maxPoints: number = 100000
  ) {
    await ensureInitialized();
    const geometryTableName =
      await basemapService.loadGeometryIntoDuckDB(basemapId);
    return densityOps.computeDensityLevelsFromJoin(
      geometryTableName,
      datasetTableName,
      dataColumn,
      maxPoints
    );
  },

  async computeDensityLevelsFromGpsJoin(
    basemapId: string,
    datasetTableName: string,
    dataColumn: string,
    gpsColumns: GPSColumns,
    maxPoints: number = 100000
  ) {
    await ensureInitialized();
    const geometryTableName =
      await basemapService.loadGeometryIntoDuckDB(basemapId);
    return densityOps.computeDensityLevelsFromGpsJoin(
      geometryTableName,
      datasetTableName,
      dataColumn,
      gpsColumns.lat,
      gpsColumns.lon,
      maxPoints
    );
  },

  async generateDotDensityArrow(
    tableName: string,
    geomColumn: string,
    dataColumn: string,
    ratio: number,
    options?: { seed?: number }
  ): Promise<Table> {
    await ensureInitialized();
    return densityOps.generateDotDensityArrow(
      tableName,
      geomColumn,
      dataColumn,
      ratio,
      options
    );
  },

  async generateDotDensityArrowFromJoin(
    basemapId: string,
    datasetTableName: string,
    dataColumn: string,
    ratio: number,
    options?: { seed?: number }
  ): Promise<Table> {
    await ensureInitialized();
    const geometryTableName =
      await basemapService.loadGeometryIntoDuckDB(basemapId);
    return densityOps.generateDotDensityFromJoin(
      geometryTableName,
      datasetTableName,
      dataColumn,
      ratio,
      options
    );
  },

  async generateDotDensityArrowFromGpsJoin(
    basemapId: string,
    datasetTableName: string,
    dataColumn: string,
    gpsColumns: GPSColumns,
    ratio: number,
    options?: { seed?: number }
  ): Promise<Table> {
    await ensureInitialized();
    const geometryTableName =
      await basemapService.loadGeometryIntoDuckDB(basemapId);
    return densityOps.generateDotDensityFromGpsJoin(
      geometryTableName,
      datasetTableName,
      dataColumn,
      gpsColumns.lat,
      gpsColumns.lon,
      ratio,
      options
    );
  },

  async generateDotDensityArrowFromGeoTable(
    tableName: string,
    dataColumn: string,
    ratio: number,
    options?: { seed?: number }
  ): Promise<Table> {
    await ensureInitialized();
    return densityOps.generateDotDensityFromGeoTable(
      tableName,
      dataColumn,
      ratio,
      options
    );
  },

  async getJoinedArrowTable(
    datasetTableName: string,
    basemapId: string
  ): Promise<Table> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());

    const cacheKey = joinedArrowCacheKey(datasetTableName, basemapId);
    const cached = joinedArrowCache.get(cacheKey);
    if (cached) {
      return cached;
    }

    const fresh = await joinOps.getJoinedArrowTable(
      datasetTableName,
      basemapId,
      Duck,
      (bid) => basemapService.loadGeometryIntoDuckDB(bid),
      (tn) => duckDBOrchestrator.getArrowTableDirect(tn)
    );
    setJoinedArrowCacheEntry(cacheKey, fresh);
    return fresh;
  },

  async getGPSArrowTable(datasetId: string): Promise<{
    table: Table;
    latColumn: string;
    lonColumn: string;
  }> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());

    const dataset = state.findDatasetByIdOrSourceFile(datasetId);
    if (!dataset) {
      throw new DataValidationError(
        m.error_dataset_not_found_id({ datasetId }),
        'datasetId',
        { datasetId }
      );
    }

    return gpsOps.getGPSArrowTable(dataset, Duck, (tn) =>
      duckDBOrchestrator.getArrowTableDirect(tn)
    );
  },

  /** Name and PROJJSON of a CRS code from the bundled PROJ database. */
  async lookupCoordinateSystem(
    code: string
  ): Promise<crsOps.CoordinateSystemEntry | null> {
    await ensureInitialized();
    if (!Duck?.db) throw new DuckDBError(m.error_duckdb_not_initialized());
    const duck = Duck;
    const db = Duck.db;
    return crsOps.lookupCoordinateSystem(
      {
        run: (sql) =>
          duck.query(sql, { format: 'array' }) as Promise<
            Array<Record<string, unknown>>
          >,
        exec: async (sql) => {
          await duck.query(sql, { format: 'arrow-ipc' });
        },
        scratchFile: (crs) =>
          `khartis-crs-${crs.replace(/[^A-Za-z0-9]/g, '-')}.parquet`,
        removeFile: async (path) => {
          await db.dropFile(path);
        }
      },
      code
    );
  },

  async getGPSBounds(datasetId: string): Promise<gpsOps.GPSBounds | null> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());

    const dataset = state.findDatasetByIdOrSourceFile(datasetId);
    if (!dataset) return null;

    return gpsOps.getGPSBounds(dataset, Duck);
  },

  /** Share of the dataset's valid GPS points inside a catalog basemap. */
  async getGPSPointShareInBasemap(
    datasetId: string,
    basemapId: string
  ): Promise<number | null> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());

    const dataset = state.findDatasetByIdOrSourceFile(datasetId);
    if (!dataset) return null;

    const geometryTableName =
      await basemapService.loadGeometryIntoDuckDB(basemapId);
    return gpsOps.getGPSPointShareInGeometry(dataset, geometryTableName, Duck);
  },

  async getGeometryExtent(
    datasetId: string
  ): Promise<[number, number, number, number] | null> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());

    const dataset = state.findDatasetByIdOrSourceFile(datasetId);
    if (!dataset || !dataset.tableName) return null;

    const tableName = dataset.tableName;
    const cached = geometryExtentByTable.get(tableName);
    if (cached) return cached;

    const extent = computeGeometryExtent(tableName, datasetId);
    geometryExtentByTable.set(tableName, extent);
    if (!(await extent) && geometryExtentByTable.get(tableName) === extent) {
      geometryExtentByTable.delete(tableName);
    }
    return extent;
  },

  async getGeometryPerFeatureBounds(
    datasetId: string,
    options?: { reprojectToWgs84?: boolean }
  ): Promise<Array<[number, number, number, number]> | null> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());

    const dataset = state.findDatasetByIdOrSourceFile(datasetId);
    if (!dataset || !dataset.tableName) return null;

    try {
      const tableInfo = await Duck.describe_table(dataset.tableName);
      const geometryColumn = tableInfo.name.find((_, index) =>
        isGeometryColumnType(tableInfo.type[index])
      );
      if (!geometryColumn) {
        return null;
      }

      // proj-suggest expects WGS84 lon/lat. Geometry is never reprojected on
      // import, so for a non-WGS84 dataset transform each feature in DuckDB
      // using the geometry's own embedded CRS (the third arg keeps lon/lat axis
      // order). proj.db resolves the source; proj4-JS often lacks the definition.
      const projectedGeometry = options?.reprojectToWgs84
        ? `ST_Transform(${sqlIdentifier(geometryColumn)}, 'EPSG:4326', true)`
        : sqlIdentifier(geometryColumn);
      const rows = (await Duck.query(
        `SELECT
           ST_XMin(g) AS minx,
           ST_YMin(g) AS miny,
           ST_XMax(g) AS maxx,
           ST_YMax(g) AS maxy
         FROM (
           SELECT ${projectedGeometry} AS g
           FROM ${sqlIdentifier(dataset.tableName)}
           WHERE ${sqlIdentifier(geometryColumn)} IS NOT NULL
         )`,
        { format: 'array' }
      )) as Array<{
        minx: number | null;
        miny: number | null;
        maxx: number | null;
        maxy: number | null;
      }>;

      const bounds: Array<[number, number, number, number]> = [];
      for (const row of rows) {
        if (
          row.minx == null ||
          row.miny == null ||
          row.maxx == null ||
          row.maxy == null
        ) {
          continue;
        }
        bounds.push([
          Number(row.minx),
          Number(row.miny),
          Number(row.maxx),
          Number(row.maxy)
        ]);
      }

      return bounds.length > 0 ? bounds : null;
    } catch (error) {
      logger.warn(
        'Failed to compute per-feature geometry bounds',
        LogCategory.DUCKDB,
        {
          error,
          flow: 'geometry_per_feature_bounds',
          extra: {
            datasetId,
            tableName: dataset.tableName,
            reprojectToWgs84: Boolean(options?.reprojectToWgs84)
          }
        }
      );
      return null;
    }
  },

  async getTableData(
    tableName: string,
    options?: tableDataOps.GetTableDataOptions
  ): Promise<ArrowTableLike> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());

    return tableDataOps.getTableData(tableName, Duck, options);
  },

  async getFilteredRowCount(tableName: string): Promise<number> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());

    return tableDataOps.getFilteredRowCount(tableName, Duck);
  },

  async getRowPosition(
    tableName: string,
    rowId: number,
    options?: {
      orderBy?: string | null;
      orderByType?: string | null;
      order?: 'ASC' | 'DESC' | null;
    }
  ): Promise<number> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());

    return tableDataOps.getRowPosition(tableName, rowId, Duck, options);
  },

  async matchColumnsAgainstCatalog(
    tableName: string,
    columns: string[]
  ): Promise<geoDetectionOps.CatalogColumnMatch[]> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());

    return geoDetectionOps.matchColumnsAgainstCatalog(tableName, columns, Duck);
  },

  async countDuplicateRows(tableName: string): Promise<number> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());

    return tableDataOps.countDuplicateRows(tableName, Duck);
  },

  async profileLongTable(
    tableName: string,
    roles: longFormatOps.LongFormatRoles
  ): Promise<longFormatOps.LongFormatProfile> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());
    return longFormatOps.profileLongTable(tableName, roles, Duck);
  },

  async listLongFormatModalities(
    tableName: string,
    roles: longFormatOps.LongFormatRoles,
    level: string | null,
    selection: longFormatOps.LongFormatSelection,
    dimension: string
  ): Promise<longFormatOps.LongFormatModality[]> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());
    return longFormatOps.listLongFormatModalities(
      tableName,
      roles,
      level,
      selection,
      dimension,
      Duck
    );
  },

  async previewLongFormatSlice(
    tableName: string,
    roles: longFormatOps.LongFormatRoles,
    level: string | null,
    selection: longFormatOps.LongFormatSelection
  ): Promise<longFormatOps.LongFormatSlicePreview> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());
    return longFormatOps.previewLongFormatSlice(
      tableName,
      roles,
      level,
      selection,
      Duck
    );
  },

  async readLongFormatLabels(
    metadata: longFormatOps.LongFormatMetadataSource,
    variables: string[]
  ): Promise<longFormatOps.LongFormatLabels> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());
    return longFormatOps.readLongFormatLabels(metadata, variables, Duck);
  },

  async sampleLongFormatEntity(
    tableName: string,
    roles: longFormatOps.LongFormatRoles,
    level: string | null,
    limit: number
  ): Promise<Record<string, unknown>[]> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());
    return longFormatOps.sampleLongFormatEntity(
      tableName,
      roles,
      level,
      limit,
      Duck
    );
  },

  async createLongFormatEntityTable(
    tableName: string,
    sourceTableName: string,
    roles: longFormatOps.LongFormatRoles,
    level: string | null,
    names: longFormatOps.LongFormatEntityNames | null
  ): Promise<void> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());
    await longFormatOps.createLongFormatEntityTable(
      tableName,
      sourceTableName,
      roles,
      level,
      names,
      Duck
    );
    state.bumpDatasetsVersion();
  },

  async extractLongFormatVariables(
    tableName: string,
    sourceTableName: string,
    roles: longFormatOps.LongFormatRoles,
    variables: longFormatOps.LongFormatVariable[]
  ): Promise<void> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());
    await longFormatOps.extractLongFormatVariables(
      tableName,
      sourceTableName,
      roles,
      variables,
      Duck
    );
    state.bumpDatasetsVersion();
  },

  async previewLongFormatVariables(
    tableName: string,
    sourceTableName: string,
    roles: longFormatOps.LongFormatRoles,
    variables: longFormatOps.LongFormatVariable[],
    limit: number
  ): Promise<Record<string, unknown>[]> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());
    return longFormatOps.previewLongFormatVariables(
      tableName,
      sourceTableName,
      roles,
      variables,
      limit,
      Duck
    );
  },

  async dropLongFormatVariables(
    tableName: string,
    columns: string[]
  ): Promise<void> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());
    await longFormatOps.dropLongFormatVariables(tableName, columns, Duck);
    state.bumpDatasetsVersion();
  },

  async getRowStats(tableName: string): Promise<FilterStats> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());

    return tableDataOps.getRowStats(tableName, Duck);
  },

  async getScopedRowStats(
    tableName: string,
    scopeClause: string | null
  ): Promise<FilterStats> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());

    return tableDataOps.getScopedRowStats(tableName, scopeClause, Duck);
  },

  async getRowIdsInScope(
    tableName: string,
    clause: string
  ): Promise<Set<number>> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());

    return tableDataOps.getRowIdsInScope(tableName, clause, Duck);
  },

  async getColumnDomainsInScope(
    tableName: string,
    clause: string | null,
    columns: string[]
  ): Promise<Map<string, tableDataOps.ColumnDomain>> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());

    return tableDataOps.getColumnDomainsInScope(
      tableName,
      clause,
      columns,
      Duck
    );
  },

  async getMissingValueCountsInScope(
    tableName: string,
    clause: string | null,
    columns: tableDataOps.MissingValueColumn[]
  ): Promise<number[]> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());

    return tableDataOps.getMissingValueCountsInScope(
      tableName,
      clause,
      columns,
      Duck
    );
  },

  async getFullAnalysis(
    tableName: string,
    force = false
  ): Promise<AnalysisResult[]> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());

    return tableDataOps.getFullAnalysis(
      tableName,
      Duck,
      detectSemioType,
      force
    );
  },

  async getFilteredAnalysis(tableName: string): Promise<AnalysisResult[]> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());

    return tableDataOps.getFilteredAnalysis(tableName, Duck, detectSemioType);
  },

  async renameColumn(
    tableName: string,
    oldName: string,
    newName: string,
    options?: { skipAnalysis?: boolean }
  ): Promise<void> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());

    await columnOps.renameColumn(tableName, oldName, newName, Duck, options);

    const filters = state.getFilters(tableName);
    if (filters.length > 0) {
      const updatedFilters = filters.map((f) => {
        if (f.column !== oldName) return f;
        return createFilterRecord(tableName, { ...f, column: newName }, f.id);
      });
      state.setFilters(tableName, updatedFilters);
    }

    if (!options?.skipAnalysis) {
      state.bumpDatasetsVersion();
    }
  },

  async changeColumnType(
    tableName: string,
    columnName: string,
    newType: string,
    options?: { skipAnalysis?: boolean }
  ): Promise<columnOps.ChangeColumnTypeResult> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());

    const result = await columnOps.changeColumnType(
      tableName,
      columnName,
      newType,
      Duck,
      options
    );
    if (!options?.skipAnalysis) {
      state.bumpDatasetsVersion();
    }
    return result;
  },

  async dropColumn(
    tableName: string,
    columnName: string,
    options?: { skipAnalysis?: boolean }
  ): Promise<void> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());

    await columnOps.dropColumn(tableName, columnName, Duck, options);
    if (!options?.skipAnalysis) {
      state.bumpDatasetsVersion();
    }
  },

  async dropRows(
    tableName: string,
    rowIds: number[],
    options?: { skipAnalysis?: boolean }
  ): Promise<void> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());

    await columnOps.dropRows(tableName, rowIds, Duck, options);
    if (!options?.skipAnalysis) {
      state.bumpDatasetsVersion();
    }
  },

  async deleteFilteredRows(tableName: string): Promise<{
    count: number;
    rowIds: number[];
  }> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());

    const rowIds = await tableDataOps.getExcludedRowIds(tableName, Duck);
    if (rowIds.length === 0) return { count: 0, rowIds: [] };

    await columnOps.dropRows(tableName, rowIds, Duck);
    state.bumpDatasetsVersion();
    return { count: rowIds.length, rowIds };
  },

  async refineColumn(
    tableName: string,
    columnName: string,
    operation: RefineOperation,
    options?: { skipAnalysis?: boolean }
  ): Promise<void> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());

    await columnOps.refineColumn(
      tableName,
      columnName,
      operation,
      Duck,
      options
    );
    if (!options?.skipAnalysis) {
      state.bumpDatasetsVersion();
    }
  },

  async replaceInColumn(
    tableName: string,
    columnName: string,
    searchValue: string,
    replaceValue: string,
    options?: { skipAnalysis?: boolean }
  ): Promise<number> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());

    const count = await columnOps.replaceInColumn(
      tableName,
      columnName,
      searchValue,
      replaceValue,
      Duck,
      options
    );
    if (!options?.skipAnalysis) {
      state.bumpDatasetsVersion();
    }
    return count;
  },

  /** Returns the count of infinite or undefined results left empty. */
  async addCalculatedColumn(
    tableName: string,
    columnName: string,
    expression: string,
    options?: { skipAnalysis?: boolean }
  ): Promise<number> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());

    const { columns: updatedColumns, emptiedValues } =
      await columnOps.addCalculatedColumn(
        tableName,
        columnName,
        expression,
        Duck,
        options
      );

    const dataset = state.getDatasetByTable(tableName);
    if (dataset) {
      datasetOps.updateDatasetColumns(dataset.id, updatedColumns);
    }
    if (!options?.skipAnalysis) {
      state.bumpDatasetsVersion();
    }
    return emptiedValues;
  },

  async testExpression(
    tableName: string,
    expression: string
  ): Promise<unknown> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());

    return columnOps.testExpression(tableName, expression, Duck);
  },

  async runQuery(query: string): Promise<ArrowTableLike> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());

    return tableDataOps.runQuery(query, Duck);
  },

  getFilters: state.getFilters,

  async addFilter(
    tableName: string,
    input: DataTableFilterInput
  ): Promise<DataTableFilter[]> {
    await ensureInitialized();

    const filterId = state.getNextFilterId();
    const filter = createFilterRecord(tableName, input, filterId);
    const filters = [...state.getFilters(tableName), filter];
    state.setFilters(tableName, filters);
    notifyTableFiltersPersistence('IMMEDIATE');

    return state.getFilters(tableName);
  },

  async removeFilter(
    tableName: string,
    filterId: string
  ): Promise<DataTableFilter[]> {
    const filters = state.getFilters(tableName);
    const updated = filters.filter((filter) => filter.id !== filterId);
    state.setFilters(tableName, updated);
    notifyTableFiltersPersistence('IMMEDIATE');

    return state.getFilters(tableName);
  },

  clearFilters(tableName: string): void {
    state.clearFiltersForTable(tableName);
    notifyTableFiltersPersistence('IMMEDIATE');
  },

  async getArrowTableDirect(tableName: string): Promise<Table> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());

    return arrowOps.getArrowTableDirect(
      tableName,
      Duck,
      () => {
        for (const dataset of state.getAllDatasets()) {
          if (
            dataset.tableName === tableName &&
            dataset.arrowTableWithMetadata
          ) {
            return dataset.arrowTableWithMetadata;
          }
        }
        return undefined;
      },
      (table) => state.setDatasetArrowTable(tableName, table)
    );
  },

  async getArrowTableReprojectedToWGS84(tableName: string): Promise<Table> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());

    return arrowOps.getArrowTableReprojected(tableName, Duck, 'EPSG:4326');
  },

  async getArrowTable(tableName: string): Promise<Table> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());
    // A table streamed for the dataset is the one every caller should share.
    await state.getMetadataPrefetches().get(tableName);

    try {
      return await arrowOps.getArrowTableWithCache(
        tableName,
        Duck,
        (table) => extractGeoArrowMetadata(table),
        () => {
          for (const dataset of state.getAllDatasets()) {
            if (
              dataset.tableName === tableName &&
              dataset.arrowTableWithMetadata
            ) {
              return dataset.arrowTableWithMetadata;
            }
          }
          return undefined;
        },
        (table, metadata) => {
          for (const dataset of state.getAllDatasets()) {
            if (dataset.tableName === tableName) {
              dataset.arrowTableWithMetadata = table;
              dataset.geoArrowMetadata = metadata || undefined;
              break;
            }
          }
        }
      );
    } catch (error) {
      logger.error('Error getting Arrow table', LogCategory.DUCKDB, error);
      throw new DuckDBError(m.error_failed_get_arrow_table({ tableName }));
    }
  },

  getDataset: state.getDatasetById,
  getDatasetByTable: state.getDatasetByTable,
  getDatasetBySourceFile: state.getDatasetBySourceFile,
  getDatasetById: state.getDatasetById,
  findDatasetByIdOrSourceFile: state.findDatasetByIdOrSourceFile,
  getAllDatasets: state.getAllDatasets,
  getCurrentTable: state.getCurrentTableName,
  setCurrentTable: state.setCurrentTableName,
  serializePersistedTableFilters,
  restorePersistedTableFilters,
  applyPersistedTableFilters,

  async dropTable(tableName: string): Promise<void> {
    if (!state.isInitialized()) return;
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());

    await datasetOps.dropTable(tableName, Duck);
    joinOps.invalidateSimilarityCache(tableName, Duck);
    state.clearFiltersForTable(tableName);
  },

  async clear(options?: {
    preserveTableNames?: readonly string[];
  }): Promise<void> {
    resetJoinRequestState();
    joinedArrowCache.clear();
    const preservedTableNames = new Set(options?.preserveTableNames ?? []);
    const datasets = state.getAllDatasets();
    for (const dataset of datasets) {
      if (preservedTableNames.has(dataset.tableName)) {
        continue;
      }
      await duckDBOrchestrator.dropTable(dataset.tableName);
    }

    state.clearState();
  },

  async convertToProcessedDataset(
    duckDataset: DuckDBDataset
  ): Promise<ProcessedDataset> {
    return conversionOps.convertToProcessedDataset(
      duckDataset,
      (tableName, options) =>
        duckDBOrchestrator.getTableData(tableName, options)
    );
  },

  async searchInTable(
    tableName: string,
    query: string,
    options: { threshold?: number; column?: string } = {}
  ): Promise<SearchStats> {
    await ensureInitialized();
    if (!Duck) throw new DuckDBError(m.error_duckdb_not_initialized());
    return Duck.searchInTable(tableName, query, options);
  }
};

persistenceRegistry.register({
  key: 'tableFilters',
  serialize: () => duckDBOrchestrator.serializePersistedTableFilters(),
  deserialize: (data: unknown) =>
    duckDBOrchestrator.restorePersistedTableFilters(data),
  reset: () => duckDBOrchestrator.restorePersistedTableFilters(undefined),
  priority: 'debounced'
});
