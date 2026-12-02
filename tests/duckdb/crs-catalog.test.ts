import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  lookupCoordinateSystem,
  type CrsLookupIo
} from '$lib/features/duckdb/orchestrator/crs-ops';
import { findEquivalentEpsgCode } from '$lib/features/duckdb/io/geofile-reader';
import {
  createTestInstance,
  destroyTestInstance,
  query,
  run,
  type TestDuckDB
} from '../pipeline/duckdb-node-helper';

describe('CRS lookup in the PROJ database', () => {
  let db: TestDuckDB;
  let io: CrsLookupIo;
  let scratch: string;

  beforeAll(async () => {
    db = await createTestInstance();
    await run(db, 'LOAD spatial');
    scratch = mkdtempSync(join(tmpdir(), 'khartis-crs-'));
    io = {
      run: (sql) => query(db, sql),
      exec: (sql) => run(db, sql),
      scratchFile: (code) => join(scratch, `${code.replace(':', '-')}.parquet`)
    };
  });

  afterAll(async () => {
    await destroyTestInstance(db);
    rmSync(scratch, { recursive: true, force: true });
  });

  it('should name and define a state plane CRS in US survey feet', async () => {
    const entry = await lookupCoordinateSystem(io, 'epsg: 2927');

    expect(entry).toMatchObject({
      code: 'EPSG:2927',
      name: 'NAD83(HARN) / Washington South (ftUS)',
      renderable: true
    });
    expect(JSON.parse(entry?.projjson ?? '{}').id).toEqual({
      authority: 'EPSG',
      code: 2927
    });
  });

  it('should flag the CRS proj4js computes unlike PROJ', async () => {
    // Swiss oblique Mercator: proj4js lands 9 km away; EASE-Grid 2.0: unsupported.
    expect(await lookupCoordinateSystem(io, 'EPSG:2056')).toMatchObject({
      renderable: false
    });
    expect(await lookupCoordinateSystem(io, 'EPSG:6933')).toMatchObject({
      renderable: false
    });
    expect(await lookupCoordinateSystem(io, 'EPSG:3413')).toMatchObject({
      renderable: true
    });
  });

  it('should return null for a code PROJ does not hold', async () => {
    expect(await lookupCoordinateSystem(io, 'EPSG:999999')).toBeNull();
    expect(await lookupCoordinateSystem(io, 'Lambert 93')).toBeNull();
  });

  // Esri WKT of the IGN / Insee CONTOURS-IRIS shapefiles: PROJ names it
  // IGNF:LAMB93, a code DuckDB WASM cannot read.
  const ESRI_LAMBERT_93 =
    'PROJCS["RGF93_Lambert_93",GEOGCS["GCS_RGF_1993",DATUM["D_RGF_1993",SPHEROID["GRS_1980",6378137.0,298.257222101]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]],PROJECTION["Lambert_Conformal_Conic"],PARAMETER["False_Easting",700000.0],PARAMETER["False_Northing",6600000.0],PARAMETER["Central_Meridian",3.0],PARAMETER["Standard_Parallel_1",44.0],PARAMETER["Standard_Parallel_2",49.0],PARAMETER["Latitude_Of_Origin",46.5],UNIT["Meter",1.0]]';

  it('should match the Esri WKT of Lambert-93 with EPSG:2154', async () => {
    const code = await findEquivalentEpsgCode(
      (sql) => query(db, sql),
      ESRI_LAMBERT_93,
      [
        [648000, 6860000],
        [652000, 6864000]
      ]
    );

    expect(code).toBe('EPSG:2154');
  });

  it('should match no EPSG code when the WKT differs from every candidate', async () => {
    const shifted = ESRI_LAMBERT_93.replace(
      'PARAMETER["Central_Meridian",3.0]',
      'PARAMETER["Central_Meridian",4.0]'
    );

    expect(
      await findEquivalentEpsgCode((sql) => query(db, sql), shifted, [
        [648000, 6860000]
      ])
    ).toBeNull();
  });
});
