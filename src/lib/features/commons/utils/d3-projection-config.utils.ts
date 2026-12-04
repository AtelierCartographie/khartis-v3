import type { GeoProjection, GeoRawProjection } from 'd3-geo';
import * as d3geo from 'd3-geo';
import * as d3geoProjection from 'd3-geo-projection';
import {
  geoAirocean,
  geoClipPolygon,
  geoImago,
  geoInterrupt,
  geoInterruptedMollweide,
  geoInterruptedMollweideHemispheres,
  geoPolyhedralWaterman
} from 'd3-geo-polygon';
import type { D3Usage } from '@ateliercartographie/proj-suggest';

type GeoProjectionFactory = () => GeoProjection;
type D3GeoProjectionModule = Record<string, unknown>;

const d3ProjectionFactories = d3geoProjection as D3GeoProjectionModule;

const MOLLWEIDE_OCEAN_LOBES: Array<Array<Array<[number, number]>>> = [
  [
    [
      [-180, 0],
      [-130, 90],
      [-90, 5]
    ],
    [
      [-90, 5],
      [-30, 90],
      [60, 5]
    ],
    [
      [60, 5],
      [120, 90],
      [180, 0]
    ]
  ],
  [
    [
      [-180, 0],
      [-120, -90],
      [-60, -5]
    ],
    [
      [-60, -5],
      [20, -90],
      [90, -5]
    ],
    [
      [90, -5],
      [140, -90],
      [180, 0]
    ]
  ]
];

function geoMollweideOcean(): GeoProjection {
  const geoMollweideRaw =
    d3ProjectionFactories.geoMollweideRaw as GeoRawProjection;
  return geoInterrupt(geoMollweideRaw, MOLLWEIDE_OCEAN_LOBES).rotate([-200, 0]);
}

function geoCassini(
  rotate?: [number, number] | [number, number, number]
): GeoProjection {
  const [lambda = 0, phi = 0] = rotate ?? [];
  return d3geo.geoEquirectangular().angle(-90).rotate([lambda, phi, 90]);
}

function getD3ProjectionFactory(
  name: string
): GeoProjectionFactory | undefined {
  const candidate = d3ProjectionFactories[name];
  return typeof candidate === 'function'
    ? (candidate as GeoProjectionFactory)
    : undefined;
}

const D3_FACTORY_MAP: Record<string, GeoProjectionFactory | undefined> = {
  geoMercator: d3geo.geoMercator,
  geoEquirectangular: d3geo.geoEquirectangular,
  geoAlbers: d3geo.geoAlbers,
  geoOrthographic: d3geo.geoOrthographic,
  geoStereographic: d3geo.geoStereographic,
  geoEqualEarth: d3geo.geoEqualEarth,
  geoAzimuthalEqualArea: d3geo.geoAzimuthalEqualArea,
  geoAzimuthalEquidistant: d3geo.geoAzimuthalEquidistant,
  geoConicConformal: d3geo.geoConicConformal,
  geoConicEqualArea: d3geo.geoConicEqualArea,
  geoConicEquidistant: d3geo.geoConicEquidistant,
  geoTransverseMercator: d3geo.geoTransverseMercator,
  geoNaturalEarth1: d3geo.geoNaturalEarth1,
  geoGnomonic: d3geo.geoGnomonic,
  geoBonne: getD3ProjectionFactory('geoBonne'),
  geoTimes: getD3ProjectionFactory('geoTimes'),
  geoPeirceQuincuncial: getD3ProjectionFactory('geoPeirceQuincuncial'),
  geoBertin1953: getD3ProjectionFactory('geoBertin1953'),
  geoArmadillo: getD3ProjectionFactory('geoArmadillo'),
  geoMollweide: getD3ProjectionFactory('geoMollweide'),
  geoEckert4: getD3ProjectionFactory('geoEckert4'),
  geoInterruptedMollweide,
  geoInterruptedMollweideHemispheres,
  geoAirocean,
  geoImago,
  geoCylindricalEqualArea: getD3ProjectionFactory('geoCylindricalEqualArea'),
  geoRobinson: getD3ProjectionFactory('geoRobinson'),
  geoWinkel3: getD3ProjectionFactory('geoWinkel3'),
  geoAitoff: getD3ProjectionFactory('geoAitoff'),
  geoPolyhedralWaterman
};

// LAEA and AEQD map the whole sphere to their disc (the antipode is its rim):
// they keep d3's own near-full clip, which leaves only a tiny cap around the
// antipode out. The others are kept to the hemisphere facing the centre.
const AZIMUTHAL_CLIP_ANGLES = new Map<string, number>([
  ['geoStereographic', 90],
  ['geoGnomonic', 90],
  ['geoOrthographic', 90],
  ['geoAzimuthalEqualArea', 180 - 1e-3],
  ['geoAzimuthalEquidistant', 180 - 1e-3]
]);

// Projections whose pre-clip is a geographic polygon (d3-geo-polygon
// geoClipPolygon / interrupted lobes, and ours for Armadillo and the conformal
// conic).
const POLYGON_PRECLIP_PROJECTIONS = new Set([
  'geoInterrupt',
  'geoInterruptedMollweide',
  'geoInterruptedMollweideHemispheres',
  'geoPolyhedralWaterman',
  'geoAirocean',
  'geoImago',
  'geoArmadillo',
  'geoConicConformal'
]);

// The hemisphere azimuthals, clipped at 90° around their centre.
const HEMISPHERE_AZIMUTHAL_PROJECTIONS = new Set([
  'geoOrthographic',
  'geoStereographic',
  'geoGnomonic'
]);

// Quincuncial projections and the whole-sphere azimuthals (LAEA, AEQD) clip
// with a near-full circle (clipAngle 180-1e-3) around their antipode.
const NEAR_FULL_CIRCLE_CLIP_PROJECTIONS = new Set([
  'geoPeirceQuincuncial',
  'geoAzimuthalEqualArea',
  'geoAzimuthalEquidistant'
]);

export const CLIP_DEGENERACY_EPSILON = 0.01;
export const POLAR_CLIP_POLE_OFFSET = 0.1;

const normalizeLongitude = (lambda: number): number =>
  ((((lambda + 180) % 360) + 360) % 360) - 180;

/**
 * The d3 rotation [λ, φ] to apply for a centre the user set, moved off the
 * orientations where a clip edge lies on a ring edge of the world basemap
 * (round-degree meridians and parallels, the ±180° seam, the poles). There
 * the clip flips inside and outside for that ring: the territory renders
 * inverted or the fill floods the frame. Every offset is imperceptible, and
 * any other orientation is returned as is, so that a map keeps the position
 * its PROJ definition gives it.
 */
export function resolveClipSafeRotation(
  name: string | undefined,
  lambda: number,
  phi: number
): [number, number] {
  if (name === undefined) {
    return [lambda, phi];
  }
  let safeLambda = lambda;
  let safePhi = phi;
  // The interruption meridians of a polygon pre-clip sit on integer degrees:
  // at an integer orientation they are collinear with the basemap edges.
  // ~0.03px at world width.
  if (POLYGON_PRECLIP_PROJECTIONS.has(name)) {
    safeLambda += CLIP_DEGENERACY_EPSILON;
  }
  // Centred on the equator at ±90°, a hemisphere's horizon runs along the
  // ±180° seam of the basemap and Antarctica fills the disc.
  if (
    HEMISPHERE_AZIMUTHAL_PROJECTIONS.has(name) &&
    Math.abs(phi) < 1e-9 &&
    Math.abs(Math.abs(normalizeLongitude(lambda)) - 90) < 1e-9
  ) {
    safeLambda += CLIP_DEGENERACY_EPSILON;
  }
  // Centred on a pole, the cap a near-full circle leaves out (0.001° wide)
  // sits on the polar edge of the basemap rings, and still grazes the ±180°
  // seam at 0.01° from the pole: d3-geo-path copes (the vignette is right) but
  // the ring handed to the GPU tessellator covers the whole frame.
  const maxPhi = 90 - POLAR_CLIP_POLE_OFFSET;
  if (NEAR_FULL_CIRCLE_CLIP_PROJECTIONS.has(name) && Math.abs(phi) > maxPhi) {
    safePhi = Math.sign(phi) * maxPhi;
  }
  return [safeLambda, safePhi];
}

// proj-suggest builds the transverse aspects d3 has no factory for (Cassini,
// transverse cylindrical equal area) by rolling the normal aspect 90° about
// the centre and turning the output upright.
export function isTransverseD3Config(config: D3Usage | null | undefined) {
  return config?.rotate?.[2] === 90 && config.angle === -90;
}

// Armadillo has no built-in pre-clip: its raw forward parks back-of-sphere
// points at a sentinel y far below the shield (the "dangling" geometry). Clip
// the geometry to the visible region (north of the horizon, for the default
// 20° parallel) so both d3-geo-path (vignette) and geoarrow-deck-stream (map)
// drop it. Winding is reversed so the polygon interior is the visible side.
function buildArmadilloPreclip() {
  const tanParallel = Math.tan((20 * Math.PI) / 180);
  const horizonLat = (lon: number): number =>
    (-Math.atan2(Math.cos(((lon / 2) * Math.PI) / 180), tanParallel) * 180) /
    Math.PI;
  const ring: [number, number][] = [];
  for (let lon = -180; lon <= 180; lon += 3) {
    ring.push([lon, Math.max(-89, horizonLat(lon))]);
  }
  for (let lon = 180; lon >= -180; lon -= 3) {
    ring.push([lon, 89]);
  }
  ring.push(ring[0]);
  ring.reverse();
  return geoClipPolygon({ type: 'Polygon', coordinates: [ring] });
}

const ARMADILLO_PRECLIP = buildArmadilloPreclip();

// The conformal conic sends the pole opposite the cone apex to infinity, and
// d3 only clamps it: Antarctica then spans a huge half-disc that floods the
// map and the world fit shrinks every other land to a dot. The pre-clip keeps
// the cone down to 59.5° on the far side (past Tierra del Fuego) and cuts it
// along the antimeridian, in one polygon: chaining a circle clip with the
// antimeridian clip leaves rings that close through the far pole.
const CONFORMAL_CONIC_FAR_LATITUDE = 59.5;

function buildConformalConicPreclip(apexSign: number) {
  const farLatitude = -apexSign * CONFORMAL_CONIC_FAR_LATITUDE;
  const apexLatitude = apexSign * 90;
  const ring: [number, number][] = [];
  for (let lon = -180; lon <= 180; lon += 1) {
    ring.push([lon, farLatitude]);
  }
  ring.push([180, apexLatitude], [-180, apexLatitude], [-180, farLatitude]);
  const polygon = { type: 'Polygon' as const, coordinates: [ring] };
  // The visible side is the larger one.
  if (d3geo.geoArea(polygon) < 2 * Math.PI) {
    ring.reverse();
  }
  return geoClipPolygon(polygon);
}

const CONFORMAL_CONIC_PRECLIPS = new Map([
  [1, buildConformalConicPreclip(1)],
  [-1, buildConformalConicPreclip(-1)]
]);

function applyConformalConicClip(projection: GeoProjection): void {
  const parallels = (
    projection as unknown as { parallels?: () => [number, number] }
  ).parallels?.();
  // Parallels symmetric about the equator make d3 fall back to Mercator,
  // whose two poles are both at infinity: no single cap fits.
  const preclip = parallels
    ? CONFORMAL_CONIC_PRECLIPS.get(Math.sign(parallels[0] + parallels[1]))
    : undefined;
  if (preclip) {
    projection.preclip(preclip);
  }
}

// A world basemap closes Antarctica down the ±180° seam to the South Pole: a
// zero-width spike whose tip is the pole, and whose two edges coincide when
// the file puts them both on ±180° exactly (Natural Earth does; the catalogue
// keeps a 1e-5° gap). d3-geo-polygon rejoins such a ring wrongly whenever the
// spike meets a cut of the clip polygon, and Antarctica floods the map with
// sphere-sized rings: Waterman centred near the North Pole, the interrupted
// Mollweides and Air Ocean at many orientations. Before the rotation and the
// clip, points on a pole move 0.01° off it and points on the seam 1e-5° inside
// it, which is invisible and gives the clip a ring it can rejoin.
const POLE_VERTEX_OFFSET = 0.01;
const SEAM_VERTEX_OFFSET = 1e-5;

function keepVerticesOffSeamAndPoles(projection: GeoProjection): GeoProjection {
  const stream = projection.stream.bind(projection);
  projection.stream = (sink) => {
    const target = stream(sink);
    return {
      point(lambda, phi) {
        target.point(
          Math.abs(lambda) >= 180
            ? Math.sign(lambda) * (180 - SEAM_VERTEX_OFFSET)
            : lambda,
          Math.abs(phi) >= 90 ? Math.sign(phi) * (90 - POLE_VERTEX_OFFSET) : phi
        );
      },
      lineStart: () => target.lineStart(),
      lineEnd: () => target.lineEnd(),
      polygonStart: () => target.polygonStart(),
      polygonEnd: () => target.polygonEnd(),
      sphere: () => target.sphere?.()
    };
  };
  return projection;
}

function applyProjectionClip(projection: GeoProjection, name: string): void {
  const clipAngle = AZIMUTHAL_CLIP_ANGLES.get(name);
  if (clipAngle !== undefined) {
    projection.clipAngle(clipAngle);
  } else if (name === 'geoArmadillo') {
    projection.preclip(ARMADILLO_PRECLIP);
  } else if (name === 'geoConicConformal') {
    applyConformalConicClip(projection);
  }
  if (POLYGON_PRECLIP_PROJECTIONS.has(name)) {
    keepVerticesOffSeamAndPoles(projection);
  }
}

// d3-geo exposes `parallels([phi1, phi2])` on conics, while the
// d3-geo-projection families built on `parallel1` (cylindrical equal area,
// Bonne…) only expose the single `parallel(phi)` setter. Without the second
// branch a `parallels` config is silently dropped and the projection keeps its
// own default parallel (Gall-Peters would render at 38.58° instead of 45°).
function applyProjectionParallels(
  projection: GeoProjection,
  parallels: [number, number]
): void {
  const candidate = projection as unknown as Record<string, unknown>;

  if (typeof candidate.parallels === 'function') {
    (candidate as { parallels: (p: [number, number]) => void }).parallels(
      parallels
    );
    return;
  }

  if (typeof candidate.parallel === 'function') {
    (candidate as { parallel: (p: number) => void }).parallel(parallels[0]);
  }
}

export function buildD3ProjectionFromConfig(
  config: D3Usage
): GeoProjection | null {
  if (config.projection === 'geoInterrupt') {
    return keepVerticesOffSeamAndPoles(geoMollweideOcean());
  }

  if (config.projection === 'geoCassini') {
    return geoCassini(config.rotate);
  }

  const factory = D3_FACTORY_MAP[config.projection];
  if (!factory) {
    return null;
  }

  const projection = factory();

  if (config.rotate) {
    projection.rotate([
      config.rotate[0],
      config.rotate[1],
      config.rotate[2] ?? 0
    ]);
  }

  if (config.center) {
    projection.center(config.center);
  }

  if (config.parallels) {
    applyProjectionParallels(projection, config.parallels);
  }

  if (config.parallel !== undefined) {
    applyProjectionParallels(projection, [config.parallel, config.parallel]);
  }

  if (config.angle !== undefined) {
    projection.angle(config.angle);
  }

  applyProjectionClip(projection, config.projection);

  return projection;
}
