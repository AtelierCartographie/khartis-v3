import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createLongFormatEntityTable,
  dropLongFormatVariables,
  extractLongFormatVariables,
  listLongFormatModalities,
  previewLongFormatSlice,
  previewLongFormatVariables,
  profileLongTable,
  readLongFormatLabels,
  sampleLongFormatEntity,
  type LongFormatRoles
} from '$lib/features/duckdb/orchestrator/long-format-ops';
import {
  createTestInstance,
  destroyTestInstance,
  query,
  run,
  type TestDuckDB
} from '../pipeline/duckdb-node-helper';
import type { DuckClient } from '$lib/features/duckdb';

let db: TestDuckDB;

beforeAll(async () => {
  db = await createTestInstance();
});

afterAll(async () => {
  await destroyTestInstance(db);
});

function duckClient(): DuckClient {
  const client = {
    async query(sql: string): Promise<unknown> {
      const rows = await query(db, sql);
      return { toArray: () => rows, get: (i: number) => rows[i] };
    },
    async mutate(_tables: unknown, sql: string): Promise<unknown> {
      await run(db, sql);
      return undefined;
    }
  };
  return client as unknown as DuckClient;
}

const roles: LongFormatRoles = {
  entity: 'GEO',
  level: 'GEO_OBJECT',
  value: 'OBS_VALUE',
  dimensions: ['MEASURE', 'ACTIVITY']
};

// Shaped like an INSEE Melodi file: "11" is both a département and a region,
// ACTIVITY carries a total, and RANK only exists for hotels.
async function seedLongTable(name: string): Promise<void> {
  await run(db, `DROP TABLE IF EXISTS "${name}"`);
  await run(
    db,
    `CREATE TABLE "${name}" (
       __id INTEGER, GEO VARCHAR, GEO_OBJECT VARCHAR,
       MEASURE VARCHAR, ACTIVITY VARCHAR, OBS_VALUE DOUBLE)`
  );
  await run(
    db,
    `INSERT INTO "${name}" VALUES
      (1, '01001', 'COM', 'PLACE', 'HOTEL', 10),
      (2, '01001', 'COM', 'PLACE', 'CAMPING', 5),
      (3, '01001', 'COM', 'PLACE', '_T', 15),
      (4, '01002', 'COM', 'PLACE', 'HOTEL', 0),
      (5, '01002', 'COM', 'PLACE', 'CAMPING', 7),
      (6, '01002', 'COM', 'PLACE', '_T', 7),
      (7, '11', 'DEP', 'PLACE', '_T', 100),
      (8, '11', 'REG', 'PLACE', '_T', 900)`
  );
}

describe('profileLongTable', () => {
  it('should count entities per level and shared codes when a level column exists', async () => {
    await seedLongTable('lf_profile');
    const profile = await profileLongTable('lf_profile', roles, duckClient());

    expect(profile.rowCount).toBe(8);
    expect(profile.entityCount).toBe(4);
    expect(profile.sharedEntityCount).toBe(1);
    expect(profile.duplicateKeyRows).toBe(0);
    expect(profile.levels[0]).toEqual({ value: 'COM', entities: 2, rows: 6 });
  });

  it('should report duplicated keys when a dimension is missing from the roles', async () => {
    await seedLongTable('lf_profile_missing');
    const profile = await profileLongTable(
      'lf_profile_missing',
      { ...roles, dimensions: ['MEASURE'] },
      duckClient()
    );

    expect(profile.duplicateKeyRows).toBe(4);
  });
});

describe('slices of a long table', () => {
  it('should give one value per entity when every dimension is fixed', async () => {
    await seedLongTable('lf_slice');
    const preview = await previewLongFormatSlice(
      'lf_slice',
      roles,
      'COM',
      { MEASURE: 'PLACE', ACTIVITY: 'CAMPING' },
      duckClient()
    );

    expect(preview).toEqual({
      rows: 2,
      entities: 2,
      nonNullValues: 2,
      total: 12
    });
  });

  it('should leave more rows than entities when a dimension is left open', async () => {
    await seedLongTable('lf_slice_incomplete');
    const preview = await previewLongFormatSlice(
      'lf_slice_incomplete',
      roles,
      'COM',
      { MEASURE: 'PLACE' },
      duckClient()
    );

    expect(preview.rows).toBe(6);
    expect(preview.entities).toBe(2);
  });

  it('should offer only existing modalities when the level is fixed', async () => {
    await seedLongTable('lf_modalities');
    const modalities = await listLongFormatModalities(
      'lf_modalities',
      roles,
      'DEP',
      { MEASURE: 'PLACE' },
      'ACTIVITY',
      duckClient()
    );

    expect(modalities).toEqual([{ value: '_T', rows: 1 }]);
  });
});

describe('entity table and extraction', () => {
  it('should keep the level rows as source and add one column per slice when extracting', async () => {
    await seedLongTable('lf_entities');
    const Duck = duckClient();
    await createLongFormatEntityTable(
      'lf_entities',
      'lf_entities__long_source',
      roles,
      'COM',
      null,
      Duck
    );

    const source = await query(
      db,
      `SELECT COUNT(*) AS n FROM lf_entities__long_source`
    );
    expect(Number(source[0].n)).toBe(6);

    await extractLongFormatVariables(
      'lf_entities',
      'lf_entities__long_source',
      roles,
      [
        { name: 'hotels', selection: { MEASURE: 'PLACE', ACTIVITY: 'HOTEL' } },
        {
          name: 'campings',
          selection: { MEASURE: 'PLACE', ACTIVITY: 'CAMPING' }
        }
      ],
      Duck
    );

    const rows = await query(
      db,
      `SELECT __id, GEO, hotels, campings FROM lf_entities ORDER BY __id`
    );
    expect(rows).toEqual([
      { __id: 1, GEO: '01001', hotels: 10, campings: 5 },
      { __id: 2, GEO: '01002', hotels: 0, campings: 7 }
    ]);
  });
  it('should preview the added columns without changing the table when previewing', async () => {
    await seedLongTable('lf_preview');
    const Duck = duckClient();
    await createLongFormatEntityTable(
      'lf_preview',
      'lf_preview__long_source',
      roles,
      'COM',
      null,
      Duck
    );

    const rows = await previewLongFormatVariables(
      'lf_preview',
      'lf_preview__long_source',
      roles,
      [{ name: 'hotels', selection: { MEASURE: 'PLACE', ACTIVITY: 'HOTEL' } }],
      1,
      Duck
    );

    expect(rows).toEqual([{ __id: 1, GEO: '01001', hotels: 10 }]);
    const columns = await query(db, `SELECT * FROM lf_preview LIMIT 1`);
    expect(Object.keys(columns[0])).toEqual(['__id', 'GEO']);
  });

  it('should keep the other columns and the row order when removing added columns', async () => {
    await seedLongTable('lf_drop');
    const Duck = duckClient();
    await createLongFormatEntityTable(
      'lf_drop',
      'lf_drop__long_source',
      roles,
      'COM',
      null,
      Duck
    );
    await extractLongFormatVariables(
      'lf_drop',
      'lf_drop__long_source',
      roles,
      [
        { name: 'hotels', selection: { MEASURE: 'PLACE', ACTIVITY: 'HOTEL' } },
        { name: 'total', selection: { MEASURE: 'PLACE', ACTIVITY: '_T' } }
      ],
      Duck
    );

    await dropLongFormatVariables('lf_drop', ['hotels'], Duck);

    const rows = await query(db, `SELECT * FROM lf_drop`);
    expect(rows).toEqual([
      { __id: 1, GEO: '01001', total: 15 },
      { __id: 2, GEO: '01002', total: 7 }
    ]);
  });
});

describe('labels file', () => {
  async function seedMetadata(name: string): Promise<void> {
    await run(db, `DROP TABLE IF EXISTS "${name}"`);
    await run(
      db,
      `CREATE TABLE "${name}" (
         COD_VAR VARCHAR, LIB_VAR VARCHAR, COD_MOD VARCHAR,
         LIB_MOD VARCHAR, GEO_OBJECT VARCHAR)`
    );
    await run(
      db,
      `INSERT INTO "${name}" VALUES
        ('GEO', 'Territoire', '11', 'Aude', 'DEP'),
        ('GEO', 'Territoire', '11', 'Île-de-France', 'REG'),
        ('ACTIVITY', 'Activité', 'CAMPING', 'Terrains de camping', NULL),
        ('ACTIVITY', 'Activité', '_T', 'Total', NULL)`
    );
  }

  const metadata = {
    tableName: 'lf_meta',
    variable: 'COD_VAR',
    variableLabel: 'LIB_VAR',
    modality: 'COD_MOD',
    modalityLabel: 'LIB_MOD',
    level: 'GEO_OBJECT'
  };

  it('should name each entity after its own level when codes are shared', async () => {
    await seedLongTable('lf_named');
    await seedMetadata('lf_meta');
    await createLongFormatEntityTable(
      'lf_named',
      'lf_named__long_source',
      roles,
      'DEP',
      { kind: 'metadata', metadata, columnName: 'Nom' },
      duckClient()
    );

    const rows = await query(db, `SELECT GEO, Nom FROM lf_named`);
    expect(rows).toEqual([{ GEO: '11', Nom: 'Aude' }]);
  });

  it('should map variable and modality codes to labels when reading the file', async () => {
    await seedMetadata('lf_meta');
    const labels = await readLongFormatLabels(
      metadata,
      ['ACTIVITY'],
      duckClient()
    );

    expect(labels.variables).toEqual({ ACTIVITY: 'Activité' });
    expect(labels.modalities.ACTIVITY).toEqual({
      CAMPING: 'Terrains de camping',
      _T: 'Total'
    });
  });

  it('should sample the rows of a single entity when previewing a level', async () => {
    await seedLongTable('lf_sample');
    const rows = await sampleLongFormatEntity(
      'lf_sample',
      roles,
      'COM',
      2,
      duckClient()
    );

    expect(rows.map((row) => row.GEO)).toEqual(['01001', '01001']);
  });
});
