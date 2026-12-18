import type { DeckProps, View } from '@deck.gl/core';
import { Deck, OrthographicView } from '@deck.gl/core';
import { MapboxOverlay } from '@deck.gl/mapbox';
import { CanvasContext, type Device } from '@luma.gl/core';
import type { IControl, StyleSpecification } from 'maplibre-gl';
import {
  AttributionControl,
  Map as MapLibreMap,
  ScaleControl,
  setWorkerUrl
} from 'maplibre-gl';
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import { basemapStyleStore } from '$lib/features/commons/stores/basemap-style.store.svelte';
import { EnvironmentUtils } from '$lib/features/commons/utils/environment.utils';
import { mapInstanceStore } from '$lib/features/commons/stores/map-instance.store.svelte';
import type { VisualizationConfig } from '$lib/features/commons/stores/visualization.store.svelte';
import { LogCategory, logger } from '$lib/features/commons/utils/logger';
import {
  BasemapStyle,
  DECK_CANVAS_ID,
  DECK_DEVICE_TYPE,
  DECK_VIEW_ID,
  getBasemapStyle
} from '../constants';
import { ViewMode } from '../constants/map.constants';
import { createClickHandler, createHoverHandler } from '../interactions';
import { mapProjectionStore } from '../stores/map-projection.store.svelte';
import {
  type DeckDebugMetrics,
  deckDebugStore
} from '../stores/deck-debug.store.svelte';
import { osmBasemapStore } from '../stores/osm-basemap.store.svelte';
import {
  DEFAULT_MAP_BASE_ZOOM,
  resolveMapZoomBounds,
  resolveOrthographicZoomBounds
} from '../utils/map-zoom.utils';
import { shouldUseMapLibreInterleaved } from '../utils/render-engine.utils';
import {
  getBrowserMaxRenderBufferSizePx,
  MIN_DEVICE_PIXEL_RATIO_TARGET,
  resolveMapRenderPixelRatio
} from '../utils/render-pixel-ratio.utils';
import type {
  DeckOrthographicViewStateMap,
  OrthographicMainViewState
} from '../types';

export type DeckInstance = Deck<View | View[] | null>;

setWorkerUrl(maplibreWorkerUrl);

interface OrthographicViewStateChangeParams {
  viewId: string;
  viewState: DeckOrthographicViewStateMap;
  interactionState: {
    inTransition?: boolean;
    isDragging?: boolean;
    isPanning?: boolean;
    isRotating?: boolean;
    isZooming?: boolean;
  };
  oldViewState?: DeckOrthographicViewStateMap;
}

export interface MapInitConfig {
  center: [number, number];
  zoom: number;
  minZoom: number;
  maxZoom: number;
}

export interface UseMapInitProps {
  onMapLoaded: () => void;
  onZoom: () => void;
  onMoveEnd: () => void;
  getActiveVisualizations?: () => VisualizationConfig[];
  onOrthographicViewStateChanged?: (
    target: [number, number, number],
    zoom: number
  ) => void;
}

export interface UseMapInitReturn {
  initialize: (container: HTMLDivElement, viewMode?: ViewMode) => void;
  destroy: () => void;
  switchToMapLibreMode: () => void;
  switchToOrthographicMode: () => void;
  setRenderPixelRatio: (pixelRatio: number) => void;
  readonly map: MapLibreMap | null;
  readonly deckOverlay: MapboxOverlay | null;
  readonly deckInstance: DeckInstance | null;
  readonly isMapLoaded: boolean;
  readonly viewMode: ViewMode;
}

const DEFAULT_MAP_ZOOM_BOUNDS = resolveMapZoomBounds(DEFAULT_MAP_BASE_ZOOM);
const DEFAULT_ORTHOGRAPHIC_ZOOM_BOUNDS = resolveOrthographicZoomBounds();
const DEFAULT_CONFIG: MapInitConfig = {
  center: [0, 20],
  zoom: DEFAULT_MAP_BASE_ZOOM,
  minZoom: DEFAULT_MAP_ZOOM_BOUNDS.minZoom,
  maxZoom: DEFAULT_MAP_ZOOM_BOUNDS.maxZoom
};

const ORTHOGRAPHIC_VIEW = new OrthographicView({
  id: DECK_VIEW_ID,
  flipY: false
});
const DEFAULT_RENDER_PIXEL_RATIO = 1;
const IS_DEV = import.meta.env.DEV;

function isDeckDebugEnabled(): boolean {
  return IS_DEV || EnvironmentUtils.isPreproduction();
}

function getInitialRenderPixelRatio(): number {
  if (typeof window === 'undefined') {
    return DEFAULT_RENDER_PIXEL_RATIO;
  }
  const reportedDevicePixelRatio =
    window.devicePixelRatio || DEFAULT_RENDER_PIXEL_RATIO;
  const maxViewportDimension = Math.max(
    window.innerWidth || 0,
    window.innerHeight || 0
  );
  return resolveMapRenderPixelRatio(
    Math.max(reportedDevicePixelRatio, MIN_DEVICE_PIXEL_RATIO_TARGET),
    1,
    maxViewportDimension,
    getBrowserMaxRenderBufferSizePx()
  );
}

let hasPatchedLumaCanvasContext = false;
let hasWebGL2Support: boolean | null = null;

export function supportsWebGL2(): boolean {
  if (hasWebGL2Support !== null) {
    return hasWebGL2Support;
  }

  if (typeof document === 'undefined') {
    hasWebGL2Support = false;
    return hasWebGL2Support;
  }

  try {
    const canvas = document.createElement('canvas');
    hasWebGL2Support = Boolean(canvas.getContext('webgl2'));
  } catch {
    hasWebGL2Support = false;
  }

  return hasWebGL2Support;
}

export function patchLumaCanvasContextResizeGuard(): void {
  if (hasPatchedLumaCanvasContext) {
    return;
  }

  const prototype = CanvasContext?.prototype as
    | {
        getMaxDrawingBufferSize?: () => [number, number];
      }
    | undefined;

  if (!prototype || typeof prototype.getMaxDrawingBufferSize !== 'function') {
    return;
  }

  hasPatchedLumaCanvasContext = true;

  prototype.getMaxDrawingBufferSize = function (this: {
    device?: { limits?: { maxTextureDimension2D?: number } };
    canvas?: { width?: number; height?: number };
  }): [number, number] {
    const maxTextureDimension = this.device?.limits?.maxTextureDimension2D;

    if (
      typeof maxTextureDimension === 'number' &&
      Number.isFinite(maxTextureDimension) &&
      maxTextureDimension > 0
    ) {
      return [maxTextureDimension, maxTextureDimension];
    }

    const fallbackWidth = Math.max(1, Math.floor(this.canvas?.width ?? 1));
    const fallbackHeight = Math.max(1, Math.floor(this.canvas?.height ?? 1));
    const fallback = Math.max(fallbackWidth, fallbackHeight);

    return [fallback, fallback];
  };
}

export function createDeckWithDeferredResizeObserver(
  deckFactory: () => DeckInstance
): DeckInstance {
  if (typeof window === 'undefined' || typeof ResizeObserver === 'undefined') {
    return deckFactory();
  }

  const globalWindow = window as unknown as Window &
    typeof globalThis & {
      ResizeObserver: typeof ResizeObserver;
    };
  const nativeDescriptor = Object.getOwnPropertyDescriptor(
    globalWindow,
    'ResizeObserver'
  );
  const NativeResizeObserver = globalWindow.ResizeObserver;
  type ResizeObserverCtor = new (
    callback: ResizeObserverCallback
  ) => ResizeObserver;

  const DeferredResizeObserver: ResizeObserverCtor = function (
    this: ResizeObserver,
    callback: ResizeObserverCallback
  ): ResizeObserver {
    return new NativeResizeObserver((entries, observer) => {
      queueMicrotask(() => callback(entries, observer));
    });
  } as unknown as ResizeObserverCtor;

  DeferredResizeObserver.prototype = NativeResizeObserver.prototype;

  try {
    Object.defineProperty(globalWindow, 'ResizeObserver', {
      configurable: true,
      writable: true,
      value: DeferredResizeObserver
    });
    return deckFactory();
  } catch {
    return deckFactory();
  } finally {
    if (nativeDescriptor) {
      Object.defineProperty(globalWindow, 'ResizeObserver', nativeDescriptor);
    } else {
      Object.defineProperty(globalWindow, 'ResizeObserver', {
        configurable: true,
        writable: true,
        value: NativeResizeObserver
      });
    }
  }
}

interface ResizableCanvasContext {
  canvas: { clientWidth?: number; clientHeight?: number };
  cssWidth: number;
  cssHeight: number;
  device: { props: { onResize: (context: unknown, info: unknown) => void } };
  getDevicePixelSize: () => [number, number];
  _getDevicePixelSizeFromCSSSize: (
    width: number,
    height: number
  ) => { devicePixelWidth: number; devicePixelHeight: number };
  _setDevicePixelSize: (size: {
    devicePixelWidth: number;
    devicePixelHeight: number;
  }) => void;
  _updateDrawingBufferSize: () => void;
}

/**
 * luma.gl learns a canvas's new size from a ResizeObserver, which reports
 * after the next animation frame has rendered: that frame draws the new view
 * into the old drawing buffer and the map jumps. Applying the laid-out size
 * right away, as the observer would, keeps view and buffer in step; the
 * observer's later report then finds nothing to change.
 */
export function syncDeckCanvasSize(deck: DeckInstance | null): void {
  const device = (deck as unknown as { device?: Device } | null)?.device;
  const context = device?.getDefaultCanvasContext() as unknown as
    ResizableCanvasContext | undefined;
  const width = context?.canvas.clientWidth;
  const height = context?.canvas.clientHeight;
  if (!context || !width || !height) return;
  if (width === context.cssWidth && height === context.cssHeight) return;

  const oldPixelSize = context.getDevicePixelSize();
  context.cssWidth = width;
  context.cssHeight = height;
  context._setDevicePixelSize(
    context._getDevicePixelSizeFromCSSSize(width, height)
  );
  context._updateDrawingBufferSize();
  context.device.props.onResize(context, { oldPixelSize });
}

export function useMapInit(props: UseMapInitProps): UseMapInitReturn {
  const {
    onMapLoaded,
    onZoom,
    onMoveEnd,
    getActiveVisualizations,
    onOrthographicViewStateChanged
  } = props;
  patchLumaCanvasContextResizeGuard();

  let map = $state<MapLibreMap | null>(null);
  let deckOverlay = $state<MapboxOverlay | null>(null);
  let deckInstance = $state<DeckInstance | null>(null);
  let deckDevice: Device | null = null;
  let orthographicFallbackCanvas = $state<HTMLCanvasElement | null>(null);
  let isMapLoaded = $state(false);
  let renderPixelRatio = $state(getInitialRenderPixelRatio());
  const maxRenderBufferSizePx = getBrowserMaxRenderBufferSizePx();
  const shouldUseMapLibre = shouldUseMapLibreInterleaved({
    requiresMapLibre: basemapStyleStore.requiresMapLibre,
    hasOSMBasemap: osmBasemapStore.isActive
  });
  const initialViewMode: ViewMode = shouldUseMapLibre
    ? ViewMode.MAPLIBRE
    : ViewMode.ORTHOGRAPHIC;
  let currentViewMode = $state<ViewMode>(initialViewMode);
  let containerRef = $state<HTMLDivElement | null>(null);

  function syncDeckDebugState(viewMode: ViewMode, clearMetrics = false): void {
    if (!isDeckDebugEnabled()) {
      return;
    }

    deckDebugStore.setViewMode(viewMode);

    if (clearMetrics) {
      deckDebugStore.setMetrics(null);
    }
  }

  function handleDeckMetrics(metrics: DeckDebugMetrics): void {
    if (!isDeckDebugEnabled()) {
      return;
    }

    deckDebugStore.setViewMode(currentViewMode);
    deckDebugStore.setMetrics(metrics);
  }

  function ensureOrthographicFallbackCanvas(
    container: HTMLDivElement
  ): HTMLCanvasElement {
    const staleCanvases = container.querySelectorAll(
      'canvas#deckgl-overlay'
    ) as NodeListOf<HTMLCanvasElement>;
    for (const staleCanvas of staleCanvases) {
      if (staleCanvas !== orthographicFallbackCanvas) {
        staleCanvas.remove();
      }
    }

    if (
      orthographicFallbackCanvas &&
      orthographicFallbackCanvas.parentElement === container
    ) {
      return orthographicFallbackCanvas;
    }

    orthographicFallbackCanvas?.remove();

    const fallbackCanvas = document.createElement('canvas');
    fallbackCanvas.id = DECK_CANVAS_ID;
    fallbackCanvas.width = Math.max(1, container.clientWidth || 800);
    fallbackCanvas.height = Math.max(1, container.clientHeight || 600);
    Object.assign(fallbackCanvas.style, {
      position: 'absolute',
      inset: '0',
      width: '100%',
      height: '100%',
      pointerEvents: 'none'
    });

    container.appendChild(fallbackCanvas);
    orthographicFallbackCanvas = fallbackCanvas;

    return fallbackCanvas;
  }

  function removeOrthographicFallbackCanvas(): void {
    if (orthographicFallbackCanvas) {
      orthographicFallbackCanvas.remove();
      orthographicFallbackCanvas = null;
    }
  }

  function normalizeRenderPixelRatio(pixelRatio: number): number {
    return Number.isFinite(pixelRatio) && pixelRatio > 0
      ? pixelRatio
      : DEFAULT_RENDER_PIXEL_RATIO;
  }

  function setRenderPixelRatio(pixelRatio: number): void {
    const nextPixelRatio = normalizeRenderPixelRatio(pixelRatio);

    if (Math.abs(renderPixelRatio - nextPixelRatio) < 0.001) {
      return;
    }

    renderPixelRatio = nextPixelRatio;
    syncDeckDebugState(currentViewMode);

    if (currentViewMode === ViewMode.ORTHOGRAPHIC && deckInstance) {
      deckInstance.setProps({ useDevicePixels: nextPixelRatio });
      deckInstance.redraw('pageZoomPixelRatio');

      requestAnimationFrame(() => {
        if (deckInstance) {
          deckInstance.redraw('pageZoomPixelRatioFrame');
        }
      });

      return;
    }

    if (currentViewMode === ViewMode.MAPLIBRE && map) {
      map.setPixelRatio(nextPixelRatio);
      map.triggerRepaint();

      requestAnimationFrame(() => {
        map?.triggerRepaint();
      });
    }
  }

  function initializeOrthographic(container: HTMLDivElement): void {
    containerRef = container;
    isMapLoaded = false;
    removeOrthographicFallbackCanvas();

    syncDeckDebugState(ViewMode.ORTHOGRAPHIC, true);

    if (!supportsWebGL2()) {
      ensureOrthographicFallbackCanvas(container);
      deckInstance = null;
      currentViewMode = ViewMode.ORTHOGRAPHIC;
      isMapLoaded = true;
      mapInstanceStore.setDeckInstance(null);
      mapInstanceStore.setMapLoaded(true);
      onMapLoaded();
      return;
    }

    const handleViewStateChange = ({
      viewState,
      interactionState
    }: OrthographicViewStateChangeParams): OrthographicMainViewState => {
      const vs: OrthographicMainViewState =
        (viewState as unknown as DeckOrthographicViewStateMap).main ??
        (viewState as unknown as OrthographicMainViewState);

      const isUserInteraction =
        interactionState.isDragging ||
        interactionState.isPanning ||
        interactionState.isZooming;

      mapInstanceStore.updateDeckViewState(
        { target: vs.target, zoom: vs.zoom },
        isUserInteraction
      );

      if (onOrthographicViewStateChanged && isUserInteraction) {
        onOrthographicViewStateChanged(vs.target, vs.zoom);
      }

      onZoom();
      return viewState as unknown as OrthographicMainViewState;
    };
    const hoverHandler = createHoverHandler(getActiveVisualizations);
    const clickHandler = createClickHandler(getActiveVisualizations);

    const orthographicDeck = createDeckWithDeferredResizeObserver(
      () =>
        new Deck({
          parent: container,
          deviceProps: {
            type: DECK_DEVICE_TYPE,
            // The translucent text halo writes each pixel once through the stencil.
            webgl: { stencil: true },
            debugGPUTime: isDeckDebugEnabled()
          },
          useDevicePixels: renderPixelRatio,
          views: [ORTHOGRAPHIC_VIEW],
          initialViewState: {
            main: {
              target: [0, 0, 0],
              zoom: 0,
              minZoom: DEFAULT_ORTHOGRAPHIC_ZOOM_BOUNDS.minZoom,
              maxZoom: DEFAULT_ORTHOGRAPHIC_ZOOM_BOUNDS.maxZoom
            }
          },
          width: '100%',
          height: '100%',
          controller: { doubleClickZoom: false },
          layers: [],
          onDeviceInitialized: (device) => {
            deckDevice = device;
          },
          onHover: hoverHandler,
          onClick: clickHandler,
          onViewStateChange: handleViewStateChange as DeckProps<
            [OrthographicView]
          >['onViewStateChange'],
          _onMetrics: isDeckDebugEnabled() ? handleDeckMetrics : null,
          onLoad: () => {
            if (deckInstance !== orthographicDeck) {
              return;
            }

            isMapLoaded = true;
            mapInstanceStore.setMapLoaded(true);
            onMapLoaded();
          },
          onError: (error, layer) => {
            logger.error(
              'Deck.gl standalone render engine runtime error',
              LogCategory.MAP,
              {
                error,
                layerId: layer?.id
              }
            );
          },
          onResize: () => {
            syncDeckDebugState(currentViewMode);
          }
        })
    );

    deckInstance = orthographicDeck;
    currentViewMode = ViewMode.ORTHOGRAPHIC;
    mapInstanceStore.setDeckInstance(orthographicDeck);
    if (isDeckDebugEnabled()) {
      (window as unknown as Record<string, unknown>).__deck = orthographicDeck;
    }
  }

  let mapEventSubscriptions: Array<{ unsubscribe: () => void }> = [];

  function initializeMapLibre(
    container: HTMLDivElement,
    config: MapInitConfig = DEFAULT_CONFIG
  ): void {
    const style = basemapStyleStore.selectedStyleUrl;

    containerRef = container;
    currentViewMode = ViewMode.MAPLIBRE;
    removeOrthographicFallbackCanvas();
    syncDeckDebugState(ViewMode.MAPLIBRE, true);

    map = new MapLibreMap({
      container,
      style,
      center: config.center,
      zoom: config.zoom,
      minZoom: config.minZoom,
      maxZoom: config.maxZoom,
      pitch: 0,
      bearing: 0,
      interactive: true,
      scrollZoom: true,
      dragPan: true,
      dragRotate: false,
      doubleClickZoom: true,
      touchZoomRotate: true,
      pixelRatio: renderPixelRatio,
      maxCanvasSize: [maxRenderBufferSizePx, maxRenderBufferSizePx],
      canvasContextAttributes: { preserveDrawingBuffer: true },
      cancelPendingTileRequestsWhileZooming: true,
      attributionControl: false
    });

    map.on('load', () => {
      if (!map) return;

      const hoverHandler = createHoverHandler(getActiveVisualizations);
      const clickHandler = createClickHandler(getActiveVisualizations);

      deckOverlay = new MapboxOverlay({
        interleaved: true,
        layers: [],
        onHover: hoverHandler,
        onClick: clickHandler,
        _onMetrics: isDeckDebugEnabled() ? handleDeckMetrics : null
      } as DeckProps);

      map.addControl(deckOverlay as IControl);
      map.addControl(
        new ScaleControl({ maxWidth: 100, unit: 'metric' }),
        'bottom-left'
      );
      // Le crédit des fournisseurs de tuiles est obligatoire dès qu'une tuile est
      // affichée. À droite il recouvrirait les mentions de l'habillage : on
      // l'empile au-dessus de l'échelle, dans le coin que l'habillage laisse libre.
      map.addControl(new AttributionControl({ compact: true }), 'bottom-left');

      map.setProjection({ type: mapProjectionStore.projection });

      isMapLoaded = true;
      mapInstanceStore.setMapInstance(map);
      mapInstanceStore.setDeckOverlay(deckOverlay);
      mapInstanceStore.setMapLoaded(true);
      if (isDeckDebugEnabled()) {
        (window as unknown as Record<string, unknown>).__maplibreMap = map;
        (window as unknown as Record<string, unknown>).__deck = deckOverlay;
      }

      onMapLoaded();

      requestAnimationFrame(() => {
        map?.resize();
      });
    });

    let errorFallbackApplied = false;
    map.on('error', (e) => {
      if (isMapLoaded) return;

      logger.error(
        'MapLibre error, falling back to blank style',
        LogCategory.MAP,
        e
      );
      if (!errorFallbackApplied && map) {
        errorFallbackApplied = true;
        map.setStyle(
          getBasemapStyle(BasemapStyle.BLANK_WHITE) as StyleSpecification
        );
      }
    });

    mapEventSubscriptions.push(
      map.on('resize', () => {
        syncDeckDebugState(currentViewMode);
      }),
      map.on('zoom', onZoom),
      map.on('moveend', onMoveEnd),
      map.on('zoomend', onMoveEnd)
    );
  }

  function initialize(
    container: HTMLDivElement,
    viewMode: ViewMode = ViewMode.ORTHOGRAPHIC
  ): void {
    if (viewMode === ViewMode.ORTHOGRAPHIC) {
      initializeOrthographic(container);
    } else {
      initializeMapLibre(container);
    }
  }

  function switchToMapLibreMode(): void {
    if (currentViewMode === ViewMode.MAPLIBRE || !containerRef) {
      return;
    }

    destroy();
    initializeMapLibre(containerRef);
  }

  function switchToOrthographicMode(): void {
    if (currentViewMode === ViewMode.ORTHOGRAPHIC || !containerRef) {
      return;
    }

    destroy();
    initializeOrthographic(containerRef);
  }

  function destroy(): void {
    const mapToRemove = map;
    const overlayToClean = deckOverlay;
    const deckToFinalize = deckInstance;
    // The overlay's Deck draws through a luma device built on MapLibre's
    // context, which deck.gl hangs on the map and drops when finalized.
    const overlayDevice =
      (
        mapToRemove as unknown as {
          __deck?: { device?: Device } | null;
        } | null
      )?.__deck?.device ?? null;
    map = null;
    deckInstance = null;
    deckOverlay = null;
    isMapLoaded = false;

    for (const sub of mapEventSubscriptions) {
      try {
        sub.unsubscribe();
      } catch {
        // Ignore — subscription may already be detached
      }
    }
    mapEventSubscriptions = [];

    if (overlayToClean) {
      try {
        // Finalize while MapLibre still owns a valid transform and canvas.
        // Clearing props schedules a repaint that can outlive map.remove().
        overlayToClean.finalize();
      } catch (error) {
        logger.error(
          'Failed to finalize MapLibre Deck overlay',
          LogCategory.MAP,
          error
        );
      }
    }
    if (mapToRemove) {
      mapToRemove.remove();
    }
    if (overlayDevice) {
      // Same leak as the standalone device below: without this, the device's
      // devicePixelRatio listener keeps every removed MapLibre map alive.
      try {
        overlayDevice.getDefaultCanvasContext().destroy();
      } catch (error) {
        logger.error(
          'Failed to destroy the MapLibre overlay canvas context',
          LogCategory.MAP,
          error
        );
      }
    }
    if (deckToFinalize) {
      try {
        deckToFinalize.finalize();
      } catch (error) {
        logger.error(
          'Failed to finalize Deck instance',
          LogCategory.MAP,
          error
        );
      }
    }
    const deviceToDestroy = deckDevice;
    deckDevice = null;
    if (deviceToDestroy) {
      // Deck.finalize() and Device.destroy() both skip CanvasContext.destroy(), leaking every Deck via luma's devicePixelRatio matchMedia listener.
      try {
        deviceToDestroy.getDefaultCanvasContext().destroy();
      } catch (error) {
        logger.error(
          'Failed to destroy Deck canvas context',
          LogCategory.MAP,
          error
        );
      }
      try {
        deviceToDestroy.destroy();
      } catch (error) {
        logger.error(
          'Failed to destroy Deck GPU device',
          LogCategory.MAP,
          error
        );
      }
      // luma.gl's destroy() keeps the WebGL context: its drawing buffer would
      // stay in memory until the garbage collector reclaims the canvas, often
      // several projects later. Lose it now, as MapLibre does in remove().
      try {
        (
          deviceToDestroy as unknown as { handle?: WebGL2RenderingContext }
        ).handle
          ?.getExtension('WEBGL_lose_context')
          ?.loseContext();
      } catch (error) {
        logger.error(
          'Failed to release the Deck WebGL context',
          LogCategory.MAP,
          error
        );
      }
    }
    removeOrthographicFallbackCanvas();
    mapInstanceStore.reset();
    if (isDeckDebugEnabled()) {
      const debugWindow = window as unknown as Record<string, unknown>;
      delete debugWindow.__maplibreMap;
      delete debugWindow.__deck;
      deckDebugStore.clear();
    }
  }

  return {
    initialize,
    destroy,
    switchToMapLibreMode,
    switchToOrthographicMode,
    setRenderPixelRatio,
    get map() {
      return map;
    },
    get deckOverlay() {
      return deckOverlay;
    },
    get deckInstance() {
      return deckInstance;
    },
    get isMapLoaded() {
      return isMapLoaded;
    },
    get viewMode() {
      return currentViewMode;
    }
  };
}
