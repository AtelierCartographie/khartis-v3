import { get_max_scale } from '../core/projscreen';
import type { BBox } from '../types';

export interface MapFrameInsets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

interface ResolveFittedMapFrameOptions {
  page: { width: number; height: number };
  margins: MapFrameInsets;
  /** Extent the automatic fit centres and scales into the frame. */
  referenceBbox: BBox | null;
  /** Extent of what is drawn, in the same units; null when it is the reference. */
  drawnBbox: BBox | null;
  fitPaddingPx: number;
}

export interface FittedMapFrame {
  frame: MapFrameInsets;
  /** Zoom, past the fit of the reference in the frame, that fills the frame. */
  zoom: number;
  /** View centre, as an offset from the reference centre in its width and height. */
  centerRatio: [number, number];
}

function hasArea(bbox: BBox | null): bbox is BBox {
  return (
    bbox !== null &&
    bbox.every(Number.isFinite) &&
    bbox[2] > bbox[0] &&
    bbox[3] > bbox[1]
  );
}

/**
 * Frame and base view of an automatically fitted orthographic map. The frame
 * is the margin box, so zooming and labels placed off the map keep the room
 * the page offers.
 */
export function resolveFittedMapFrame({
  page,
  margins,
  referenceBbox,
  drawnBbox,
  fitPaddingPx
}: ResolveFittedMapFrameOptions): FittedMapFrame {
  const view = resolveDrawnMapView({
    frameSize: {
      width: page.width - margins.left - margins.right,
      height: page.height - margins.top - margins.bottom
    },
    referenceBbox,
    drawnBbox,
    fitPaddingPx
  });
  return {
    frame: { ...margins },
    zoom: view?.zoom ?? 0,
    centerRatio: view?.centerRatio ?? [0, 0]
  };
}

/**
 * Base view of a frame of the given size. The automatic fit centres the
 * reference in the frame; the part of the drawn map it shows is centred and
 * scaled up until its longer side meets the frame. The zoom is measured
 * against the fit of the reference in the frame, which is what a restored
 * view refits to. Null when the frame or the reference has no area.
 */
export function resolveDrawnMapView({
  frameSize: { width, height },
  referenceBbox,
  drawnBbox,
  fitPaddingPx
}: {
  frameSize: { width: number; height: number };
  referenceBbox: BBox | null;
  drawnBbox: BBox | null;
  fitPaddingPx: number;
}): { zoom: number; centerRatio: [number, number] } | null {
  if (!hasArea(referenceBbox) || !(width > 0) || !(height > 0)) {
    return null;
  }

  const fitScale = get_max_scale(
    { width, height },
    referenceBbox,
    fitPaddingPx
  );
  const centerX = (referenceBbox[0] + referenceBbox[2]) / 2;
  const centerY = (referenceBbox[1] + referenceBbox[3]) / 2;
  const halfWindowWidth = width / 2 / fitScale;
  const halfWindowHeight = height / 2 / fitScale;
  const extent = hasArea(drawnBbox) ? drawnBbox : referenceBbox;
  const visible: BBox = [
    Math.max(extent[0], centerX - halfWindowWidth),
    Math.max(extent[1], centerY - halfWindowHeight),
    Math.min(extent[2], centerX + halfWindowWidth),
    Math.min(extent[3], centerY + halfWindowHeight)
  ];
  if (!hasArea(visible) || !(fitScale > 0)) {
    return null;
  }

  const scale = Math.min(
    width / (visible[2] - visible[0]),
    height / (visible[3] - visible[1])
  );

  return {
    zoom: Math.log2(scale / fitScale),
    centerRatio: [
      ((visible[0] + visible[2]) / 2 - centerX) /
        (referenceBbox[2] - referenceBbox[0]),
      ((visible[1] + visible[3]) / 2 - centerY) /
        (referenceBbox[3] - referenceBbox[1])
    ]
  };
}

const drawnExtentCache = new WeakMap<object, BBox | null>();

function readPositions(
  data: unknown
): { value: ArrayLike<number>; size: number } | null {
  if (!data || typeof data !== 'object' || !('attributes' in data)) {
    return null;
  }
  const attributes = (data as { attributes: unknown }).attributes;
  if (!attributes || typeof attributes !== 'object') {
    return null;
  }

  for (const key of ['getPolygon', 'getPath', 'getPosition']) {
    const attribute = (attributes as Record<string, unknown>)[key];
    if (!attribute || typeof attribute !== 'object') continue;
    const { value, size } = attribute as { value?: unknown; size?: unknown };
    if (ArrayBuffer.isView(value) && typeof size === 'number' && size >= 2) {
      return { value: value as unknown as ArrayLike<number>, size };
    }
  }
  return null;
}

function isPickOnly(data: unknown): boolean {
  return (
    typeof data === 'object' &&
    data !== null &&
    Reflect.get(data, 'khartisPickOnly') === true
  );
}

function measurePositions(value: ArrayLike<number>, size: number): BBox | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let index = 0; index + 1 < value.length; index += size) {
    const x = value[index];
    const y = value[index + 1];
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return minX <= maxX && minY <= maxY ? [minX, minY, maxX, maxY] : null;
}

function flattenLayerProps(
  layers: unknown
): { data?: unknown; visible?: unknown }[] {
  if (Array.isArray(layers)) {
    return layers.flatMap(flattenLayerProps);
  }
  if (!layers || typeof layers !== 'object' || !('props' in layers)) {
    return [];
  }
  const props = (layers as { props: unknown }).props;
  return props && typeof props === 'object' ? [props] : [];
}

/**
 * Extent of the geometry drawn by binary Deck.gl layers (a nested layer
 * list), in the coordinates the layers receive, before their model matrix.
 * Each position buffer is measured once.
 */
export function measureDrawnExtent(layers: unknown): BBox | null {
  let extent: BBox | null = null;
  for (const props of flattenLayerProps(layers)) {
    if (props.visible === false || isPickOnly(props.data)) continue;
    const positions = readPositions(props.data);
    if (!positions) continue;

    const buffer = positions.value as unknown as object;
    let bbox = drawnExtentCache.get(buffer);
    if (bbox === undefined) {
      bbox = measurePositions(positions.value, positions.size);
      drawnExtentCache.set(buffer, bbox);
    }
    if (!bbox) continue;

    extent = extent
      ? [
          Math.min(extent[0], bbox[0]),
          Math.min(extent[1], bbox[1]),
          Math.max(extent[2], bbox[2]),
          Math.max(extent[3], bbox[3])
        ]
      : bbox;
  }
  return extent;
}

function readScreenExtent(entry: unknown): BBox | null {
  const extent =
    entry && typeof entry === 'object'
      ? (entry as { screenExtent?: unknown }).screenExtent
      : null;
  if (!Array.isArray(extent) || extent.length !== 2) return null;
  const [min, max] = extent as unknown[];
  if (!Array.isArray(min) || !Array.isArray(max)) return null;
  const bbox: BBox = [min[0], min[1], max[0], max[1]];
  return hasArea(bbox) ? bbox : null;
}

/**
 * Adds the boxes of a composite projection (the mainland and its insets) to
 * a drawn extent. They are the layout of the map, drawn by the sea and its
 * outline, which carry no binary geometry to measure.
 */
export function withCompositeLayoutExtent(
  extent: BBox | null,
  projection: unknown
): BBox | null {
  const getSubProjections =
    projection &&
    (typeof projection === 'object' || typeof projection === 'function')
      ? (projection as { getSubProjections?: unknown }).getSubProjections
      : undefined;
  if (typeof getSubProjections !== 'function') return extent;
  const entries: unknown = getSubProjections.call(projection);
  if (!Array.isArray(entries)) return extent;

  let union = extent;
  for (const entry of entries) {
    const box = readScreenExtent(entry);
    if (!box) continue;
    union = union
      ? [
          Math.min(union[0], box[0]),
          Math.min(union[1], box[1]),
          Math.max(union[2], box[2]),
          Math.max(union[3], box[3])
        ]
      : box;
  }
  return union;
}
