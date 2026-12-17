import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DuckClient } from '$lib/features/duckdb';
import { getGPSPointShareInGeometry } from '$lib/features/duckdb/orchestrator/gps-ops';
import type { DuckDBDataset } from '$lib/features/duckdb/types';
import {
  createTestInstance,
  destroyTestInstance,
  query,
  type TestDuckDB
} from '../pipeline/duckdb-node-helper';

describe('getGPSPointShareInGeometry', () => {
  let db: TestDuckDB;
  let duck: DuckClient;

  const datasetOf = (tableName: string) =>
    ({
      tableName,
      columns: [],
      gpsColumns: { lat: 'lat', lon: 'lon' }
    }) as unknown as DuckDBDataset;

  beforeAll(async () => {
    db = await createTestInstance();
    await db.connection.run('LOAD spatial');
    duck = {
      query: (sql: string) => query(db, sql)
    } as unknown as DuckClient;
    await db.connection.run(`
      CREATE TABLE basemap_geom AS
      SELECT ST_GeomFromText('POLYGON((0 0, 2 0, 2 2, 0 2, 0 0))') AS geom
      UNION ALL
      SELECT ST_GeomFromText('POLYGON((10 10, 12 10, 12 12, 10 12, 10 10))')
    `);
    // Three points inside the squares, two outside, one unreadable and one
    // out of range, which count for nothing.
    await db.connection.run(`
      CREATE TABLE sites AS SELECT * FROM (VALUES
        ('a', '1', '1'), ('b', '1.5', '0.5'), ('c', '11', '11'),
        ('d', '5', '5'), ('e', '3', '1'),
        ('f', 'abc', '1'), ('g', '95', '1')
      ) AS t(nom, lat, lon)
    `);
    await db.connection.run(
      `CREATE TABLE no_sites AS SELECT 'x' AS nom, 'abc' AS lat, 'def' AS lon`
    );
  });

  afterAll(async () => {
    await destroyTestInstance(db);
  });

  it('should give the share of valid points inside the polygons', async () => {
    await expect(
      getGPSPointShareInGeometry(datasetOf('sites'), 'basemap_geom', duck)
    ).resolves.toBe(3 / 5);
  });

  it('should return null when the dataset has no valid point', async () => {
    await expect(
      getGPSPointShareInGeometry(datasetOf('no_sites'), 'basemap_geom', duck)
    ).resolves.toBeNull();
  });
});
