import { type GeoProjection } from 'd3-geo';
import type { ProjectionLike } from '@ateliercartographie/geoarrow-deck-stream';
import type { D3Usage } from '@ateliercartographie/proj-suggest';

import {
  buildProjectionFromCatalogueId,
  fitProjectionToBbox,
  getProjectionD3ConfigById,
  isBeyondHorizon,
  isWorldScaleProjectionId
} from '$lib/features/commons/utils/projection.utils';
import {
  buildD3ProjectionFromConfig,
  CLIP_DEGENERACY_EPSILON,
  isMeridianClipDegeneracyProjection,
  isPolarClipDegeneracyProjection,
  POLAR_CLIP_POLE_OFFSET
} from '$lib/features/commons/utils/d3-projection-config.utils';
import { proj4d3 } from './proj4d3.utils';
import { applyBasemapFrame, isFramedExtent } from './basemap-frame.utils';

type BBoxTuple = [number, number, number, number];

// Everything needed to rebuild a user-selected projection, as
// structured-cloneable values only — this crosses the parse-worker boundary
// as the `params` of a projection spec.
export interface UserProjectionBuildParams {
  selected: string;
  customCode?: string;
  suggestionD3Config?: D3Usage;
  suggestionScale?: string[];
  center?: [number, number];
  longitude: number;
  latitude: number;
  rotation: number;
  fitBbox: BBoxTuple;
  width: number;
  height: number;
  padding: number;
}

export function isGeoProjection(
  projection: ProjectionLike
): projection is GeoProjection {
  return (
    typeof (projection as GeoProjection).fitExtent === 'function' &&
    typeof (projection as GeoProjection).center === 'function' &&
    typeof (projection as GeoProjection).rotate === 'function'
  );
}

function getBboxCenter(bbox: BBoxTuple): [number, number] {
  return [(bbox[0] + bbox[2]) / 2, (bbox[1] + bbox[3]) / 2];
}

function getResolvedD3ProjectionName(
  params: UserProjectionBuildParams
): string | undefined {
  return (
    params.suggestionD3Config?.projection ??
    getProjectionD3ConfigById(params.selected)?.projection
  );
}

// `relative`: longitude and latitude offset the projection's own frame (a
// proj4 CRS centred on its lon_0) instead of replacing it.
function orientProjectionToParams(
  projection: GeoProjection,
  params: UserProjectionBuildParams,
  relative = false
): void {
  const [longitude, latitude] = params.center ?? [
    params.longitude,
    params.latitude
  ];
  // longitude/latitude are absolute: the projection is centered there. The
  // intrinsic roll (gamma) of the base projection is preserved so oblique
  // suggestions (e.g. Atlantis) keep their orientation; rotation adds an
  // in-plane angle on top.
  const [baseLambda, basePhi, gamma = 0] = projection.rotate();
  const projectionName = getResolvedD3ProjectionName(params);
  const lonEpsilon = isMeridianClipDegeneracyProjection(projectionName)
    ? CLIP_DEGENERACY_EPSILON
    : 0;
  const latEpsilon = isPolarClipDegeneracyProjection(projectionName)
    ? CLIP_DEGENERACY_EPSILON
    : 0;
  const lambda = (relative ? baseLambda : 0) - longitude;
  const phi = (relative ? basePhi : 0) - latitude + latEpsilon;
  const maxPhi = 90 - POLAR_CLIP_POLE_OFFSET;
  const clampedPhi =
    latEpsilon !== 0 && Math.abs(phi) > maxPhi ? Math.sign(phi) * maxPhi : phi;
  projection.rotate([lambda + lonEpsilon, clampedPhi, gamma]);
}

function applyUserProjectionTransform(
  projection: GeoProjection,
  params: UserProjectionBuildParams,
  relative = false
): void {
  orientProjectionToParams(projection, params, relative);
  if (params.rotation) {
    projection.angle(projection.angle() + params.rotation);
  }
}

// World-scale projections (Armadillo, interrupted Mollweide, Waterman, Air
// Ocean, Peirce…) must be fit to the whole sphere, not the data bbox, or they
// collapse/wrap; fitting to a sub-global bbox produces degenerate slivers.
function fitProjectionToRenderTarget(
  projection: GeoProjection,
  params: UserProjectionBuildParams,
  worldScale: boolean
): void {
  const { fitBbox, width, height, padding } = params;

  if (worldScale) {
    projection.fitExtent(
      [
        [padding, padding],
        [width - padding, height - padding]
      ],
      { type: 'Sphere' as const }
    );
    return;
  }

  fitProjectionToBbox(projection, fitBbox, width, height, padding);
}

function isWorldScaleSuggestion(params: UserProjectionBuildParams): boolean {
  const { suggestionScale } = params;
  return (
    suggestionScale !== undefined &&
    suggestionScale.length > 0 &&
    suggestionScale.every((value) => value === 'world')
  );
}

function hasExplicitProjectionOrientation(
  params: UserProjectionBuildParams
): boolean {
  return (
    params.center !== undefined ||
    params.longitude !== 0 ||
    params.latitude !== 0
  );
}

export function isUsableGeoProjection(
  projection: GeoProjection,
  fitBbox: BBoxTuple
): boolean {
  const [west, south, east, north] = fitBbox;
  const [centerLon, centerLat] = getBboxCenter(fitBbox);
  const samples: [number, number][] = [
    [centerLon, centerLat],
    [west, south],
    [west, north],
    [east, south],
    [east, north],
    [centerLon, south],
    [centerLon, north],
    [west, centerLat],
    [east, centerLat]
  ];

  return samples.some((sample) => {
    const projected = projection(sample);
    return (
      Array.isArray(projected) &&
      projected.length >= 2 &&
      projected.every(Number.isFinite)
    );
  });
}

// Deterministic rebuild of a non-composite user projection (proj4 custom
// code, ranked suggestion, or catalogue pick) from cloneable params. Runs
// identically on the main thread and inside the parse worker.
export function buildUserProjection(
  params: UserProjectionBuildParams
): GeoProjection | undefined {
  const projection = buildFittedUserProjection(params);
  const isWorldScale =
    isWorldScaleSuggestion(params) || isWorldScaleProjectionId(params.selected);
  if (projection && !isWorldScale && isFramedExtent(params.fitBbox)) {
    applyBasemapFrame(projection, params.fitBbox, params);
  }
  return projection;
}

function buildFittedUserProjection(
  params: UserProjectionBuildParams
): GeoProjection | undefined {
  const { fitBbox, width, height, padding } = params;

  if (params.customCode) {
    // A CRS tilted in the settings keeps the frame it was saved with: the
    // tilt axis depends on it, and a reopened project must not move.
    const [, latitude] = params.center ?? [params.longitude, params.latitude];
    const projection = proj4d3(params.customCode, { orient: latitude === 0 });
    fitProjectionToBbox(projection, fitBbox, width, height, padding);
    applyUserProjectionTransform(projection, params, true);
    return isUsableGeoProjection(projection, fitBbox) ? projection : undefined;
  }

  if (params.suggestionD3Config) {
    const projection = buildD3ProjectionFromConfig(params.suggestionD3Config);
    if (!projection || !isGeoProjection(projection)) {
      return undefined;
    }

    fitProjectionToRenderTarget(
      projection,
      params,
      isWorldScaleSuggestion(params)
    );
    applyUserProjectionTransform(projection, params);

    return isUsableGeoProjection(projection, fitBbox) ? projection : undefined;
  }

  const projection = buildProjectionFromCatalogueId(params.selected);
  if (!projection || !isGeoProjection(projection)) {
    return undefined;
  }

  const isWorldScaleCatalogue = isWorldScaleProjectionId(params.selected);
  fitProjectionToRenderTarget(projection, params, isWorldScaleCatalogue);
  applyUserProjectionTransform(projection, params);

  // An orientation the user set may face away from the data: keep it.
  const isPinned = hasExplicitProjectionOrientation(params);
  if (
    isUsableGeoProjection(projection, fitBbox) &&
    (isPinned || !isBeyondHorizon(projection, getBboxCenter(fitBbox)))
  ) {
    return projection;
  }

  // The projection's orientation leaves the basemap outside its visible
  // hemisphere — e.g. an azimuthal projection (orthographic, stereographic…)
  // still facing lon 0 while the basemap sits over the Americas. fitExtent
  // only scales/translates, so it then collapses to a degenerate extent.
  // When the user hasn't pinned an orientation, re-center the projection on
  // the basemap and refit so fitExtent measures the visible hemisphere.
  if (isPinned) {
    return undefined;
  }

  orientProjectionToParams(projection, {
    ...params,
    center: getBboxCenter(fitBbox)
  });
  fitProjectionToRenderTarget(projection, params, isWorldScaleCatalogue);

  return isUsableGeoProjection(projection, fitBbox) ? projection : undefined;
}
