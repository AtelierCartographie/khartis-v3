import type { FeatureCollection, Geometry } from 'geojson';
import { Duck, GEO_CONSTANTS } from '$lib/features/duckdb';
import { LogCategory, logger } from '../../commons/utils/logger';
import {
  escapeIdentifier,
  escapeSqlString
} from '../../commons/utils/sanitize.utils';
import { isWgs84LikeCrs } from '../utils/dataset-crs.utils';
import type { BasemapMetadata } from '../types/basemap.types';

// Share of the extent below which outline details are dropped.
const SIMPLIFY_EXTENT_RATIO = 1 / 150;

const outlines = new Map<string, FeatureCollection | null>();
const inflight = new Map<string, Promise<FeatureCollection | null>>();

function getOutlineKey(metadata: BasemapMetadata): string {
  return `${metadata.file}§${metadata.proj_source ?? ''}`;
}

export function getCustomBasemapOutlineSync(
  metadata: BasemapMetadata | null | undefined
): FeatureCollection | null {
  if (!metadata?.isCustom) return null;
  return outlines.get(getOutlineKey(metadata)) ?? null;
}

/**
 * Simplified WGS84 outline of an imported basemap, for the projection
 * thumbnails: at a regional extent the world land layer fills the whole frame.
 */
export function loadCustomBasemapOutline(
  metadata: BasemapMetadata | null | undefined
): Promise<FeatureCollection | null> {
  if (!metadata?.isCustom || !metadata.file) return Promise.resolve(null);
  const key = getOutlineKey(metadata);
  if (outlines.has(key)) return Promise.resolve(outlines.get(key) ?? null);
  let load = inflight.get(key);
  if (!load) {
    load = computeOutline(metadata)
      .catch((error: unknown) => {
        logger.warn(
          'Failed to compute the imported basemap outline',
          LogCategory.MAP,
          error
        );
        return null;
      })
      .then((outline) => {
        outlines.set(key, outline);
        return outline;
      })
      .finally(() => inflight.delete(key));
    inflight.set(key, load);
  }
  return load;
}

// GEOS edge-length ratio of the concave hull drawn for a line or point
// basemap: 0 hugs the vertices, 1 is the convex hull.
const CONCAVE_HULL_RATIO = 0.1;

async function computeOutline(
  metadata: BasemapMetadata
): Promise<FeatureCollection | null> {
  if (!Duck.db) return null;
  const tableInfo = await Duck.describe_table(metadata.file);
  const geomIndex = tableInfo.type.findIndex((type: string) =>
    /^GEOMETRY/i.test(type)
  );
  if (geomIndex < 0) return null;
  const column = `"${escapeIdentifier(tableInfo.name[geomIndex])}"`;
  // The extent is in the file's CRS, so simplify before reprojecting.
  const [west, south, east, north] = metadata.bbox ?? [0, 0, 0, 0];
  const tolerance =
    Math.max(Math.abs(east - west), Math.abs(north - south)) *
    SIMPLIFY_EXTENT_RATIO;
  const sourceCrs = metadata.proj_source?.trim();
  const toWgs84 = (geometry: string) =>
    sourceCrs && !isWgs84LikeCrs(sourceCrs)
      ? `ST_Transform(${geometry}, '${escapeSqlString(sourceCrs)}', '${GEO_CONSTANTS.WGS84_CRS}', true)`
      : geometry;
  const table = `"${escapeIdentifier(metadata.file)}"`;

  const polygons = await queryOutline(
    `SELECT ST_AsGeoJSON(${toWgs84(`ST_SimplifyPreserveTopology(ST_CoverageUnion_Agg(${column}), ${tolerance})`)}) AS outline
     FROM ${table}
     WHERE ST_GeometryType(${column}) IN ('POLYGON', 'MULTIPOLYGON')`
  );
  if (polygons) return polygons;

  // Lines and points have no area to union: their concave hull draws the
  // footprint of the network or of the scatter.
  return queryOutline(
    `SELECT ST_AsGeoJSON(${toWgs84(`ST_ConcaveHull(ST_Collect(list(ST_Simplify(${column}, ${tolerance}))), ${CONCAVE_HULL_RATIO}, false)`)}) AS outline
     FROM ${table}
     WHERE ${column} IS NOT NULL AND NOT ST_IsEmpty(${column})`
  );
}

async function queryOutline(sql: string): Promise<FeatureCollection | null> {
  const rows = (await Duck.query(sql, { format: 'array' })) as Array<{
    outline: string | null;
  }>;
  const outline = rows?.[0]?.outline;
  if (!outline) return null;
  const geometry = JSON.parse(outline) as Geometry;
  if (!/^(Multi)?Polygon$/.test(geometry.type)) return null;
  return {
    type: 'FeatureCollection',
    features: [{ type: 'Feature', properties: {}, geometry }]
  };
}
