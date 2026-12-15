<script lang="ts">
  import 'maplibre-gl/dist/maplibre-gl.css';
  import type { Table as ArrowTable } from 'apache-arrow/Arrow';
  import { SkeletonPlaceholder } from 'carbon-components-svelte';
  import { Matrix4 } from '@math.gl/core';
  import type { LngLatBoundsLike, Map as MapLibreMap } from 'maplibre-gl';
  import { onDestroy, onMount, untrack } from 'svelte';
  import { fade } from 'svelte/transition';
  import { getLocale } from '$lib/paraglide/runtime';
  import { basemapStyleStore } from '../../commons/stores/basemap-style.store.svelte';
  import {
    BasemapStyle,
    getBasemapViewportPreset
  } from '../constants/basemap-styles';
  import { screenPxToData } from '../utils/map-anchor-projection.utils';
  import { hslToHex } from '../../commons/utils/color-utils';
  import {
    mapInstanceStore,
    type ViewportFitReason
  } from '../../commons/stores/map-instance.store.svelte';
  import { datasetsStore } from '../../commons/stores/datasets.store.svelte';
  import { projectStore } from '../../commons/stores/project.store.svelte';
  import {
    getTextPrimitive,
    visualizationStore
  } from '../../commons/stores/visualization.store.svelte';
  import { ViewMode } from '../constants/map.constants';
  import { MAP_TIMING } from '../constants/timing.constants';
  import {
    syncDeckCanvasSize,
    useLabelEditing,
    useMapBasemap,
    useMapBounds,
    useMapInit,
    useMapLayers,
    useMapReferenceBasemap,
    useMapState
  } from '../hooks';
  import { calculateBoundsFromGeoArrow } from '../core';
  import {
    basemapService,
    getPreferredBasemapFile
  } from '../services/basemap.service.svelte';
  import { basemapLayersStore } from '../stores/basemap-layers.store.svelte';
  import { basemapAuxLayersStore } from '../stores/basemap-aux-layers.store.svelte';
  import { fontAssetsStore } from '$lib/features/commons/stores/font-assets.store.svelte';
  import { mapHighlightStore } from '../stores/map-highlight.store.svelte';
  import { joinControlStore } from '../stores/join-control.store.svelte';
  import { labelLayoutStore } from '../stores/label-layout.store.svelte';
  import { labelPlacementViewStore } from '../stores/label-placement-view.store.svelte';
  import { pageItemObstaclesStore } from '../stores/page-item-obstacles.store.svelte';
  import LabelHoverFrame from './label-hover-frame.svelte';
  import LabelTextEditor from './label-text-editor.svelte';
  import { osmBasemapStore } from '../stores/osm-basemap.store.svelte';
  import {
    buildDatasetPreviewScopeId,
    rowScopeStore
  } from '../stores/row-scope.store.svelte';
  import { selectRowsInScope } from '../utils/arrow-filter.utils';
  import { projectionStore } from '../stores/projection.store.svelte';
  import { mapProjectionStore } from '../stores/map-projection.store.svelte';
  import { mapLoadingStore } from '../stores/map-loading.store.svelte';
  import { mapRevealStore } from '../stores/map-reveal.store.svelte';
  import { globalState } from '$lib/features/commons/stores/global.svelte';
  import { zoomModeStore } from '$lib/features/commons/stores/zoom-mode.store.svelte';
  import { ToolbarStep } from '$lib/features/commons/types/global';
  import { resolveLayoutSizingTokens } from '$lib/features/commons/utils/layout-sizing.utils';
  import type {
    BBox,
    DeckMapProps,
    DeckOrthographicViewStateMap
  } from '../types';
  import {
    arePageInsetsEqual,
    arePageInsetsWithin,
    DEFAULT_PAGE_COLOR,
    formatActions,
    getFormatLayoutSizingContext,
    getFormatState,
    getLastPageResize,
    getMapFrameEditId,
    resolvePageInsetBox
  } from '$lib/features/step-toolbar/tools/format';
  import { getSimplificationState } from '$lib/features/step-toolbar/tools/simplification';
  import {
    buildProjectionRenderKey,
    getProjectionState
  } from '$lib/features/step-toolbar/tools/projections';
  import { layerOrderStore } from '$lib/features/step-toolbar/tools/layers/layer-order.store.svelte';
  import {
    hasPendingWorkerParse,
    trackWorkerParseVersion
  } from '../utils/worker-parse.svelte';
  import { duckDBOrchestrator } from '$lib/features/duckdb/orchestrator/orchestrator.svelte';
  import { annotationsActions } from '$lib/features/step-toolbar/tools/annotations';
  import {
    ColorBlindnessFilterDefs,
    getColorBlindnessMatrix,
    getColorBlindnessState,
    isColorBlindnessActive,
    resolveColorBlindnessPageFilter
  } from '$lib/features/step-toolbar/tools/color-blindness';
  import {
    resolveOrthographicProjectionFitBbox,
    shouldUseBasemapReferenceInOrthographicView
  } from '../utils/orthographic-reference.utils';
  import { getMainlandBboxForBasemap } from '../utils/geoarrow-stream-bridge.utils';
  import { resolveActiveBasemapMetadata } from '../utils/basemap-metadata-resolution.utils';
  import { resolveUserProjectionOverride } from '../utils/user-projection.utils';
  import {
    measureDrawnExtent,
    withCompositeLayoutExtent,
    resolveDrawnMapView,
    resolveFittedMapFrame
  } from '../utils/map-frame.utils';
  import {
    resolveOrthographicBasemapReferenceState as resolveSharedOrthographicBasemapReferenceState,
    resolveOrthographicReferenceState as resolveSharedOrthographicReferenceState,
    resolveOrthographicRenderedDatasetBounds,
    resolveOrthographicRenderProjection,
    toBboxFromOrthographicBounds,
    toOrthographicBounds
  } from '../utils/orthographic-render-resolution.utils';
  import {
    getBrowserMaxRenderBufferSizePx,
    resolveMapRenderPixelRatio
  } from '../utils/render-pixel-ratio.utils';
  import { resolveOrthographicZoomBounds } from '../utils/map-zoom.utils';
  import { shouldUseMapLibreInterleaved } from '../utils/render-engine.utils';
  import {
    type OrthographicInteractiveDeck,
    syncMapLibreInteractionMode,
    syncOrthographicInteractionMode
  } from '../utils/map-interaction-mode.utils';
  import type { ProjectionLike } from '@ateliercartographie/geoarrow-deck-stream';
  import AnnotationOverlay from './annotation-overlay.svelte';
  import GeoIndicationsOverlay from './geo-indications-overlay.svelte';
  import LegendOverlay from './legend-overlay.svelte';
  import PageGridOverlay from './page-grid-overlay.svelte';
  import PageGuidesOverlay from './page-guides-overlay.svelte';
  import TooltipBubble from '$lib/features/commons/components/carbon/tooltip-bubble.svelte';
  import { motionDuration } from '$lib/features/commons/utils/step-transition.svelte';
  import * as m from '$lib/paraglide/messages';
  import { showInfo } from '$lib/features/commons/utils/notification.utils.svelte';

  let {
    tables,
    densityTables,
    splitData,
    dataVersion = 0,
    width,
    height,
    logicalWidth = width,
    logicalHeight = height,
    displayScale = 1,
    onReady,
    forcedVisualizationIds,
    onMoveSync,
    syncViewState,
    showLegendOverlay = true,
    showGeoIndicationsOverlay = true,
    showAnnotationOverlay = true,
    isFacetCell = false
  }: DeckMapProps = $props();

  const hasData = $derived(tables.size > 0);
  const fmtState = $derived(getFormatState());
  const formatColor = $derived(
    typeof fmtState.color === 'object' && fmtState.color
      ? fmtState.color
      : DEFAULT_PAGE_COLOR
  );
  const pageBackgroundColor = $derived(
    hslToHex(formatColor.hue, formatColor.saturation, formatColor.lightness)
  );
  const pageMargins = $derived(fmtState.margins);
  const mapFrame = $derived(fmtState.mapFrame);
  const layoutSizingTokens = $derived(
    resolveLayoutSizingTokens(getFormatLayoutSizingContext(fmtState))
  );
  const logicalMapViewportFitPaddingPx = $derived(
    layoutSizingTokens.mapViewport.fitPaddingPx
  );
  const pageDisplayScale = $derived(
    Number.isFinite(displayScale) && displayScale > 0 ? displayScale : 1
  );
  const pageSize = $derived({ width: logicalWidth, height: logicalHeight });
  const renderedMarginBox = $derived(
    resolvePageInsetBox(pageSize, pageMargins, pageDisplayScale)
  );
  const renderedMapFrameBox = $derived(
    resolvePageInsetBox(pageSize, mapFrame, pageDisplayScale)
  );
  const mapViewportFitPaddingPx = $derived(
    logicalMapViewportFitPaddingPx * pageDisplayScale
  );
  const showPageGrid = $derived(
    fmtState.gridEnabled &&
      (globalState.selectedStep === ToolbarStep.Styling ||
        globalState.isMapExporting)
  );
  const isDataStep = $derived(
    globalState.selectedStep === ToolbarStep.Data && !globalState.isMapExporting
  );
  const isStylingMode = $derived(
    globalState.selectedStep === ToolbarStep.Styling ||
      globalState.isMapExporting
  );
  const logicalMapCanvasWidth = $derived(
    Math.max(1, logicalWidth - mapFrame.left - mapFrame.right)
  );
  const logicalMapCanvasHeight = $derived(
    Math.max(1, logicalHeight - mapFrame.top - mapFrame.bottom)
  );
  const mapCanvasWidth = $derived(renderedMapFrameBox.width);
  const mapCanvasHeight = $derived(renderedMapFrameBox.height);
  const mapStageStyle = $derived(
    `left: ${renderedMapFrameBox.left}px; top: ${renderedMapFrameBox.top}px; width: ${mapCanvasWidth}px; height: ${mapCanvasHeight}px;`
  );
  // Layout items are placed in the area the page margins leave, not in the
  // map frame.
  const layoutStageStyle = $derived(
    `left: ${renderedMarginBox.left}px; top: ${renderedMarginBox.top}px; width: ${renderedMarginBox.width}px; height: ${renderedMarginBox.height}px;`
  );
  const renderModelMatrix = $derived.by(() => {
    const modelMatrix = projectionStore.modelMatrix;
    if (!modelMatrix) {
      return null;
    }

    return new Matrix4()
      .scale([pageDisplayScale, pageDisplayScale, 1])
      .multiplyRight(modelMatrix);
  });
  const pageStyle = $derived(
    `background-color: ${pageBackgroundColor}; width: ${width}px; height: ${height}px;`
  );
  const mapCanvasStyle = $derived.by(() => {
    return `background-color: ${pageBackgroundColor};`;
  });
  const maxRenderBufferSizePx = $derived(getBrowserMaxRenderBufferSizePx());
  const renderPixelRatio = $derived.by(() => {
    const resolvedPixelRatio = resolveMapRenderPixelRatio(
      typeof window !== 'undefined' ? window.devicePixelRatio : 1,
      1,
      Math.max(mapCanvasWidth, mapCanvasHeight),
      maxRenderBufferSizePx
    );

    return isFacetCell
      ? Math.min(
          resolvedPixelRatio,
          MAP_TIMING.FACET_CELL_RENDER_PIXEL_RATIO_MAX
        )
      : resolvedPixelRatio;
  });
  const firstTable = $derived(
    tables.size > 0 ? tables.values().next().value : null
  );
  const firstDatasetId = $derived(
    tables.size > 0 ? tables.keys().next().value : undefined
  );
  const sourceFileCount = $derived(
    projectStore.currentProject?.data?.sourceFiles?.length ?? 0
  );

  const colorBlindnessState = $derived(getColorBlindnessState());
  const colorBlindnessMatrix = $derived(
    isColorBlindnessActive(colorBlindnessState)
      ? getColorBlindnessMatrix(colorBlindnessState.simulationType)
      : null
  );
  const colorBlindnessFilterStyle = $derived(
    resolveColorBlindnessPageFilter(
      colorBlindnessMatrix,
      globalState.isMapExporting
    )
  );
  const visibleVisualizations = $derived.by(() => {
    void visualizationStore.version;

    return globalState.selectedStep === ToolbarStep.Data
      ? globalState.isMapExporting
        ? visualizationStore.activeVisualizations
        : []
      : visualizationStore.activeVisualizations;
  });

  let mapContainer = $state<HTMLDivElement | undefined>(undefined);
  let hasCalledOnReady = $state(false);
  let initStartTime = $state<number>(Date.now());
  let maxWaitTimeoutId: ReturnType<typeof setTimeout> | null = null;
  let worldBaseTable = $state.raw<ArrowTable | null>(null);
  let resizeTimeoutId: ReturnType<typeof setTimeout> | null = null;
  let isSwitchingViewMode = $state(false);
  let pendingLayerUpdate = $state(false);
  let waitingForStyleIdle = false;
  let layerUpdateTimeoutId: ReturnType<typeof setTimeout> | null = null;

  let previousDatasetCount = 0;
  let pendingViewReset = false;
  let pendingOrthographicFit = $state(false);
  let pendingOrthographicFitReason = $state<ViewportFitReason>('dataset');
  let pendingMapLibreViewportPreset = $state<{
    bounds: LngLatBoundsLike;
  } | null>(null);
  let pendingViewportAutoRefitReason = $state<ViewportFitReason | null>(null);
  let lastMapViewportSnapshot: string | null = null;
  let lastMapLibreRenderScale: number | null = null;
  interface OrthographicFraming {
    bounds: [[number, number], [number, number]];
    manual: boolean;
  }
  let orthographicFramingForMapLibre: OrthographicFraming | null = null;
  let handledMapFrameEditId = untrack(() => getMapFrameEditId());
  // A manual view inherited from another renderer (the facet collection) was
  // framed on its fit; the first reference refresh refits it to this canvas.
  let inheritedFramingScale = untrack(() =>
    mapInstanceStore.isViewportAutoFitManaged
      ? null
      : mapInstanceStore.measureFramingScale()
  );
  let lastFrameLayout: {
    pageWidth: number;
    pageHeight: number;
    left: number;
    top: number;
    right: number;
    bottom: number;
  } | null = null;
  let pendingMapLibreManualInteraction = false;
  let pendingMapLibreSyncFrameId: number | null = null;
  let projectEmptyResetTimeoutId: ReturnType<typeof setTimeout> | null = null;
  let lastLayoutSnapshot: string | null = null;
  let lastPageLayoutSnapshot: string | null = null;
  let handledPageResizeId = untrack(() => getLastPageResize()?.id ?? 0);
  let handledFramePageResizeId = handledPageResizeId;

  let isApplyingMapLibreSync = false;

  let pendingOnReady = false;
  const isBlankCanvas = $derived(
    !hasData &&
      !worldBaseTable &&
      !basemapStyleStore.referenceBasemapId &&
      !osmBasemapStore.isActive
  );

  function queueStyleIdleRetry(_source?: string): void {
    const map = mapInit.map;
    if (!map || waitingForStyleIdle) return;

    waitingForStyleIdle = true;
    map.once('idle', () => {
      waitingForStyleIdle = false;
      if (pendingLayerUpdate) {
        pendingLayerUpdate = false;
        scheduleLayerUpdate('mapIdleAfterStyle');
      }
    });
  }

  function runLayerUpdate(source?: string): void {
    if (
      !mapInit.isMapLoaded ||
      isSwitchingViewMode ||
      mapBasemap.isStyleLoading
    ) {
      return;
    }

    if (
      mapInit.viewMode === ViewMode.MAPLIBRE &&
      mapInit.map &&
      !mapInit.map.isStyleLoaded()
    ) {
      pendingLayerUpdate = true;
      queueStyleIdleRetry(source);
      return;
    }

    mapLoadingStore.setUpdatingLayers(true);
    const layersReferenceBbox = projectionStore.referenceBbox;
    mapLayers.updateLayers(tables, splitData, densityTables);
    requestAnimationFrame(() => {
      mapLoadingStore.setUpdatingLayers(false);
      measureDrawnMapExtent(layersReferenceBbox);
      if (!hasPendingWorkerParse()) revealRedrawnMap();
    });
  }

  function scheduleLayerUpdate(
    source?: string,
    options: { immediate?: boolean } = {}
  ): void {
    if (isSwitchingViewMode || mapBasemap.isStyleLoading) {
      pendingLayerUpdate = true;
      return;
    }

    if (
      mapInit.viewMode === ViewMode.MAPLIBRE &&
      mapInit.map &&
      !mapInit.map.isStyleLoaded()
    ) {
      pendingLayerUpdate = true;
      queueStyleIdleRetry(source);
      return;
    }
    if (layerUpdateTimeoutId) {
      clearTimeout(layerUpdateTimeoutId);
      layerUpdateTimeoutId = null;
    }
    if (options.immediate) {
      runLayerUpdate(source);
      return;
    }
    layerUpdateTimeoutId = setTimeout(() => {
      layerUpdateTimeoutId = null;
      runLayerUpdate(source);
    }, MAP_TIMING.LAYER_UPDATE_DEBOUNCE_MS);
  }

  function scheduleLayerUpdateAfterStyleIdle(
    map: MapLibreMap,
    source: string
  ): void {
    pendingLayerUpdate = true;
    requestAnimationFrame(() => {
      if (mapInit.map !== map) {
        return;
      }
      scheduleLayerUpdate(`${source}:frame`);
    });
    map.once('idle', () => {
      if (mapInit.map !== map) {
        return;
      }
      mapLayers.syncInterleavedLayerOrder();
      pendingLayerUpdate = false;
      scheduleLayerUpdate(source);
    });
  }

  function triggerOnReady() {
    if (hasCalledOnReady) return;

    if (referenceBasemap.isLoadingReferenceBasemap) {
      pendingOnReady = true;
      return;
    }

    if (maxWaitTimeoutId) {
      clearTimeout(maxWaitTimeoutId);
      maxWaitTimeoutId = null;
    }

    const elapsed = Date.now() - initStartTime;
    const remainingDelay = Math.max(
      0,
      MAP_TIMING.MIN_SKELETON_DISPLAY_MS - elapsed
    );

    const waitForRender = () => {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          if (!hasCalledOnReady) {
            hasCalledOnReady = true;
            onReady?.();
          }
        });
      });
    };

    if (remainingDelay > 0) {
      setTimeout(() => {
        if (!hasCalledOnReady) {
          waitForRender();
        }
      }, remainingDelay);
    } else {
      waitForRender();
    }
  }

  function startMaxWaitTimeout() {
    if (maxWaitTimeoutId) return;
    maxWaitTimeoutId = setTimeout(() => {
      triggerOnReady();
    }, MAP_TIMING.MAX_WAIT_FOR_DATA_MS);
  }

  function handleReferenceBasemapLoadComplete(): void {
    if (pendingOnReady) {
      pendingOnReady = false;
      triggerOnReady();
    }
  }

  const mapState = useMapState({
    getForcedVisualizationIds: () => forcedVisualizationIds
  });

  function cancelPendingMapLibreSync(): void {
    if (pendingMapLibreSyncFrameId !== null) {
      cancelAnimationFrame(pendingMapLibreSyncFrameId);
      pendingMapLibreSyncFrameId = null;
    }
  }

  function shouldApplyMapLibreSync(
    center: [number, number],
    zoom: number
  ): boolean {
    const map = mapInit.map;
    if (!map) {
      return false;
    }

    const currentCenter = map.getCenter();
    return (
      Math.abs(currentCenter.lng - center[0]) >
        MAP_TIMING.MAPLIBRE_SYNC_EPSILON ||
      Math.abs(currentCenter.lat - center[1]) >
        MAP_TIMING.MAPLIBRE_SYNC_EPSILON ||
      Math.abs(map.getZoom() - zoom) > MAP_TIMING.MAPLIBRE_SYNC_EPSILON
    );
  }

  function emitMapLibreSync(immediate: boolean = false): void {
    if (
      !onMoveSync ||
      mapInit.viewMode !== ViewMode.MAPLIBRE ||
      !mapInit.map ||
      isApplyingMapLibreSync
    ) {
      return;
    }

    const publish = () => {
      pendingMapLibreSyncFrameId = null;

      const map = mapInit.map;
      if (
        !map ||
        mapInit.viewMode !== ViewMode.MAPLIBRE ||
        isApplyingMapLibreSync
      ) {
        return;
      }

      const center = map.getCenter();
      onMoveSync({
        type: 'maplibre',
        center: [center.lng, center.lat],
        zoom: map.getZoom()
      });
    };

    cancelPendingMapLibreSync();

    if (immediate) {
      publish();
      return;
    }

    pendingMapLibreSyncFrameId = requestAnimationFrame(() => {
      publish();
    });
  }

  const mapInit = useMapInit({
    onMapLoaded: () => {
      const shouldUseMapLibre = shouldUseMapLibreInterleaved({
        requiresMapLibre: basemapStyleStore.requiresMapLibre,
        hasOSMBasemap: osmBasemapStore.isActive
      });

      if (shouldUseMapLibre && mapInit.viewMode === ViewMode.ORTHOGRAPHIC) {
        isSwitchingViewMode = true;
        mapInit.switchToMapLibreMode();
        return;
      }

      if (hasData) {
        scheduleLayerUpdate();
      } else {
        startMaxWaitTimeout();
        if (mapInit.viewMode === ViewMode.MAPLIBRE) {
          mapInstanceStore.applyPendingMapLibreRestore();
        }
      }
    },
    onZoom: () => mapInstanceStore.updateZoomFromMap(),
    onMoveEnd: () => {
      mapInstanceStore.persistCurrentMapLibreViewState();
      if (
        onMoveSync &&
        mapInit.viewMode === ViewMode.MAPLIBRE &&
        mapInit.map &&
        !isApplyingMapLibreSync
      ) {
        emitMapLibreSync(true);
      }
      isApplyingMapLibreSync = false;
    },
    getActiveVisualizations: () =>
      globalState.selectedStep === ToolbarStep.Data
        ? globalState.isMapExporting
          ? visualizationStore.activeVisualizations
          : []
        : visualizationStore.activeVisualizations,
    onOrthographicViewStateChanged: (target, zoom) => {
      mapInstanceStore.markViewportManual();
      onMoveSync?.({ type: 'orthographic', target, zoom });
    }
  });

  function getRenderedDataset(datasetId: string | undefined) {
    if (!datasetId) return null;
    return (
      datasetsStore.datasets.find((dataset) => dataset.id === datasetId) ?? null
    );
  }

  function getRenderedDuckDBDataset(datasetId: string | undefined) {
    const dataset = getRenderedDataset(datasetId);
    if (!dataset?.sourceFileId) return null;
    return (
      duckDBOrchestrator.getDatasetBySourceFile(dataset.sourceFileId) ?? null
    );
  }

  function hasManualProjectionOverride(): boolean {
    const projectionState = getProjectionState();
    return (
      projectionState.overrideActive === true &&
      projectionState.overrideSource === 'manual'
    );
  }

  // Bounds come from import-time ST_Extent metadata (or the curated catalog
  // bbox), except on the WGS84-reprojected render path where the rendered
  // table is measured so the fit stays in lon/lat space.
  function getRenderedDatasetBounds(datasetId: string | undefined) {
    return resolveOrthographicRenderedDatasetBounds({
      dataset: getRenderedDataset(datasetId),
      renderedTable: datasetId ? tables.get(datasetId) : null,
      hasManualProjectionOverride: hasManualProjectionOverride()
    });
  }

  function shouldPreferDatasetProjectionBbox(datasetBbox: BBox | null) {
    const projectionState = getProjectionState();
    return projectionState.overrideSource === 'manual' && Boolean(datasetBbox);
  }

  function resolveRenderedReferenceBounds(params: {
    datasetId: string | undefined;
    shouldUseBasemapReference: boolean;
  }): [[number, number], [number, number]] | null {
    const datasetBounds = getRenderedDatasetBounds(params.datasetId);
    const preferDatasetBbox = shouldPreferDatasetProjectionBbox(
      toBboxFromOrthographicBounds(datasetBounds)
    );

    if (params.shouldUseBasemapReference && !preferDatasetBbox) {
      const basemapMeta = getProjectionMetadataForDataset(params.datasetId);
      return toOrthographicBounds(basemapMeta?.bbox ?? null) ?? datasetBounds;
    }

    return datasetBounds;
  }

  function getProjectionMetadataForDataset(datasetId: string | undefined) {
    if (!datasetId) {
      return basemapService.currentMetadata;
    }

    if (basemapStyleStore.referenceBasemapId) {
      const resolvedBasemapId = getPreferredBasemapFile(
        basemapService.availableBasemaps,
        basemapStyleStore.referenceBasemapId
      );

      return resolveActiveBasemapMetadata({
        referenceBasemapId: basemapStyleStore.referenceBasemapId,
        resolvedBasemapId,
        availableBasemaps: basemapService.availableBasemaps,
        currentMetadata: basemapService.currentMetadata
      });
    }

    const duckDataset = getRenderedDuckDBDataset(datasetId);
    if (!duckDataset?.joinedBasemap) {
      return null;
    }

    const resolvedBasemapId = getPreferredBasemapFile(
      basemapService.availableBasemaps,
      duckDataset.joinedBasemap
    );

    return resolveActiveBasemapMetadata({
      referenceBasemapId: duckDataset.joinedBasemap,
      resolvedBasemapId,
      availableBasemaps: basemapService.availableBasemaps,
      currentMetadata: basemapService.currentMetadata
    });
  }

  function getProjectionFitBbox(): BBox | null {
    const currentBasemapMeta = getProjectionMetadataForDataset(firstDatasetId);
    const mainlandBbox = currentBasemapMeta
      ? getMainlandBboxForBasemap(
          currentBasemapMeta,
          basemapService.projectionPresets
        )
      : null;
    if (!firstDatasetId) {
      return mainlandBbox ?? currentBasemapMeta?.bbox ?? null;
    }

    const dataset = getRenderedDataset(firstDatasetId);
    const resolvedDatasetBbox = toBboxFromOrthographicBounds(
      getRenderedDatasetBounds(firstDatasetId)
    );

    const duckDataset = getRenderedDuckDBDataset(firstDatasetId);
    const shouldUseBasemapReference =
      shouldUseBasemapReferenceInOrthographicView(
        dataset,
        duckDataset,
        basemapStyleStore.referenceBasemapId
      );

    return resolveOrthographicProjectionFitBbox({
      datasetBbox: resolvedDatasetBbox,
      shouldUseBasemapReference,
      basemapMainlandBbox: mainlandBbox,
      basemapBbox: currentBasemapMeta?.bbox ?? null,
      preferDatasetBbox: shouldPreferDatasetProjectionBbox(resolvedDatasetBbox)
    });
  }

  const mapLayers = useMapLayers({
    getDeckOverlay: () => mapInit.deckOverlay,
    getDeckInstance: () => mapInit.deckInstance,
    getMap: () => mapInit.map,
    getIsMapLoaded: () => mapInit.isMapLoaded,
    getWorldBaseTable: () => worldBaseTable,
    getActiveVisualizations: () => visibleVisualizations,
    buildLayerContextForViz: (viz) => mapState.buildLayerContextForViz(viz),
    getProjectionMetadataForDataset: (datasetId) =>
      getProjectionMetadataForDataset(datasetId),
    getProjectionFitBbox: () => getProjectionFitBbox(),
    getProjectionForSphereMask: () =>
      getOrthographicRenderProjection(
        getProjectionMetadataForDataset(firstDatasetId)
      ),
    getModelMatrix: () => renderModelMatrix,
    getPageDisplayScale: () => pageDisplayScale,
    getShouldRenderDatasetFallbacks: () =>
      globalState.selectedStep === ToolbarStep.Data,
    onBasemapLayersLoaded: () =>
      scheduleLayerUpdate('useMapLayers:basemapLayersLoaded'),
    onRepresentativePointTablesLoaded: () =>
      scheduleLayerUpdate('useMapLayers:representativePointTablesLoaded')
  });

  function updateCanvasSize() {
    projectionStore.updateCanvasSize({
      width: Math.max(1, Math.round(logicalMapCanvasWidth)),
      height: Math.max(1, Math.round(logicalMapCanvasHeight))
    });
  }

  function getProjectionViewportSize(): { width: number; height: number } {
    return projectionStore.fitSize;
  }

  // An automatic fit fills the current frame, so the projection is refitted
  // to it first, with the reference it pairs with; a manual view keeps the
  // fit it was framed on, so cropping the frame or changing the page leaves
  // the map's scale alone.
  function refitProjectionToCanvas(): void {
    const canvasSize = {
      width: Math.max(1, Math.round(logicalMapCanvasWidth)),
      height: Math.max(1, Math.round(logicalMapCanvasHeight))
    };
    const previousFitSize = projectionStore.fitSize;
    if (
      canvasSize.width === previousFitSize.width &&
      canvasSize.height === previousFitSize.height
    ) {
      return;
    }

    projectionStore.setFitSize(canvasSize);
    if (
      !refreshOrthographicReferenceForFirstTable(
        getProjectionMetadataForDataset(firstDatasetId)
      )
    ) {
      projectionStore.setFitSize(previousFitSize);
      return;
    }
    scheduleLayerUpdate('refitProjectionToCanvas');
  }

  function refitInheritedManualView(): void {
    const framingScale = inheritedFramingScale;
    inheritedFramingScale = null;
    if (
      framingScale === null ||
      mapInstanceStore.isViewportAutoFitManaged ||
      mapInstanceStore.hasPendingOrthographicRestore
    ) {
      return;
    }

    refitProjectionToCanvas();
    mapInstanceStore.rescaleTargetFrom(framingScale);
  }

  function applyMapLibreInteractionMode(): void {
    const map = mapInit.map;

    if (!map) {
      return;
    }
    syncMapLibreInteractionMode(map, zoomModeStore.isPageMode);
  }

  function applyOrthographicInteractionMode(): void {
    const deck = mapInit.deckInstance;

    if (!deck) {
      return;
    }
    syncOrthographicInteractionMode(
      deck as unknown as OrthographicInteractiveDeck,
      zoomModeStore.isPageMode
    );
  }

  function getCurrentViewportAutoFitReason(): ViewportFitReason {
    return mapInstanceStore.viewportFitReason ?? 'dataset';
  }

  function fitOrthographicViewport(
    reason: ViewportFitReason = 'dataset'
  ): void {
    if (mapInit.viewMode !== ViewMode.ORTHOGRAPHIC) {
      return;
    }

    if (mapInit.isMapLoaded) {
      refitProjectionToCanvas();
      mapInstanceStore.fitToOrthographicBounds(reason);
    } else {
      pendingOrthographicFit = true;
      pendingOrthographicFitReason = reason;
    }
  }

  $effect(() => {
    if (mapInstanceStore.orthographicResetRevision === 0) {
      return;
    }

    untrack(() => {
      if (mapInit.isMapLoaded && mapInit.viewMode === ViewMode.ORTHOGRAPHIC) {
        refitProjectionToCanvas();
        fitDrawnMapInFrame();
      }
    });
  });

  $effect(() => {
    if (mapInstanceStore.mapLibreResetRevision === 0) {
      return;
    }

    untrack(() => {
      if (mapInit.viewMode !== ViewMode.MAPLIBRE || !mapInit.map) return;
      const bounds =
        getCatalogBasemapBounds() ??
        resolveFilteredUserDataBounds() ??
        getBasemapViewportPreset(basemapStyleStore.selectedStyle)?.bounds;
      if (bounds) {
        mapBounds.fitToBounds(bounds, { animate: true, reason: 'reset' });
        mapInstanceStore.markViewportManual();
      }
    });
  });

  // A reset shows the whole drawn map in the frame as it is: the base view
  // saved with the project may come from another frame, and an automatic fit
  // would move the frame the user placed.
  function fitDrawnMapInFrame(): void {
    const referenceBbox = projectionStore.referenceBbox;
    const view = resolveDrawnMapView({
      frameSize: projectionStore.fitSize,
      referenceBbox,
      drawnBbox:
        referenceBbox && drawnMapExtent
          ? fromReferenceRatio(drawnMapExtent, referenceBbox)
          : null,
      fitPaddingPx: logicalMapViewportFitPaddingPx
    });
    if (!view) return;
    mapInstanceStore.setOrthographicBaseView(view.zoom, view.centerRatio);
    mapInstanceStore.fitToOrthographicBounds();
  }

  function queueSuggestedPreviewViewportSettled(): void {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        mapLoadingStore.markSuggestedPreviewViewportSettled();
      });
    });
  }

  function refreshOrthographicReferenceForFirstTable(
    basemapMeta: ReturnType<typeof getProjectionMetadataForDataset>
  ): boolean {
    if (!firstTable) {
      return false;
    }

    const refBasemapId = basemapStyleStore.referenceBasemapId;
    const dataset = getRenderedDataset(firstDatasetId);
    const duckDataset = getRenderedDuckDBDataset(firstDatasetId);
    const shouldUseBasemapReference =
      shouldUseBasemapReferenceInOrthographicView(
        dataset,
        duckDataset,
        refBasemapId
      );
    const bounds = resolveRenderedReferenceBounds({
      datasetId: firstDatasetId,
      shouldUseBasemapReference
    });

    if (!bounds) {
      return false;
    }

    const referenceState = resolveOrthographicReferenceState(
      dataset,
      bounds,
      basemapMeta,
      shouldUseBasemapReference
    );

    if (!referenceState.bbox) {
      return false;
    }

    projectionStore.setReferenceBbox(
      referenceState.bbox,
      undefined,
      referenceState.isProjected,
      referenceState.renderProjection
    );

    return true;
  }

  function getProjectionOverrideForRender(
    requiredSource?: 'auto' | 'manual'
  ): ProjectionLike | undefined {
    const projectionState = getProjectionState();
    const viewportSize = getProjectionViewportSize();
    const fitPaddingPx = logicalMapViewportFitPaddingPx;
    if (
      !projectionState.overrideActive ||
      (requiredSource && projectionState.overrideSource !== requiredSource)
    ) {
      return undefined;
    }

    return resolveUserProjectionOverride({
      state: projectionState,
      fitBbox: getProjectionFitBbox(),
      viewportSize,
      padding: fitPaddingPx,
      projectionPresets: basemapService.projectionPresets
    });
  }

  function getOrthographicRenderProjection(
    basemapMeta: ReturnType<typeof getProjectionMetadataForDataset>,
    allowManualOverride = true
  ): ProjectionLike | undefined {
    const projectionState = getProjectionState();
    return resolveOrthographicRenderProjection({
      basemapMeta,
      projectionState,
      viewportSize: getProjectionViewportSize(),
      projectionPresets: basemapService.projectionPresets,
      fitBbox: getProjectionFitBbox(),
      padding: logicalMapViewportFitPaddingPx,
      userOverride: getProjectionOverrideForRender(),
      allowManualOverride
    });
  }

  function resolveOrthographicReferenceState(
    dataset: ReturnType<typeof getRenderedDataset>,
    bounds: [[number, number], [number, number]] | null,
    basemapMeta: ReturnType<typeof getProjectionMetadataForDataset>,
    shouldUseBasemapReference: boolean
  ): {
    bbox: BBox | null;
    isProjected: boolean;
    renderProjection: ProjectionLike | null;
  } {
    const renderProjection =
      getOrthographicRenderProjection(basemapMeta, true) ?? null;

    return resolveSharedOrthographicReferenceState({
      dataset,
      bounds,
      basemapMeta,
      projectionPresets: basemapService.projectionPresets,
      viewportSize: getProjectionViewportSize(),
      shouldUseBasemapReference,
      renderProjection,
      preferDatasetBbox: shouldPreferDatasetProjectionBbox(
        toBboxFromOrthographicBounds(bounds)
      ),
      hasManualProjectionOverride: hasManualProjectionOverride()
    });
  }

  function resolveOrthographicBasemapReferenceState(
    basemapMeta: typeof basemapService.currentMetadata,
    basemapTable: ArrowTable | null
  ): {
    bbox: BBox | null;
    isProjected: boolean;
    renderProjection: ProjectionLike | null;
  } {
    const renderProjection =
      getOrthographicRenderProjection(basemapMeta, true) ?? null;

    return resolveSharedOrthographicBasemapReferenceState({
      basemapMeta,
      basemapTable,
      renderProjection,
      projectionPresets: basemapService.projectionPresets,
      viewportSize: getProjectionViewportSize()
    });
  }

  function syncOrthographicViewportAfterViewModeSwitch(
    reasonOverride?: ViewportFitReason,
    options: { fitViewport?: boolean } = {}
  ): void {
    if (mapInit.viewMode !== ViewMode.ORTHOGRAPHIC) {
      return;
    }

    const shouldFitViewport = options.fitViewport ?? true;
    const fitViewport = (reason: ViewportFitReason): void => {
      if (shouldFitViewport) {
        fitOrthographicViewport(reason);
      }
    };
    const refBasemapId = basemapStyleStore.referenceBasemapId;
    const currentWorldBaseTable = worldBaseTable;

    if (firstTable) {
      const dataset = getRenderedDataset(firstDatasetId);
      const duckDataset = getRenderedDuckDBDataset(firstDatasetId);
      const shouldUseBasemapReference =
        shouldUseBasemapReferenceInOrthographicView(
          dataset,
          duckDataset,
          refBasemapId
        );
      const bounds = resolveRenderedReferenceBounds({
        datasetId: firstDatasetId,
        shouldUseBasemapReference
      });

      if (bounds) {
        const currentBasemapMeta =
          getProjectionMetadataForDataset(firstDatasetId);
        const referenceState = resolveOrthographicReferenceState(
          dataset,
          bounds,
          currentBasemapMeta,
          shouldUseBasemapReference
        );

        if (referenceState.bbox) {
          projectionStore.setReferenceBbox(
            referenceState.bbox,
            undefined,
            referenceState.isProjected,
            referenceState.renderProjection
          );
        }

        fitViewport(
          reasonOverride ?? (shouldUseBasemapReference ? 'basemap' : 'dataset')
        );
        return;
      }

      if (shouldUseBasemapReference && projectionStore.referenceBbox) {
        fitViewport(reasonOverride ?? 'basemap');
        return;
      }

      const geoMetadata = firstTable.schema.metadata?.get('geo');
      if (geoMetadata) {
        projectionStore.setReferenceBboxFromMetadata(geoMetadata);
        fitViewport(reasonOverride ?? 'dataset');
        return;
      }
    }

    if (currentWorldBaseTable) {
      const referenceState = resolveOrthographicBasemapReferenceState(
        basemapService.currentMetadata,
        currentWorldBaseTable
      );

      if (referenceState.bbox) {
        projectionStore.setReferenceBbox(
          referenceState.bbox,
          undefined,
          referenceState.isProjected,
          referenceState.renderProjection
        );
        fitViewport(reasonOverride ?? 'basemap');
        return;
      }
    }
  }

  // Catalog basemaps always carry a curated WGS84 bbox in their metadata; the
  // geometry table is never scanned for it.
  function getCatalogBasemapBounds():
    [[number, number], [number, number]] | null {
    const bbox = basemapService.currentMetadata?.bbox;
    return bbox
      ? [
          [bbox[0], bbox[1]],
          [bbox[2], bbox[3]]
        ]
      : null;
  }

  function resolveUserDataBounds() {
    if (firstTable) {
      const bounds = calculateBoundsFromGeoArrow(firstTable);
      if (bounds) {
        return bounds;
      }
    }
    return null;
  }

  // The rows the data step filters keep: those are the data on the map.
  function resolveFilteredUserDataBounds() {
    if (!firstTable || !firstDatasetId) return null;
    const rowIds = rowScopeStore.getScopedRowIds(
      buildDatasetPreviewScopeId(firstDatasetId),
      undefined
    );
    if (!rowIds) return resolveUserDataBounds();
    const scoped = selectRowsInScope(firstTable, rowIds);
    return scoped.numRows > 0
      ? calculateBoundsFromGeoArrow(scoped, { fromRows: true })
      : null;
  }

  function applyPendingMapLibreViewportPreset(): void {
    if (
      !pendingMapLibreViewportPreset ||
      mapInit.viewMode !== ViewMode.MAPLIBRE ||
      !mapInit.map
    ) {
      return;
    }

    const { bounds: presetBounds } = pendingMapLibreViewportPreset;
    pendingMapLibreViewportPreset = null;

    const dataBounds = resolveUserDataBounds();
    mapBounds.fitToBounds(dataBounds ?? presetBounds, {
      animate: true,
      reason: dataBounds ? 'dataset' : 'basemap'
    });
  }

  /**
   * Geographic extent of the orthographic view, from the frame edges inverted
   * to lon/lat, so the tiled basemap opens on what the user was looking at.
   * Null when part of the frame does not invert (composite projection,
   * projected data without an invertible projection, frame past the globe).
   */
  function captureOrthographicFraming(): OrthographicFraming | null {
    const samples = [0, 0.5, 1];
    const lons: number[] = [];
    const lats: number[] = [];
    for (const fx of samples) {
      for (const fy of samples) {
        const point = screenPxToData(
          fx * logicalMapCanvasWidth,
          fy * logicalMapCanvasHeight
        );
        if (!point) return null;
        lons.push(point.lon);
        lats.push(point.lat);
      }
    }
    const clampLat = (lat: number) => Math.max(-85, Math.min(85, lat));
    return {
      bounds: [
        [Math.min(...lons), clampLat(Math.min(...lats))],
        [Math.max(...lons), clampLat(Math.max(...lats))]
      ],
      manual: !mapInstanceStore.isViewportAutoFitManaged
    };
  }

  function fitMapLibreViewportAfterViewModeSwitch(
    reason: ViewportFitReason = 'dataset'
  ): void {
    if (mapInit.viewMode !== ViewMode.MAPLIBRE || !mapInit.map) {
      return;
    }

    const framing = orthographicFramingForMapLibre;
    orthographicFramingForMapLibre = null;

    if (mapInstanceStore.applyPendingMapLibreRestore()) {
      return;
    }

    if (framing && reason === 'basemap') {
      pendingMapLibreViewportPreset = null;
      mapBounds.fitToBounds(framing.bounds, { reason, paddingPx: 0 });
      if (framing.manual) mapInstanceStore.markViewportManual();
      return;
    }

    if (reason === 'basemap' && pendingMapLibreViewportPreset) {
      applyPendingMapLibreViewportPreset();
      return;
    }

    const dataBounds = resolveUserDataBounds();
    if (dataBounds) {
      mapBounds.fitToBounds(dataBounds, { reason });
      return;
    }

    const refBasemapId = basemapStyleStore.referenceBasemapId;
    const currentWorldBaseTable = worldBaseTable;

    if (refBasemapId && currentWorldBaseTable) {
      const bounds = getCatalogBasemapBounds();
      if (bounds) {
        mapBounds.fitToBounds(bounds, { reason });
        return;
      }
    }

    const styleViewportPreset = getBasemapViewportPreset(
      basemapStyleStore.selectedStyle
    );
    if (styleViewportPreset) {
      mapBounds.fitToBounds(styleViewportPreset.bounds, { reason });
      return;
    }

    if (currentWorldBaseTable) {
      const bounds = getCatalogBasemapBounds();
      if (bounds) {
        mapBounds.fitToBounds(bounds, { reason });
      }
    }
  }

  function hasPendingViewportRestore(): boolean {
    return mapInit.viewMode === ViewMode.MAPLIBRE
      ? mapInstanceStore.hasPendingMapLibreRestore
      : mapInstanceStore.hasPendingOrthographicRestore;
  }

  function shouldPreserveManualViewport(): boolean {
    return (
      !mapInstanceStore.isViewportAutoFitManaged && !hasPendingViewportRestore()
    );
  }

  const mapBasemap = useMapBasemap({
    getMap: () => mapInit.map,
    getIsMapLoaded: () => mapInit.isMapLoaded,
    onProjectionChanged: () => {
      if (!isSwitchingViewMode) {
        scheduleLayerUpdate('onProjectionChanged');
      }
    },
    onStyleChangeRequested: () => {
      const map = mapInit.map;
      if (mapInit.viewMode === ViewMode.MAPLIBRE && map) {
        scheduleLayerUpdateAfterStyleIdle(map, 'onStyleChangeRequested');
      }
    },
    onStyleLoaded: () => {
      mapBasemap.syncOSMRasterLayer();
      mapBasemap.syncStyleSettings();

      mapBasemap.syncProjection();
      applyPendingMapLibreViewportPreset();
      waitingForStyleIdle = false;
      mapLayers.syncInterleavedLayerOrder();
      const hadPendingLayerUpdate = pendingLayerUpdate;
      pendingLayerUpdate = false;
      scheduleLayerUpdate(
        hadPendingLayerUpdate ? 'onStyleLoaded-pending' : 'onStyleLoaded'
      );
    }
  });

  const mapBounds = useMapBounds({
    getMap: () => mapInit.map,
    getIsMapLoaded: () => mapInit.isMapLoaded,
    getDatasetId: () => firstDatasetId,
    getFitPaddingPx: () => mapViewportFitPaddingPx,
    onBoundsUpdated: (zoom) => {
      mapInstanceStore.setBaseZoomLevel(zoom);
    },
    onFitComplete: () => {
      mapLoadingStore.markSuggestedPreviewViewportSettled();
      triggerOnReady();
    }
  });

  // Layer-order version changes reschedule rendering so the GPU stack matches the panel.
  $effect(() => {
    void layerOrderStore.version;
    scheduleLayerUpdate('effect:layerOrder');
  });

  // Off-main-thread geometry parses fill their cache asynchronously; each
  // completion bumps this version so the layer pass re-runs and picks up the
  // parsed buffers.
  $effect(() => {
    void trackWorkerParseVersion();
    scheduleLayerUpdate('effect:workerParse');
  });

  $effect(() => {
    const map = mapInit.map;
    if (!map) {
      return;
    }

    const markInteractionPending = () => {
      pendingMapLibreManualInteraction = true;
    };
    const markManualIfNeeded = () => {
      if (!pendingMapLibreManualInteraction) {
        return;
      }
      pendingMapLibreManualInteraction = false;
      mapInstanceStore.markViewportManual();
    };

    map.on('dragstart', markInteractionPending);
    map.on('wheel', markInteractionPending);
    map.on('dblclick', markInteractionPending);
    map.on('touchstart', markInteractionPending);
    map.on('moveend', markManualIfNeeded);
    map.on('zoomend', markManualIfNeeded);

    return () => {
      pendingMapLibreManualInteraction = false;
      map.off('dragstart', markInteractionPending);
      map.off('wheel', markInteractionPending);
      map.off('dblclick', markInteractionPending);
      map.off('touchstart', markInteractionPending);
      map.off('moveend', markManualIfNeeded);
      map.off('zoomend', markManualIfNeeded);
    };
  });

  $effect(() => {
    const map = mapInit.map;
    const isMapLibreSyncActive =
      Boolean(onMoveSync) && mapInit.viewMode === ViewMode.MAPLIBRE;

    if (!map || !isMapLibreSyncActive) {
      cancelPendingMapLibreSync();
      return;
    }

    const scheduleMapLibreSync = () => {
      emitMapLibreSync(false);
    };

    map.on('move', scheduleMapLibreSync);

    return () => {
      cancelPendingMapLibreSync();
      map.off('move', scheduleMapLibreSync);
    };
  });

  $effect(() => {
    if (
      !mapInit.isMapLoaded ||
      (mapInit.viewMode !== ViewMode.ORTHOGRAPHIC &&
        mapInit.viewMode !== ViewMode.MAPLIBRE)
    ) {
      return;
    }

    mapInit.setRenderPixelRatio(renderPixelRatio);
  });

  $effect(() => {
    const frame = mapFrame;
    const layoutSnapshot = `${fmtState.width}x${fmtState.height}-${frame.top}-${frame.right}-${frame.bottom}-${frame.left}`;

    const frameLayout = {
      pageWidth: fmtState.width,
      pageHeight: fmtState.height,
      ...frame
    };
    const previousFrameLayout = lastFrameLayout;
    lastFrameLayout = frameLayout;
    const mapFrameEditId = getMapFrameEditId();
    const isMapFrameEdit = mapFrameEditId !== handledMapFrameEditId;
    handledMapFrameEditId = mapFrameEditId;
    // Moving the frame edges on an unchanged page crops the map instead of
    // refitting it.
    const frameCrop =
      isMapFrameEdit &&
      previousFrameLayout !== null &&
      previousFrameLayout.pageWidth === frameLayout.pageWidth &&
      previousFrameLayout.pageHeight === frameLayout.pageHeight
        ? previousFrameLayout
        : null;

    // A frame dragged whole carries the map with it, like an image.
    const isFrameMove =
      frameCrop !== null &&
      frameCrop.left + frameCrop.right ===
        frameLayout.left + frameLayout.right &&
      frameCrop.top + frameCrop.bottom === frameLayout.top + frameLayout.bottom;
    // A page the user resized scales its frame like an image: the map is
    // zoomed by the same factor, so the frame shows the same extent.
    const pageResize = getLastPageResize();
    const frameScale =
      pageResize &&
      pageResize.id !== handledFramePageResizeId &&
      previousFrameLayout !== null
        ? (frameLayout.pageWidth - frameLayout.left - frameLayout.right) /
          (previousFrameLayout.pageWidth -
            previousFrameLayout.left -
            previousFrameLayout.right)
        : null;
    handledFramePageResizeId = pageResize?.id ?? handledFramePageResizeId;

    if (lastLayoutSnapshot === null) {
      lastLayoutSnapshot = layoutSnapshot;
      return;
    }

    if (layoutSnapshot === lastLayoutSnapshot) {
      return;
    }

    lastLayoutSnapshot = layoutSnapshot;

    untrack(() => {
      if (isFrameMove) {
        mapInstanceStore.markViewportManual();
      } else if (
        frameScale !== null &&
        Number.isFinite(frameScale) &&
        frameScale > 0 &&
        mapInit.isMapLoaded &&
        !isSwitchingViewMode &&
        mapInit.viewMode === ViewMode.MAPLIBRE
      ) {
        mapInstanceStore.rescaleMapLibreView(frameScale);
      } else if (
        frameCrop &&
        mapInit.isMapLoaded &&
        !isSwitchingViewMode &&
        mapInit.viewMode === ViewMode.ORTHOGRAPHIC
      ) {
        mapInstanceStore.panForResizedFrame({
          x:
            (pageDisplayScale *
              (frameLayout.left -
                frameCrop.left -
                (frameLayout.right - frameCrop.right))) /
            2,
          y:
            (pageDisplayScale *
              (frameLayout.top -
                frameCrop.top -
                (frameLayout.bottom - frameCrop.bottom))) /
            2
        });
      } else if (
        mapInit.isMapLoaded &&
        !isSwitchingViewMode &&
        mapInstanceStore.isViewportAutoFitManaged &&
        !hasPendingViewportRestore()
      ) {
        pendingViewportAutoRefitReason = getCurrentViewportAutoFitReason();
      }

      if (mapInit.isMapLoaded && !isSwitchingViewMode) {
        scheduleLayerUpdate('effect:formatLayoutChange');
      }
    });
  });

  function dropPageSize(trigger: string): string {
    return trigger.split('|').slice(2).join('|');
  }

  function readAutomaticMapFrameTrigger(): string {
    return [
      fmtState.width,
      fmtState.height,
      basemapStyleStore.selectedStyle,
      osmBasemapStore.isActive,
      mapProjectionStore.projection,
      mapInit.viewMode
    ].join('|');
  }

  // Measured after each layer update, relative to the reference extent the
  // layers were drawn against: the fit rescales both together.
  let drawnMapExtent = $state.raw<BBox | null>(null);
  let hasMeasuredDrawnMapExtent = $state(false);

  function measureDrawnMapExtent(layersReferenceBbox: BBox | null): void {
    const referenceBbox = projectionStore.referenceBbox;
    const layers = mapInit.deckInstance?.props.layers;
    // Layers built against an older reference, or still waiting for the
    // worker (an empty placeholder), do not show the map of this reference:
    // framing on them refits the projection, which redraws the layers, which
    // reframes the map, endlessly. The next layer update measures again.
    if (
      referenceBbox !== layersReferenceBbox ||
      hasPendingWorkerParse() ||
      isFacetCell ||
      mapInit.viewMode !== ViewMode.ORTHOGRAPHIC ||
      !referenceBbox ||
      !layers
    ) {
      return;
    }

    const extent = withCompositeLayoutExtent(
      measureDrawnExtent(layers),
      projectionStore.renderProjection
    );
    const next = extent ? toReferenceRatio(extent, referenceBbox) : null;
    hasMeasuredDrawnMapExtent = true;
    const previous = drawnMapExtent;
    if (
      next === null ||
      previous === null ||
      next.some((value, index) => Math.abs(value - previous[index]) > 1e-4)
    ) {
      drawnMapExtent = next;
    }
  }

  function toReferenceRatio(bbox: BBox, referenceBbox: BBox): BBox {
    const [cx, cy] = [
      (referenceBbox[0] + referenceBbox[2]) / 2,
      (referenceBbox[1] + referenceBbox[3]) / 2
    ];
    const width = referenceBbox[2] - referenceBbox[0] || 1;
    const height = referenceBbox[3] - referenceBbox[1] || 1;
    return [
      (bbox[0] - cx) / width,
      (bbox[1] - cy) / height,
      (bbox[2] - cx) / width,
      (bbox[3] - cy) / height
    ];
  }

  function fromReferenceRatio(ratio: BBox, referenceBbox: BBox): BBox {
    const [cx, cy] = [
      (referenceBbox[0] + referenceBbox[2]) / 2,
      (referenceBbox[1] + referenceBbox[3]) / 2
    ];
    const width = referenceBbox[2] - referenceBbox[0];
    const height = referenceBbox[3] - referenceBbox[1];
    return [
      cx + ratio[0] * width,
      cy + ratio[1] * height,
      cx + ratio[2] * width,
      cy + ratio[3] * height
    ];
  }

  let lastAutomaticMapFrameTrigger: string | null = null;

  // An automatic fit (data, basemap, projection, page format) sets the frame
  // to the margin box and zooms the drawn map until it meets the margins. A
  // tiled MapLibre map fills any frame, so its frame is set again only when
  // the basemap or the projection changes. A manual view keeps its frame.
  $effect(() => {
    const trigger = readAutomaticMapFrameTrigger();
    const referenceBbox = projectionStore.referenceBbox;
    const drawnExtent = drawnMapExtent;
    const hasMeasuredExtent = hasMeasuredDrawnMapExtent;
    const viewMode = mapInit.viewMode;

    if (isFacetCell || !mapInit.isMapLoaded || isSwitchingViewMode) {
      return;
    }

    // The first settled run is the baseline: mounting the map is no change.
    const isTriggered =
      lastAutomaticMapFrameTrigger !== null &&
      trigger !== lastAutomaticMapFrameTrigger;
    const previousTrigger = lastAutomaticMapFrameTrigger;
    lastAutomaticMapFrameTrigger = trigger;
    const isOrthographic = viewMode === ViewMode.ORTHOGRAPHIC;
    if (!isOrthographic && !isTriggered) {
      return;
    }
    // A resized page has already scaled the tiled map's frame and zoom.
    if (
      !isOrthographic &&
      previousTrigger !== null &&
      dropPageSize(previousTrigger) === dropPageSize(trigger)
    ) {
      return;
    }

    untrack(() => {
      if (
        !mapInstanceStore.isViewportAutoFitManaged ||
        hasPendingViewportRestore() ||
        globalState.isResizingMapFrame
      ) {
        return;
      }

      if (!isOrthographic) {
        if (!arePageInsetsEqual(fmtState.margins, fmtState.mapFrame)) {
          formatActions.fitMapFrame(fmtState.margins);
        }
        return;
      }
      // Framing on the reference alone, before the drawn map is measured,
      // would make the frame jump once the layers are drawn.
      if (!hasMeasuredExtent) {
        return;
      }

      const { frame, zoom, centerRatio } = resolveFittedMapFrame({
        page: { width: fmtState.width, height: fmtState.height },
        margins: fmtState.margins,
        referenceBbox,
        drawnBbox:
          referenceBbox && drawnExtent
            ? fromReferenceRatio(drawnExtent, referenceBbox)
            : null,
        fitPaddingPx: logicalMapViewportFitPaddingPx
      });
      const baseRatio = mapInstanceStore.orthographicBaseTargetRatio;
      const isBaseViewChanged =
        Math.abs(zoom - mapInstanceStore.orthographicBaseZoom) > 1e-3 ||
        Math.abs(centerRatio[0] - baseRatio[0]) > 1e-4 ||
        Math.abs(centerRatio[1] - baseRatio[1]) > 1e-4;
      if (isBaseViewChanged) {
        mapInstanceStore.setOrthographicBaseView(zoom, centerRatio);
      }
      // The reference is refitted to the frame's canvas and is not a plain
      // rescale of the previous one, so the fitted frame can flip by a pixel
      // with each refit and never settle: a pixel off is kept.
      if (!arePageInsetsWithin(frame, fmtState.mapFrame, 1)) {
        // The resized frame refits the map, on the new base view.
        formatActions.fitMapFrame(frame);
      } else if (isBaseViewChanged) {
        fitOrthographicViewport(getCurrentViewportAutoFitReason());
      }
    });
  });

  // Page elements follow the margins and the page, never the map frame.
  $effect(() => {
    const margins = pageMargins;
    const pageWidth = fmtState.width;
    const pageHeight = fmtState.height;
    const pageLayoutSnapshot = `${pageWidth}x${pageHeight}-${margins.top}-${margins.right}-${margins.bottom}-${margins.left}`;

    const pageResize = getLastPageResize();
    const previousPageSize =
      pageResize && pageResize.id !== handledPageResizeId
        ? pageResize.from
        : undefined;
    handledPageResizeId = pageResize?.id ?? handledPageResizeId;

    if (lastPageLayoutSnapshot === null) {
      lastPageLayoutSnapshot = pageLayoutSnapshot;
      return;
    }

    if (pageLayoutSnapshot === lastPageLayoutSnapshot) {
      return;
    }

    lastPageLayoutSnapshot = pageLayoutSnapshot;

    untrack(() => {
      annotationsActions.redistributePageElements(
        { width: pageWidth, height: pageHeight, margins },
        previousPageSize
      );
    });
  });

  $effect(() => {
    void mapCanvasWidth;
    void mapCanvasHeight;
    void logicalMapCanvasWidth;
    void logicalMapCanvasHeight;
    void mapViewportFitPaddingPx;
    void logicalMapViewportFitPaddingPx;

    const viewportSnapshot = `${logicalMapCanvasWidth}x${logicalMapCanvasHeight}-${logicalMapViewportFitPaddingPx}`;
    const hasViewportChanged =
      lastMapViewportSnapshot !== null &&
      viewportSnapshot !== lastMapViewportSnapshot;
    lastMapViewportSnapshot = viewportSnapshot;

    untrack(() => {
      const previousFramingScale = mapInstanceStore.measureFramingScale();
      const previousRenderScale = lastMapLibreRenderScale;
      lastMapLibreRenderScale = pageDisplayScale;
      projectionStore.setRenderScale(pageDisplayScale);
      projectionStore.setFitPadding(logicalMapViewportFitPaddingPx);
      updateCanvasSize();
      if (
        mapInit.isMapLoaded &&
        !isSwitchingViewMode &&
        mapInit.viewMode === ViewMode.ORTHOGRAPHIC
      ) {
        mapInstanceStore.rescaleTargetFrom(previousFramingScale);
      }
      if (mapInit.isMapLoaded && !isSwitchingViewMode) {
        if (mapInit.viewMode === ViewMode.MAPLIBRE) {
          mapInit.map?.resize();
          if (previousRenderScale !== null) {
            mapInstanceStore.rescaleMapLibreView(
              pageDisplayScale / previousRenderScale
            );
          }
          if (previousRenderScale !== pageDisplayScale) {
            scheduleLayerUpdate('effect:canvasResize', { immediate: true });
          }
        } else if (mapInit.viewMode === ViewMode.ORTHOGRAPHIC) {
          // The resized canvas is redrawn on the next frame, with the
          // rescaled view: its drawing buffer and its layers must carry the
          // new size and page scale by then, or that frame shows the map
          // misplaced over the page (a flash, a jump).
          syncDeckCanvasSize(mapInit.deckInstance);
          scheduleLayerUpdate('effect:canvasResize', { immediate: true });
          if (mapInstanceStore.hasPendingOrthographicRestore) {
            mapInstanceStore.fitToOrthographicBounds();
          }
        }

        if (
          hasViewportChanged &&
          mapInstanceStore.isViewportAutoFitManaged &&
          !hasPendingViewportRestore()
        ) {
          pendingViewportAutoRefitReason = getCurrentViewportAutoFitReason();
        }
      }
    });
  });

  $effect(() => {
    void zoomModeStore.mode;
    void mapInit.viewMode;
    void mapInit.map;
    void mapInit.deckInstance;

    untrack(() => {
      if (mapInit.viewMode === ViewMode.MAPLIBRE) {
        applyMapLibreInteractionMode();
        return;
      }

      if (mapInit.viewMode === ViewMode.ORTHOGRAPHIC) {
        applyOrthographicInteractionMode();
      }
    });
  });

  $effect(() => {
    const reason = pendingViewportAutoRefitReason;
    if (
      !reason ||
      !mapInit.isMapLoaded ||
      isSwitchingViewMode ||
      hasPendingViewportRestore()
    ) {
      return;
    }

    pendingViewportAutoRefitReason = null;

    untrack(() => {
      if (mapInit.viewMode === ViewMode.MAPLIBRE) {
        requestAnimationFrame(() => {
          fitMapLibreViewportAfterViewModeSwitch(reason);
        });
        return;
      }

      if (mapInit.viewMode === ViewMode.ORTHOGRAPHIC) {
        fitOrthographicViewport(reason);
      }
    });
  });

  $effect(() => {
    void osmBasemapStore.tileConfig;

    const hasDeckContext = mapInit.deckOverlay || mapInit.deckInstance;
    const canUpdate = mapInit.isMapLoaded && !isSwitchingViewMode;

    if (hasDeckContext && canUpdate) {
      untrack(() => scheduleLayerUpdate('effect:tileConfig'));
    }
    if (mapInit.map && canUpdate) {
      untrack(() => mapBasemap.syncOSMRasterLayer());
    }
  });

  $effect(() => {
    const osmActive = osmBasemapStore.isActive;
    const requiresMapLibre = basemapStyleStore.requiresMapLibre;

    untrack(() => {
      if (!mapInit.isMapLoaded) {
        return;
      }

      const shouldUseMapLibre = shouldUseMapLibreInterleaved({
        requiresMapLibre,
        hasOSMBasemap: osmActive
      });

      if (shouldUseMapLibre && mapInit.viewMode === ViewMode.ORTHOGRAPHIC) {
        orthographicFramingForMapLibre = captureOrthographicFraming();
        isSwitchingViewMode = true;
        mapBasemap.cleanup();
        mapInit.switchToMapLibreMode();
      } else if (!shouldUseMapLibre && mapInit.viewMode === ViewMode.MAPLIBRE) {
        isSwitchingViewMode = true;
        mapBasemap.cleanup();
        mapInit.switchToOrthographicMode();
      }
    });
  });

  $effect(() => {
    if (mapInit.isMapLoaded && isSwitchingViewMode) {
      untrack(() => {
        if (mapInit.viewMode === ViewMode.ORTHOGRAPHIC) {
          syncOrthographicViewportAfterViewModeSwitch();
        } else if (mapInit.viewMode === ViewMode.MAPLIBRE) {
          fitMapLibreViewportAfterViewModeSwitch('basemap');
        }
      });
      isSwitchingViewMode = false;
      if (pendingLayerUpdate) {
        pendingLayerUpdate = false;
        scheduleLayerUpdate('effect:viewModeSwitchComplete');
      }
    }
  });

  $effect(() => {
    if (
      pendingOrthographicFit &&
      mapInit.isMapLoaded &&
      mapInit.viewMode === ViewMode.ORTHOGRAPHIC
    ) {
      pendingOrthographicFit = false;
      untrack(() =>
        mapInstanceStore.fitToOrthographicBounds(pendingOrthographicFitReason)
      );
    }
  });

  $effect(() => {
    const simplificationState = getSimplificationState();
    const lastApplied = simplificationState.lastApplied;

    if (lastApplied) {
      untrack(() => {
        const resolvedGeometry = basemapService.currentGeometryTable;
        if (resolvedGeometry) {
          worldBaseTable = resolvedGeometry;
        }
      });
    }
  });

  let lastFittedDatasetId = $state<string | undefined>(undefined);

  $effect(() => {
    const canUpdate = mapInit.isMapLoaded && !isSwitchingViewMode;
    if (firstTable && canUpdate) {
      const shouldFit = firstDatasetId !== lastFittedDatasetId;
      if (shouldFit) {
        lastFittedDatasetId = firstDatasetId;
      }
      const preserveManualViewport = untrack(() =>
        shouldPreserveManualViewport()
      );
      const shouldFitViewport = shouldFit && !preserveManualViewport;
      const refBasemapId = basemapStyleStore.referenceBasemapId;
      if (mapInit.viewMode === ViewMode.ORTHOGRAPHIC) {
        const dataset = getRenderedDataset(firstDatasetId);
        const duckDataset = getRenderedDuckDBDataset(firstDatasetId);
        const shouldUseBasemapReference =
          shouldUseBasemapReferenceInOrthographicView(
            dataset,
            duckDataset,
            refBasemapId
          );

        if (
          untrack(() =>
            refreshOrthographicReferenceForFirstTable(
              getProjectionMetadataForDataset(firstDatasetId)
            )
          )
        ) {
          untrack(() => {
            scheduleLayerUpdate('effect:firstTable-bounds');
            if (shouldFitViewport) fitOrthographicViewport('dataset');
            refitInheritedManualView();
          });
          triggerOnReady();
        } else if (shouldUseBasemapReference && projectionStore.referenceBbox) {
          untrack(() => {
            if (shouldFitViewport) fitOrthographicViewport('basemap');
          });
          triggerOnReady();
        } else if (!shouldUseBasemapReference) {
          const geoMetadata = firstTable.schema.metadata?.get('geo');
          if (geoMetadata) {
            untrack(() => {
              projectionStore.setReferenceBboxFromMetadata(geoMetadata);
              scheduleLayerUpdate('effect:firstTable-metadata');
              if (shouldFitViewport) fitOrthographicViewport('dataset');
            });
            triggerOnReady();
          }
        }
      } else if (mapInit.map && shouldFit) {
        if (mapInstanceStore.applyPendingMapLibreRestore()) {
          triggerOnReady();
          return;
        }
        if (preserveManualViewport) {
          triggerOnReady();
          return;
        }
        const hasOwnDataGeometry = Boolean(
          calculateBoundsFromGeoArrow(firstTable)
        );
        if (hasOwnDataGeometry) {
          untrack(() =>
            mapBounds.fitToArrowBounds(firstTable, firstDatasetId, {
              reason: 'dataset'
            })
          );
        } else if (refBasemapId && worldBaseTable) {
          const bBounds = getCatalogBasemapBounds();
          if (bBounds) {
            untrack(() =>
              mapBounds.fitToBounds(bBounds, {
                animate: true,
                reason: 'basemap'
              })
            );
          }
        }
      }
    }
  });

  $effect(() => {
    void basemapService.projectionPresets;
    untrack(() => scheduleLayerUpdate('effect:projectionPresets'));
  });

  $effect(() => {
    const currentCount = datasetsStore.datasets.length;
    const currentProjectSourceFileCount = untrack(
      () => projectStore.currentProject?.data?.sourceFiles?.length ?? 0
    );
    const visualizationCount = visualizationStore.visualizations.length;

    if (currentCount > 0) {
      previousDatasetCount = currentCount;
      if (projectEmptyResetTimeoutId) {
        clearTimeout(projectEmptyResetTimeoutId);
        projectEmptyResetTimeoutId = null;
      }
    }

    if (currentCount === 0 && previousDatasetCount > 0 && mapInit.isMapLoaded) {
      if (visualizationCount > 0) {
        return;
      }

      if (currentProjectSourceFileCount > 0) {
        return;
      }

      if (projectEmptyResetTimeoutId) {
        return;
      }

      projectEmptyResetTimeoutId = setTimeout(() => {
        projectEmptyResetTimeoutId = null;

        const datasetsCountNow = datasetsStore.datasets.length;
        const sourceFileCountAfterDelay =
          projectStore.currentProject?.data?.sourceFiles?.length ?? 0;
        const visualizationCountNow = visualizationStore.visualizations.length;
        if (
          datasetsCountNow !== 0 ||
          sourceFileCountAfterDelay > 0 ||
          visualizationCountNow > 0 ||
          !mapInit.isMapLoaded
        ) {
          return;
        }

        previousDatasetCount = 0;

        pendingViewReset = true;
        projectionStore.clear();
        mapBounds.resetFitState();
        basemapStyleStore.reset();
        basemapLayersStore.resetToDefaults();
        worldBaseTable = null;
        scheduleLayerUpdate('effect:projectEmpty');
      }, MAP_TIMING.PROJECT_EMPTY_RESET_DEBOUNCE_MS);
    }
  });

  $effect(() => {
    const canUpdate = mapInit.isMapLoaded && !isSwitchingViewMode;
    const currentSourceFileCount = sourceFileCount;
    const refId = basemapStyleStore.referenceBasemapId;
    if (!hasData && canUpdate) {
      untrack(() => {
        scheduleLayerUpdate('effect:noData');
        if (!worldBaseTable && !refId && currentSourceFileCount === 0) {
          triggerOnReady();
        }
      });
    }
  });

  $effect(() => {
    const dataPresent = hasData;
    const refId = basemapStyleStore.referenceBasemapId;
    const currentSourceFileCount = sourceFileCount;

    if (
      (dataPresent || currentSourceFileCount > 0) &&
      !refId &&
      worldBaseTable
    ) {
      worldBaseTable = null;
      untrack(() => scheduleLayerUpdate('effect:clearDefaultBasemapForData'));
    }
  });

  $effect(() => {
    const canUpdate = mapInit.isMapLoaded && !isSwitchingViewMode;
    if (worldBaseTable && canUpdate) {
      untrack(() => {
        scheduleLayerUpdate('effect:worldBaseTable');

        if (!hasData) {
          triggerOnReady();

          if (pendingViewReset && worldBaseTable) {
            pendingViewReset = false;
            if (mapInit.viewMode === ViewMode.MAPLIBRE && mapInit.map) {
              const preset = getBasemapViewportPreset(
                basemapStyleStore.selectedStyle
              );
              if (preset) {
                mapBounds.fitToBounds(preset.bounds, {
                  animate: true,
                  reason: 'reset'
                });
              } else {
                const bounds = getCatalogBasemapBounds();
                if (bounds) {
                  mapBounds.fitToBounds(bounds, {
                    animate: true,
                    reason: 'reset'
                  });
                }
              }
            } else if (mapInit.viewMode === ViewMode.ORTHOGRAPHIC) {
              fitOrthographicViewport('reset');
            }
            // Orthographic reference bbox was refreshed by updateProjectionFromTable().
          }
        }
      });
    }
  });

  $effect(() => {
    void basemapStyleStore.selectedStyleUrl;
    untrack(() => {
      if (isSwitchingViewMode) {
        return;
      }
      mapBasemap.syncBasemapStyle();
    });
  });

  $effect(() => {
    const selectedStyle = basemapStyleStore.selectedStyle;
    const isMapLoaded = mapInit.isMapLoaded;
    const viewMode = mapInit.viewMode;
    const map = mapInit.map;

    if (
      selectedStyle !== BasemapStyle.BLANK_WHITE &&
      isMapLoaded &&
      viewMode === ViewMode.MAPLIBRE &&
      map
    ) {
      untrack(() =>
        scheduleLayerUpdateAfterStyleIdle(map, 'effect:selectedStyle-idle')
      );
    }
  });

  // A MapLibre map built with the selected style (project opened or reloaded,
  // switch from the orthographic engine) loads it without setStyle, so
  // onStyleLoaded never runs for it: the saved settings apply once it loads.
  $effect(() => {
    if (!mapInit.isMapLoaded) return;
    untrack(() => mapBasemap.syncStyleSettings());
  });

  $effect(() => {
    void basemapStyleStore.showLabels;
    untrack(() => mapBasemap.syncLabelsVisibility());
  });

  $effect(() => {
    void getLocale();
    untrack(() => mapBasemap.syncBasemapLanguage());
  });

  $effect(() => {
    void basemapStyleStore.groupVisibilityVersion;
    untrack(() => mapBasemap.syncGroupVisibility());
  });

  $effect(() => {
    void basemapStyleStore.opacity;
    untrack(() => mapBasemap.syncBasemapOpacity());
  });

  $effect(() => {
    void basemapStyleStore.viewportRequestVersion;

    const requestedStyle = basemapStyleStore.requestedViewportStyle;
    const preset = requestedStyle
      ? getBasemapViewportPreset(requestedStyle)
      : null;

    if (!preset) {
      return;
    }

    pendingMapLibreViewportPreset = { bounds: preset.bounds };

    untrack(() => {
      if (
        mapInit.isMapLoaded &&
        mapInit.viewMode === ViewMode.MAPLIBRE &&
        !isSwitchingViewMode &&
        !mapBasemap.isStyleLoading &&
        mapInit.map?.isStyleLoaded()
      ) {
        applyPendingMapLibreViewportPreset();
      }
    });
  });

  $effect(() => {
    void mapProjectionStore.projection;
    untrack(() => {
      mapBasemap.syncProjection();
      // In interleaved mode, Deck picks its map or globe view on a style
      // change or new props: MapLibre's setProjection is neither.
      mapInit.deckOverlay?.setProps({});

      if (
        mapInit.isMapLoaded &&
        mapInit.viewMode === ViewMode.MAPLIBRE &&
        !isSwitchingViewMode &&
        !mapBasemap.isStyleLoading
      ) {
        fitMapLibreViewportAfterViewModeSwitch('projection');
      }
    });
  });

  // A new projection or visualization redraws the whole map: the map dims
  // at once and fades back in when the new drawing is on screen, since the
  // reprojection or the new layers may take a while. Moving a projection's
  // parameters does not trigger it.
  const MAP_REVEAL_DIM_OPACITY = 0.25;
  const MAP_REVEAL_TIMEOUT_MS = 2000;
  let previousProjectionIdentity: string | null = null;
  let handledMapRevealVersion = untrack(() => mapRevealStore.version);
  let mapDimAnimation: Animation | null = null;
  let mapRevealFallbackId: ReturnType<typeof setTimeout> | null = null;

  function dimMapUntilRedrawn(): void {
    const duration = motionDuration(120);
    if (!mapContainer || duration === 0) return;
    mapDimAnimation?.cancel();
    mapDimAnimation = mapContainer.animate(
      [{ opacity: 1 }, { opacity: MAP_REVEAL_DIM_OPACITY }],
      { duration, fill: 'forwards' }
    );
    if (mapRevealFallbackId !== null) clearTimeout(mapRevealFallbackId);
    mapRevealFallbackId = setTimeout(revealRedrawnMap, MAP_REVEAL_TIMEOUT_MS);
  }

  function revealRedrawnMap(): void {
    if (!mapDimAnimation) return;
    if (mapRevealFallbackId !== null) {
      clearTimeout(mapRevealFallbackId);
      mapRevealFallbackId = null;
    }
    mapDimAnimation.cancel();
    mapDimAnimation = null;
    mapContainer?.animate(
      [{ opacity: MAP_REVEAL_DIM_OPACITY }, { opacity: 1 }],
      {
        duration: motionDuration(320),
        easing: 'cubic-bezier(0.2, 0, 0.38, 0.9)'
      }
    );
  }

  $effect(() => {
    const projectionState = getProjectionState();
    const identity = `${projectionState.selected}|${projectionState.customCode ?? ''}|${mapProjectionStore.projection}`;
    const revealVersion = mapRevealStore.version;
    untrack(() => {
      const changed =
        (previousProjectionIdentity !== null &&
          identity !== previousProjectionIdentity) ||
        revealVersion !== handledMapRevealVersion;
      previousProjectionIdentity = identity;
      handledMapRevealVersion = revealVersion;
      if (changed) dimMapUntilRedrawn();
    });
  });

  onDestroy(() => {
    if (mapRevealFallbackId !== null) clearTimeout(mapRevealFallbackId);
  });

  const projectionRenderTrigger = $derived.by(() => {
    const projectionState = getProjectionState();

    return `${buildProjectionRenderKey(projectionState)}|${mapProjectionStore.projection}`;
  });

  const layerUpdateTrigger = $derived({
    vizVersion: visualizationStore.version,
    basemapVersion: basemapLayersStore.version,
    basemapAuxVersion: basemapAuxLayersStore.version,
    basemapStyleVersion: basemapStyleStore.styleVersion,
    fontVersion: fontAssetsStore.version,
    highlightVersion: mapHighlightStore.version,
    joinControlKey: joinControlStore.renderKey,
    labelLayoutVersion: labelLayoutStore.version,
    labelPlacementViewVersion: labelPlacementViewStore.version,
    dataVersion,
    dataSize: `${tables.size}`,
    rowScopeVersion: rowScopeStore.version,
    projectionVersion: projectionRenderTrigger,
    selectedStep: globalState.selectedStep,
    isMapExporting: globalState.isMapExporting
  });

  const hasAutomaticLabelPlacement = $derived(
    visualizationStore.activeVisualizations.some(
      (viz) => getTextPrimitive(viz)?.automaticPlacement === true
    )
  );

  // Automatic label placement depends on the view: run it again once a zoom
  // or a pan has settled, in both render engines.
  $effect(() => {
    if (!hasAutomaticLabelPlacement) return;
    void mapInstanceStore.deckViewState;
    untrack(() => labelPlacementViewStore.scheduleRefresh());
  });

  // Moving, resizing or toggling a legend, a geo indication or an annotation
  // frees or covers labels: place them again once the item has settled.
  $effect(() => {
    if (!hasAutomaticLabelPlacement) return;
    void pageItemObstaclesStore.version;
    untrack(() => labelPlacementViewStore.scheduleRefresh());
  });

  // Switching to the page view or zooming the page resizes the canvas without
  // moving the view: the placement runs again on the resized viewport.
  $effect(() => {
    const canvas = mapInstanceStore.deckInstance?.getCanvas();
    if (!canvas || !hasAutomaticLabelPlacement) return;
    const observer = new ResizeObserver(() =>
      labelPlacementViewStore.scheduleRefresh()
    );
    observer.observe(canvas);
    return () => observer.disconnect();
  });

  $effect(() => {
    const map = mapInstanceStore.map;
    if (!map || !hasAutomaticLabelPlacement) return;
    const refresh = () => labelPlacementViewStore.scheduleRefresh();
    map.on('moveend', refresh);
    map.on('resize', refresh);
    return () => {
      map.off('moveend', refresh);
      map.off('resize', refresh);
    };
  });

  $effect(() => {
    void layerUpdateTrigger;

    const canUpdate = mapInit.isMapLoaded && !isSwitchingViewMode;
    if (canUpdate) {
      untrack(() => scheduleLayerUpdate('effect:layerUpdateTrigger'));
    }
  });

  $effect(() => {
    void projectionRenderTrigger;

    if (
      mapInit.isMapLoaded &&
      mapInit.viewMode === ViewMode.ORTHOGRAPHIC &&
      !isSwitchingViewMode
    ) {
      untrack(() => {
        syncOrthographicViewportAfterViewModeSwitch('projection', {
          fitViewport: false
        });
        scheduleLayerUpdate('effect:projectionRenderTrigger');
      });
    }
  });

  const referenceBasemap = useMapReferenceBasemap({
    getIsMapLoaded: () => mapInit.isMapLoaded,
    getViewMode: () => mapInit.viewMode,
    getMap: () => mapInit.map,
    getHasData: () => hasData,
    getIsSwitchingViewMode: () => isSwitchingViewMode,
    setWorldBaseTable: (table) => {
      worldBaseTable = table;
    },
    scheduleLayerUpdate,
    fitMapLibreBounds: (bounds) =>
      mapBounds.fitToBounds(bounds, {
        animate: true,
        reason: 'basemap'
      }),
    shouldPreserveManualViewport,
    queueSuggestedPreviewViewportSettled,
    resolveOrthographicBasemapReferenceState,
    requestPendingOrthographicFit: (reason) => {
      pendingOrthographicFit = true;
      pendingOrthographicFitReason = reason;
    },
    triggerOnReady,
    onReferenceBasemapLoadComplete: handleReferenceBasemapLoadComplete
  });

  $effect(() => {
    const sv = syncViewState;
    const deck = mapInit.deckInstance;
    const map = mapInit.map;
    if (!sv) return;

    if (sv.type === 'orthographic' && sv.target && deck) {
      const zoomBounds = resolveOrthographicZoomBounds();
      const orthographicViewState: DeckOrthographicViewStateMap = {
        main: {
          target: sv.target,
          zoom: sv.zoom,
          minZoom: zoomBounds.minZoom,
          maxZoom: zoomBounds.maxZoom
        }
      };
      deck.setProps({
        viewState: orthographicViewState as Parameters<
          typeof deck.setProps
        >[0]['viewState']
      });
    } else if (sv.type === 'maplibre' && sv.center && map) {
      if (!shouldApplyMapLibreSync(sv.center, sv.zoom)) {
        return;
      }

      isApplyingMapLibreSync = true;
      map.jumpTo({ center: sv.center, zoom: sv.zoom });
    }
  });

  const labelEditing = useLabelEditing({
    getContainer: () => mapContainer,
    isEnabled: () =>
      !isFacetCell &&
      globalState.selectedStep === ToolbarStep.Styling &&
      !globalState.isMapExporting,
    pick: (x, y, radius) => {
      const target = mapInit.deckOverlay ?? mapInit.deckInstance;
      return target?.pickObject({ x, y, radius }) ?? null;
    },
    isHintEnabled: () =>
      !isFacetCell &&
      globalState.selectedStep === ToolbarStep.Visualizations &&
      !globalState.isMapExporting,
    onLockedLabel: () =>
      showInfo(
        m.label_edit_in_styling_title(),
        m.label_edit_in_styling_subtitle(),
        'top-left'
      )
  });

  onMount(() => {
    if (!mapContainer) {
      return;
    }

    const container = mapContainer;

    const initialViewMode = shouldUseMapLibreInterleaved({
      requiresMapLibre: basemapStyleStore.requiresMapLibre,
      hasOSMBasemap: osmBasemapStore.isActive
    })
      ? ViewMode.MAPLIBRE
      : ViewMode.ORTHOGRAPHIC;
    mapInit.initialize(container, initialViewMode);

    updateCanvasSize();

    referenceBasemap.markInitialLoadingIfNeeded();

    const resizeObserver = new ResizeObserver(() => {
      updateCanvasSize();

      const canUpdate = mapInit.isMapLoaded && !isSwitchingViewMode;
      if (canUpdate && mapInit.viewMode === ViewMode.MAPLIBRE) {
        mapInit.map?.resize();
      }

      if (canUpdate) {
        if (resizeTimeoutId) {
          clearTimeout(resizeTimeoutId);
        }
        resizeTimeoutId = setTimeout(() => {
          scheduleLayerUpdate('resizeObserver');
          resizeTimeoutId = null;
        }, MAP_TIMING.MAP_RESIZE_DEBOUNCE_MS);
      }
    });
    resizeObserver.observe(container);

    return () => {
      resizeObserver.disconnect();
      mapInit.destroy();
      projectionStore.reset();
      waitingForStyleIdle = false;
      if (maxWaitTimeoutId) {
        clearTimeout(maxWaitTimeoutId);
      }
      if (resizeTimeoutId) {
        clearTimeout(resizeTimeoutId);
      }
      if (layerUpdateTimeoutId) {
        clearTimeout(layerUpdateTimeoutId);
      }
      if (projectEmptyResetTimeoutId) {
        clearTimeout(projectEmptyResetTimeoutId);
      }
    };
  });

  let attributionTooltipTrigger = $state<HTMLElement | null>(null);

  // The tile credit is a MapLibre control, outside Svelte: the tooltip that
  // says it stays out of the export is wired onto its element.
  $effect(() => {
    const map = mapInit.map;
    if (!map || !mapInit.isMapLoaded) return;
    const attribution = map
      .getContainer()
      .querySelector<HTMLElement>('.maplibregl-ctrl-attrib');
    if (!attribution) return;
    attribution
      .querySelector('.maplibregl-ctrl-attrib-button')
      ?.removeAttribute('title');

    const show = () => {
      attributionTooltipTrigger = attribution;
    };
    const hide = () => {
      attributionTooltipTrigger = null;
    };
    attribution.addEventListener('mouseenter', show);
    attribution.addEventListener('mouseleave', hide);
    attribution.addEventListener('focusin', show);
    attribution.addEventListener('focusout', hide);
    return () => {
      attribution.removeEventListener('mouseenter', show);
      attribution.removeEventListener('mouseleave', hide);
      attribution.removeEventListener('focusin', show);
      attribution.removeEventListener('focusout', hide);
      attributionTooltipTrigger = null;
    };
  });
</script>

<ColorBlindnessFilterDefs matrix={colorBlindnessMatrix} />

{#if isFacetCell}
  <div
    class="map-stage facet-cell-stage"
    style="width: {width}px; height: {height}px;{colorBlindnessFilterStyle}"
  >
    <div
      bind:this={mapContainer}
      class="map-canvas"
      style={mapCanvasStyle}
    ></div>

    {#if isSwitchingViewMode}
      <div class="view-mode-loader" transition:fade={{ duration: 200 }}>
        <SkeletonPlaceholder style="width: 100%; height: 100%;" />
      </div>
    {/if}
  </div>
{:else}
  <div class="page-container" style="{pageStyle}{colorBlindnessFilterStyle}">
    {#if showPageGrid}
      <PageGridOverlay page={pageSize} displayScale={pageDisplayScale} />
    {/if}
    {#if !isFacetCell}
      <PageGuidesOverlay displayScale={pageDisplayScale} />
    {/if}

    <div
      class="map-stage page-map-stage"
      class:is-empty={isBlankCanvas}
      style={mapStageStyle}
    >
      <div
        bind:this={mapContainer}
        class="map-canvas"
        class:is-empty={isBlankCanvas}
        class:is-over-label={labelEditing.isOverLabel}
        style={mapCanvasStyle}
      ></div>
      <LabelHoverFrame box={labelEditing.hoverBox} />

      {#if isSwitchingViewMode}
        <div class="view-mode-loader" transition:fade={{ duration: 200 }}>
          <SkeletonPlaceholder style="width: 100%; height: 100%;" />
        </div>
      {/if}
    </div>

    <!-- Layout items sit in the margin box, independent of the map frame, so
         they live outside the clipped map stage. -->
    {#if showGeoIndicationsOverlay}
      <div class="layout-stage" style={layoutStageStyle}>
        <GeoIndicationsOverlay
          interactive={isStylingMode}
          hidden={isDataStep}
        />
      </div>
    {/if}

    {#if showLegendOverlay}
      <div class="layout-stage" style={layoutStageStyle}>
        <LegendOverlay hidden={isDataStep} />
      </div>
    {/if}

    {#if showAnnotationOverlay}
      <AnnotationOverlay interactive={isStylingMode} hidden={isDataStep} />
    {/if}

    {#if labelEditing.editRequest}
      {#key labelEditing.editRequest}
        <LabelTextEditor
          request={labelEditing.editRequest}
          onclose={labelEditing.closeEditor}
        />
      {/key}
    {/if}
  </div>
{/if}

{#if attributionTooltipTrigger}
  <TooltipBubble
    text={m.basemap_attribution_tooltip()}
    trigger={attributionTooltipTrigger}
    direction="top"
    align="start"
  />
{/if}

<style>
  .page-container {
    position: relative;
    flex-shrink: 0;
    box-shadow: 0 4px 16px rgba(0, 0, 0, 0.15);
  }

  .map-stage {
    position: relative;
    overflow: hidden;
  }

  .page-map-stage {
    position: absolute;
  }

  .layout-stage {
    position: absolute;
    pointer-events: none;
  }

  .map-stage.is-empty {
    background: #ffffff;
  }

  .map-canvas.is-empty :global(canvas) {
    opacity: 0;
  }

  .map-canvas {
    position: relative;
    width: 100%;
    height: 100%;
  }

  .map-canvas :global(canvas) {
    display: block;
  }

  /* Deck.gl and MapLibre rewrite the canvas cursor on every frame. */
  .map-canvas.is-over-label :global(canvas) {
    cursor: move !important;
  }

  .view-mode-loader {
    position: absolute;
    inset: 0;
    z-index: var(--z-dropdown);
    pointer-events: none;
  }

  .view-mode-loader :global(.bx--skeleton__placeholder) {
    width: 100%;
    height: 100%;
  }

  :global(.maplibregl-ctrl-attrib) {
    font-size: 0.625rem;
    line-height: 1rem;
  }

  /* The credit stays readable on demand but recedes. */
  :global(.maplibregl-ctrl-attrib.maplibregl-compact) {
    background: color-mix(
      in srgb,
      var(--khartis-control-surface-background, #ffffff) 70%,
      transparent
    );
    color: var(--cds-text-secondary);
    opacity: 0.6;
    filter: grayscale(1);
    transition: opacity 150ms ease;
  }

  /* Hidden from the exports but kept in the layout: the scale stacked with
     it in the same corner stays where the map shows it. */
  :global(.is-exporting-map .maplibregl-ctrl-attrib) {
    visibility: hidden;
  }

  :global(.maplibregl-ctrl-attrib.maplibregl-compact:hover),
  :global(.maplibregl-ctrl-attrib.maplibregl-compact:focus-within),
  :global(.maplibregl-ctrl-attrib.maplibregl-compact-show) {
    opacity: 1;
  }
</style>
