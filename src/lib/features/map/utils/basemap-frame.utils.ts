import type { GeoProjection } from 'd3-geo';
import type { ProjectionLike } from '@ateliercartographie/geoarrow-deck-stream';
import type { BBox } from '../types';
import { sampleProjectedBbox } from './projected-bbox.utils';
import { shouldUseIdentityProjectionForDatasetCrs } from './dataset-crs.utils';

export type BasemapFrameExtent = [[number, number], [number, number]];

const BASEMAP_FRAME_MARGIN_RATIO = 0.1;
const WORLD_LONGITUDE_SPAN = 300;
const WORLD_LATITUDE_SPAN = 120;

const referenceFrames = new WeakMap<object, BasemapFrameExtent>();

type ProjectionWithClipExtent = ProjectionLike & {
  clipExtent(): BasemapFrameExtent | null;
};

function hasClipExtent(
  projection: ProjectionLike
): projection is ProjectionWithClipExtent {
  return (
    typeof (projection as { clipExtent?: unknown }).clipExtent === 'function'
  );
}

export function expandToBasemapFrame([
  minX,
  minY,
  maxX,
  maxY
]: BBox): BasemapFrameExtent {
  const marginX = (maxX - minX) * BASEMAP_FRAME_MARGIN_RATIO;
  const marginY = (maxY - minY) * BASEMAP_FRAME_MARGIN_RATIO;
  return [
    [minX - marginX, minY - marginY],
    [maxX + marginX, maxY + marginY]
  ];
}

export function withBasemapFrameMargin(bbox: BBox): BBox {
  const [[minX, minY], [maxX, maxY]] = expandToBasemapFrame(bbox);
  return [minX, minY, maxX, maxY];
}

export function getBasemapFrameExtent(
  projection: ProjectionLike | null | undefined
): BasemapFrameExtent | null {
  return projection && hasClipExtent(projection)
    ? projection.clipExtent()
    : null;
}

/**
 * Reference extent of a framed projection: its projected extent plus the
 * margin, before the clip is widened to the map frame. Views are saved
 * relative to it, so it does not follow the frame proportions.
 */
export function getBasemapFrameBbox(
  projection: ProjectionLike | null | undefined
): BBox | null {
  const frame =
    (projection && referenceFrames.get(projection)) ??
    getBasemapFrameExtent(projection);
  return frame ? [frame[0][0], frame[0][1], frame[1][0], frame[1][1]] : null;
}

/**
 * Widens the shorter side of an extent, around its centre, to the
 * proportions of the map frame, so that whatever the frame shows of the map
 * is drawn up to its edges. Never shrinks the extent.
 */
export function fitFrameToAspect(
  [minX, minY, maxX, maxY]: BBox,
  { width, height }: { width: number; height: number }
): BBox {
  const extentWidth = maxX - minX;
  const extentHeight = maxY - minY;
  if (!(width > 0 && height > 0 && extentWidth > 0 && extentHeight > 0)) {
    return [minX, minY, maxX, maxY];
  }
  const aspect = width / height;
  const halfWidth = Math.max(extentWidth, extentHeight * aspect) / 2;
  const halfHeight = Math.max(extentHeight, extentWidth / aspect) / 2;
  const centerX = (minX + maxX) / 2;
  const centerY = (minY + maxY) / 2;
  return [
    centerX - halfWidth,
    centerY - halfHeight,
    centerX + halfWidth,
    centerY + halfHeight
  ];
}

export function isFramedExtent([west, south, east, north]: BBox): boolean {
  return (
    east - west < WORLD_LONGITUDE_SPAN || north - south < WORLD_LATITUDE_SPAN
  );
}

/**
 * Clips the projection to its projected extent plus a margin, widened to the
 * proportions of the map frame, and records the unwidened extent as the
 * reference. Returns the clip extent.
 */
export function applyBasemapFrame(
  projection: GeoProjection,
  bbox: BBox,
  frameSize: { width: number; height: number }
): BasemapFrameExtent | null {
  const projectedBbox = sampleProjectedBbox(projection, bbox);
  if (!projectedBbox) {
    return null;
  }
  const reference = withBasemapFrameMargin(projectedBbox);
  const [minX, minY, maxX, maxY] = fitFrameToAspect(reference, frameSize);
  const clip: BasemapFrameExtent = [
    [minX, minY],
    [maxX, maxY]
  ];
  projection.clipExtent(clip);
  referenceFrames.set(projection, [
    [reference[0], reference[1]],
    [reference[2], reference[3]]
  ]);
  return clip;
}

export function resolveUnprojectedFrameBbox(
  bbox: BBox,
  crs: string | null | undefined
): BBox | null {
  return shouldUseIdentityProjectionForDatasetCrs(crs) || isFramedExtent(bbox)
    ? withBasemapFrameMargin(bbox)
    : null;
}
