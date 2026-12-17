/**
 * Regression test for restoreNormalizedColumnNames.
 *
 * DuckDB's `read_csv(..., normalize_names=true)` prefixes an underscore to any
 * column whose name is a keyword (name, year, zone, level, type, group…) or
 * starts with a digit (year columns "2020" → "_2020"). These names are very
 * common in real data, so we strip the prefix back — but only when it is safe
 * (keyword/digit-led name, no collision) and never on internal columns.
 */
import { rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  createTestInstance,
  destroyTestInstance,
  type TestDuckDB
} from '../pipeline/duckdb-node-helper';

const hoisted = vi.hoisted(() => ({
  connection: null as {
    runAndReadAll: (sql: string) => Promise<unknown>;
  } | null
}));

vi.mock('$lib/features/duckdb/core/query', () => ({
  executeQuery: async (_connection: unknown, sql: string) => {
    const reader = (await hoisted.connection!.runAndReadAll(sql)) as {
      getRowObjectsJson: () => unknown[];
    };
    return reader.getRowObjectsJson();
  }
}));

import {
  CSV_STORE_REJECTS_OPTIONS,
  dropBlankRows,
  dropSyntheticFeatureIdColumn,
  restoreNormalizedColumnNames,
  takeCsvRejectedLines
} from '$lib/features/duckdb/io/reader-utils';

let db: TestDuckDB;

async function columnsOf(table: string): Promise<string[]> {
  const reader = await db.connection.runAndReadAll(
    `SELECT column_name FROM information_schema.columns WHERE table_name = '${table}'`
  );
  return (reader.getRowObjectsJson() as Array<{ column_name: string }>).map(
    (row) => row.column_name
  );
}

describe('restoreNormalizedColumnNames', () => {
  beforeAll(async () => {
    db = await createTestInstance();
    hoisted.connection = db.connection;
  });

  afterAll(async () => {
    await destroyTestInstance(db);
  });

  it('strips the leading underscore from keyword and digit-led column names', async () => {
    await db.connection.run(
      `CREATE OR REPLACE TABLE t1 AS
       SELECT 1 AS "_name", 2 AS "_year", 3 AS "_zone", 4 AS "_2020",
              5 AS population, 6 AS "__id"`
    );

    await restoreNormalizedColumnNames(db.connection as never, 't1');

    const cols = await columnsOf('t1');
    expect(cols).toContain('name');
    expect(cols).toContain('year');
    expect(cols).toContain('zone');
    expect(cols).toContain('2020');
    expect(cols).toContain('population');
    // internal column (double underscore) must be left untouched
    expect(cols).toContain('__id');
    expect(cols).not.toContain('_name');
    expect(cols).not.toContain('_2020');
  });

  it('leaves non-keyword underscore names and avoids collisions', async () => {
    await db.connection.run(
      `CREATE OR REPLACE TABLE t2 AS
       SELECT 1 AS "_custom", 2 AS "name", 3 AS "_name"`
    );

    await restoreNormalizedColumnNames(db.connection as never, 't2');

    const cols = await columnsOf('t2');
    // "_custom" is not a keyword/digit name → untouched
    expect(cols).toContain('_custom');
    // "name" already exists → "_name" must NOT be renamed (collision)
    expect(cols).toContain('name');
    expect(cols).toContain('_name');
  });
});

describe('dropSyntheticFeatureIdColumn', () => {
  beforeAll(async () => {
    db = await createTestInstance();
    hoisted.connection = db.connection;
    await db.connection.run('LOAD spatial');
  });

  afterAll(async () => {
    await destroyTestInstance(db);
  });

  it('should drop OGC_FID when GDAL numbered the features itself', async () => {
    await db.connection.run(
      `CREATE OR REPLACE TABLE geo AS
       FROM ST_Read('tests-datasets/geojson/tiny-geo-3features.geojson')`
    );
    expect(await columnsOf('geo')).toContain('OGC_FID');

    await dropSyntheticFeatureIdColumn(db.connection as never, 'geo');

    expect(await columnsOf('geo')).toEqual(['id', 'name', 'value', 'geom']);
  });

  it('should keep OGC_FID when it holds the feature ids of the file', async () => {
    await db.connection.run(
      `CREATE OR REPLACE TABLE ids AS
       SELECT * FROM (VALUES (75056, 'Paris'), (69123, 'Lyon')) t("OGC_FID", name)`
    );

    await dropSyntheticFeatureIdColumn(db.connection as never, 'ids');

    expect(await columnsOf('ids')).toContain('OGC_FID');
  });
});

describe('takeCsvRejectedLines', () => {
  beforeAll(async () => {
    db = await createTestInstance();
    hoisted.connection = db.connection;
  });

  afterAll(async () => {
    await destroyTestInstance(db);
  });

  it('should report each skipped CSV line once and forget it after the next scan', async () => {
    const csv = join(tmpdir(), `kh-rejects-${process.pid}.csv`);
    writeFileSync(
      csv,
      ['pays;score', 'FIN;86', 'EST;88;extra', 'NLD', 'SWE;87'].join('\n')
    );
    const readCsv = `CREATE OR REPLACE TABLE rsf AS FROM read_csv('${csv}',
      header=true, delim=';', ignore_errors=true, all_varchar=true,
      ${CSV_STORE_REJECTS_OPTIONS.join(', ')})`;

    try {
      await db.connection.run(readCsv);
      const rejected = await takeCsvRejectedLines(db.connection as never);
      const kept = await db.connection.runAndReadAll('SELECT pays FROM rsf');

      expect(kept.getRows().flat()).toEqual(['FIN', 'SWE']);
      expect(rejected).toEqual({ count: 2, sample: [3, 4] });

      await db.connection.run(readCsv);
      expect(await takeCsvRejectedLines(db.connection as never)).toEqual({
        count: 2,
        sample: [3, 4]
      });
    } finally {
      rmSync(csv, { force: true });
    }
  });
});

describe('dropBlankRows', () => {
  beforeAll(async () => {
    db = await createTestInstance();
    hoisted.connection = db.connection;
  });

  afterAll(async () => {
    await destroyTestInstance(db);
  });

  it('should drop only the rows that are blank in every column when a CSV has empty lines', async () => {
    const csv = join(tmpdir(), `kh-blank-rows-${process.pid}.csv`);
    writeFileSync(
      csv,
      [
        'pays;score;note',
        'FIN;86;',
        ';;',
        ' ; ;  ',
        ';87;',
        'NA;NA;NA',
        'SWE;;ok',
        ';;'
      ].join('\n')
    );

    try {
      await db.connection.run(
        `CREATE OR REPLACE TABLE blank_rows AS FROM read_csv('${csv}', header=true, delim=';', nullstr=['', 'NA'])`
      );
      await dropBlankRows(db.connection as never, 'blank_rows');
      const kept = await db.connection.runAndReadAll(
        'SELECT pays, score, note FROM blank_rows'
      );

      expect(kept.getRowObjectsJson()).toEqual([
        { pays: 'FIN', score: '86', note: null },
        { pays: null, score: '87', note: null },
        { pays: 'SWE', score: null, note: 'ok' }
      ]);
    } finally {
      rmSync(csv, { force: true });
    }
  });
});
