/**
 * Regression test for exact_claimed_ids deduplication logic.
 *
 * Verifies that ambiguous exact matches (e.g. "Sainte-Colombe" mapping to
 * 12 different commune ids) do NOT claim those ids globally, leaving fuzzy
 * matches (e.g. "Saint-Colombe" → same ids at ~0.98) available as candidates.
 *
 * See: https://github.com/AtelierCartographie/khartis-v3/pull/101
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi
} from 'vitest';
import { join_macros } from '$lib/features/duckdb/macros/join';
import {
  applyJoinCorrections,
  computeJoinSynthesis,
  computeJoinStats,
  finalizeJoin,
  getJoinedBasemapValues,
  getJoinedEntitiesPage,
  getUnrecognizedValues,
  getBasemapAttributeAliasesByValue,
  getBasemapDisplayNames,
  getJoinTerritoryStatuses,
  invalidateSimilarityCache,
  type JoinTerritoryStatusRow
} from '$lib/features/duckdb/orchestrator/join-ops';
import {
  JOINED_BASEMAP_COLUMN,
  MAX_JOIN_BUCKET_LIST_VALUES
} from '$lib/features/commons/constants/data.constants';
import type { BasemapMetadata } from '$lib/features/map/types/basemap.types';
import type { DuckDBDataset } from '$lib/features/duckdb/types';
import {
  DuckDBSimplifiedType,
  FilterOperatorEnum
} from '$lib/features/duckdb/enums';
import {
  clearFiltersForTable,
  setFilters
} from '$lib/features/duckdb/orchestrator/state.svelte';
import {
  createTestInstance,
  destroyTestInstance,
  run,
  type TestDuckDB
} from '../pipeline/duckdb-node-helper';
import type { DuckClient } from '$lib/features/duckdb';

let db: TestDuckDB;

/**
 * Minimal DuckClient adapter wrapping @duckdb/node-api for tests.
 */
function makeDuckClient(testDb: TestDuckDB): DuckClient {
  return {
    mutate(
      this: { query: (sql: string, options?: never) => unknown },
      _tables: unknown,
      sql: string,
      options?: never
    ) {
      return this.query(sql, options);
    },
    async query(sql: string, options?: { format?: string }) {
      const reader = await testDb.connection.runAndReadAll(sql);
      if (options?.format === 'array') {
        return reader.getRowObjectsJson();
      }
      return reader.getRowObjectsJson();
    }
  } as unknown as DuckClient;
}

const TEST_BASEMAP = 'test-communes';

/**
 * Count statements that create a temp table with this prefix. Matching the bare
 * prefix anywhere in the SQL also catches queries that only read the table.
 */
function countTempTableBuilds(
  querySpy: { mock: { calls: unknown[][] } },
  tablePrefix: string
): number {
  const pattern = new RegExp(`CREATE OR REPLACE TEMP TABLE\\s+"${tablePrefix}`);
  return querySpy.mock.calls.filter(
    ([sql]) => typeof sql === 'string' && pattern.test(sql)
  ).length;
}

const FAKE_BASEMAP_METADATA: BasemapMetadata = {
  file: `${TEST_BASEMAP}.parquet`,
  title_fr: 'Test',
  title_en: 'Test',
  source: 'test',
  date: '2025',
  bbox: [0, 0, 1, 1],
  proj_source: 'EPSG:4326',
  proj_to: { type: 'identity' },
  layers: []
};

function makeDataset(
  tableName: string,
  columns: DuckDBDataset['columns'] = []
): DuckDBDataset {
  return {
    id: 'test-dataset',
    tableName,
    sourceFileId: 'test',
    name: 'test',
    columns,
    rowCount: 0,
    metadata: { processedAt: new Date(), fileType: 'csv' as never }
  };
}

beforeAll(async () => {
  db = await createTestInstance();
  // Install join macros (normalize_text_join is required by ensureSimilarityCached)
  await db.connection.run(join_macros);
});

afterAll(async () => {
  await destroyTestInstance(db);
});

describe('exact_claimed_ids deduplication', () => {
  beforeEach(async () => {
    invalidateSimilarityCache();

    // Basemap attributes: 3 communes named "Sainte-Colombe" with different ids,
    // plus 1 unique commune "Lyon" for a simple unambiguous exact match.
    await run(
      db,
      `CREATE OR REPLACE TABLE basemap_attributes (
        id VARCHAR, raw VARCHAR, variant VARCHAR,
        normalized VARCHAR, basemap VARCHAR, basemap_count INTEGER
      )`
    );

    // Build normalized values to match what normalize_text_join produces
    const entries = [
      // 3 distinct communes all named "Sainte-Colombe" (ambiguous exact)
      `('SC_01', 'Sainte-Colombe', 'nom', 'sainte colombe', '${TEST_BASEMAP}', 5)`,
      `('SC_02', 'Sainte-Colombe', 'nom', 'sainte colombe', '${TEST_BASEMAP}', 5)`,
      `('SC_03', 'Sainte-Colombe', 'nom', 'sainte colombe', '${TEST_BASEMAP}', 5)`,
      // Their code variants (unambiguous exact per code)
      `('SC_01', '01234', 'code', '01234', '${TEST_BASEMAP}', 5)`,
      `('SC_02', '56789', 'code', '56789', '${TEST_BASEMAP}', 5)`,
      `('SC_03', '11111', 'code', '11111', '${TEST_BASEMAP}', 5)`,
      // 1 unique commune "Lyon" (unambiguous exact)
      `('LY_01', 'Lyon', 'nom', 'lyon', '${TEST_BASEMAP}', 5)`,
      `('LY_01', '69123', 'code', '69123', '${TEST_BASEMAP}', 5)`,
      // 1 unique commune "Saint-Colombe-sur-Rhône"
      `('SCR_01', 'Saint-Colombe-sur-Rhône', 'nom', 'saint colombe sur rhone', '${TEST_BASEMAP}', 5)`,
      `('SCR_01', '22222', 'code', '22222', '${TEST_BASEMAP}', 5)`
    ];
    await run(
      db,
      `INSERT INTO basemap_attributes VALUES ${entries.join(',\n')}`
    );
  });

  it('does not over-claim ids from ambiguous exact matches (Sainte-Colombe / Saint-Colombe)', async () => {
    // User dataset: "Saint-Colombe" should fuzzy-match the 3 Sainte-Colombe ids
    // because "sainte colombe" ≈ "saint colombe" (JW ~0.98). Since the exact
    // match "Sainte-Colombe" is ambiguous (3 ids), none of those ids should be
    // claimed, and "Saint-Colombe" must still get candidates.
    await run(db, `CREATE OR REPLACE TABLE user_data (geo VARCHAR)`);
    await run(
      db,
      `INSERT INTO user_data VALUES ('Sainte-Colombe'), ('Saint-Colombe'), ('Lyon')`
    );

    const Duck = makeDuckClient(db);
    const dataset = makeDataset('user_data');
    const quality = await computeJoinStats(
      dataset,
      FAKE_BASEMAP_METADATA,
      'geo',
      Duck
    );

    // Lyon: unambiguous exact match → JOINED
    expect(quality.joinedCount).toBe(1);
    const joinedPage = await getJoinedEntitiesPage(
      dataset,
      FAKE_BASEMAP_METADATA,
      'geo',
      Duck,
      { offset: 0, limit: 10 }
    );
    expect(joinedPage.map((row) => row.dataValue)).toEqual(['Lyon']);

    // Sainte-Colombe: exact match but ambiguous (3 distinct ids) → TO_VERIFY
    const ste = quality.joinMappings.find(
      (e) => e.dataValue === 'Sainte-Colombe'
    );
    expect(ste).toBeDefined();

    // Saint-Colombe: must NOT be UNRECOGNIZED — it should still have fuzzy
    // candidates (the 3 Sainte-Colombe ids + potentially Saint-Colombe-sur-Rhône)
    expect(quality.unrecognizedEntities).not.toContain('Saint-Colombe');
    const st = quality.joinMappings.find(
      (e) => e.dataValue === 'Saint-Colombe'
    );
    expect(st).toBeDefined();
    // It should have match candidates
    expect(st!.basemapOptions.length).toBeGreaterThan(0);
  });

  it('still claims ids for unambiguous exact matches', async () => {
    // When an exact match is unambiguous (1 candidate → 1 id), that id should
    // still be excluded from partial candidates of other rows.
    await run(db, `CREATE OR REPLACE TABLE user_data2 (geo VARCHAR)`);
    await run(db, `INSERT INTO user_data2 VALUES ('Lyon'), ('69123')`);

    const Duck = makeDuckClient(db);
    const dataset = makeDataset('user_data2');
    const quality = await computeJoinStats(
      dataset,
      FAKE_BASEMAP_METADATA,
      'geo',
      Duck
    );

    // Both "Lyon" and "69123" map to LY_01 via exact match
    expect(quality.joinedCount).toBe(2);
    expect(quality.toVerifyCount).toBe(0);
    expect(quality.unrecognizedCount).toBe(0);
    const joinedPage = await getJoinedEntitiesPage(
      dataset,
      FAKE_BASEMAP_METADATA,
      'geo',
      Duck,
      { offset: 0, limit: 10 }
    );
    expect(joinedPage.map((row) => row.dataValue)).toEqual(['69123', 'Lyon']);
  });

  it('orders to-verify candidates by score and aligns the preselection with the finalized join', async () => {
    await run(db, `CREATE OR REPLACE TABLE user_data4 (geo VARCHAR)`);
    await run(db, `INSERT INTO user_data4 VALUES ('Saint-Colombe')`);

    const Duck = makeDuckClient(db);
    const dataset = makeDataset('user_data4', [
      { name: 'geo', type_simple: DuckDBSimplifiedType.STRING }
    ]);
    const quality = await computeJoinStats(
      dataset,
      FAKE_BASEMAP_METADATA,
      'geo',
      Duck
    );

    const st = quality.joinMappings.find(
      (e) => e.dataValue === 'Saint-Colombe'
    );
    expect(st).toBeDefined();
    expect(quality.toVerifyCount).toBe(1);

    // Candidates carry score/type/variant and come back best-first
    const candidates = st!.candidates!;
    expect(candidates.length).toBeGreaterThan(1);
    const scores = candidates.map((c) => c.score);
    expect([...scores].sort((a, b) => b - a)).toEqual(scores);
    expect(candidates[0]).toMatchObject({
      id: 'SC_01',
      name: 'Sainte-Colombe',
      type: 'partial',
      variant: 'nom'
    });
    expect(candidates[0].score).toBeGreaterThan(0.9);
    expect(candidates[0].score).toBeLessThan(1);
    expect(st!.basemapOptions[0]).toBe('Sainte-Colombe');
    expect(st!.selectedMapping).toBe('Sainte-Colombe');

    // The finalized join must apply exactly the candidate the UI preselects
    await finalizeJoin(dataset, FAKE_BASEMAP_METADATA, 'geo', Duck);
    const joined = (await Duck.query(
      `SELECT "${JOINED_BASEMAP_COLUMN.ID}" AS id, "${JOINED_BASEMAP_COLUMN.LABEL}" AS label FROM user_data4`,
      { format: 'array' }
    )) as Array<{ id: string; label: string }>;
    expect(joined).toHaveLength(1);
    expect(joined[0].id).toBe(candidates[0].id);
    expect(joined[0].label).toBe(candidates[0].name);
  });

  it('should name the joined entity after its display variant when matched by code', async () => {
    await run(db, `CREATE OR REPLACE TABLE user_by_code (geo VARCHAR)`);
    await run(db, `INSERT INTO user_by_code VALUES ('69123'), ('00000')`);

    const Duck = makeDuckClient(db);
    await finalizeJoin(
      makeDataset('user_by_code', [
        { name: 'geo', type_simple: DuckDBSimplifiedType.STRING }
      ] as DuckDBDataset['columns']),
      { ...FAKE_BASEMAP_METADATA, display_id_fr: 'nom', display_id_en: 'nom' },
      'geo',
      Duck
    );

    const joined = (await Duck.query(
      `SELECT geo, "${JOINED_BASEMAP_COLUMN.NAME}" AS name
       FROM user_by_code ORDER BY geo`,
      { format: 'array' }
    )) as Array<{ geo: string; name: string | null }>;
    expect(joined).toEqual([
      { geo: '00000', name: null },
      { geo: '69123', name: 'Lyon' }
    ]);
  });

  it('should name the joined entity in both languages whatever the interface locale', async () => {
    await run(
      db,
      `INSERT INTO basemap_attributes VALUES
        ('LY_01', 'Lyons', 'name_engl', 'lyons', '${TEST_BASEMAP}', 5)`
    );
    await run(db, `CREATE OR REPLACE TABLE user_bilingual (geo VARCHAR)`);
    await run(db, `INSERT INTO user_bilingual VALUES ('69123'), ('22222')`);

    const Duck = makeDuckClient(db);
    await finalizeJoin(
      makeDataset('user_bilingual', [
        { name: 'geo', type_simple: DuckDBSimplifiedType.STRING }
      ] as DuckDBDataset['columns']),
      {
        ...FAKE_BASEMAP_METADATA,
        display_id_fr: 'nom',
        display_id_en: 'name_engl'
      },
      'geo',
      Duck
    );

    const joined = (await Duck.query(
      `SELECT geo,
         "${JOINED_BASEMAP_COLUMN.NAME_FR}" AS fr,
         "${JOINED_BASEMAP_COLUMN.NAME_EN}" AS en
       FROM user_bilingual ORDER BY geo`,
      { format: 'array' }
    )) as Array<{ geo: string; fr: string | null; en: string | null }>;
    // Saint-Colombe-sur-Rhône has no English name: the French one stands in.
    expect(joined).toEqual([
      {
        geo: '22222',
        fr: 'Saint-Colombe-sur-Rhône',
        en: 'Saint-Colombe-sur-Rhône'
      },
      { geo: '69123', fr: 'Lyon', en: 'Lyons' }
    ]);
  });

  it('disables fuzzy suggestions when the source column holds numeric codes', async () => {
    await run(db, `CREATE OR REPLACE TABLE user_codes (geo VARCHAR)`);
    await run(
      db,
      `INSERT INTO user_codes VALUES ('01234'), ('56789'), ('99999')`
    );

    const Duck = makeDuckClient(db);
    const dataset = makeDataset('user_codes');
    const quality = await computeJoinStats(
      dataset,
      FAKE_BASEMAP_METADATA,
      'geo',
      Duck
    );

    const joinedPage = await getJoinedEntitiesPage(
      dataset,
      FAKE_BASEMAP_METADATA,
      'geo',
      Duck,
      { offset: 0, limit: 10 }
    );
    expect(joinedPage.map((row) => row.dataValue)).toContain('01234');

    // '99999' is close to '56789'/'11111' in Jaro-Winkler terms, but fuzzy
    // matching between codes is noise: it must stay unrecognized.
    expect(quality.unrecognizedEntities).toContain('99999');
    expect(quality.joinMappings.some((e) => e.dataValue === '99999')).toBe(
      false
    );
  });

  it('disables fuzzy suggestions for fixed-length alphanumeric codes (ISO3-like)', async () => {
    await run(
      db,
      `INSERT INTO basemap_attributes VALUES
        ('FR001', 'FRA', 'iso', 'fra', '${TEST_BASEMAP}', 5),
        ('DE001', 'DEU', 'iso', 'deu', '${TEST_BASEMAP}', 5)`
    );
    await run(db, `CREATE OR REPLACE TABLE user_iso (geo VARCHAR)`);
    await run(db, `INSERT INTO user_iso VALUES ('FRA'), ('DEU'), ('FRB')`);

    const Duck = makeDuckClient(db);
    const dataset = makeDataset('user_iso');
    const quality = await computeJoinStats(
      dataset,
      FAKE_BASEMAP_METADATA,
      'geo',
      Duck
    );

    const joinedPage = await getJoinedEntitiesPage(
      dataset,
      FAKE_BASEMAP_METADATA,
      'geo',
      Duck,
      { offset: 0, limit: 10 }
    );
    expect(joinedPage.map((row) => row.dataValue)).toContain('FRA');

    // 'FRB' ≈ 'FRA' scores ~0.93 in Jaro-Winkler but is a distinct code
    expect(quality.unrecognizedEntities).toContain('FRB');
    expect(quality.joinMappings.some((e) => e.dataValue === 'FRB')).toBe(false);
  });

  it('keeps fuzzy suggestions for distinct place names with the same length', async () => {
    await run(
      db,
      `INSERT INTO basemap_attributes VALUES
        ('PAR', 'Paris', 'nom', 'paris', '${TEST_BASEMAP}', 5),
        ('LIL', 'Lille', 'nom', 'lille', '${TEST_BASEMAP}', 5),
        ('DIJ', 'Dijon', 'nom', 'dijon', '${TEST_BASEMAP}', 5)`
    );
    await run(db, `CREATE OR REPLACE TABLE user_place_names (geo VARCHAR)`);
    await run(
      db,
      `INSERT INTO user_place_names VALUES ('Parsi'), ('Lille'), ('Dijon')`
    );

    const Duck = makeDuckClient(db);
    const quality = await computeJoinStats(
      makeDataset('user_place_names'),
      FAKE_BASEMAP_METADATA,
      'geo',
      Duck
    );

    const typo = quality.joinMappings.find((e) => e.dataValue === 'Parsi');
    expect(typo).toBeDefined();
    expect(typo!.candidates![0].name).toBe('Paris');
  });

  it('matches reordered names via word-sorted comparison (Korea, North → North Korea)', async () => {
    await run(
      db,
      `INSERT INTO basemap_attributes VALUES
        ('KP', 'Corée du Nord', 'name_fren', 'coree du nord', '${TEST_BASEMAP}', 5),
        ('KP', 'North Korea', 'name_engl', 'north korea', '${TEST_BASEMAP}', 5),
        ('KR', 'Corée du Sud', 'name_fren', 'coree du sud', '${TEST_BASEMAP}', 5),
        ('KR', 'Korea, Rep.', 'name_engl', 'korea rep', '${TEST_BASEMAP}', 5)`
    );
    await run(db, `CREATE OR REPLACE TABLE user_kp (geo VARCHAR)`);
    await run(db, `INSERT INTO user_kp VALUES ('Korea, North'), ('Lyon')`);

    const Duck = makeDuckClient(db);
    const quality = await computeJoinStats(
      makeDataset('user_kp'),
      FAKE_BASEMAP_METADATA,
      'geo',
      Duck
    );

    // Prefix-weighted Jaro-Winkler alone prefers 'Korea, Rep.' (South Korea);
    // the word-sorted comparison must rank 'North Korea' (KP) first instead.
    const north = quality.joinMappings.find(
      (e) => e.dataValue === 'Korea, North'
    );
    expect(north).toBeDefined();
    expect(north!.candidates![0]).toMatchObject({
      id: 'KP',
      name: 'North Korea'
    });
    expect(north!.candidates![0].score).toBeGreaterThan(0.95);
    expect(north!.candidates![0].score).toBeLessThan(1);
  });

  it('excludes ignored values from the finalized join', async () => {
    await run(db, `CREATE OR REPLACE TABLE user_ignore (geo VARCHAR)`);
    await run(db, `INSERT INTO user_ignore VALUES ('Lyon'), ('69123')`);

    const Duck = makeDuckClient(db);
    const dataset = makeDataset('user_ignore', [
      { name: 'geo', type_simple: DuckDBSimplifiedType.STRING }
    ]);
    await finalizeJoin(dataset, FAKE_BASEMAP_METADATA, 'geo', Duck, {
      excludedValues: ['Lyon']
    });

    const rows = (await Duck.query(
      `SELECT geo, "${JOINED_BASEMAP_COLUMN.ID}" AS id FROM user_ignore ORDER BY geo`,
      { format: 'array' }
    )) as Array<{ geo: string; id: string | null }>;

    expect(rows.find((r) => r.geo === 'Lyon')!.id).toBeNull();
    expect(rows.find((r) => r.geo === '69123')!.id).toBe('LY_01');
  });

  it('should grade the filtered rows and finalize the full table when a table filter is active', async () => {
    await run(
      db,
      `CREATE OR REPLACE TABLE user_filtered (geo VARCHAR, dep VARCHAR)`
    );
    await run(
      db,
      `INSERT INTO user_filtered VALUES ('Lyon', '69'), ('69123', '01')`
    );

    const Duck = makeDuckClient(db);
    const dataset = makeDataset('user_filtered', [
      { name: 'geo', type_simple: DuckDBSimplifiedType.STRING },
      { name: 'dep', type_simple: DuckDBSimplifiedType.STRING }
    ]);
    setFilters('user_filtered', [
      {
        id: 'dep-69',
        label: 'dep = 69',
        column: 'dep',
        operator: FilterOperatorEnum.EQUALS,
        value: '69',
        sql: `"dep" = '69'`
      }
    ]);

    try {
      const quality = await computeJoinStats(
        dataset,
        FAKE_BASEMAP_METADATA,
        'geo',
        Duck
      );
      expect(quality.joinedCount).toBe(1);

      await finalizeJoin(dataset, FAKE_BASEMAP_METADATA, 'geo', Duck);
      const rows = (await Duck.query(
        `SELECT geo, "${JOINED_BASEMAP_COLUMN.ID}" AS id FROM user_filtered ORDER BY geo`,
        { format: 'array' }
      )) as Array<{ geo: string; id: string | null }>;
      expect(rows.map((r) => r.id)).toEqual(['LY_01', 'LY_01']);
    } finally {
      clearFiltersForTable('user_filtered');
    }
  });

  it('keeps realistic typos as suggestions but drops distinct-place noise (cutoff 0.9)', async () => {
    await run(
      db,
      `INSERT INTO basemap_attributes VALUES
        ('TLS', 'Toulouse', 'nom', 'toulouse', '${TEST_BASEMAP}', 5),
        ('IRN', 'Iran', 'nom', 'iran', '${TEST_BASEMAP}', 5),
        ('FRA', 'France', 'nom', 'france', '${TEST_BASEMAP}', 5)`
    );
    await run(db, `CREATE OR REPLACE TABLE user_noise (geo VARCHAR)`);
    await run(
      db,
      `INSERT INTO user_noise VALUES ('Frnace'), ('Toulon'), ('Irak')`
    );

    const Duck = makeDuckClient(db);
    const quality = await computeJoinStats(
      makeDataset('user_noise'),
      FAKE_BASEMAP_METADATA,
      'geo',
      Duck
    );

    // Realistic typo (JW ~0.96): must keep its suggestion
    const typo = quality.joinMappings.find((e) => e.dataValue === 'Frnace');
    expect(typo).toBeDefined();
    expect(typo!.candidates![0].name).toBe('France');

    // Distinct real places (toulon/toulouse 0.89, irak/iran 0.88): noise,
    // must stay unrecognized instead of carrying a misleading suggestion
    for (const noise of ['Toulon', 'Irak']) {
      expect(quality.unrecognizedEntities).toContain(noise);
      expect(quality.joinMappings.some((e) => e.dataValue === noise)).toBe(
        false
      );
    }
  });

  it('builds the similarity cache once across computeJoinStats then finalizeJoin', async () => {
    await run(db, `CREATE OR REPLACE TABLE user_data5 (geo VARCHAR)`);
    await run(db, `INSERT INTO user_data5 VALUES ('Lyon'), ('69123')`);

    const baseDuck = makeDuckClient(db);
    const querySpy = vi.fn(baseDuck.query);
    const Duck = { ...baseDuck, query: querySpy } as unknown as DuckClient;
    const dataset = makeDataset('user_data5', [
      { name: 'geo', type_simple: DuckDBSimplifiedType.STRING }
    ]);

    const quality = await computeJoinStats(
      dataset,
      FAKE_BASEMAP_METADATA,
      'geo',
      Duck
    );
    await finalizeJoin(dataset, FAKE_BASEMAP_METADATA, 'geo', Duck);

    const cacheBuildCount = countTempTableBuilds(
      querySpy,
      '__similarity_cache__'
    );
    expect(cacheBuildCount).toBe(1);

    const joined = (await Duck.query(
      `SELECT geo, "${JOINED_BASEMAP_COLUMN.ID}" AS id FROM user_data5 ORDER BY geo`,
      { format: 'array' }
    )) as Array<{ geo: string; id: string | null }>;
    expect(joined.every((row) => row.id === 'LY_01')).toBe(true);
    expect(quality.joinedCount).toBe(2);
  });

  it('grades once and reuses it across stats, page and joined values', async () => {
    await run(db, `CREATE OR REPLACE TABLE user_graded (geo VARCHAR)`);
    await run(db, `INSERT INTO user_graded VALUES ('Lyon'), ('Saint-Colombe')`);

    const baseDuck = makeDuckClient(db);
    const querySpy = vi.fn(baseDuck.query);
    const Duck = { ...baseDuck, query: querySpy } as unknown as DuckClient;
    const dataset = makeDataset('user_graded');

    await computeJoinStats(dataset, FAKE_BASEMAP_METADATA, 'geo', Duck);
    await getJoinedEntitiesPage(dataset, FAKE_BASEMAP_METADATA, 'geo', Duck, {
      offset: 0,
      limit: 10
    });
    await getJoinedBasemapValues(dataset, FAKE_BASEMAP_METADATA, 'geo', Duck);

    expect(countTempTableBuilds(querySpy, '__join_graded__')).toBe(1);
  });

  it('grades once for a concurrent page and joined-values pair', async () => {
    await run(db, `CREATE OR REPLACE TABLE user_graded2 (geo VARCHAR)`);
    await run(db, `INSERT INTO user_graded2 VALUES ('Lyon')`);

    const baseDuck = makeDuckClient(db);
    const querySpy = vi.fn(baseDuck.query);
    const Duck = { ...baseDuck, query: querySpy } as unknown as DuckClient;
    const dataset = makeDataset('user_graded2');

    const [page, values] = await Promise.all([
      getJoinedEntitiesPage(dataset, FAKE_BASEMAP_METADATA, 'geo', Duck, {
        offset: 0,
        limit: 10
      }),
      getJoinedBasemapValues(dataset, FAKE_BASEMAP_METADATA, 'geo', Duck)
    ]);

    expect(page.map((row) => row.dataValue)).toEqual(['Lyon']);
    expect(values).toEqual(['Lyon']);
    expect(countTempTableBuilds(querySpy, '__join_graded__')).toBe(1);
  });

  it('should rebuild the joined view when a mutation drops its cache mid-read', async () => {
    await run(db, `CREATE OR REPLACE TABLE user_graded_race (geo VARCHAR)`);
    await run(db, `INSERT INTO user_graded_race VALUES ('Lyon')`);

    const baseDuck = makeDuckClient(db);
    const dataset = makeDataset('user_graded_race');
    let pageReads = 0;
    const Duck = {
      ...baseDuck,
      async query(sql: string, options?: { format?: string }) {
        const isPageRead =
          sql.includes("WHERE status = 'matched'") && sql.includes('LIMIT');
        if (isPageRead && ++pageReads === 1) {
          // The source table is mutated between the cache lookup and the read.
          invalidateSimilarityCache(dataset.tableName, Duck);
          await baseDuck.query('SELECT 1');
        }
        return baseDuck.query(sql, options as never);
      }
    } as unknown as DuckClient;

    await computeJoinStats(dataset, FAKE_BASEMAP_METADATA, 'geo', Duck);
    const page = await getJoinedEntitiesPage(
      dataset,
      FAKE_BASEMAP_METADATA,
      'geo',
      Duck,
      { offset: 0, limit: 10 }
    );

    expect(pageReads).toBe(2);
    expect(page.map((row) => row.dataValue)).toEqual(['Lyon']);
  });

  it('regrades a different exclusion set instead of reusing the cached one', async () => {
    await run(db, `CREATE OR REPLACE TABLE user_graded3 (geo VARCHAR)`);
    await run(db, `INSERT INTO user_graded3 VALUES ('Lyon'), ('69123')`);

    const baseDuck = makeDuckClient(db);
    const querySpy = vi.fn(baseDuck.query);
    const Duck = { ...baseDuck, query: querySpy } as unknown as DuckClient;
    const dataset = makeDataset('user_graded3');

    const all = await computeJoinStats(
      dataset,
      FAKE_BASEMAP_METADATA,
      'geo',
      Duck
    );
    const withExclusion = await computeJoinStats(
      dataset,
      FAKE_BASEMAP_METADATA,
      'geo',
      Duck,
      { excludedValues: ['Lyon'] }
    );

    expect(all.joinedCount).toBe(2);
    expect(withExclusion.joinedCount).toBe(1);
    expect(countTempTableBuilds(querySpy, '__join_graded__')).toBe(2);
  });

  it('regrades after the similarity cache is invalidated', async () => {
    await run(db, `CREATE OR REPLACE TABLE user_graded4 (geo VARCHAR)`);
    await run(db, `INSERT INTO user_graded4 VALUES ('Lyon')`);

    const baseDuck = makeDuckClient(db);
    const querySpy = vi.fn(baseDuck.query);
    const Duck = { ...baseDuck, query: querySpy } as unknown as DuckClient;
    const dataset = makeDataset('user_graded4');

    const before = await computeJoinStats(
      dataset,
      FAKE_BASEMAP_METADATA,
      'geo',
      Duck
    );
    expect(before.joinedCount).toBe(1);

    // A corrected source value must not be graded from stale rows.
    await run(db, `UPDATE user_graded4 SET geo = 'Sainte-Colombe'`);
    invalidateSimilarityCache('user_graded4', Duck);

    const after = await computeJoinStats(
      dataset,
      FAKE_BASEMAP_METADATA,
      'geo',
      Duck
    );

    expect(after.joinedCount).toBe(0);
    expect(after.toVerifyCount).toBe(1);
    expect(countTempTableBuilds(querySpy, '__join_graded__')).toBe(2);
  });

  it('builds the similarity cache only once for concurrent synthesis requests', async () => {
    await run(db, `CREATE OR REPLACE TABLE user_data3 (geo VARCHAR)`);
    await run(
      db,
      `INSERT INTO user_data3 VALUES ('Sainte-Colombe'), ('Saint-Colombe'), ('Lyon')`
    );

    const baseDuck = makeDuckClient(db);
    const querySpy = vi.fn(baseDuck.query);
    const Duck = {
      ...baseDuck,
      query: querySpy
    };
    const dataset = makeDataset('user_data3');

    const [first, second, third] = await Promise.all([
      computeJoinSynthesis(dataset, 'geo', Duck as unknown as DuckClient),
      computeJoinSynthesis(dataset, 'geo', Duck as unknown as DuckClient),
      computeJoinSynthesis(dataset, 'geo', Duck as unknown as DuckClient)
    ]);

    expect(second).toEqual(first);
    expect(third).toEqual(first);

    const cacheBuildCount = countTempTableBuilds(
      querySpy,
      '__similarity_cache__'
    );

    expect(cacheBuildCount).toBe(1);
  });

  it('keeps exact SQL totals when the returned bucket lists are capped', async () => {
    await run(db, `CREATE OR REPLACE TABLE user_caps (geo VARCHAR)`);
    await run(
      db,
      `INSERT INTO user_caps
       SELECT 'zz_' || lpad(i::VARCHAR, 4, '0') FROM generate_series(1, 510) t(i)`
    );
    await run(db, `INSERT INTO user_caps VALUES ('Lyon')`);

    const Duck = makeDuckClient(db);
    const quality = await computeJoinStats(
      makeDataset('user_caps'),
      FAKE_BASEMAP_METADATA,
      'geo',
      Duck
    );

    expect(quality.joinedCount).toBe(1);
    expect(quality.unrecognizedCount).toBe(510);
    expect(quality.unrecognizedEntities).toHaveLength(
      MAX_JOIN_BUCKET_LIST_VALUES
    );
    expect(quality.totalEntities).toBe(511);
  });

  it('should list every unrecognized value past the bucket cap, minus the excluded ones', async () => {
    await run(db, `CREATE OR REPLACE TABLE user_caps_all (geo VARCHAR)`);
    await run(
      db,
      `INSERT INTO user_caps_all
       SELECT 'zz_' || lpad(i::VARCHAR, 4, '0') FROM generate_series(1, 510) t(i)`
    );
    await run(db, `INSERT INTO user_caps_all VALUES ('Lyon')`);

    const values = await getUnrecognizedValues(
      makeDataset('user_caps_all'),
      FAKE_BASEMAP_METADATA,
      'geo',
      makeDuckClient(db),
      { excludedValues: ['zz_0001'] }
    );

    expect(values).toHaveLength(509);
    expect(values).not.toContain('Lyon');
    expect(values).not.toContain('zz_0001');
    expect(values.at(-1)).toBe('zz_0510');
  });

  it('paginates the joined bucket in stable order and honors exclusions', async () => {
    await run(db, `CREATE OR REPLACE TABLE user_page (geo VARCHAR)`);
    await run(
      db,
      `INSERT INTO user_page VALUES ('Lyon'), ('69123'), ('01234'), ('56789'), ('11111')`
    );

    const Duck = makeDuckClient(db);
    const dataset = makeDataset('user_page');
    const quality = await computeJoinStats(
      dataset,
      FAKE_BASEMAP_METADATA,
      'geo',
      Duck
    );
    expect(quality.joinedCount).toBe(5);

    const firstPage = await getJoinedEntitiesPage(
      dataset,
      FAKE_BASEMAP_METADATA,
      'geo',
      Duck,
      { offset: 0, limit: 2 }
    );
    const secondPage = await getJoinedEntitiesPage(
      dataset,
      FAKE_BASEMAP_METADATA,
      'geo',
      Duck,
      { offset: 2, limit: 2 }
    );
    expect(firstPage.map((row) => row.dataValue)).toEqual(['01234', '11111']);
    expect(secondPage.map((row) => row.dataValue)).toEqual(['56789', '69123']);

    const excluded = await computeJoinStats(
      dataset,
      FAKE_BASEMAP_METADATA,
      'geo',
      Duck,
      { excludedValues: ['Lyon'] }
    );
    expect(excluded.joinedCount).toBe(4);
    expect(excluded.totalEntities).toBe(4);

    const excludedPage = await getJoinedEntitiesPage(
      dataset,
      FAKE_BASEMAP_METADATA,
      'geo',
      Duck,
      { offset: 0, limit: 10, excludedValues: ['Lyon'] }
    );
    expect(excludedPage.map((row) => row.dataValue)).not.toContain('Lyon');

    const joinedValues = await getJoinedBasemapValues(
      dataset,
      FAKE_BASEMAP_METADATA,
      'geo',
      Duck
    );
    expect(joinedValues).toContain('Lyon');
    const joinedValuesExcluded = await getJoinedBasemapValues(
      dataset,
      FAKE_BASEMAP_METADATA,
      'geo',
      Duck,
      { excludedValues: ['Lyon', '69123'] }
    );
    expect(joinedValuesExcluded).not.toContain('Lyon');
  });
});

describe('join status per basemap entity', () => {
  const STRING_COLUMN = DuckDBSimplifiedType.STRING;
  const basemap: BasemapMetadata = {
    ...FAKE_BASEMAP_METADATA,
    display_id_fr: 'nom',
    display_id_en: 'nom'
  };

  function byTerritory(
    rows: JoinTerritoryStatusRow[]
  ): Record<string, JoinTerritoryStatusRow> {
    return Object.fromEntries(rows.map((row) => [row.territoryId, row]));
  }

  beforeEach(async () => {
    invalidateSimilarityCache();
    await run(
      db,
      `CREATE OR REPLACE TABLE basemap_attributes (
        id VARCHAR, raw VARCHAR, variant VARCHAR,
        normalized VARCHAR, basemap VARCHAR, basemap_count INTEGER
      )`
    );
    await run(
      db,
      `INSERT INTO basemap_attributes
      SELECT id, raw, variant, normalize_text_join(raw), '${TEST_BASEMAP}', 8
      FROM (VALUES
        ('LY', 'Lyon', 'nom'), ('LY', '69123', 'code'),
        ('PA', 'Paris', 'nom'), ('PA', '75056', 'code'),
        ('BO', 'Bordeaux', 'nom'), ('BO', '33063', 'code'),
        ('TO', 'Toulouse', 'nom'), ('TO', '31555', 'code'),
        ('MA', 'Marseille', 'nom'), ('MA', '13055', 'code'),
        ('NA', 'Nantes', 'nom'), ('NA', '44109', 'code'),
        ('SC1', 'Sainte-Colombe', 'nom'), ('SC1', '05144', 'code'),
        ('SC2', 'Sainte-Colombe', 'nom'), ('SC2', '33397', 'code')
      ) AS entities(id, raw, variant)`
    );
  });

  it('should grade every basemap entity when the join is finalized', async () => {
    await run(db, `CREATE OR REPLACE TABLE villes (geo VARCHAR)`);
    await run(
      db,
      `INSERT INTO villes VALUES
        ('Lyon'), ('Paris'), ('Paris'), ('Bordaux'), ('Toulouse'),
        ('31555'), ('Sainte-Colombe'), ('Marseille'), ('Atlantide')`
    );

    const Duck = makeDuckClient(db);
    const dataset = makeDataset('villes', [
      { name: 'geo', type_simple: STRING_COLUMN }
    ] as DuckDBDataset['columns']);
    const options = { excludedValues: ['Marseille'] };
    await finalizeJoin(dataset, basemap, 'geo', Duck, options);

    const statuses = byTerritory(
      await getJoinTerritoryStatuses(dataset, basemap, 'geo', Duck, options)
    );

    expect(Object.keys(statuses).sort()).toEqual([
      'BO',
      'LY',
      'MA',
      'NA',
      'PA',
      'SC1',
      'SC2',
      'TO'
    ]);
    expect(statuses.LY).toEqual({
      territoryId: 'LY',
      territoryName: 'Lyon',
      status: 'matched',
      rowCount: 1,
      dataValues: ['Lyon'],
      valueCount: 1
    });
    // A typo joined through a fuzzy match is to verify.
    expect(statuses.BO).toMatchObject({
      territoryName: 'Bordeaux',
      status: 'check',
      rowCount: 1,
      dataValues: ['Bordaux']
    });
    // An exact name shared by two entities joins one of them, still to verify.
    expect(
      [statuses.SC1.status, statuses.SC2.status].sort((a, b) =>
        a.localeCompare(b)
      )
    ).toEqual(['check', 'no_data']);
    // Several rows on one entity, from one repeated value or from two values.
    expect(statuses.PA).toMatchObject({
      status: 'duplicate',
      rowCount: 2,
      dataValues: ['Paris']
    });
    expect(statuses.TO).toMatchObject({
      status: 'duplicate',
      rowCount: 2,
      dataValues: ['31555', 'Toulouse'],
      valueCount: 2
    });
    // Ignored and absent entities carry no row, named by the display variant.
    expect(statuses.MA).toEqual({
      territoryId: 'MA',
      territoryName: 'Marseille',
      status: 'no_data',
      rowCount: 0,
      dataValues: [],
      valueCount: 0
    });
    expect(statuses.NA.status).toBe('no_data');
  });

  it('should name each entity by its display variant when it has aliases', async () => {
    await run(
      db,
      `INSERT INTO basemap_attributes
      VALUES ('XX', '99999', 'code', '99999', '${TEST_BASEMAP}', 8)`
    );

    const names = await getBasemapDisplayNames(basemap, makeDuckClient(db));

    expect(names.get('LY')).toBe('Lyon');
    expect(names.get('SC2')).toBe('Sainte-Colombe');
    expect(names.size).toBe(8);
    // Without a display variant, the caller falls back on the entity id.
    expect(names.has('XX')).toBe(false);
  });

  it('should load only the aliases of the requested values when scoped', async () => {
    const aliases = await getBasemapAttributeAliasesByValue(
      basemap,
      makeDuckClient(db),
      ['69123']
    );

    // A value joined by code finds the name the correction menu lists.
    expect(aliases['69123']).toEqual(
      expect.arrayContaining([expect.objectContaining({ value: 'Lyon' })])
    );
    expect(aliases.Lyon).toBeDefined();
    expect(aliases.Paris).toBeUndefined();
  });

  it('should join a corrected value to the picked entity without rewriting the source data', async () => {
    await run(db, `CREATE OR REPLACE TABLE villes_corrigees (geo VARCHAR)`);
    await run(
      db,
      `INSERT INTO villes_corrigees VALUES ('Lyon'), ('Atlantide'), ('Bordaux')`
    );

    const Duck = makeDuckClient(db);
    const dataset = makeDataset('villes_corrigees', [
      { name: 'geo', type_simple: STRING_COLUMN }
    ] as DuckDBDataset['columns']);
    // An unrecognized value picks an entity; a value to verify picks another
    // one than the suggestion.
    applyJoinCorrections(
      dataset,
      'geo',
      { Atlantide: 'Nantes', Bordaux: 'Toulouse' },
      Duck
    );
    await finalizeJoin(dataset, basemap, 'geo', Duck);

    const statuses = byTerritory(
      await getJoinTerritoryStatuses(dataset, basemap, 'geo', Duck)
    );
    expect(statuses.NA).toMatchObject({
      status: 'matched',
      dataValues: ['Atlantide']
    });
    expect(statuses.TO).toMatchObject({
      status: 'matched',
      dataValues: ['Bordaux']
    });
    expect(statuses.BO.status).toBe('no_data');

    const sourceValues = (
      await db.connection.runAndReadAll(
        `SELECT geo FROM villes_corrigees ORDER BY geo`
      )
    ).getRowObjects();
    expect(sourceValues.map((row) => row.geo)).toEqual([
      'Atlantide',
      'Bordaux',
      'Lyon'
    ]);

    // Correcting a value to itself hands it back to scoring.
    applyJoinCorrections(dataset, 'geo', { Bordaux: 'Bordaux' }, Duck);
    await finalizeJoin(dataset, basemap, 'geo', Duck);
    const rescored = byTerritory(
      await getJoinTerritoryStatuses(dataset, basemap, 'geo', Duck)
    );
    expect(rescored.BO.status).toBe('check');
    expect(rescored.NA.status).toBe('matched');

    // Picks not applied yet move a value, or leave it unjoined.
    const pending = byTerritory(
      await getJoinTerritoryStatuses(dataset, basemap, 'geo', Duck, {
        pendingMappings: { Bordaux: 'Marseille', Lyon: '' }
      })
    );
    expect(pending.MA).toMatchObject({
      status: 'check',
      dataValues: ['Bordaux']
    });
    expect(pending.BO.status).toBe('no_data');
    expect(pending.LY.status).toBe('no_data');
  });

  it('should grade only the filtered rows when a table filter is active', async () => {
    await run(
      db,
      `CREATE OR REPLACE TABLE villes_filtrees (geo VARCHAR, annee INTEGER)`
    );
    await run(
      db,
      `INSERT INTO villes_filtrees VALUES
        ('Lyon', 2023), ('Lyon', 2024), ('Nantes', 2023), ('Nantes', 2024),
        ('Bordaux', 2023)`
    );

    const Duck = makeDuckClient(db);
    const dataset = makeDataset('villes_filtrees', [
      { name: 'geo', type_simple: STRING_COLUMN },
      { name: 'annee', type_simple: DuckDBSimplifiedType.NUMERIC }
    ] as DuckDBDataset['columns']);
    await finalizeJoin(dataset, basemap, 'geo', Duck);

    const unfiltered = byTerritory(
      await getJoinTerritoryStatuses(dataset, basemap, 'geo', Duck)
    );
    expect(unfiltered.LY.status).toBe('duplicate');
    expect(unfiltered.BO.status).toBe('check');

    setFilters('villes_filtrees', [
      {
        id: 'annee',
        label: 'annee = 2024',
        column: 'annee',
        operator: FilterOperatorEnum.EQUALS,
        value: '2024',
        sql: `"annee" = 2024`
      }
    ]);

    try {
      const statuses = byTerritory(
        await getJoinTerritoryStatuses(dataset, basemap, 'geo', Duck)
      );

      expect(statuses.LY).toMatchObject({ status: 'matched', rowCount: 1 });
      expect(statuses.NA).toMatchObject({ status: 'matched', rowCount: 1 });
      expect(statuses.BO.status).toBe('no_data');
      expect(statuses.PA.status).toBe('no_data');
    } finally {
      clearFiltersForTable('villes_filtrees');
    }
  });
});
