import { LogCategory, logger } from '$lib/features/commons/utils/logger';
import { showWarning } from '$lib/features/commons/utils/notification.utils.svelte';
import {
  escapeIdentifier,
  escapeSqlString
} from '$lib/features/commons/utils/sanitize.utils';
import { INTERNAL_COLUMN } from '$lib/features/commons/constants/data.constants';
import * as m from '$lib/paraglide/messages';
import type { Table as ArrowTable } from 'apache-arrow';
import { rankGeoLayers } from '$lib/features/commons/utils/geo-layer-ranking.utils';
import {
  EPSG_DEFINITIONS,
  EPSG_NAMES,
  normalizeProj4CrsCode,
  WGS84_CRS
} from '$lib/features/commons/utils/proj4-crs.utils';
import { markTableMutated } from '../cache/cache-manager';
import { DUCK_CONST, EXTENSIONS, SQL_FUNCTIONS } from '../constants';
import { executeQuery } from '../core/query';
import { isProjectionSupported } from './reprojection';
import type {
  DuckDBContext,
  DuckDBMetadata,
  FileWithId,
  ReadGeofileOptions
} from '../types';
import {
  dropRegisteredFile,
  generateUniqueTableName,
  registerFiles
} from './file-registry';
import { readGeoPackageLayer } from './geopackage-reader';
import { addRowId, dropSyntheticFeatureIdColumn } from './reader-utils';
import { promoteImportedTextDates } from './text-dates';

interface GeofileMetadata {
  crs: string | null;
  geometryColumn: string;
  layerCount: number;
  selectedLayer: string | null;
  autoSelectedLayer: boolean;
}

function isGeoPackageFile(filename: string): boolean {
  return filename.toLowerCase().endsWith('.gpkg');
}

/**
 * DuckDB WASM spatial reads the CRS authority code as an integer. A `.prj` that
 * PROJ identifies under a non-numeric code, such as the Esri WKT of Lambert-93
 * shipped with IGN and Insee shapefiles (IGNF:LAMB93), then fails both
 * `ST_Read_Meta` and `ST_Read` with « stoi: no conversion ».
 */
function isNonNumericCrsCodeError(error: unknown): boolean {
  return error instanceof Error && /\bstoi\b/i.test(error.message);
}

const CRS_MATCH_TOLERANCE_DEGREES = 1e-7;

type RunQuery = (sql: string) => Promise<Array<Record<string, unknown>>>;

/**
 * EPSG code of the known CRS that places the sample points where `wkt` does,
 * or null. Comparing transformed points rather than definitions keeps a match
 * independent of how the WKT names its datum or projection.
 */
export async function findEquivalentEpsgCode(
  runQuery: RunQuery,
  wkt: string,
  samplePoints: ReadonlyArray<readonly [number, number]>
): Promise<string | null> {
  const points = samplePoints.filter(
    ([x, y]) => Number.isFinite(x) && Number.isFinite(y)
  );
  if (points.length === 0) return null;

  const candidates = [
    ...new Set([...Object.keys(EPSG_DEFINITIONS), ...Object.keys(EPSG_NAMES)])
  ];
  const escapedWkt = escapeSqlString(wkt);
  const rows = await runQuery(
    `WITH candidates AS (
       SELECT * FROM (VALUES ${candidates
         .map((code, index) => `('${escapeSqlString(code)}', ${index})`)
         .join(', ')}) AS c(code, position)
     ),
     samples AS (
       SELECT * FROM (VALUES ${points
         .map(([x, y]) => `(${x}, ${y})`)
         .join(', ')}) AS s(x, y)
     )
     SELECT code
     FROM candidates, samples
     GROUP BY code, position
     HAVING max(ST_Distance(
       ST_Transform(ST_Point(x, y), '${escapedWkt}', '${WGS84_CRS}', always_xy := true),
       ST_Transform(ST_Point(x, y), code, '${WGS84_CRS}', always_xy := true)
     )) < ${CRS_MATCH_TOLERANCE_DEGREES}
     ORDER BY position
     LIMIT 1`
  );
  const code = rows[0]?.code;
  return typeof code === 'string' ? code : null;
}

function isCrsNotFoundError(error: unknown): boolean {
  return (
    error instanceof Error && /crs not found/i.test(error.message.toLowerCase())
  );
}

/**
 * `ST_Read` can still fail with "crs not found" while materialising the GEOMETRY
 * type for some source CRS, even though PROJ is bundled and `ST_Transform`
 * resolves most EPSG codes. `keep_wkb` skips that resolution (raw WKB); we then
 * re-tag the geometry with the detected source CRS via a plain type cast
 * (metadata only), so a later `ST_Transform` (or proj4 fallback) can reproject
 * it to WGS84 when the render path actually needs it.
 */
function buildCrsTaggedReadQuery(
  escapedFinalTable: string,
  escapedGeoFileId: string,
  selectedLayerClause: string,
  sourceCrs: string
): string {
  return `CREATE OR REPLACE TABLE "${escapedFinalTable}" AS
    SELECT * EXCLUDE ("${INTERNAL_COLUMN.WKB_GEOMETRY}"),
      ST_GeomFromWKB("${INTERNAL_COLUMN.WKB_GEOMETRY}")::GEOMETRY('${escapeSqlString(
        sourceCrs
      )}') AS "${INTERNAL_COLUMN.GEOM}"
    FROM ST_Read('${escapedGeoFileId}', keep_wkb := true${selectedLayerClause});`;
}

async function runGeofileRead(
  ctx: DuckDBContext,
  readQuery: string
): Promise<void> {
  await executeQuery(ctx.connection, readQuery, {
    format: DUCK_CONST.QUERY_FORMAT.ARROW_IPC
  });
}

interface GeofileLayerMetadata {
  layerIndex: number;
  layerName: string | null;
  featureCount: number;
  geometryType: string | null;
  geometryColumn: string | null;
  crs: string | null;
}

/** Spatial layers, the one a single-layer read would pick first. */
function rankSpatialLayers(
  layers: GeofileLayerMetadata[]
): GeofileLayerMetadata[] {
  return rankGeoLayers(
    layers.filter(
      (layer) => layer.layerName && layer.geometryColumn && layer.geometryType
    )
  );
}

function parseCrsCode(crsCode: unknown): string | null {
  if (!crsCode) return null;
  if (typeof crsCode === 'number' || typeof crsCode === 'bigint') {
    return `EPSG:${crsCode}`;
  }
  if (typeof crsCode === 'string') {
    return crsCode.includes('EPSG') ? crsCode : `EPSG:${crsCode}`;
  }
  return null;
}

async function queryGeofileLayers(
  ctx: DuckDBContext,
  fileId: string
): Promise<GeofileLayerMetadata[]> {
  const layers = (await executeQuery(
    ctx.connection,
    `SELECT
       row_number() OVER () AS layer_index,
       layer.name AS layer_name,
       layer.feature_count AS feature_count,
       layer.geometry_fields[1].crs.auth_code AS crs_code,
       layer.geometry_fields[1].name AS geom_name,
       layer.geometry_fields[1].type AS geom_type
     FROM (
       SELECT unnest(layers) AS layer
       FROM ST_Read_Meta('${escapeSqlString(fileId)}')
     )`,
    { format: DUCK_CONST.QUERY_FORMAT.ARRAY }
  )) as Array<{
    layer_index?: number | bigint;
    layer_name?: string | null;
    feature_count?: number | bigint | null;
    crs_code?: number | bigint | string | null;
    geom_name?: string | null;
    geom_type?: string | null;
  }>;

  return layers.map((layer) => ({
    layerIndex: Number(layer.layer_index ?? 0),
    layerName: layer.layer_name ?? null,
    featureCount: Number(layer.feature_count ?? 0),
    geometryType: layer.geom_type ?? null,
    geometryColumn: layer.geom_name ?? null,
    crs: parseCrsCode(layer.crs_code)
  }));
}

/**
 * Names of the spatial layers of a multi-layer source (GeoPackage), in the
 * order a single-layer read would prefer them. Empty when the layers cannot be
 * listed, so the caller falls back to that single-layer read.
 */
export async function listGeofileSpatialLayers(
  ctx: DuckDBContext,
  geofile: File
): Promise<string[]> {
  await registerFiles(ctx.db, ctx.registered_files, [geofile]);
  const fileId = (geofile as FileWithId).id;
  try {
    await ensureSpatialExtension(ctx);
    return rankSpatialLayers(await queryGeofileLayers(ctx, fileId)).map(
      (layer) => layer.layerName!
    );
  } catch (error) {
    logger.warn('Failed to list geofile layers', LogCategory.DUCKDB, {
      fileId,
      error
    });
    return [];
  } finally {
    await dropRegisteredFile(ctx.db, ctx.registered_files, fileId);
  }
}

async function ensureSpatialExtension(ctx: DuckDBContext): Promise<void> {
  if (ctx.extensionsLoaded.spatial) return;

  try {
    await executeQuery(ctx.connection, `LOAD ${EXTENSIONS.SPATIAL};`, {
      format: DUCK_CONST.QUERY_FORMAT.ARROW_IPC
    });
    ctx.extensionsLoaded.spatial = true;
  } catch (loadError) {
    logger.error(
      'Failed to load spatial extension, trying install fallback',
      LogCategory.DUCKDB,
      loadError
    );
    try {
      await executeQuery(
        ctx.connection,
        `INSTALL ${EXTENSIONS.SPATIAL}; LOAD ${EXTENSIONS.SPATIAL};`,
        {
          format: DUCK_CONST.QUERY_FORMAT.ARROW_IPC
        }
      );
      ctx.extensionsLoaded.spatial = true;
    } catch (error) {
      logger.error(
        'Failed to load spatial extension',
        LogCategory.DUCKDB,
        error
      );
      throw error;
    }
  }
}

async function detectGeofileMetadata(
  ctx: DuckDBContext,
  fileId: string,
  requestedLayer?: string
): Promise<GeofileMetadata> {
  const defaultResult: GeofileMetadata = {
    crs: null,
    geometryColumn: INTERNAL_COLUMN.GEOM,
    layerCount: 1,
    selectedLayer: requestedLayer ?? null,
    autoSelectedLayer: false
  };
  try {
    await ensureSpatialExtension(ctx);

    const parsedLayers = await queryGeofileLayers(ctx, fileId);

    if (parsedLayers.length > 0) {
      const matchingRequestedLayer =
        requestedLayer == null
          ? null
          : (parsedLayers.find((layer) => layer.layerName === requestedLayer) ??
            null);
      const selectedLayer =
        matchingRequestedLayer ?? rankSpatialLayers(parsedLayers)[0] ?? null;

      if (selectedLayer) {
        return {
          crs: selectedLayer.crs,
          geometryColumn: selectedLayer.geometryColumn ?? INTERNAL_COLUMN.GEOM,
          layerCount: parsedLayers.length,
          selectedLayer: selectedLayer.layerName,
          autoSelectedLayer:
            matchingRequestedLayer == null && parsedLayers.length > 1
        };
      }
    }

    const result = (await executeQuery(
      ctx.connection,
      `SELECT
         layers[1].geometry_fields[1].crs.auth_code AS crs_code,
         layers[1].geometry_fields[1].name AS geom_name,
         len(layers) AS layer_count
       FROM ST_Read_Meta('${escapeSqlString(fileId)}')`,
      { format: DUCK_CONST.QUERY_FORMAT.ARROW_TABLE }
    )) as ArrowTable;
    if (result && result.numRows > 0) {
      const crsCode = result.getChild('crs_code')?.get(0);
      const geomName = result.getChild('geom_name')?.get(0);
      const layerCount = Number(result.getChild('layer_count')?.get(0) ?? 1);
      return {
        crs: parseCrsCode(crsCode),
        geometryColumn:
          geomName && typeof geomName === 'string'
            ? geomName
            : INTERNAL_COLUMN.GEOM,
        layerCount,
        selectedLayer: requestedLayer ?? null,
        autoSelectedLayer: false
      };
    }
    return defaultResult;
  } catch (error) {
    if (isNonNumericCrsCodeError(error)) {
      // The read resolves this CRS from the `.prj` itself.
      return defaultResult;
    }
    logger.error(
      'Failed to detect geofile metadata, assuming EPSG:4326',
      LogCategory.DUCKDB,
      { fileId, requestedLayer, error }
    );
    showWarning(
      m.geofile_crs_not_detected_title(),
      m.geofile_crs_not_detected_message()
    );
    return defaultResult;
  }
}

async function readWithStRead(
  ctx: DuckDBContext,
  fileId: string,
  finalTablename: string,
  geoMeta: GeofileMetadata
): Promise<void> {
  const escapedFinalTable = escapeIdentifier(finalTablename);
  const escapedGeoFileId = escapeSqlString(fileId);
  const selectedLayerClause = geoMeta.selectedLayer
    ? `, layer = '${escapeSqlString(geoMeta.selectedLayer)}'`
    : '';
  const readQuery = `CREATE OR REPLACE TABLE "${escapedFinalTable}" AS FROM ST_Read('${escapedGeoFileId}'${selectedLayerClause});`;

  try {
    await runGeofileRead(ctx, readQuery);
  } catch (error) {
    if (isNonNumericCrsCodeError(error)) {
      await readWithPrjCrs(
        ctx,
        fileId,
        escapedFinalTable,
        selectedLayerClause,
        error
      );
      return;
    }
    const sourceCrs = geoMeta.crs ? normalizeProj4CrsCode(geoMeta.crs) : null;
    if (
      !isCrsNotFoundError(error) ||
      !sourceCrs ||
      !isProjectionSupported(sourceCrs)
    ) {
      throw error;
    }
    await runGeofileRead(
      ctx,
      buildCrsTaggedReadQuery(
        escapedFinalTable,
        escapedGeoFileId,
        selectedLayerClause,
        sourceCrs
      )
    );
  }
}

async function readPrjSidecar(
  ctx: DuckDBContext,
  fileId: string
): Promise<string | null> {
  const base = fileId.replace(/\.shp$/i, '');
  if (base === fileId) return null;
  for (const extension of ['.prj', '.PRJ']) {
    try {
      const rows = (await executeQuery(
        ctx.connection,
        `SELECT content FROM read_text('${escapeSqlString(base + extension)}')`,
        { format: DUCK_CONST.QUERY_FORMAT.ARRAY }
      )) as Array<{ content?: unknown }>;
      const content = rows[0]?.content;
      if (typeof content === 'string' && content.trim()) return content.trim();
    } catch {
      // Try the next spelling of the extension.
    }
  }
  return null;
}

/**
 * Reads the geometry as raw WKB, which skips the CRS lookup that fails, then
 * tags it with the EPSG code equivalent to the `.prj`. Without one, the
 * geometry is reprojected to WGS84 from the `.prj` WKT, which PROJ reads.
 */
async function readWithPrjCrs(
  ctx: DuckDBContext,
  fileId: string,
  escapedFinalTable: string,
  selectedLayerClause: string,
  readError: unknown
): Promise<void> {
  const wkt = await readPrjSidecar(ctx, fileId);
  if (!wkt) throw readError;

  const escapedGeoFileId = escapeSqlString(fileId);
  const wkb = `ST_GeomFromWKB("${INTERNAL_COLUMN.WKB_GEOMETRY}")`;
  const runQuery: RunQuery = async (sql) =>
    (await executeQuery(ctx.connection, sql, {
      format: DUCK_CONST.QUERY_FORMAT.ARRAY
    })) as Array<Record<string, unknown>>;

  const envelope = (
    await runQuery(
      `SELECT ST_XMin(g) AS x0, ST_YMin(g) AS y0, ST_XMax(g) AS x1, ST_YMax(g) AS y1
       FROM (SELECT ${wkb} AS g
             FROM ST_Read('${escapedGeoFileId}', keep_wkb := true${selectedLayerClause})
             WHERE "${INTERNAL_COLUMN.WKB_GEOMETRY}" IS NOT NULL
             LIMIT 1)`
    )
  )[0];
  let epsgCode: string | null = null;
  if (envelope) {
    const [x0, y0, x1, y1] = [
      envelope.x0,
      envelope.y0,
      envelope.x1,
      envelope.y1
    ].map(Number);
    try {
      epsgCode = await findEquivalentEpsgCode(runQuery, wkt, [
        [x0, y0],
        [x1, y1]
      ]);
    } catch (error) {
      logger.warn(
        'Failed to match the .prj with a known CRS',
        LogCategory.DUCKDB,
        {
          fileId,
          error
        }
      );
    }
  }

  if (epsgCode) {
    await runGeofileRead(
      ctx,
      buildCrsTaggedReadQuery(
        escapedFinalTable,
        escapedGeoFileId,
        selectedLayerClause,
        epsgCode
      )
    );
    return;
  }

  logger.warn(
    'No known CRS matches the .prj, reprojecting the geofile to WGS84',
    LogCategory.DUCKDB,
    { fileId }
  );
  await runGeofileRead(
    ctx,
    `CREATE OR REPLACE TABLE "${escapedFinalTable}" AS
      SELECT * EXCLUDE ("${INTERNAL_COLUMN.WKB_GEOMETRY}"),
        ST_Transform(${wkb}, '${escapeSqlString(wkt)}', '${WGS84_CRS}', always_xy := true)::GEOMETRY('${WGS84_CRS}') AS "${INTERNAL_COLUMN.GEOM}"
      FROM ST_Read('${escapedGeoFileId}', keep_wkb := true${selectedLayerClause});`
  );
}

export async function readGeofile(
  ctx: DuckDBContext,
  geofile: File,
  options: ReadGeofileOptions = {}
): Promise<DuckDBMetadata | string> {
  let { tablename } = options;
  const meta = options.meta ?? false;
  const shapefile = options.shapefile ?? false;
  const requestedLayer = options.layer;

  await registerFiles(ctx.db, ctx.registered_files, [geofile], { shapefile });
  const geofileWithId = geofile as FileWithId;

  if (meta) {
    const escapedFileIdMeta = escapeSqlString(geofileWithId.id);
    const result = await executeQuery(
      ctx.connection,
      `FROM ${SQL_FUNCTIONS.ST_READ_META}('${escapedFileIdMeta}')
				SELECT
					file_name AS name,
					driver_short_name AS format,
					layers[1].feature_count AS nb_entities,
					layers[1].geometry_fields[1].type AS geometry,
					layers[1].geometry_fields[1].crs.name AS crs`,
      { format: DUCK_CONST.QUERY_FORMAT.ARROW_TABLE }
    );
    return result as DuckDBMetadata;
  }

  if (!tablename) {
    tablename = generateUniqueTableName(geofile.name, ctx.loaded_files);
  }

  const geoMeta = await detectGeofileMetadata(
    ctx,
    geofileWithId.id,
    requestedLayer
  );

  const finalTablename = tablename;
  if (isGeoPackageFile(geofile.name)) {
    await readGeoPackageLayer(
      ctx,
      geofileWithId.id,
      finalTablename,
      geoMeta.selectedLayer
    );
  } else {
    await readWithStRead(ctx, geofileWithId.id, finalTablename, geoMeta);
  }

  await dropSyntheticFeatureIdColumn(ctx.connection, finalTablename);
  await promoteImportedTextDates(ctx.connection, finalTablename);
  await addRowId(ctx.connection, finalTablename);

  if (shapefile) {
    // Sibling handles must stay registered together; the exact id is dropped on dataset deletion.
    ctx.table_files.set(finalTablename, geofileWithId.id);
  } else {
    await dropRegisteredFile(ctx.db, ctx.registered_files, geofileWithId.id);
  }

  ctx.loaded_files.set(tablename, geofile.name);
  // Deterministic table names make CREATE OR REPLACE reuse an already
  // analysed name: cached stats for it are now stale.
  markTableMutated(ctx, finalTablename);
  return tablename;
}
