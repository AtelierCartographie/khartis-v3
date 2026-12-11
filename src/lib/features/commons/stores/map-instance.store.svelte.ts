import type { Deck, View } from '@deck.gl/core';
import type { MapboxOverlay } from '@deck.gl/mapbox';
import type { Map as MapLibreMap } from 'maplibre-gl';
import {
  persistenceRegistry,
  type SavePriorityType
} from '$lib/features/project-management/core';
import type { SerializedMapViewState } from '$lib/types/serialization.types';
import {
  clampMapZoomLevel,
  clampOrthographicZoomLevel,
  DEFAULT_MAP_BASE_ZOOM,
  nudgeMapZoomLevel,
  nudgeOrthographicZoomLevel,
  ORTHOGRAPHIC_MAP_BASE_ZOOM,
  resolveMapZoomBounds,
  resolveMapZoomLevel,
  resolveMapZoomPercent,
  resolveOrthographicZoomBounds,
  resolveOrthographicZoomLevel,
  resolveOrthographicZoomPercent
} from '$lib/features/map/utils/map-zoom.utils';
import {
  get_bbox_center,
  get_max_scale
} from '$lib/features/map/core/projscreen';

type DeckInstance = Deck<View | View[] | null>;
export type ViewportFitMode = 'auto' | 'manual';
export type ViewportFitReason =
  'dataset' | 'basemap' | 'projection' | 'reset' | 'restore';

interface DeckViewState {
  target: [number, number, number];
  zoom: number;
  minZoom: number;
  maxZoom: number;
}

const DEFAULT_DECK_VIEW_STATE: DeckViewState = {
  target: [0, 0, 0],
  zoom: ORTHOGRAPHIC_MAP_BASE_ZOOM,
  ...resolveOrthographicZoomBounds()
};

export interface ProjectionContext {
  referenceBbox: [number, number, number, number] | null;
  canvasSize: { width: number; height: number };
  /** Size the projection is fitted to; the canvas may differ after a crop. */
  fitSize?: { width: number; height: number };
  fitPaddingPx: number;
  renderScale?: number;
  isProjectedCoordinates: boolean;
}

export interface VisibleMapBounds {
  north: number;
  south: number;
  east: number;
  west: number;
}

let projectionContextGetter: () => ProjectionContext = () => ({
  referenceBbox: null,
  canvasSize: { width: 0, height: 0 },
  fitPaddingPx: 0,
  renderScale: 1,
  isProjectedCoordinates: false
});

export function injectProjectionContext(getter: () => ProjectionContext): void {
  projectionContextGetter = getter;
}

function normalizeTarget(t: number[]): [number, number, number] {
  return [t[0] ?? 0, t[1] ?? 0, t[2] ?? 0];
}

function worldToData(target: number[]): [number, number, number] {
  const t = normalizeTarget(target);
  const ctx = projectionContextGetter();
  if (!ctx.referenceBbox) return t;
  const [cx, cy] = get_bbox_center(ctx.referenceBbox);
  const scale =
    get_max_scale(
      ctx.fitSize ?? ctx.canvasSize,
      ctx.referenceBbox,
      ctx.fitPaddingPx
    ) * (ctx.renderScale ?? 1);
  if (scale === 0) return t;
  const yDirection = ctx.isProjectedCoordinates ? -1 : 1;
  return [t[0] / scale + cx, (t[1] * yDirection) / scale + cy, 0];
}

function dataToWorld(target: number[]): [number, number, number] {
  const t = normalizeTarget(target);
  const ctx = projectionContextGetter();
  if (!ctx.referenceBbox) return t;
  const [cx, cy] = get_bbox_center(ctx.referenceBbox);
  const scale =
    get_max_scale(
      ctx.fitSize ?? ctx.canvasSize,
      ctx.referenceBbox,
      ctx.fitPaddingPx
    ) * (ctx.renderScale ?? 1);
  const yDirection = ctx.isProjectedCoordinates ? -1 : 1;
  return [scale * (t[0] - cx), yDirection * scale * (t[1] - cy), 0];
}

/** Reference extent center and size: `targetRatio` is expressed against them. */
function getReferenceFrame(bbox: [number, number, number, number]): {
  center: [number, number];
  width: number;
  height: number;
} {
  const [cx, cy] = get_bbox_center(bbox);
  return {
    center: [cx, cy],
    width: Math.max(1e-9, bbox[2] - bbox[0]),
    height: Math.max(1e-9, bbox[3] - bbox[1])
  };
}

/**
 * The render projection is fitted to the canvas, so the reference extent and
 * the data target move with the size the map is drawn at. Relative to the
 * extent, the view center stays put.
 */
function toTargetRatio(
  target: [number, number, number],
  bbox: [number, number, number, number]
): [number, number] {
  const { center, width, height } = getReferenceFrame(bbox);
  return [(target[0] - center[0]) / width, (target[1] - center[1]) / height];
}

function fromTargetRatio(
  ratio: [number, number],
  bbox: [number, number, number, number]
): [number, number, number] {
  const { center, width, height } = getReferenceFrame(bbox);
  return [center[0] + ratio[0] * width, center[1] + ratio[1] * height, 0];
}

function isPlausibleTargetRatio(ratio: [number, number]): boolean {
  return ratio.every(
    (value) => Number.isFinite(value) && Math.abs(value) <= 1.5
  );
}

function isPlausibleSerializedTarget(
  target: [number, number, number],
  bbox: [number, number, number, number]
): boolean {
  const [x, y] = normalizeTarget(target);
  const [minX, minY, maxX, maxY] = bbox;
  const width = Math.max(1, maxX - minX);
  const height = Math.max(1, maxY - minY);
  const zeroIsWithinBbox = 0 >= minX && 0 <= maxX && 0 >= minY && 0 <= maxY;

  if (x === 0 && y === 0 && !zeroIsWithinBbox) {
    return false;
  }

  return (
    x >= minX - width &&
    x <= maxX + width &&
    y >= minY - height &&
    y <= maxY + height
  );
}

interface PendingViewState {
  zoom: number;

  target: [number, number, number];
  targetRatio?: [number, number];
  baseZoom?: number;
  baseTargetRatio?: [number, number];
  auto?: boolean;
}

interface PendingMapLibreViewState {
  zoom: number;
  center: [number, number];
  baseZoom: number;
  renderScale?: number;
}

function readRenderScale(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? value
    : undefined;
}

type SerializedViewState = SerializedMapViewState;

export interface SynchronizedViewportController {
  zoomIn: () => void;
  zoomOut: () => void;
  setZoom: (zoom: number) => void;
  resetZoom: () => void;
}

export interface OrthographicViewStateAdapter {
  applyViewState: (viewState: DeckViewState) => void;
}

function createMapInstanceStore() {
  const state = $state<{
    map: MapLibreMap | null;
    deckOverlay: MapboxOverlay | null;
    deckInstance: DeckInstance | null;
    workspaceViewportElement: HTMLElement | null;
    isMapLoaded: boolean;
    zoomLevel: number;
    baseZoomLevel: number;
    deckViewState: DeckViewState;
    /** Zoom of the automatic fit, shown as 100 %. */
    orthographicBaseZoom: number;
    /** Centre of the automatic fit, relative to the reference extent. */
    orthographicBaseTargetRatio: [number, number];
    viewportFitMode: ViewportFitMode;
    viewportFitReason: ViewportFitReason | null;
  }>({
    map: null,
    deckOverlay: null,
    deckInstance: null,
    workspaceViewportElement: null,
    isMapLoaded: false,
    zoomLevel: 100,
    baseZoomLevel: DEFAULT_MAP_BASE_ZOOM,
    deckViewState: { ...DEFAULT_DECK_VIEW_STATE },
    orthographicBaseZoom: ORTHOGRAPHIC_MAP_BASE_ZOOM,
    orthographicBaseTargetRatio: [0, 0],
    viewportFitMode: 'auto',
    viewportFitReason: null
  });

  let pendingOrthographicRestore: PendingViewState | null = null;
  // The base view frames the reference at its fit size: a reset asks the map
  // to refit that size to the current frame.
  let orthographicResetRevision = $state(0);
  /** Asks the MapLibre map to fit its basemap again: the store has no bounds. */
  let mapLibreResetRevision = $state(0);
  let pendingMapLibreRestore: PendingMapLibreViewState | null = null;
  let lastSerializedViewState: SerializedViewState | null = null;
  let synchronizedViewportController: SynchronizedViewportController | null =
    null;
  let orthographicViewStateAdapter: OrthographicViewStateAdapter | null = null;

  function buildSerializedViewState(): SerializedViewState | null {
    // Until the opened project's view is applied, the loaded map still shows
    // the previous project: its view is not this project's.
    if (pendingMapLibreRestore) {
      return pendingMapLibreRestore;
    }

    if (state.map && state.isMapLoaded) {
      const center = state.map.getCenter();
      const zoom = state.map.getZoom();
      const renderScale = readRenderScale(
        projectionContextGetter().renderScale
      );
      const serialized = {
        zoom,
        center: [center.lng, center.lat] as [number, number],
        baseZoom: state.baseZoomLevel,
        ...(renderScale !== undefined && { renderScale })
      } satisfies SerializedViewState;

      lastSerializedViewState = serialized;
      return serialized;
    }

    const worldTarget = normalizeTarget(state.deckViewState.target);
    const ctx = projectionContextGetter();

    if (!ctx.referenceBbox) {
      return lastSerializedViewState;
    }

    const scale = get_max_scale(
      ctx.fitSize ?? ctx.canvasSize,
      ctx.referenceBbox,
      ctx.fitPaddingPx
    );
    if (scale === 0) {
      return lastSerializedViewState;
    }

    const target = worldToData(worldTarget);
    const serialized = {
      zoom: state.deckViewState.zoom,
      target,
      targetRatio: toTargetRatio(target, ctx.referenceBbox),
      ...(state.orthographicBaseZoom !== ORTHOGRAPHIC_MAP_BASE_ZOOM && {
        baseZoom: state.orthographicBaseZoom
      }),
      ...(hasBaseTargetOffset() && {
        baseTargetRatio: state.orthographicBaseTargetRatio
      }),
      ...(state.viewportFitMode === 'auto' && { auto: true })
    } satisfies SerializedViewState;

    lastSerializedViewState = serialized;
    return serialized;
  }

  function applyMapZoomBounds(): void {
    if (!state.map) {
      return;
    }

    const { minZoom, maxZoom } = resolveMapZoomBounds(state.baseZoomLevel);
    const getMaxZoom = state.map.getMaxZoom?.bind(state.map);
    const currentMaxZoom =
      typeof getMaxZoom === 'function' ? getMaxZoom() : maxZoom;
    if (typeof state.map.setMaxZoom === 'function') {
      state.map.setMaxZoom(Math.max(currentMaxZoom, maxZoom));
    }
    state.map.setMinZoom(minZoom);
    state.map.setMaxZoom(maxZoom);

    const currentZoom = state.map.getZoom();
    const clampedZoom = clampMapZoomLevel(state.baseZoomLevel, currentZoom);

    if (Math.abs(currentZoom - clampedZoom) > 1e-6) {
      state.map.setZoom(clampedZoom);
    }
  }

  function setMapInstance(map: MapLibreMap | null) {
    state.map = map;
    applyMapZoomBounds();
    updateZoomFromMap();
  }

  function setDeckOverlay(overlay: MapboxOverlay | null) {
    state.deckOverlay = overlay;
  }

  function setDeckInstance(instance: DeckInstance | null) {
    state.deckInstance = instance;
    if (instance === null) {
      orthographicViewStateAdapter = null;
    }
  }

  function setWorkspaceViewportElement(element: HTMLElement | null) {
    state.workspaceViewportElement = element;
  }

  function setMapLoaded(loaded: boolean) {
    state.isMapLoaded = loaded;
  }

  function getMapCanvas(): HTMLCanvasElement | null {
    return state.map?.getCanvas() ?? null;
  }

  function getDeckMapBounds() {
    if (!state.deckInstance || !state.isMapLoaded) return null;
    const ctx = projectionContextGetter();
    if (!ctx.referenceBbox) return null;
    if (ctx.canvasSize.width <= 0 || ctx.canvasSize.height <= 0) return null;

    const zoomScale = Math.pow(2, state.deckViewState.zoom);
    if (!Number.isFinite(zoomScale) || zoomScale <= 0) return null;

    // The deck view state is expressed in scaled device pixels while
    // `canvasSize` stays in logical page units, so the page zoom would
    // otherwise shrink or widen a framing that has not moved.
    const renderScale = ctx.renderScale ?? 1;
    if (!Number.isFinite(renderScale) || renderScale <= 0) return null;

    const target = normalizeTarget(state.deckViewState.target);
    const halfWidth = (ctx.canvasSize.width * renderScale) / zoomScale / 2;
    const halfHeight = (ctx.canvasSize.height * renderScale) / zoomScale / 2;
    const corners = [
      worldToData([target[0] - halfWidth, target[1] - halfHeight, 0]),
      worldToData([target[0] + halfWidth, target[1] - halfHeight, 0]),
      worldToData([target[0] + halfWidth, target[1] + halfHeight, 0]),
      worldToData([target[0] - halfWidth, target[1] + halfHeight, 0])
    ];
    const xs = corners.map((corner) => corner[0]);
    const ys = corners.map((corner) => corner[1]);

    if (
      xs.some((value) => !Number.isFinite(value)) ||
      ys.some((value) => !Number.isFinite(value))
    ) {
      return null;
    }

    return {
      north: Math.max(...ys),
      south: Math.min(...ys),
      east: Math.max(...xs),
      west: Math.min(...xs)
    } satisfies VisibleMapBounds;
  }

  function getMapBounds() {
    if (state.map) {
      const bounds = state.map.getBounds();
      return {
        north: bounds.getNorth(),
        south: bounds.getSouth(),
        east: bounds.getEast(),
        west: bounds.getWest()
      } satisfies VisibleMapBounds;
    }

    return getDeckMapBounds();
  }

  /** Project orthographic data coordinates to logical map-area screen pixels. */
  function projectDataToViewportPx(
    dataX: number,
    dataY: number
  ): { x: number; y: number } | null {
    if (!state.deckInstance || !state.isMapLoaded) return null;
    const ctx = projectionContextGetter();
    if (!ctx.referenceBbox) return null;
    if (ctx.canvasSize.width <= 0 || ctx.canvasSize.height <= 0) return null;

    const renderScale = ctx.renderScale ?? 1;
    if (renderScale <= 0) return null;

    const zoomScale = Math.pow(2, state.deckViewState.zoom);
    if (!Number.isFinite(zoomScale) || zoomScale <= 0) return null;

    const world = dataToWorld([dataX, dataY, 0]);
    if (!Number.isFinite(world[0]) || !Number.isFinite(world[1])) return null;

    const target = normalizeTarget(state.deckViewState.target);
    // OrthographicView centers target in scaled device px with flipY:false.
    const centerXScaled = (ctx.canvasSize.width * renderScale) / 2;
    const centerYScaled = (ctx.canvasSize.height * renderScale) / 2;
    const screenXScaled = (world[0] - target[0]) * zoomScale + centerXScaled;
    const screenYScaled = centerYScaled - (world[1] - target[1]) * zoomScale;

    if (!Number.isFinite(screenXScaled) || !Number.isFinite(screenYScaled)) {
      return null;
    }

    // Return logical px so overlays apply pageScale exactly once.
    return {
      x: screenXScaled / renderScale,
      y: screenYScaled / renderScale
    };
  }

  /** Unproject logical map-area pixels back to orthographic data coordinates. */
  function unprojectViewportPxToData(
    viewportX: number,
    viewportY: number
  ): { x: number; y: number } | null {
    if (!state.deckInstance || !state.isMapLoaded) return null;
    const ctx = projectionContextGetter();
    if (!ctx.referenceBbox) return null;
    if (ctx.canvasSize.width <= 0 || ctx.canvasSize.height <= 0) return null;

    const renderScale = ctx.renderScale ?? 1;
    if (renderScale <= 0) return null;

    const zoomScale = Math.pow(2, state.deckViewState.zoom);
    if (!Number.isFinite(zoomScale) || zoomScale <= 0) return null;

    const target = normalizeTarget(state.deckViewState.target);
    const centerXScaled = (ctx.canvasSize.width * renderScale) / 2;
    const centerYScaled = (ctx.canvasSize.height * renderScale) / 2;
    const screenXScaled = viewportX * renderScale;
    const screenYScaled = viewportY * renderScale;
    const worldX = (screenXScaled - centerXScaled) / zoomScale + target[0];
    const worldY = (centerYScaled - screenYScaled) / zoomScale + target[1];

    const data = worldToData([worldX, worldY, 0]);
    if (!Number.isFinite(data[0]) || !Number.isFinite(data[1])) return null;

    return { x: data[0], y: data[1] };
  }

  /**
   * Resizing the map frame crops the map: the render model matrix keeps the
   * scale it was fitted with, so only the canvas centre moves. Shifting the
   * target by that move, in canvas pixels, keeps the map still on the page.
   */
  function panForResizedFrame(centerShiftPx: { x: number; y: number }): void {
    if (centerShiftPx.x === 0 && centerShiftPx.y === 0) return;

    const zoomScale = Math.pow(2, state.deckViewState.zoom);
    if (!Number.isFinite(zoomScale) || zoomScale <= 0) return;

    const [targetX, targetY] = normalizeTarget(state.deckViewState.target);
    updateDeckViewState(
      {
        target: [
          targetX + centerShiftPx.x / zoomScale,
          targetY - centerShiftPx.y / zoomScale,
          0
        ]
      },
      true
    );
  }

  /**
   * World units spanned by the reference extent: the fit size, the fit
   * padding and the render scale all change it, and the target lives in
   * those units, so a manual view keeps its framing when the target is
   * scaled by the ratio of two measures taken around such a change.
   */
  function measureFramingScale(): number | null {
    const ctx = projectionContextGetter();
    if (!ctx.referenceBbox) return null;

    const span =
      (ctx.referenceBbox[2] - ctx.referenceBbox[0]) *
      get_max_scale(
        ctx.fitSize ?? ctx.canvasSize,
        ctx.referenceBbox,
        ctx.fitPaddingPx
      ) *
      (ctx.renderScale ?? 1);
    return Number.isFinite(span) && span > 0 ? span : null;
  }

  function rescaleTarget(ratio: number): void {
    if (!Number.isFinite(ratio) || ratio <= 0 || ratio === 1) return;

    const [targetX, targetY] = normalizeTarget(state.deckViewState.target);
    if (targetX === 0 && targetY === 0) return;

    state.deckViewState = resolveDeckViewState({
      target: [targetX * ratio, targetY * ratio, 0]
    });
    applyDeckViewState();
  }

  /** Keeps a manual view's framing across a change of fit or render scale. */
  function rescaleTargetFrom(previousFramingScale: number | null): void {
    const framingScale = measureFramingScale();
    if (previousFramingScale === null || framingScale === null) return;

    rescaleTarget(framingScale / previousFramingScale);
  }

  /**
   * MapLibre draws at the rendered page size, so a change of render scale
   * (the side panel opening or resizing) changes the visible extent unless the
   * zoom follows it. The base zoom moves too, so the zoom percentage holds.
   */
  function rescaleMapLibreView(ratio: number): void {
    if (!state.map || !state.isMapLoaded) return;
    if (!Number.isFinite(ratio) || ratio <= 0 || ratio === 1) return;

    const zoomDelta = Math.log2(ratio);
    const center = state.map.getCenter();
    const zoom = state.map.getZoom() + zoomDelta;
    state.baseZoomLevel += zoomDelta;
    applyMapZoomBounds();
    state.map.jumpTo({ center, zoom });
    updateZoomFromMap();
  }

  function getMapZoom(): number {
    return state.map?.getZoom() ?? 0;
  }

  function getMapCenter(): { lng: number; lat: number } | null {
    const center = state.map?.getCenter();
    return center ? { lng: center.lng, lat: center.lat } : null;
  }

  function setBaseZoomLevel(zoom: number) {
    state.baseZoomLevel = Number.isFinite(zoom) ? zoom : DEFAULT_MAP_BASE_ZOOM;
    applyMapZoomBounds();
    applyDeckZoomBounds();
    updateZoomFromMap();
  }

  function resolveDeckViewState(
    nextViewState: Partial<DeckViewState> = {}
  ): DeckViewState {
    const baseZoom = state.orthographicBaseZoom;
    const bounds = resolveOrthographicZoomBounds(baseZoom);
    const nextZoom = nextViewState.zoom ?? state.deckViewState.zoom;

    return {
      ...state.deckViewState,
      ...nextViewState,
      ...bounds,
      zoom: clampOrthographicZoomLevel(nextZoom, baseZoom)
    };
  }

  /**
   * The automatic fit may zoom past the fit of the reference extent and
   * centre elsewhere, so that the drawn map fills its frame; that view stays
   * the 100 % of the map and the one a reset returns to.
   */
  function setOrthographicBaseView(
    zoom: number,
    targetRatio: [number, number] = [0, 0]
  ): void {
    state.orthographicBaseZoom = Number.isFinite(zoom)
      ? zoom
      : ORTHOGRAPHIC_MAP_BASE_ZOOM;
    state.orthographicBaseTargetRatio = isPlausibleTargetRatio(targetRatio)
      ? [targetRatio[0], targetRatio[1]]
      : [0, 0];
  }

  function hasBaseTargetOffset(): boolean {
    const [x, y] = state.orthographicBaseTargetRatio;
    return x !== 0 || y !== 0;
  }

  function resolveBaseTarget(): [number, number, number] {
    const ctx = projectionContextGetter();
    return ctx.referenceBbox && hasBaseTargetOffset()
      ? dataToWorld(
          fromTargetRatio(state.orthographicBaseTargetRatio, ctx.referenceBbox)
        )
      : [0, 0, 0];
  }

  function applyDeckZoomBounds(): void {
    state.deckViewState = resolveDeckViewState();
  }

  function markViewportAutoFit(reason: ViewportFitReason): void {
    state.viewportFitMode = 'auto';
    state.viewportFitReason = reason;
  }

  function markViewportManual(): void {
    state.viewportFitMode = 'manual';
    state.viewportFitReason = null;
  }

  function updateZoomFromMap() {
    if (state.map) {
      state.zoomLevel = Math.round(
        resolveMapZoomPercent(state.baseZoomLevel, state.map.getZoom())
      );
      return;
    }

    if (state.deckInstance) {
      const deckZoom = state.deckViewState.zoom;
      const percent = resolveOrthographicZoomPercent(
        deckZoom,
        state.orthographicBaseZoom
      );
      state.zoomLevel = Math.round(percent);
    }
  }

  function updateDeckViewState(
    viewState: Partial<DeckViewState>,
    fromUserInteraction = false
  ) {
    state.deckViewState = resolveDeckViewState(viewState);
    updateZoomFromMap();
    if (fromUserInteraction) {
      markViewportManual();
      pendingOrthographicRestore = null;
      persistenceRegistry.notifyChange('mapViewState');
      applyDeckViewState();
    }
  }

  function applyDeckViewState(): void {
    if (!state.deckInstance) {
      return;
    }

    const nextViewState = { ...state.deckViewState };

    if (orthographicViewStateAdapter) {
      orthographicViewStateAdapter.applyViewState(nextViewState);
      return;
    }

    const deck = state.deckInstance;
    const setProps = deck.setProps.bind(deck) as (props: {
      viewState?: Record<string, DeckViewState>;
      initialViewState?: Record<string, DeckViewState>;
    }) => void;
    setProps({
      viewState: { main: nextViewState },
      initialViewState: { main: nextViewState }
    });
  }

  function consumePendingRestore(): void {
    pendingOrthographicRestore = null;
    persistenceRegistry.notifyChange('mapViewState', 'immediate');
  }

  function persistCurrentMapLibreViewState(
    priority: SavePriorityType = 'debounced'
  ): void {
    // The previous project's map keeps firing `moveend` (resize, rescale)
    // while the opened project loads: dropping the pending restore here
    // would lose the saved view.
    if (!state.map || !state.isMapLoaded || pendingMapLibreRestore) {
      return;
    }

    buildSerializedViewState();
    persistenceRegistry.notifyChange('mapViewState', priority);
  }

  function applyPendingMapLibreRestore(): boolean {
    if (!state.map || !state.isMapLoaded || !pendingMapLibreRestore) {
      return false;
    }

    const restore = pendingMapLibreRestore;
    pendingMapLibreRestore = null;
    // The saved zooms show the saved extent at the scale they were read at.
    const renderScale = readRenderScale(projectionContextGetter().renderScale);
    const zoomDelta =
      restore.renderScale !== undefined && renderScale !== undefined
        ? Math.log2(renderScale / restore.renderScale)
        : 0;
    const zoom = restore.zoom + zoomDelta;
    state.baseZoomLevel =
      (Number.isFinite(restore.baseZoom) && restore.baseZoom > 0
        ? restore.baseZoom
        : restore.zoom) + zoomDelta;
    applyMapZoomBounds();
    state.map.jumpTo({
      center: restore.center,
      zoom
    });
    markViewportManual();
    lastSerializedViewState = {
      zoom,
      center: restore.center,
      baseZoom: state.baseZoomLevel,
      ...(renderScale !== undefined && { renderScale })
    };
    updateZoomFromMap();
    return true;
  }

  function setSynchronizedViewportController(
    controller: SynchronizedViewportController | null
  ): void {
    synchronizedViewportController = controller;
  }

  function setOrthographicViewStateAdapter(
    adapter: OrthographicViewStateAdapter | null
  ): void {
    orthographicViewStateAdapter = adapter;
  }

  function zoomInLocal() {
    if (state.map) {
      markViewportManual();
      pendingMapLibreRestore = null;
      state.map.setZoom(
        nudgeMapZoomLevel(state.baseZoomLevel, state.map.getZoom(), 1)
      );
      return;
    }

    if (state.deckInstance) {
      markViewportManual();
      pendingOrthographicRestore = null;
      const newZoom = nudgeOrthographicZoomLevel(
        state.deckViewState.zoom,
        1,
        state.orthographicBaseZoom
      );
      state.deckViewState = resolveDeckViewState({ zoom: newZoom });
      applyDeckViewState();
      updateZoomFromMap();
      consumePendingRestore();
    }
  }

  function zoomIn() {
    if (synchronizedViewportController) {
      synchronizedViewportController.zoomIn();
      return;
    }

    zoomInLocal();
  }

  function zoomOutLocal() {
    if (state.map) {
      markViewportManual();
      pendingMapLibreRestore = null;
      state.map.setZoom(
        nudgeMapZoomLevel(state.baseZoomLevel, state.map.getZoom(), -1)
      );
      return;
    }

    if (state.deckInstance) {
      markViewportManual();
      pendingOrthographicRestore = null;
      const newZoom = nudgeOrthographicZoomLevel(
        state.deckViewState.zoom,
        -1,
        state.orthographicBaseZoom
      );
      state.deckViewState = resolveDeckViewState({ zoom: newZoom });
      applyDeckViewState();
      updateZoomFromMap();
      consumePendingRestore();
    }
  }

  function zoomOut() {
    if (synchronizedViewportController) {
      synchronizedViewportController.zoomOut();
      return;
    }

    zoomOutLocal();
  }

  function setZoomLocal(zoom: number) {
    if (state.map) {
      markViewportManual();
      pendingMapLibreRestore = null;
      state.map.setZoom(clampMapZoomLevel(state.baseZoomLevel, zoom));
      return;
    }

    if (state.deckInstance) {
      markViewportManual();
      pendingOrthographicRestore = null;
      state.deckViewState = resolveDeckViewState({ zoom });
      applyDeckViewState();
      updateZoomFromMap();
      consumePendingRestore();
    }
  }

  function setZoom(zoom: number) {
    if (synchronizedViewportController) {
      synchronizedViewportController.setZoom(zoom);
      return;
    }

    setZoomLocal(zoom);
  }

  function setZoomPercent(percent: number) {
    const zoom = state.map
      ? resolveMapZoomLevel(state.baseZoomLevel, percent)
      : resolveOrthographicZoomLevel(percent, state.orthographicBaseZoom);
    setZoom(zoom);
  }

  function centerOnDataPoint(dataLon: number, dataLat: number): void {
    if (state.map) {
      markViewportManual();
      pendingMapLibreRestore = null;
      state.map.jumpTo({ center: [dataLon, dataLat] });
      persistenceRegistry.notifyChange('mapViewState');
      return;
    }
    if (!state.deckInstance || !state.isMapLoaded) return;
    state.deckViewState = {
      ...state.deckViewState,
      target: dataToWorld([dataLon, dataLat, 0])
    };
    markViewportManual();
    pendingOrthographicRestore = null;
    applyDeckViewState();
    updateZoomFromMap();
    persistenceRegistry.notifyChange('mapViewState');
  }

  function resetZoomLocal() {
    if (state.map) {
      markViewportManual();
      pendingMapLibreRestore = null;
      mapLibreResetRevision += 1;
      return;
    }

    if (state.deckInstance) {
      markViewportManual();
      pendingOrthographicRestore = null;
      orthographicResetRevision += 1;
      state.deckViewState = resolveDeckViewState({
        zoom: state.orthographicBaseZoom,
        target: resolveBaseTarget()
      });
      applyDeckViewState();
      updateZoomFromMap();
      consumePendingRestore();
    }
  }

  function resetZoom() {
    if (synchronizedViewportController) {
      synchronizedViewportController.resetZoom();
      return;
    }

    resetZoomLocal();
  }

  function fitToOrthographicBounds(
    reason: ViewportFitReason | null = null
  ): void {
    if (!state.deckInstance || !state.isMapLoaded) return;

    let restoredViewApplied = false;

    if (pendingOrthographicRestore) {
      const ctx = projectionContextGetter();
      if (!ctx.referenceBbox) {
        return;
      }

      const { targetRatio } = pendingOrthographicRestore;
      const restoredTarget =
        targetRatio && isPlausibleTargetRatio(targetRatio)
          ? fromTargetRatio(targetRatio, ctx.referenceBbox)
          : pendingOrthographicRestore.target;
      if (
        !targetRatio &&
        !isPlausibleSerializedTarget(restoredTarget, ctx.referenceBbox)
      ) {
        pendingOrthographicRestore = null;
        lastSerializedViewState = null;
      } else {
        const scale =
          get_max_scale(
            ctx.fitSize ?? ctx.canvasSize,
            ctx.referenceBbox,
            ctx.fitPaddingPx
          ) * (ctx.renderScale ?? 1);
        if (scale === 0) {
          return;
        }

        setOrthographicBaseView(
          pendingOrthographicRestore.baseZoom ?? ORTHOGRAPHIC_MAP_BASE_ZOOM,
          pendingOrthographicRestore.baseTargetRatio
        );
        state.deckViewState = resolveDeckViewState({
          target: dataToWorld(restoredTarget),
          zoom: pendingOrthographicRestore.zoom
        });
        if (pendingOrthographicRestore.auto) {
          // The base view reproduces an automatic view at any later refit.
          markViewportAutoFit('restore');
          pendingOrthographicRestore = null;
        } else {
          markViewportManual();
        }
        restoredViewApplied = true;
      }
    }

    if (!restoredViewApplied) {
      state.deckViewState = resolveDeckViewState({
        target: resolveBaseTarget(),
        zoom: state.orthographicBaseZoom
      });
      if (reason) {
        markViewportAutoFit(reason);
      }
    }

    applyDeckViewState();
    updateZoomFromMap();
    buildSerializedViewState();
    persistenceRegistry.notifyChange('mapViewState');
  }

  function restoreFromSerialized(data: SerializedViewState | null): void {
    pendingOrthographicRestore = null;
    pendingMapLibreRestore = null;

    if (!data || typeof data !== 'object') {
      return;
    }

    const zoom =
      typeof data.zoom === 'number' && Number.isFinite(data.zoom)
        ? data.zoom
        : null;

    if (zoom == null) return;

    if (
      'center' in data &&
      Array.isArray(data.center) &&
      data.center.length >= 2 &&
      typeof data.center[0] === 'number' &&
      Number.isFinite(data.center[0]) &&
      typeof data.center[1] === 'number' &&
      Number.isFinite(data.center[1])
    ) {
      pendingMapLibreRestore = {
        zoom,
        center: [data.center[0], data.center[1]],
        baseZoom:
          typeof data.baseZoom === 'number' && Number.isFinite(data.baseZoom)
            ? data.baseZoom
            : zoom
      };
      const renderScale =
        'renderScale' in data ? readRenderScale(data.renderScale) : undefined;
      if (renderScale !== undefined) {
        pendingMapLibreRestore.renderScale = renderScale;
      }
      lastSerializedViewState = pendingMapLibreRestore;
      return;
    }

    const raw = 'target' in data ? data.target : undefined;
    const hasValidXY =
      Array.isArray(raw) &&
      raw.length >= 2 &&
      typeof raw[0] === 'number' &&
      Number.isFinite(raw[0]) &&
      typeof raw[1] === 'number' &&
      Number.isFinite(raw[1]);
    const target: [number, number, number] = hasValidXY
      ? [raw[0], raw[1], 0]
      : [0, 0, 0];

    const rawRatio = 'targetRatio' in data ? data.targetRatio : undefined;
    const targetRatio =
      Array.isArray(rawRatio) &&
      rawRatio.length >= 2 &&
      rawRatio.every((value) => typeof value === 'number')
        ? ([rawRatio[0], rawRatio[1]] as [number, number])
        : undefined;

    const baseZoom =
      'baseZoom' in data &&
      typeof data.baseZoom === 'number' &&
      Number.isFinite(data.baseZoom)
        ? data.baseZoom
        : undefined;
    const rawBaseRatio =
      'baseTargetRatio' in data ? data.baseTargetRatio : undefined;
    const baseTargetRatio =
      Array.isArray(rawBaseRatio) &&
      rawBaseRatio.length >= 2 &&
      rawBaseRatio.every((value) => typeof value === 'number')
        ? ([rawBaseRatio[0], rawBaseRatio[1]] as [number, number])
        : undefined;

    pendingOrthographicRestore = {
      zoom,
      target,
      ...(targetRatio && { targetRatio }),
      ...(baseZoom !== undefined && { baseZoom }),
      ...(baseTargetRatio && { baseTargetRatio }),
      ...('auto' in data && data.auto === true && { auto: true })
    };
    lastSerializedViewState = pendingOrthographicRestore;
  }

  function clearPersistedViewState(): void {
    pendingOrthographicRestore = null;
    pendingMapLibreRestore = null;
    lastSerializedViewState = null;
    state.deckViewState = { ...DEFAULT_DECK_VIEW_STATE };
    state.orthographicBaseZoom = ORTHOGRAPHIC_MAP_BASE_ZOOM;
    state.orthographicBaseTargetRatio = [0, 0];
    state.viewportFitMode = 'auto';
    state.viewportFitReason = null;

    if (state.deckInstance && state.isMapLoaded && !state.map) {
      applyDeckViewState();
    }

    updateZoomFromMap();
  }

  function reset() {
    state.map = null;
    state.deckOverlay = null;
    state.deckInstance = null;
    // The workspace viewport outlives the map engines: it registers and
    // clears its own element, so a map switch must not orphan it.
    state.isMapLoaded = false;
    state.zoomLevel = 100;
    state.baseZoomLevel = DEFAULT_MAP_BASE_ZOOM;
    state.deckViewState = { ...DEFAULT_DECK_VIEW_STATE };
    state.orthographicBaseZoom = ORTHOGRAPHIC_MAP_BASE_ZOOM;
    state.orthographicBaseTargetRatio = [0, 0];
    state.viewportFitMode = 'auto';
    state.viewportFitReason = null;
    synchronizedViewportController = null;
    orthographicViewStateAdapter = null;

    lastSerializedViewState = null;
  }

  return {
    get mapLibreResetRevision(): number {
      return mapLibreResetRevision;
    },
    get orthographicResetRevision(): number {
      return orthographicResetRevision;
    },
    get map() {
      return state.map;
    },
    get deckOverlay() {
      return state.deckOverlay;
    },
    get deckInstance() {
      return state.deckInstance;
    },
    get workspaceViewportElement() {
      return state.workspaceViewportElement;
    },
    get isMapLoaded() {
      return state.isMapLoaded;
    },
    get hasPendingRestore() {
      return (
        pendingOrthographicRestore !== null || pendingMapLibreRestore !== null
      );
    },
    get hasPendingOrthographicRestore() {
      return pendingOrthographicRestore !== null;
    },
    get hasPendingMapLibreRestore() {
      return pendingMapLibreRestore !== null;
    },
    get currentZoom(): number {
      if (state.map) {
        return state.map.getZoom();
      }
      return state.deckViewState.zoom;
    },
    get zoomLevel() {
      return state.zoomLevel;
    },
    get baseZoomLevel() {
      return state.baseZoomLevel;
    },
    get deckViewState() {
      return state.deckViewState;
    },
    get orthographicBaseZoom() {
      return state.orthographicBaseZoom;
    },
    get orthographicBaseTargetRatio() {
      return state.orthographicBaseTargetRatio;
    },
    get isViewportAutoFitManaged() {
      return state.viewportFitMode === 'auto';
    },
    get viewportFitMode() {
      return state.viewportFitMode;
    },
    get viewportFitReason() {
      return state.viewportFitReason;
    },
    setSynchronizedViewportController,
    setOrthographicViewStateAdapter,
    setMapInstance,
    setDeckOverlay,
    setDeckInstance,
    setWorkspaceViewportElement,
    setMapLoaded,
    getMapCanvas,
    getDeckMapBounds,
    getMapBounds,
    projectDataToViewportPx,
    unprojectViewportPxToData,
    panForResizedFrame,
    measureFramingScale,
    rescaleTargetFrom,
    rescaleMapLibreView,
    getMapZoom,
    getMapCenter,
    setBaseZoomLevel,
    updateZoomFromMap,
    markViewportAutoFit,
    markViewportManual,
    updateDeckViewState,
    setOrthographicBaseView,
    buildSerializedViewState,
    persistCurrentMapLibreViewState,
    applyPendingMapLibreRestore,
    zoomInLocal,
    zoomIn,
    zoomOutLocal,
    zoomOut,
    setZoomLocal,
    setZoom,
    setZoomPercent,
    resetZoomLocal,
    resetZoom,
    centerOnDataPoint,
    fitToOrthographicBounds,
    restoreFromSerialized,
    clearPersistedViewState,
    reset
  };
}

export const mapInstanceStore = createMapInstanceStore();

persistenceRegistry.register({
  key: 'mapViewState',
  serialize: () => mapInstanceStore.buildSerializedViewState(),
  deserialize: (data: unknown) =>
    mapInstanceStore.restoreFromSerialized(
      data as SerializedMapViewState | null
    ),
  reset: () => mapInstanceStore.clearPersistedViewState(),
  priority: 'debounced'
});
