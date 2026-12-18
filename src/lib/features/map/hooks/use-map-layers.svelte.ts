import type { Layer } from '@deck.gl/core';
import { untrack } from 'svelte';
import type { MapboxOverlay } from '@deck.gl/mapbox';
import type { Matrix4 } from '@math.gl/core';
import type { Map as MapLibreMap } from 'maplibre-gl';
import type { Table as ArrowTable } from 'apache-arrow/Arrow';
import { LogCategory, logger } from '$lib/features/commons/utils/logger';
import {
  Duck,
  duckDBOrchestrator,
  isBuiltTableFresh,
  isTableBuildPending
} from '$lib/features/duckdb';
import type {
  PrimitiveFilter,
  VisualizationConfig
} from '$lib/features/commons/stores/visualization.store.svelte';
import {
  ALL_PRIMITIVE_FILTERS,
  getLinePrimitive,
  getPolygonPrimitive,
  getSymbolPrimitive,
  getTextPrimitive,
  PrimitiveFilterType
} from '$lib/features/commons/stores/visualization.store.svelte';
import { basemapStyleStore } from '$lib/features/commons/stores/basemap-style.store.svelte';
import { datasetsStore } from '$lib/features/commons/stores/datasets.store.svelte';
import { mapProjectionStore } from '../stores/map-projection.store.svelte';
import { osmBasemapStore } from '../stores/osm-basemap.store.svelte';
import { projectionStore } from '../stores/projection.store.svelte';
import { mapHighlightStore } from '../stores/map-highlight.store.svelte';
import { mapLoadingStore } from '../stores/map-loading.store.svelte';
import { mapHoverHighlightStore } from '../stores/map-hover-highlight.store.svelte';
import { hiddenLabelsStore } from '../stores/hidden-labels.store.svelte';
import { labelLayoutStore } from '../stores/label-layout.store.svelte';
import { globalState } from '$lib/features/commons/stores/global.svelte';
import { basemapService } from '../services/basemap.service.svelte';
import {
  BASEMAP_LAYER_ID,
  basemapLayersStore
} from '../stores/basemap-layers.store.svelte';
import { SYNTHETIC_AUX_LAYER_KEY } from '$lib/features/commons/constants/basemap.constants';
import {
  type BasemapRowOrderEntry,
  createBasemapLayers,
  createDeckLayers,
  createSelectionOverlay,
  type MetadataLayerEntry
} from '../layers';
import { extractGeometryInfo } from '../io';
import { isPolygonGeometryType } from '../layers/layer-highlight.utils';
import {
  fitFrameToAspect,
  resolveUnprojectedFrameBbox
} from '../utils/basemap-frame.utils';
import { buildProjectionForBasemap } from '../utils/geoarrow-stream-bridge.utils';
import { DeckLayerId, GeometryType } from '../constants';
import type {
  BBox,
  DeckDataRow,
  LayerContext,
  SplitRenderingTable
} from '../types';
import type { DeckInstance } from './use-map-init.svelte';
import {
  BasemapLayerType,
  GeoreferenceType
} from '$lib/features/commons/constants/ui.constants';
import { NEUTRAL_CARTOGRAPHY_RGBA_COLORS } from '$lib/features/commons/constants/colors.constants';
import {
  selectRowsByIndices,
  selectRowsInScope
} from '../utils/arrow-filter.utils';
import {
  buildDatasetPreviewScopeId,
  rowScopeStore
} from '../stores/row-scope.store.svelte';
import { get_bbox_center, get_max_scale } from '../core/projscreen';
import { getSplitMatchedGeometryRowIndices } from '../layers/split-rendering-accessors';
import {
  applyPanelRenderOrder,
  getVisualizationRenderOrder
} from '../utils/layer-order.utils';
import {
  buildBasemapSubLayerId,
  buildVisualizationSubLayerId,
  classifyThematicLayerPrimitive,
  isPerKeyAuxLayerType,
  type LayerOrderRow,
  mergeLayerOrder,
  shouldRenderDeckBelowTiledLabels
} from '../utils/layer-panel-row.utils';
import { facetsStore } from '$lib/features/step-toolbar/tools/facets';
import { layerOrderStore } from '$lib/features/step-toolbar/tools/layers/layer-order.store.svelte';
import { getProjectionState } from '$lib/features/step-toolbar/tools/projections';
import type { ProjectionLike } from '@ateliercartographie/geoarrow-deck-stream';
import type { BasemapMetadata } from '../types/basemap.types';
import {
  isGeoArrowTableInProjectedCrs,
  shouldReprojectDatasetForActiveProjection,
  shouldUseIdentityProjectionForDatasetCrs
} from '../utils/dataset-crs.utils';
import { fitBasemapRenderProjection } from '../utils/fit-basemap-render-projection.utils';
import {
  shouldShowGeneratedOrthographicOceanLayer,
  shouldShowOrthographicBasemapLayers
} from '../utils/orthographic-basemap-visibility.utils';
import { resolveProjectionForRender } from '../utils/projection-priority.utils';
import { recordAppliedLayers } from '../utils/applied-layers.utils';
import {
  MAP_RENDER_ENGINE,
  type MapRenderEngine
} from '../utils/render-engine.utils';
import {
  applyProjectionSphereMask,
  createProjectionSphereMaskLayer,
  createProjectionSphereOutlineLayer
} from '../utils/projection-sphere-mask.utils';
import { basemapAuxLayersStore } from '../stores/basemap-aux-layers.store.svelte';
import { resolveViewLabels } from '../utils/projection-preset-names.utils';
import { getLocale } from '$lib/paraglide/runtime';
import { hexToRgb } from '$lib/features/commons/utils/color-utils';
import { resolveUserProjectionOverride } from '../utils/user-projection.utils';
import { getRepresentativePointArrowTable } from '$lib/features/duckdb/orchestrator/arrow-ops';
import { resolveRepresentativePointTableName } from '../utils/representative-point-table.utils';
import { getBasemapCentroidsTableName } from '../services/basemap-import.service';
import { dataTabState } from '$lib/features/commons/stores/data-tab.store.svelte';
import { JOINED_BASEMAP_COLUMN } from '$lib/features/commons/constants/data.constants';
import { joinControlStore } from '../stores/join-control.store.svelte';
import {
  createJoinControlHoverLayers,
  createJoinControlLayers,
  toUnjoinedRows,
  type JoinControlHoverSource,
  type JoinControlLayers
} from '../layers/join-control-layers';
import { buildPendingJoinMappings } from '../utils/join-control.utils';
import { createReferenceEntityProbeLayer } from '../layers/reference-entity-probe-layer';
import { ToolbarStep } from '$lib/features/commons/types/global';

const JOIN_CONTROL_LAYER_PREFIX = 'join-control-';
const REFERENCE_ENTITY_PROBE_LAYER_PREFIX = 'reference-entity-probe-';

const GEOMETRY_TO_PRIMITIVE: Partial<Record<GeometryType, PrimitiveFilter>> = {
  [GeometryType.POINT]: PrimitiveFilterType.POINT,
  [GeometryType.MULTIPOINT]: PrimitiveFilterType.POINT,
  [GeometryType.LINESTRING]: PrimitiveFilterType.LINE,
  [GeometryType.MULTILINESTRING]: PrimitiveFilterType.LINE,
  [GeometryType.POLYGON]: PrimitiveFilterType.POLYGON,
  [GeometryType.MULTIPOLYGON]: PrimitiveFilterType.POLYGON
};

const ORTHOGRAPHIC_BASEMAP_LAYER_PREFIXES = [
  DeckLayerId.BASEMAP_TERRE,
  DeckLayerId.BASEMAP_MERS,
  DeckLayerId.BASEMAP_LACS,
  DeckLayerId.BASEMAP_RIVIERES,
  DeckLayerId.BASEMAP_RELIEF,
  DeckLayerId.BASEMAP_EQUATEUR,
  DeckLayerId.BASEMAP_MERIDIENS,
  DeckLayerId.BASEMAP_FRONTIERES,
  DeckLayerId.BASEMAP_VILLES,
  DeckLayerId.BASEMAP_VILLES_LABELS,
  DeckLayerId.BASEMAP_VUES_LABELS,
  DeckLayerId.BASEMAP_META_LAND,
  DeckLayerId.BASEMAP_META_LIMIT,
  DeckLayerId.BASEMAP_META_GRATICULE,
  DeckLayerId.BASEMAP_META_GEO_LINES,
  DeckLayerId.BASEMAP_META_CENTROID
] as const;

const GENERATED_ORTHOGRAPHIC_BASEMAP_LAYER_IDS = new Set<string>([
  BASEMAP_LAYER_ID.MERS,
  BASEMAP_LAYER_ID.EQUATEUR,
  BASEMAP_LAYER_ID.MERIDIENS
]);

const GENERATED_ORTHOGRAPHIC_OCEAN_LAYER_IDS = new Set<string>([
  BASEMAP_LAYER_ID.MERS
]);

const GENERATED_ORTHOGRAPHIC_CONTEXT_LAYER_IDS = new Set<string>([
  BASEMAP_LAYER_ID.EQUATEUR,
  BASEMAP_LAYER_ID.MERIDIENS
]);

const DEFAULT_GENERATED_OCEAN_COLOR = '#ffffff';
const DEFAULT_GENERATED_OCEAN_OPACITY = 100;
const CARTE_FACILE_LAYER_GROUP_METADATA_KEY = 'cartefacile:group';
const CARTE_FACILE_LABEL_GROUP_ID = 'labels';

export interface UseMapLayersProps {
  getDeckOverlay: () => MapboxOverlay | null;
  getDeckInstance: () => DeckInstance | null;
  getMap: () => MapLibreMap | null;
  getIsMapLoaded: () => boolean;
  getWorldBaseTable: () => ArrowTable | null;
  getActiveVisualizations: () => VisualizationConfig[];
  buildLayerContextForViz: (viz: VisualizationConfig) => LayerContext;
  getProjectionMetadataForDataset?: (
    datasetId: string
  ) => BasemapMetadata | null;
  getProjectionFitBbox?: () => BBox | null;
  getProjectionForSphereMask?: () => ProjectionLike | undefined;
  getModelMatrix?: () => Matrix4 | null | undefined;
  getPageDisplayScale?: () => number;
  getShouldRenderDatasetFallbacks?: () => boolean;
  onBasemapLayersLoaded?: () => void;
  onRepresentativePointTablesLoaded?: () => void;
}

export interface UseMapLayersReturn {
  updateLayers: (
    tables: Map<string, ArrowTable>,
    splitData?: Map<string, SplitRenderingTable>,
    densityTables?: Map<string, ArrowTable>
  ) => void;
  syncInterleavedLayerOrder: () => boolean;
}

function visualizationHasEnabledPrimitive(viz: VisualizationConfig): boolean {
  return (
    getSymbolPrimitive(viz)?.enabled === true ||
    getLinePrimitive(viz)?.enabled === true ||
    getTextPrimitive(viz)?.enabled === true ||
    getPolygonPrimitive(viz)?.enabled === true
  );
}

export function useMapLayers(props: UseMapLayersProps): UseMapLayersReturn {
  const {
    getDeckOverlay,
    getDeckInstance,
    getMap,
    getIsMapLoaded,
    getWorldBaseTable,
    getActiveVisualizations,
    buildLayerContextForViz,
    getProjectionMetadataForDataset,
    getProjectionFitBbox,
    getProjectionForSphereMask,
    getModelMatrix,
    getPageDisplayScale,
    getShouldRenderDatasetFallbacks,
    onBasemapLayersLoaded,
    onRepresentativePointTablesLoaded
  } = props;

  const DATA_PREVIEW_FILL_COLOR: [number, number, number] = [96, 96, 96];
  const DATA_PREVIEW_STROKE_COLOR: [number, number, number] = [255, 255, 255];
  const DATA_PREVIEW_FILL_OPACITY = 0.9;
  const DATA_PREVIEW_STROKE_WIDTH = 1;
  const DATA_PREVIEW_STROKE_OPACITY = 1;
  const DATA_PREVIEW_TERRITORY_FILL_COLOR: [number, number, number] = [
    NEUTRAL_CARTOGRAPHY_RGBA_COLORS.land[0],
    NEUTRAL_CARTOGRAPHY_RGBA_COLORS.land[1],
    NEUTRAL_CARTOGRAPHY_RGBA_COLORS.land[2]
  ];

  function referenceBasemapDrawsPolygons(
    basemapId: string | null | undefined
  ): boolean {
    const referenceBasemapId = basemapStyleStore.referenceBasemapId;
    const metadata = basemapService.currentMetadata;
    return (
      Boolean(referenceBasemapId) &&
      basemapId === referenceBasemapId &&
      metadata?.file === referenceBasemapId &&
      metadata.layers.some((layer) => layer.type === BasemapLayerType.LAND)
    );
  }

  function buildDatasetFallbackContext(datasetId: string): LayerContext {
    const scopedRowIds = rowScopeStore.getScopedRowIds(
      buildDatasetPreviewScopeId(datasetId),
      undefined
    );
    return {
      ...(scopedRowIds && {
        scopedRowIdsByPrimitive: Object.fromEntries(
          ALL_PRIMITIVE_FILTERS.map((primitive) => [primitive, scopedRowIds])
        )
      }),
      viz: null,
      datasetId,
      fillColor: DATA_PREVIEW_FILL_COLOR,
      symbolFillColor: DATA_PREVIEW_FILL_COLOR,
      strokeColor: DATA_PREVIEW_STROKE_COLOR,
      fillOpacity: DATA_PREVIEW_FILL_OPACITY,
      strokeWidth: DATA_PREVIEW_STROKE_WIDTH,
      strokeOpacity: DATA_PREVIEW_STROKE_OPACITY,
      statistics: { min: 0, max: 100 },
      categoryColorMap: null,
      highlightedRowIds: mapHighlightStore.hasHighlights
        ? mapHighlightStore.highlightedRowIds
        : undefined,
      highlightVersion: mapHighlightStore.version
    };
  }

  // At the Data step the dataset joined to the reference basemap is drawn by
  // the basemap: its territories take the color of their join status.
  function createDatasetJoinControlLayers(
    datasetId: string,
    joinedBasemapFile: string | null,
    split: SplitRenderingTable | undefined,
    ctx: LayerContext,
    showsBasemapLayers: boolean
  ): JoinControlLayers | null {
    const metadata = basemapService.currentMetadata;
    if (
      !split ||
      !joinedBasemapFile ||
      metadata?.file !== joinedBasemapFile ||
      datasetId !== datasetsStore.selectedDatasetId ||
      dataTabState.geolocation.geoReference !== GeoreferenceType.ENTITIES ||
      untrack(() => globalState.isMapExporting) ||
      !split.dataset.schema.fields.some(
        (field) => field.name === JOINED_BASEMAP_COLUMN.ID
      )
    ) {
      return null;
    }

    const datasetEntry = datasetsStore.datasets.find(
      (dataset) => dataset.id === datasetId
    );
    const orchestratorDatasetId = datasetEntry?.sourceFileId || datasetId;
    const geoColumn =
      duckDBOrchestrator.findDatasetByIdOrSourceFile(orchestratorDatasetId)
        ?.geoColumn ?? datasetEntry?.geoColumn;
    // A deleted linked column leaves the geo column naming nothing until
    // another one is linked: there is no join to grade.
    if (
      !geoColumn ||
      !split.dataset.schema.fields.some((field) => field.name === geoColumn)
    ) {
      return null;
    }

    const statuses = joinControlStore.request({
      datasetId,
      orchestratorDatasetId,
      datasetTable: split.dataset,
      basemap: metadata,
      geoColumn,
      excludedValues: dataTabState.basemapJoin.ignoredEntities.map(
        (entity) => entity.dataValue
      ),
      pendingMappings: buildPendingJoinMappings(
        dataTabState.basemapJoin.joinMappings,
        joinControlStore.getClearedValues(datasetId)
      )
    });
    if (!statuses || joinControlStore.getRevealProgress(datasetId) === 0) {
      return null;
    }
    // The finalized join belongs to the variable it was built on. Once the
    // panel links another one, nothing is joined until it is finalized again,
    // which never happens for a variable that matches nothing.
    const isCurrentJoin =
      statuses.geoColumn === geoColumn &&
      dataTabState.geolocation.linkedVariableName === geoColumn;

    return createJoinControlLayers({
      layerId: `${JOIN_CONTROL_LAYER_PREFIX}${datasetId}${
        ctx.projectionSuffix ? `-${ctx.projectionSuffix}` : ''
      }`,
      geometry: split.geometry,
      featureIdColumn: split.featureIdColumn,
      dataset: split.dataset,
      geoColumn,
      sourceIsFile: Boolean(datasetEntry?.geometry),
      rows: isCurrentJoin ? statuses.rows : toUnjoinedRows(statuses.rows),
      outlineTerritories:
        !showsBasemapLayers ||
        !metadata.layers.some((layer) => layer.type === BasemapLayerType.LIMIT),
      ctx
    });
  }

  function findFirstSymbolLayerId(map: MapLibreMap): string | undefined {
    const style = map.getStyle();
    if (!style?.layers) return undefined;

    let firstSymbolLayerId: string | undefined;

    for (const layer of style.layers) {
      if (layer.type !== 'symbol') {
        continue;
      }

      firstSymbolLayerId ??= layer.id;

      const metadata = layer.metadata as Record<string, unknown> | undefined;
      if (
        metadata?.[CARTE_FACILE_LAYER_GROUP_METADATA_KEY] ===
        CARTE_FACILE_LABEL_GROUP_ID
      ) {
        return layer.id;
      }
    }
    return firstSymbolLayerId;
  }

  function getLayerBeforeIdKey(layers: Layer<DeckDataRow>[]): string {
    const beforeIds = new Set<string>();
    for (const layer of layers) {
      const beforeId = (layer.props as { beforeId?: unknown }).beforeId;
      if (typeof beforeId === 'string') {
        beforeIds.add(beforeId);
      }
    }
    return [...beforeIds].join('|');
  }

  let lastAppliedMapLibreBeforeIdKey = '';

  function applyBeforeIdToLayers(
    layers: Layer<DeckDataRow>[],
    beforeId: string | undefined
  ): Layer<DeckDataRow>[] {
    return layers.map((layer) => {
      const currentBeforeId = (layer.props as { beforeId?: unknown }).beforeId;
      if (currentBeforeId === beforeId) {
        return layer;
      }

      return layer.clone({ beforeId }) as Layer<DeckDataRow>;
    });
  }

  // The hover outline rides on top of the applied stack instead of entering
  // it, so a hover never rebuilds the thematic layers. It is dropped once its
  // source layer is gone or has moved to a new placement, and while exporting.
  function withHoverHighlight(
    layers: Layer<DeckDataRow>[]
  ): Layer<DeckDataRow>[] {
    const overlay = untrack(() => mapHoverHighlightStore.overlay);
    const sourceLayerId = mapHoverHighlightStore.sourceLayerId;
    const isExporting = untrack(() => globalState.isMapExporting);
    if (!overlay || !sourceLayerId || isExporting) {
      return layers;
    }
    const sourceLayer = layers.find((layer) => layer.id === sourceLayerId);
    if (
      !sourceLayer ||
      sourceLayer.props.modelMatrix !== overlay.props.modelMatrix
    ) {
      return layers;
    }
    return [...layers, overlay as Layer<DeckDataRow>];
  }

  // A dragged label is drawn on top of the applied stack, so following the
  // pointer never rebuilds the thematic layers.
  function withLabelDragPreview(
    layers: Layer<DeckDataRow>[]
  ): Layer<DeckDataRow>[] {
    const preview = untrack(() => labelLayoutStore.dragPreview);
    const isExporting = untrack(() => globalState.isMapExporting);
    if (!preview || preview.length === 0 || isExporting) {
      return layers;
    }
    return [...layers, ...(preview as Layer<DeckDataRow>[])];
  }

  // Ghosts of the labels the placement hid, in the Styling step: drawn on top
  // like the drag preview, so a hover never rebuilds the thematic layers.
  function withHiddenLabelGhosts(
    layers: Layer<DeckDataRow>[]
  ): Layer<DeckDataRow>[] {
    const ghosts = untrack(() => hiddenLabelsStore.ghostLayers);
    return ghosts.length > 0
      ? [...layers, ...(ghosts as Layer<DeckDataRow>[])]
      : layers;
  }

  let joinControlHoverSource: JoinControlHoverSource | null = null;

  // Hovering a value in the join panel or a row of the table outlines its
  // territory over the applied stack, like the map hover.
  function withJoinControlHover(
    layers: Layer<DeckDataRow>[]
  ): Layer<DeckDataRow>[] {
    const target = untrack(() => joinControlStore.hoverTarget);
    const source = joinControlHoverSource;
    if (
      !target ||
      !source ||
      untrack(() => globalState.isMapExporting) ||
      !layers.some((layer) => layer.id === source.fillLayerId)
    ) {
      return layers;
    }
    return [...layers, ...createJoinControlHoverLayers(source, target)];
  }

  // The join fades in over the applied stack the first time it is drawn.
  function withJoinControlReveal(
    layers: Layer<DeckDataRow>[]
  ): Layer<DeckDataRow>[] {
    const progress = untrack(() =>
      joinControlStore.getRevealProgress(datasetsStore.selectedDatasetId ?? '')
    );
    if (progress >= 1) return layers;
    return layers.map((layer) =>
      layer.id.startsWith(JOIN_CONTROL_LAYER_PREFIX)
        ? (layer.clone({
            opacity: (layer.props.opacity ?? 1) * progress
          }) as Layer<DeckDataRow>)
        : layer
    );
  }

  $effect(() => {
    void mapHoverHighlightStore.overlay;
    void labelLayoutStore.dragPreview;
    void hiddenLabelsStore.ghostLayers;
    void joinControlStore.hoverTarget;
    void joinControlStore.getRevealProgress(
      datasetsStore.selectedDatasetId ?? ''
    );
    untrack(() => {
      forgetLayersOfPreviousEngine();
      if (lastAppliedLayers.length > 0) {
        setLayers(lastAppliedLayers);
      }
    });
  });

  function setLayers(stack: Layer<DeckDataRow>[]): boolean {
    const layers = withLabelDragPreview(
      withHiddenLabelGhosts(
        withHoverHighlight(withJoinControlReveal(withJoinControlHover(stack)))
      )
    );
    const deckOverlay = getDeckOverlay();
    const deckInstance = getDeckInstance();
    const target = deckOverlay ?? deckInstance;
    if (import.meta.env.DEV && target) {
      recordAppliedLayers(target, layers);
    }

    try {
      if (deckOverlay) {
        const nextBeforeIdKey = getLayerBeforeIdKey(layers);
        if (nextBeforeIdKey !== lastAppliedMapLibreBeforeIdKey) {
          deckOverlay.setProps({ layers: [] });
        }
        deckOverlay.setProps({ layers });
        lastAppliedMapLibreBeforeIdKey = nextBeforeIdKey;
        lastAppliedEngine = MAP_RENDER_ENGINE.MAPLIBRE_INTERLEAVED;
        return true;
      }
      if (deckInstance) {
        lastAppliedMapLibreBeforeIdKey = '';
        deckInstance.setProps({ layers });
        lastAppliedEngine = MAP_RENDER_ENGINE.DECK_ORTHOGRAPHIC;
        return true;
      }
      return false;
    } catch (error) {
      logger.error(
        'Failed to apply Deck.gl layers on current rendering context',
        LogCategory.MAP,
        error
      );
      return false;
    }
  }

  let lastAppliedLayers: Layer<DeckDataRow>[] = [];
  let lastAppliedEngine: MapRenderEngine | null = null;

  // A stack holds the coordinates of the engine it was built for: projected
  // for the orthographic view, longitude and latitude for MapLibre. Reapplied
  // after a switch, it draws the old shapes misplaced until the new stack
  // arrives, and a dashed line throws deck.gl's `invalid latitude`.
  function forgetLayersOfPreviousEngine(): void {
    const engine = getDeckOverlay()
      ? MAP_RENDER_ENGINE.MAPLIBRE_INTERLEAVED
      : getDeckInstance()
        ? MAP_RENDER_ENGINE.DECK_ORTHOGRAPHIC
        : null;
    if (engine && lastAppliedEngine && engine !== lastAppliedEngine) {
      lastAppliedLayers = [];
    }
  }

  // Interleaved mode inserts the whole deck stack at one point in the MapLibre
  // style, so the tiled labels row's position in the flat layer order decides
  // whether the thematic layers go under the labels or over the entire style.
  function resolveTiledBasemapBeforeId(map: MapLibreMap): string | undefined {
    return shouldRenderDeckBelowTiledLabels(layerOrderStore.order)
      ? findFirstSymbolLayerId(map)
      : undefined;
  }

  function syncInterleavedLayerOrder(): boolean {
    forgetLayersOfPreviousEngine();
    const deckOverlay = getDeckOverlay();
    const map = getMap();

    if (!deckOverlay || !map || lastAppliedLayers.length === 0) {
      return false;
    }

    const beforeId = resolveTiledBasemapBeforeId(map);
    const orderedLayers = applyBeforeIdToLayers(lastAppliedLayers, beforeId);
    const applied = setLayers(orderedLayers);

    if (applied) {
      lastAppliedLayers = orderedLayers;
    }

    return applied;
  }

  function isOrthographicBasemapLayer(layer: Layer<DeckDataRow>): boolean {
    const layerId = String(layer.id);
    return ORTHOGRAPHIC_BASEMAP_LAYER_PREFIXES.some(
      (prefix) => layerId === prefix || layerId.startsWith(`${prefix}-`)
    );
  }

  function getPreservablePreviousLayers(
    shouldShowBasemapLayers: boolean
  ): Layer<DeckDataRow>[] {
    if (shouldShowBasemapLayers) {
      return lastAppliedLayers;
    }
    return lastAppliedLayers.filter(
      (layer) => !isOrthographicBasemapLayer(layer)
    );
  }

  const basemapProjectionCache = new WeakMap<
    NonNullable<BasemapMetadata>,
    Map<string, ProjectionLike>
  >();
  const representativePointTableCache = new WeakMap<ArrowTable, ArrowTable>();
  const representativePointGeometryInfoCache = new WeakMap<
    ArrowTable,
    NonNullable<ReturnType<typeof extractGeometryInfo>>
  >();
  const representativePointLoadPromises = new WeakMap<
    ArrowTable,
    Promise<void>
  >();
  const representativePointLoadFailures = new WeakSet<ArrowTable>();
  const representativePointNotifyOnReady = new WeakSet<ArrowTable>();
  let isWaitingForRepresentativePoints = false;
  const matchedSplitTableCache = new WeakMap<
    ArrowTable,
    WeakMap<ArrowTable, Map<string, ArrowTable>>
  >();
  let cachedProjectionOverrideKey: string | null = null;
  let cachedProjectionOverrideRef: ProjectionLike | undefined;

  function getProjectionViewportSize(): { width: number; height: number } {
    return {
      width: Math.max(1, projectionStore.fitSize.width),
      height: Math.max(1, projectionStore.fitSize.height)
    };
  }

  function getVisibleProjectedCanvasExtent():
    [[number, number], [number, number]] | null {
    const referenceBbox = projectionStore.referenceBbox;
    if (!referenceBbox) {
      const viewportSize = getProjectionViewportSize();
      return [
        [0, 0],
        [viewportSize.width, viewportSize.height]
      ];
    }

    const viewportSize = getProjectionViewportSize();
    const scale = get_max_scale(
      viewportSize,
      referenceBbox,
      projectionStore.fitPaddingPx
    );
    if (!Number.isFinite(scale) || scale <= 0) {
      return [
        [0, 0],
        [viewportSize.width, viewportSize.height]
      ];
    }

    const [centerX, centerY] = get_bbox_center(referenceBbox);
    const halfWidth = viewportSize.width / scale / 2;
    const halfHeight = viewportSize.height / scale / 2;

    return [
      [centerX - halfWidth, centerY - halfHeight],
      [centerX + halfWidth, centerY + halfHeight]
    ];
  }

  function getProjectionFromMetadata(
    metadata: BasemapMetadata | null | undefined,
    isOrthographicMode: boolean,
    fitBbox: BBox | null,
    fitPaddingPx: number
  ): ProjectionLike | undefined {
    if (!isOrthographicMode || !metadata || metadata.isCustom) {
      return undefined;
    }

    const viewportSize = getProjectionViewportSize();
    const cacheKey = [
      `${viewportSize.width}x${viewportSize.height}`,
      `padding:${fitPaddingPx}`,
      `bbox:${fitBbox?.join(',') ?? 'none'}`,
      `presets:${basemapService.projectionPresets !== null ? '1' : '0'}`
    ].join('|');
    const cached = basemapProjectionCache.get(metadata)?.get(cacheKey);
    if (cached) {
      return cached;
    }

    const projection = fitBasemapRenderProjection({
      projection: buildProjectionForBasemap(
        metadata,
        viewportSize.width,
        viewportSize.height,
        basemapService.projectionPresets
      ),
      metadata,
      fitBbox,
      width: viewportSize.width,
      height: viewportSize.height,
      padding: fitPaddingPx
    });
    let entryCache = basemapProjectionCache.get(metadata);
    if (!entryCache) {
      entryCache = new Map();
      basemapProjectionCache.set(metadata, entryCache);
    }
    entryCache.set(cacheKey, projection);
    return projection;
  }

  function getProjectionOverride(
    isOrthographicMode: boolean,
    fitBbox: BBox | null
  ): ProjectionLike | undefined {
    if (!isOrthographicMode) {
      return undefined;
    }

    const projState = getProjectionState();
    const viewportSize = getProjectionViewportSize();
    const fitPaddingPx = projectionStore.fitPaddingPx;
    if (!projState.overrideActive || projState.overrideSource !== 'manual') {
      return undefined;
    }

    if (!fitBbox) {
      return undefined;
    }

    const overrideKey = [
      projState.customCode
        ? `custom:${projState.customCode}`
        : projState.suggestionD3Config
          ? `d3:${JSON.stringify(projState.suggestionD3Config)}`
          : `preset:${projState.selected}`,
      `bbox:${fitBbox.join(',')}`,
      `viewport:${viewportSize.width}x${viewportSize.height}`,
      `padding:${fitPaddingPx}`,
      `center:${(projState.center ?? [projState.longitude, projState.latitude]).join(',')}`,
      `rotation:${projState.rotation}`
    ].join('|');

    if (overrideKey === cachedProjectionOverrideKey) {
      return cachedProjectionOverrideRef;
    }

    const projectionOverride = resolveUserProjectionOverride({
      state: projState,
      fitBbox,
      viewportSize,
      padding: fitPaddingPx,
      projectionPresets: basemapService.projectionPresets
    });

    cachedProjectionOverrideKey = overrideKey;
    cachedProjectionOverrideRef = projectionOverride;

    return projectionOverride;
  }

  function getDatasetGeometryCrs(datasetId: string): string | null | undefined {
    return datasetsStore.datasets.find((dataset) => dataset.id === datasetId)
      ?.geometry?.crs;
  }

  function getDatasetTableName(datasetId: string): string | null {
    const dataset = datasetsStore.datasets.find(
      (item) => item.id === datasetId
    );
    if (dataset?.tableName) {
      return dataset.tableName;
    }

    if (dataset?.sourceFileId) {
      return (
        duckDBOrchestrator.getDatasetBySourceFile(dataset.sourceFileId)
          ?.tableName ?? null
      );
    }

    return duckDBOrchestrator.getDatasetById(datasetId)?.tableName ?? null;
  }

  function getDatasetJoinedBasemap(datasetId: string): string | null {
    const dataset = datasetsStore.datasets.find(
      (item) => item.id === datasetId
    );
    if (dataset?.joinedBasemap) {
      return dataset.joinedBasemap;
    }

    if (dataset?.sourceFileId) {
      return (
        duckDBOrchestrator.getDatasetBySourceFile(dataset.sourceFileId)
          ?.joinedBasemap ?? null
      );
    }

    return duckDBOrchestrator.getDatasetById(datasetId)?.joinedBasemap ?? null;
  }

  function supportsRepresentativePointTable(
    geometryType: string | undefined
  ): boolean {
    return (
      geometryType === GeometryType.POLYGON ||
      geometryType === GeometryType.MULTIPOLYGON ||
      geometryType === GeometryType.LINESTRING ||
      geometryType === GeometryType.MULTILINESTRING ||
      geometryType === GeometryType.MULTIPOINT
    );
  }

  function getCachedRepresentativeGeometryInfo(
    table: ArrowTable
  ): ReturnType<typeof extractGeometryInfo> | null {
    const cached = representativePointGeometryInfoCache.get(table);
    if (cached) {
      return cached;
    }

    const geometryInfo = extractGeometryInfo(table);
    if (geometryInfo) {
      representativePointGeometryInfoCache.set(table, geometryInfo);
    }
    return geometryInfo;
  }

  function startRepresentativePointTableLoad(
    datasetId: string,
    sourceTable: ArrowTable,
    geometryInfo: NonNullable<LayerContext['geometryInfo']>,
    joinedBasemapId?: string | null,
    notifyOnReady = false
  ): void {
    if (!supportsRepresentativePointTable(geometryInfo.type)) {
      return;
    }

    if (notifyOnReady) {
      representativePointNotifyOnReady.add(sourceTable);
    }

    if (
      representativePointTableCache.has(sourceTable) ||
      representativePointLoadPromises.has(sourceTable) ||
      representativePointLoadFailures.has(sourceTable)
    ) {
      return;
    }

    const loadPromise = (async () => {
      if (joinedBasemapId) {
        await basemapService.ensureBasemapLayersLoaded(joinedBasemapId, [
          BasemapLayerType.CENTROID
        ]);

        const centroidTable = basemapService.getBasemapLayerTableByType(
          joinedBasemapId,
          BasemapLayerType.CENTROID
        );

        if (centroidTable) {
          return centroidTable;
        }
      }

      const tableName = await resolveRepresentativePointTableName({
        datasetTableName: getDatasetTableName(datasetId),
        joinedBasemapId,
        loadBasemapGeometryTableName: (basemapId) =>
          basemapService.loadGeometryIntoDuckDB(basemapId)
      });
      if (!tableName) {
        return null;
      }

      const builtPointsTable = getBasemapCentroidsTableName(tableName);
      const reuseBuiltPoints = await isBuiltTableFresh(builtPointsTable);
      return getRepresentativePointArrowTable(
        reuseBuiltPoints ? builtPointsTable : tableName,
        reuseBuiltPoints ? GeometryType.POINT : geometryInfo.type,
        Duck
      );
    })()
      .then((representativePointTable) => {
        if (!representativePointTable) {
          return;
        }
        representativePointTableCache.set(
          sourceTable,
          representativePointTable
        );
        getCachedRepresentativeGeometryInfo(representativePointTable);
        if (representativePointNotifyOnReady.has(sourceTable)) {
          representativePointNotifyOnReady.delete(sourceTable);
          onRepresentativePointTablesLoaded?.();
        }
      })
      .catch((error) => {
        logger.error(
          'Failed to build representative point table',
          LogCategory.MAP,
          error
        );
        representativePointLoadFailures.add(sourceTable);
        if (representativePointNotifyOnReady.has(sourceTable)) {
          representativePointNotifyOnReady.delete(sourceTable);
          onRepresentativePointTablesLoaded?.();
        }
      })
      .finally(() => {
        representativePointLoadPromises.delete(sourceTable);
      });

    representativePointLoadPromises.set(sourceTable, loadPromise);
  }

  function prefetchRepresentativePointTable(
    datasetId: string,
    sourceTable: ArrowTable,
    geometryInfo: NonNullable<LayerContext['geometryInfo']>,
    joinedBasemapId?: string | null
  ): void {
    startRepresentativePointTableLoad(
      datasetId,
      sourceTable,
      geometryInfo,
      joinedBasemapId,
      false
    );
  }

  function getRepresentativePointTable(
    datasetId: string,
    sourceTable: ArrowTable,
    geometryInfo: NonNullable<LayerContext['geometryInfo']>,
    joinedBasemapId?: string | null
  ): ArrowTable | null {
    if (!supportsRepresentativePointTable(geometryInfo.type)) {
      return null;
    }

    const cachedTable = representativePointTableCache.get(sourceTable);
    if (cachedTable) {
      return cachedTable;
    }

    if (joinedBasemapId) {
      const loadedCentroidTable = basemapService.getBasemapLayerTableByType(
        joinedBasemapId,
        BasemapLayerType.CENTROID
      );

      if (loadedCentroidTable) {
        representativePointTableCache.set(sourceTable, loadedCentroidTable);
        getCachedRepresentativeGeometryInfo(loadedCentroidTable);
        return loadedCentroidTable;
      }
    }

    if (representativePointLoadFailures.has(sourceTable)) {
      return null;
    }

    startRepresentativePointTableLoad(
      datasetId,
      sourceTable,
      geometryInfo,
      joinedBasemapId,
      true
    );
    isWaitingForRepresentativePoints ||=
      representativePointLoadPromises.has(sourceTable);
    return null;
  }

  function getDatasetDefaultProjection(
    datasetId: string,
    metadata: BasemapMetadata | null | undefined,
    isOrthographicMode: boolean,
    fitBbox: BBox | null,
    fitPaddingPx: number
  ): ProjectionLike | undefined {
    const datasetGeometryCrs = getDatasetGeometryCrs(datasetId);

    if (
      !isOrthographicMode &&
      shouldUseIdentityProjectionForDatasetCrs(datasetGeometryCrs)
    ) {
      return undefined;
    }

    return getProjectionFromMetadata(
      metadata,
      isOrthographicMode,
      fitBbox,
      fitPaddingPx
    );
  }

  function getDatasetProjectionMetadata(
    datasetId: string,
    currentMetadata: BasemapMetadata | null
  ): BasemapMetadata | null {
    const metadata = getProjectionMetadataForDataset?.(datasetId);
    const resolvedMetadata =
      metadata === undefined ? currentMetadata : metadata;
    if (
      !basemapStyleStore.referenceBasemapId &&
      !getDatasetJoinedBasemap(datasetId)
    ) {
      return null;
    }
    return resolvedMetadata;
  }

  function getMatchedSplitTable(
    table: ArrowTable,
    split: SplitRenderingTable
  ): ArrowTable {
    let datasetCache = matchedSplitTableCache.get(table);
    if (!datasetCache) {
      datasetCache = new WeakMap();
      matchedSplitTableCache.set(table, datasetCache);
    }

    let columnCache = datasetCache.get(split.dataset);
    if (!columnCache) {
      columnCache = new Map();
      datasetCache.set(split.dataset, columnCache);
    }

    const cached = columnCache.get(split.featureIdColumn);
    if (cached) {
      return cached;
    }

    const matchedRows = getSplitMatchedGeometryRowIndices(
      table,
      split.dataset,
      split.featureIdColumn
    );
    const matchedTable =
      matchedRows.length === table.numRows
        ? table
        : selectRowsByIndices(table, matchedRows);
    columnCache.set(split.featureIdColumn, matchedTable);
    return matchedTable;
  }

  function getRenderableSplitGeometryTable(
    split: SplitRenderingTable | undefined
  ): ArrowTable | undefined {
    if (!split) {
      return undefined;
    }

    return getMatchedSplitTable(split.geometry, split);
  }

  // Every primitive keeps its geometry: a filtered entity has to stay
  // addressable so the user can still show, hide or restyle it as missing
  // data. Only the attributes each primitive reads are narrowed.
  function applyPrimitiveScopes(
    ctx: LayerContext,
    visualizationId: string,
    split: SplitRenderingTable | undefined
  ): void {
    const datasetTables: Partial<Record<PrimitiveFilter, ArrowTable>> = {};
    const rowIds: Partial<Record<PrimitiveFilter, Set<number>>> = {};

    for (const primitive of ALL_PRIMITIVE_FILTERS) {
      const scopedRowIds = rowScopeStore.getScopedRowIds(
        visualizationId,
        primitive
      );
      if (!scopedRowIds) {
        continue;
      }

      rowIds[primitive] = scopedRowIds;
      if (split) {
        datasetTables[primitive] = selectRowsInScope(
          split.dataset,
          scopedRowIds
        );
      }
    }

    ctx.scopedRowIdsByPrimitive = rowIds;
    ctx.scopedDatasetTableByPrimitive = datasetTables;
  }

  function isEveryPrimitiveOutOfScope(
    ctx: LayerContext,
    tablePrimitiveType: PrimitiveFilter | undefined
  ): boolean {
    const primitives = tablePrimitiveType
      ? [tablePrimitiveType, PrimitiveFilterType.TEXT]
      : ALL_PRIMITIVE_FILTERS;

    return primitives.every(
      (primitive) => ctx.scopedRowIdsByPrimitive?.[primitive]?.size === 0
    );
  }

  function getRequestedMetadataLayerTypes(): BasemapLayerType[] {
    const requestedTypes = new Set<BasemapLayerType>();

    for (const layer of basemapLayersStore.visibleLayers) {
      switch (layer.id) {
        case 'terre':
          requestedTypes.add(BasemapLayerType.LAND);
          break;
        case 'frontieres':
          requestedTypes.add(BasemapLayerType.LIMIT);
          break;
        case 'lacs':
          requestedTypes.add(BasemapLayerType.POLYGON);
          break;
        case 'rivieres':
          requestedTypes.add(BasemapLayerType.LINE);
          break;
        case 'villes':
          requestedTypes.add(BasemapLayerType.CENTROID);
          requestedTypes.add(BasemapLayerType.POINT);
          break;
        case 'meridiens':
          requestedTypes.add(BasemapLayerType.GEOGRAPHIC_LINES);
          break;
      }
    }

    return [...requestedTypes];
  }

  function hasVisibleGeneratedBasemapLayer(
    layerIds: ReadonlySet<string> = GENERATED_ORTHOGRAPHIC_BASEMAP_LAYER_IDS
  ): boolean {
    return basemapLayersStore.layers.some(
      (layer) => layer.visible && layerIds.has(layer.id)
    );
  }

  function isGeneratedOceanLayer(layer: Layer<DeckDataRow>): boolean {
    return String(layer.id).startsWith(DeckLayerId.BASEMAP_MERS);
  }

  function hasCustomizedGeneratedOceanStyle(): boolean {
    const oceanLayer = basemapLayersStore.getLayer(BASEMAP_LAYER_ID.MERS);
    if (!oceanLayer) {
      return false;
    }

    return (
      oceanLayer.color !== DEFAULT_GENERATED_OCEAN_COLOR ||
      oceanLayer.opacity !== DEFAULT_GENERATED_OCEAN_OPACITY
    );
  }

  function updateLayers(
    tables: Map<string, ArrowTable>,
    splitData?: Map<string, SplitRenderingTable>,
    densityTables?: Map<string, ArrowTable>
  ): void {
    const deckOverlay = getDeckOverlay();
    const deckInstance = getDeckInstance();
    const map = getMap();

    if ((!deckOverlay && !deckInstance) || !getIsMapLoaded()) {
      return;
    }

    if (deckOverlay && map && !map.isStyleLoaded()) {
      return;
    }

    forgetLayersOfPreviousEngine();
    try {
      const isOSMActive = Boolean(osmBasemapStore.activeOSMBasemap);
      const worldBaseTable = getWorldBaseTable();
      const activeVisualizations = getActiveVisualizations();

      const isOrthographicMode = !deckOverlay && Boolean(deckInstance);
      const matrixToApply = isOrthographicMode
        ? (getModelMatrix?.() ?? projectionStore.modelMatrix)
        : null;
      // Page zoom scales pixel-sized marks (radius, line width, label size) so
      // they track the geometry and the SVG legend. Geometry follows through the
      // render modelMatrix in orthographic mode and through the map zoom
      // (`rescaleMapLibreView`) in interleaved mode.
      const pageDisplayScaleToApply = getPageDisplayScale?.() ?? 1;

      const projectionSuffix = deckOverlay
        ? mapProjectionStore.projection
        : undefined;
      const projectionFitBbox = getProjectionFitBbox?.() ?? null;
      const fitPaddingPx = projectionStore.fitPaddingPx;
      const graticuleClipExtent: [[number, number], [number, number]] | null =
        isOrthographicMode ? getVisibleProjectedCanvasExtent() : null;

      const currentMetadata = basemapService.currentMetadata;
      const projectionState = getProjectionState();
      const hasManualProjectionOverride =
        projectionState.overrideActive === true &&
        projectionState.overrideSource === 'manual';
      const visualizationsToRender =
        getVisualizationRenderOrder(activeVisualizations);
      const shouldRenderDatasetFallbacks =
        getShouldRenderDatasetFallbacks?.() ?? false;
      const basemapProjection = getProjectionFromMetadata(
        currentMetadata,
        isOrthographicMode,
        projectionFitBbox,
        fitPaddingPx
      );
      const projectionOverride = getProjectionOverride(
        isOrthographicMode,
        projectionFitBbox
      );

      const activeBasemapProjection = resolveProjectionForRender(
        basemapProjection,
        projectionOverride,
        projectionState.overrideSource
      );
      const unprojectedReferenceBbox =
        isOrthographicMode &&
        currentMetadata?.isCustom &&
        !activeBasemapProjection
          ? resolveUnprojectedFrameBbox(
              projectionFitBbox ?? currentMetadata.bbox,
              currentMetadata.proj_source
            )
          : null;
      const unprojectedFrameBbox = unprojectedReferenceBbox
        ? fitFrameToAspect(
            unprojectedReferenceBbox,
            getProjectionViewportSize()
          )
        : null;
      const unprojectedFrame: [[number, number], [number, number]] | null =
        unprojectedFrameBbox
          ? [
              [unprojectedFrameBbox[0], unprojectedFrameBbox[1]],
              [unprojectedFrameBbox[2], unprojectedFrameBbox[3]]
            ]
          : null;
      // NOTE: the projection store is published exclusively by the
      // reference-fit path (resolveOrthographicReferenceState), which pairs
      // the render projection with the bbox it produced. Publishing
      // `activeBasemapProjection` from here too would race that path and could
      // store a differently-fit instance, leaving consumers that invert against
      // the reference bbox — the scale bar — mismatched. So we deliberately do
      // not publish render projections outside projectionStore.setReferenceBbox.

      const beforeId =
        map && deckOverlay ? resolveTiledBasemapBeforeId(map) : undefined;

      const layers: Layer<DeckDataRow>[] = [];
      let hasEmptyFilteredVisualization = false;

      const datasetContentIds = new Set<string>();
      for (const datasetId of tables.keys()) datasetContentIds.add(datasetId);
      for (const viz of activeVisualizations)
        datasetContentIds.add(viz.datasetId);
      for (const dataset of datasetsStore.datasets) {
        datasetContentIds.add(dataset.id);
      }
      if (splitData) {
        for (const datasetId of splitData.keys()) {
          datasetContentIds.add(datasetId);
        }
      }
      if (densityTables) {
        for (const datasetId of densityTables.keys()) {
          datasetContentIds.add(datasetId);
        }
      }

      let hasJoinedBasemapReference = false;
      for (const datasetId of datasetContentIds) {
        if (getDatasetJoinedBasemap(datasetId)) {
          hasJoinedBasemapReference = true;
          break;
        }
      }

      const hasDatasetContent = datasetContentIds.size > 0;
      const shouldShowBasemapLayers = shouldShowOrthographicBasemapLayers({
        isOrthographicMode,
        isOSMActive,
        hasDatasetContent,
        hasBasemapReference:
          Boolean(basemapStyleStore.referenceBasemapId) ||
          hasJoinedBasemapReference
      });
      const canShowGeneratedBasemapLayers =
        !shouldShowBasemapLayers && isOrthographicMode && !isOSMActive;
      const shouldShowGeneratedOceanLayer =
        shouldShowGeneratedOrthographicOceanLayer({
          canShowGeneratedBasemapLayers,
          hasVisibleGeneratedOceanLayer: hasVisibleGeneratedBasemapLayer(
            GENERATED_ORTHOGRAPHIC_OCEAN_LAYER_IDS
          ),
          hasDatasetContent,
          hasManualProjectionOverride,
          hasCustomizedOceanStyle: hasCustomizedGeneratedOceanStyle()
        });
      const shouldShowGeneratedContextLayers =
        canShowGeneratedBasemapLayers &&
        hasVisibleGeneratedBasemapLayer(
          GENERATED_ORTHOGRAPHIC_CONTEXT_LAYER_IDS
        );
      const shouldShowGeneratedBasemapLayers =
        shouldShowGeneratedOceanLayer || shouldShowGeneratedContextLayers;
      const shouldKeepOrthographicBasemapLayers =
        shouldShowBasemapLayers || shouldShowGeneratedBasemapLayers;

      let hasPendingBasemapLayerSource = false;
      let labelOutlineTables: ArrowTable[] = [];
      let isBuildingBasemapLayer = false;
      isWaitingForRepresentativePoints = false;
      let basemapBackgroundLayers: Layer<DeckDataRow>[] = [];
      let basemapForegroundLayers: Layer<DeckDataRow>[] = [];
      let basemapForegroundBelowThematicLayers: Layer<DeckDataRow>[] = [];
      // Deck layer id → panel row id for the basemap pool (computed by
      // `createBasemapLayers`); the thematic half is filled in the viz loop.
      let basemapRowIdByLayerId = new Map<string, string>();
      // Basemap panel rows in panel order (top→bottom), published by
      // `createBasemapLayers`.
      let basemapPanelRowOrder: BasemapRowOrderEntry[] = [];

      if (shouldKeepOrthographicBasemapLayers) {
        try {
          const basemapCtx = {
            modelMatrix: matrixToApply ?? undefined,
            projectionSuffix,
            projection: shouldShowBasemapLayers
              ? activeBasemapProjection
              : projectionOverride,
            bbox: shouldShowBasemapLayers
              ? (projectionFitBbox ?? currentMetadata?.bbox ?? null)
              : projectionFitBbox,
            graticuleClipExtent,
            unprojectedFrame,
            pageDisplayScale: pageDisplayScaleToApply
          };

          const metadataLayers: MetadataLayerEntry[] = [];
          // Metadata layers (limits, lakes, graticules, etc.) follow the
          // user's explicit basemap selection signal. When `referenceBasemapId`
          // is set we keep rendering the currently cached metadata so an
          // in-flight basemap switch does not flash. When the user explicitly
          // toggles the basemap off (`referenceBasemapId` becomes null), we
          // suppress them so antimeridian wraparounds and stale catalog state
          // do not bleed through.
          const hasExplicitBasemapSelection = Boolean(
            basemapStyleStore.referenceBasemapId
          );
          if (
            shouldShowBasemapLayers &&
            currentMetadata &&
            hasExplicitBasemapSelection
          ) {
            const requestedLayerTypes = getRequestedMetadataLayerTypes();
            if (requestedLayerTypes.length > 0) {
              void basemapService
                .ensureCurrentLayersLoaded(requestedLayerTypes)
                .then((didLoad) => {
                  if (didLoad) {
                    onBasemapLayersLoaded?.();
                  }
                })
                .catch((error) => {
                  logger.error(
                    'Failed to ensure basemap auxiliary layers are loaded',
                    LogCategory.MAP,
                    error
                  );
                });
            }

            void basemapAuxLayersStore.version;
            const metadataLayerEntries = currentMetadata.layers.map(
              (layer) => ({
                layer,
                layerKey: layer.file ?? `${currentMetadata.file}:${layer.type}`
              })
            );
            const metadataLayerByKey = new Map(
              metadataLayerEntries.map((entry) => [entry.layerKey, entry])
            );
            const metadataLayerKeys = basemapAuxLayersStore
              .getOrderedLayerKeys(
                currentMetadata.file,
                metadataLayerEntries.map((entry) => entry.layerKey)
              )
              .reverse();

            const drawnLayerTypes = new Set(getRequestedMetadataLayerTypes());
            for (const layerKey of metadataLayerKeys) {
              const entry = metadataLayerByKey.get(layerKey);
              if (!entry) continue;
              const { layer } = entry;
              if (
                !basemapAuxLayersStore.isVisible(
                  currentMetadata.file,
                  layerKey,
                  true
                )
              ) {
                continue;
              }
              let table = layer.file
                ? basemapService.currentLayers.get(layer.file)
                : currentMetadata.isCustom
                  ? null
                  : worldBaseTable;
              if (
                !table &&
                layer.file &&
                drawnLayerTypes.has(layer.type) &&
                isTableBuildPending(layer.file)
              ) {
                isBuildingBasemapLayer = true;
                // A territory is its cells dissolved: until it is built, the
                // cells filled alike draw the same shape.
                if (layer.type === BasemapLayerType.LAND) {
                  table = basemapService.currentGeometryTable;
                }
              }
              if (!table) {
                hasPendingBasemapLayerSource = true;
                continue;
              }
              metadataLayers.push({
                table,
                style: layer.style ?? null,
                type: layer.type,
                file: layer.file ?? currentMetadata.file,
                panelRowId: isPerKeyAuxLayerType(layer.type)
                  ? buildBasemapSubLayerId(layerKey)
                  : undefined,
                styleOverride: basemapAuxLayersStore.getStyle(
                  currentMetadata.file,
                  layerKey
                )
              });
            }
          }

          labelOutlineTables = metadataLayers
            .filter((layer) => layer.type === BasemapLayerType.LAND)
            .map((layer) => layer.table);

          const additionalData = {
            frontieresTable: shouldShowBasemapLayers
              ? (basemapService.getLayerTableByType(BasemapLayerType.LIMIT) ??
                undefined)
              : undefined,
            availableMetadataLayerTypes: metadataLayers.map(
              (layer) => layer.type
            ),
            hasLandMetadataLayers:
              currentMetadata?.layers.some(
                (layer) => layer.type === BasemapLayerType.LAND
              ) ?? false,
            hasLimitMetadataLayers:
              currentMetadata?.layers.some(
                (layer) => layer.type === BasemapLayerType.LIMIT
              ) ?? false,
            metadataLayers,
            stylePresets: shouldShowBasemapLayers
              ? basemapService.stylePresets
              : null,
            viewLabels:
              shouldShowBasemapLayers &&
              currentMetadata &&
              basemapAuxLayersStore.isVisible(
                currentMetadata.file,
                SYNTHETIC_AUX_LAYER_KEY.VUES,
                true
              )
                ? resolveViewLabels(
                    basemapService.projectionPresets,
                    currentMetadata.proj_to?.preset,
                    getLocale()
                  )
                : undefined
          };
          const basemapGroups = createBasemapLayers(
            shouldShowBasemapLayers ? worldBaseTable : null,
            basemapCtx,
            additionalData
          );
          // A basemap can hide its sea on its own (composite basemaps start
          // that way), on top of the shared Mers/Océans row.
          const isSeaShownForBasemap = currentMetadata
            ? basemapAuxLayersStore.isVisible(
                currentMetadata.file,
                SYNTHETIC_AUX_LAYER_KEY.MERS,
                true
              )
            : true;
          basemapBackgroundLayers =
            (shouldShowBasemapLayers || shouldShowGeneratedOceanLayer) &&
            isSeaShownForBasemap
              ? basemapGroups.background
              : basemapGroups.background.filter(
                  (layer) => !isGeneratedOceanLayer(layer)
                );
          const foregroundBelowSet = new Set(
            basemapGroups.foregroundBelowThematic
          );
          basemapForegroundBelowThematicLayers =
            basemapGroups.foregroundBelowThematic;
          basemapForegroundLayers = basemapGroups.foreground.filter(
            (layer) => !foregroundBelowSet.has(layer)
          );
          basemapRowIdByLayerId = basemapGroups.rowIdByLayerId;
          basemapPanelRowOrder = basemapGroups.rowOrder;
        } catch (error) {
          logger.error(
            'Basemap layer creation failed; rendering thematic layers only',
            LogCategory.MAP,
            error
          );
        }
      }

      // Flat layer order (single source of truth, shared with the layer
      // panel): map every thematic deck layer to its panel row id so the render
      // can be ordered by the same `mergeLayerOrder` projection the panel runs,
      // and the GPU stack stays the exact reverse of the panel. In facet mode
      // the collection reads as one visualization (one row per primitive), so
      // every generated facet viz maps its layers onto the base viz's rows.
      const facetsEnabledForOrder = facetsStore.enabled;
      const facetBaseVizIdForOrder = facetsStore.baseVisualizationId;
      const facetGeneratedVizIds = new Set(
        facetsStore.generatedVisualizationIds
      );
      const resolveOrderVizId = (vizId: string): string =>
        facetsEnabledForOrder &&
        facetBaseVizIdForOrder &&
        (vizId === facetBaseVizIdForOrder || facetGeneratedVizIds.has(vizId))
          ? facetBaseVizIdForOrder
          : vizId;
      const thematicRowIdByLayerId = new Map<string, string>();
      const thematicOrderRows = new Map<string, LayerOrderRow>();
      const recordThematicRows = (vizId: string, fromIndex: number): void => {
        const rowVizId = resolveOrderVizId(vizId);
        for (let i = fromIndex; i < layers.length; i += 1) {
          const layerId = String(layers[i].id);
          const primitive = classifyThematicLayerPrimitive(layerId);
          if (!primitive) continue;
          const rowId = buildVisualizationSubLayerId(rowVizId, primitive);
          thematicRowIdByLayerId.set(layerId, rowId);
          if (!thematicOrderRows.has(rowId)) {
            thematicOrderRows.set(rowId, {
              id: rowId,
              kind: 'viz-primitive',
              primitive,
              parentId: rowVizId
            });
          }
        }
      };

      const renderedDatasetIds = new Set<string>();
      // At the Visualizations step every entity of the reference basemap can
      // be hovered for its name, joined to the data or not.
      const referenceProbeLayers: Layer<DeckDataRow>[] = [];
      const probedDatasetIds = new Set<string>();
      const shouldProbeReferenceEntities = untrack(
        () =>
          globalState.selectedStep === ToolbarStep.Visualizations &&
          !globalState.isMapExporting
      );
      for (const viz of visualizationsToRender) {
        const vizLayerStart = layers.length;
        try {
          const datasetId = viz.datasetId;
          const split = splitData?.get(datasetId);
          const table =
            getRenderableSplitGeometryTable(split) ?? tables.get(datasetId);
          const densityTable = densityTables?.get(datasetId);

          const ctx = buildLayerContextForViz(viz);
          if (split) {
            ctx.splitDatasetTable = split.dataset;
            ctx.splitFeatureIdColumn = split.featureIdColumn;
          }
          if (densityTable) {
            ctx.densityTable = densityTable;
            ctx.densityGeometryInfo =
              extractGeometryInfo(densityTable) ?? undefined;
          }
          const datasetProjectionMetadata = getDatasetProjectionMetadata(
            datasetId,
            currentMetadata
          );
          const datasetGeometryCrs = getDatasetGeometryCrs(datasetId);
          const allowProjectionOverride =
            !shouldUseIdentityProjectionForDatasetCrs(datasetGeometryCrs) ||
            shouldReprojectDatasetForActiveProjection(
              datasetGeometryCrs,
              hasManualProjectionOverride
            );
          const datasetDefaultProjection = getDatasetDefaultProjection(
            datasetId,
            datasetProjectionMetadata,
            isOrthographicMode,
            projectionFitBbox,
            fitPaddingPx
          );
          ctx.modelMatrix = matrixToApply;
          ctx.pageDisplayScale = pageDisplayScaleToApply;
          ctx.projectionSuffix = projectionSuffix;
          ctx.beforeId = beforeId;
          ctx.customProjection = resolveProjectionForRender(
            datasetDefaultProjection,
            projectionOverride,
            projectionState.overrideSource,
            allowProjectionOverride
          );
          ctx.labelOutlineTables = labelOutlineTables;

          if (table) {
            const geoMetadata = table.schema.metadata?.get('geo');
            if (!geoMetadata) {
              continue;
            }
            // Until the WGS84 reload lands, the source-CRS table is still the
            // one in hand: its metres fed to a lon/lat d3 projection stall the
            // parse for seconds and draw nothing usable.
            if (
              shouldReprojectDatasetForActiveProjection(
                datasetGeometryCrs,
                hasManualProjectionOverride
              ) &&
              isGeoArrowTableInProjectedCrs(geoMetadata)
            ) {
              continue;
            }
            const geoInfo = extractGeometryInfo(table);
            ctx.geometryInfo = geoInfo ?? undefined;
            const tablePrimitiveType = geoInfo?.type
              ? GEOMETRY_TO_PRIMITIVE[geoInfo.type as GeometryType]
              : undefined;
            const filteredTable = split
              ? getMatchedSplitTable(table, split)
              : table;
            applyPrimitiveScopes(ctx, viz.id, split);
            if (isEveryPrimitiveOutOfScope(ctx, tablePrimitiveType)) {
              hasEmptyFilteredVisualization = true;
            }
            const joinedBasemapId = split
              ? getDatasetJoinedBasemap(datasetId)
              : null;
            const rawRepresentativePointBaseTable = geoInfo
              ? getRepresentativePointTable(
                  datasetId,
                  table,
                  geoInfo,
                  joinedBasemapId
                )
              : null;
            const representativePointBaseTable =
              rawRepresentativePointBaseTable && split
                ? getMatchedSplitTable(rawRepresentativePointBaseTable, split)
                : rawRepresentativePointBaseTable;

            if (representativePointBaseTable) {
              const representativeGeometryInfo =
                getCachedRepresentativeGeometryInfo(
                  representativePointBaseTable
                ) ?? undefined;
              ctx.representativePointTable = representativePointBaseTable;
              ctx.representativePointGeometryInfo = representativeGeometryInfo;
              ctx.textRepresentativePointTable = representativePointBaseTable;
              ctx.textRepresentativePointGeometryInfo =
                representativeGeometryInfo;
            } else {
              ctx.representativePointTable = undefined;
              ctx.representativePointGeometryInfo = undefined;
              ctx.textRepresentativePointTable = undefined;
              ctx.textRepresentativePointGeometryInfo = undefined;
            }

            const arrowLayers = createDeckLayers(filteredTable, ctx);
            layers.push(...arrowLayers);
            if (
              split &&
              shouldProbeReferenceEntities &&
              currentMetadata &&
              joinedBasemapId === currentMetadata.file &&
              isPolygonGeometryType(geoInfo?.type) &&
              !probedDatasetIds.has(datasetId)
            ) {
              probedDatasetIds.add(datasetId);
              const probe = createReferenceEntityProbeLayer({
                layerId: `${REFERENCE_ENTITY_PROBE_LAYER_PREFIX}${datasetId}${
                  projectionSuffix ? `-${projectionSuffix}` : ''
                }`,
                geometry: split.geometry,
                dataset: split.dataset,
                featureIdColumn: split.featureIdColumn,
                basemap: currentMetadata,
                ctx
              });
              if (probe) referenceProbeLayers.push(probe);
            }
            if (arrowLayers.length > 0) {
              renderedDatasetIds.add(datasetId);
            }
          }
        } catch (error) {
          logger.error(
            'Visualization layer creation failed; continuing with remaining visualizations',
            LogCategory.MAP,
            {
              visualizationId: viz.id,
              datasetId: viz.datasetId,
              error
            }
          );
        }
        recordThematicRows(viz.id, vizLayerStart);
      }

      if (shouldRenderDatasetFallbacks) {
        for (const [datasetId, table] of tables) {
          const joinedBasemapId = getDatasetJoinedBasemap(datasetId);
          if (!joinedBasemapId) {
            continue;
          }

          const geometryInfo = extractGeometryInfo(table);
          if (!geometryInfo) {
            continue;
          }

          prefetchRepresentativePointTable(
            datasetId,
            table,
            geometryInfo,
            joinedBasemapId
          );
        }
      }

      const joinControlTerritoryLayers: Layer<DeckDataRow>[] = [];
      joinControlHoverSource = null;

      if (shouldRenderDatasetFallbacks) {
        const fallbackDatasetIds = new Set<string>(tables.keys());

        for (const renderedDatasetId of renderedDatasetIds) {
          fallbackDatasetIds.delete(renderedDatasetId);
        }

        for (const datasetId of fallbackDatasetIds) {
          const datasetJoinedBasemap = getDatasetJoinedBasemap(datasetId);
          const datasetEntry = datasetsStore.datasets.find(
            (d) => d.id === datasetId
          );
          const datasetHasOwnGeometry = Boolean(datasetEntry?.geometry);
          const table = tables.get(datasetId);
          const hasLoadedRenderableGeometry = Boolean(
            table?.schema.metadata?.get('geo')
          );
          // A joined dataset whose basemap is not the reference one would be
          // clipped by a foreign projection. Without a join or own geometry,
          // only a stale table from a prior join would be left to leak through.
          // OpenStreetMap tiles clear the reference basemap: points joined to
          // them are drawn from their coordinates.
          if (
            datasetJoinedBasemap &&
            datasetJoinedBasemap !== basemapStyleStore.referenceBasemapId &&
            datasetJoinedBasemap !== osmBasemapStore.activeOSMBasemap?.file
          ) {
            continue;
          }
          const hasPolygonGeometry = isPolygonGeometryType(
            table ? extractGeometryInfo(table)?.type : undefined
          );
          const isDrawnByReferenceBasemap =
            hasPolygonGeometry &&
            referenceBasemapDrawsPolygons(
              datasetJoinedBasemap ?? datasetEntry?.tableName
            );
          if (
            !datasetJoinedBasemap &&
            !datasetHasOwnGeometry &&
            !hasLoadedRenderableGeometry
          ) {
            continue;
          }
          const fallbackCtx = buildDatasetFallbackContext(datasetId);
          // The dataset's own basemap replaces this preview with its territory:
          // drawn in the territory fill, the swap does not show.
          if (
            datasetHasOwnGeometry &&
            !datasetJoinedBasemap &&
            hasPolygonGeometry
          ) {
            fallbackCtx.fillColor = DATA_PREVIEW_TERRITORY_FILL_COLOR;
            fallbackCtx.fillOpacity = 1;
            fallbackCtx.strokeWidth = 0;
          }
          const datasetProjectionMetadata = getDatasetProjectionMetadata(
            datasetId,
            currentMetadata
          );
          const datasetGeometryCrs = getDatasetGeometryCrs(datasetId);
          const allowProjectionOverride =
            !shouldUseIdentityProjectionForDatasetCrs(datasetGeometryCrs) ||
            shouldReprojectDatasetForActiveProjection(
              datasetGeometryCrs,
              hasManualProjectionOverride
            );
          const datasetDefaultProjection = getDatasetDefaultProjection(
            datasetId,
            datasetProjectionMetadata,
            isOrthographicMode,
            projectionFitBbox,
            fitPaddingPx
          );
          fallbackCtx.modelMatrix = matrixToApply;
          fallbackCtx.pageDisplayScale = pageDisplayScaleToApply;
          fallbackCtx.projectionSuffix = projectionSuffix;
          fallbackCtx.beforeId = beforeId;
          fallbackCtx.customProjection = resolveProjectionForRender(
            datasetDefaultProjection,
            projectionOverride,
            projectionState.overrideSource,
            allowProjectionOverride
          );

          const unhighlightedCtx: LayerContext = {
            ...fallbackCtx,
            highlightedRowIds: undefined
          };
          const joinControl = isDrawnByReferenceBasemap
            ? createDatasetJoinControlLayers(
                datasetId,
                datasetJoinedBasemap,
                splitData?.get(datasetId),
                fallbackCtx,
                shouldShowBasemapLayers
              )
            : null;
          if (joinControl) {
            joinControlTerritoryLayers.push(...joinControl.territoryLayers);
            layers.push(...joinControl.markerLayers);
            joinControlHoverSource = joinControl.hoverSource;
          }
          if (
            !isDrawnByReferenceBasemap &&
            table?.schema.metadata?.get('geo')
          ) {
            layers.push(...createDeckLayers(table, unhighlightedCtx));
          }
          const selectionOverlay = table
            ? createSelectionOverlay(table, fallbackCtx)
            : null;
          if (selectionOverlay) {
            layers.push(selectionOverlay);
          }
        }
      }

      // The projected-sphere ocean mask should appear for any non-identity
      // projection driving the render — both manual overrides and a basemap's
      // own default projection (e.g. Equal Earth on the World map). Gating it
      // on manual override alone left the default-projected basemap without
      // its sphere until the user re-picked a projection.
      const basemapProjectionType = currentMetadata?.proj_to?.type;
      const isCompositeBasemapProjection =
        basemapProjectionType === 'composite';
      const hasDefaultBasemapProjection =
        basemapProjectionType === 'simple' || isCompositeBasemapProjection;
      const sphereProjectionInput =
        isOrthographicMode &&
        (hasManualProjectionOverride || hasDefaultBasemapProjection)
          ? (activeBasemapProjection ??
            getProjectionForSphereMask?.() ??
            projectionOverride)
          : undefined;
      const mersConfig = basemapLayersStore.layers.find((l) => l.id === 'mers');
      const mersAuxVisible =
        currentMetadata && mersConfig
          ? basemapAuxLayersStore.isVisible(
              currentMetadata.file,
              SYNTHETIC_AUX_LAYER_KEY.MERS,
              true
            )
          : true;
      const mersEffectiveVisible =
        (mersConfig?.visible ?? false) && mersAuxVisible;
      const mersFillColor: [number, number, number, number] | undefined =
        mersConfig && mersEffectiveVisible
          ? (() => {
              const [r, g, b] = hexToRgb(mersConfig.color);
              const alpha = Math.round(
                ((mersConfig.opacity ?? 100) / 100) * 255
              );
              return [r, g, b, alpha];
            })()
          : undefined;
      const projectionSphereMaskLayer =
        sphereProjectionInput && mersFillColor
          ? createProjectionSphereMaskLayer({
              projection: sphereProjectionInput,
              modelMatrix: matrixToApply,
              fillColor: mersFillColor
            })
          : null;
      const sphereConfig = basemapLayersStore.layers.find(
        (l) => l.id === 'sphere'
      );
      const sphereAuxVisible =
        currentMetadata && sphereConfig
          ? basemapAuxLayersStore.isVisible(
              currentMetadata.file,
              SYNTHETIC_AUX_LAYER_KEY.SPHERE,
              true
            )
          : true;
      // The contour belongs to the Mers/Océans section: hiding the sea hides it.
      const sphereVisible =
        mersEffectiveVisible &&
        (sphereConfig?.visible ?? true) &&
        sphereAuxVisible;
      const sphereOutlineOptions = sphereConfig
        ? (() => {
            const [r, g, b] = hexToRgb(sphereConfig.color);
            const alpha = Math.round(
              ((sphereConfig.opacity ?? 100) / 100) * 255
            );
            return {
              color: [r, g, b, alpha] as [number, number, number, number],
              width: sphereConfig.thickness
            };
          })()
        : undefined;
      const projectionSphereOutlineLayer =
        (sphereProjectionInput || unprojectedFrame) && sphereVisible
          ? createProjectionSphereOutlineLayer({
              projection: sphereProjectionInput,
              unprojectedFrame,
              modelMatrix: matrixToApply,
              ...(sphereOutlineOptions ?? {})
            })
          : null;

      // The sphere outline is the `sphere` panel row's only deck layer, so it
      // joins the foreground pool instead of being pinned in front of
      // everything — a symbol overlapping it now reads above the outline.
      if (projectionSphereOutlineLayer) {
        const sphereRowId = buildBasemapSubLayerId(BASEMAP_LAYER_ID.SPHERE);
        basemapRowIdByLayerId.set(
          String(projectionSphereOutlineLayer.id),
          sphereRowId
        );
        if (sphereConfig?.renderBelowThematic ?? true) {
          basemapForegroundBelowThematicLayers.push(
            projectionSphereOutlineLayer
          );
        } else {
          basemapForegroundLayers.push(projectionSphereOutlineLayer);
        }
      }

      // Basemap order-rows in panel order: each row's group + below-thematic
      // flag feeds the canonical default slot (via `computeDefaultLayerOrder`
      // inside `mergeLayerOrder`) for rows the persisted order has never seen,
      // while a user drag overrides it. Mirrors the panel's basemap rows so
      // both sides project onto the same order.
      const basemapOrderRows = new Map<string, LayerOrderRow>();
      for (const entry of basemapPanelRowOrder) {
        if (basemapOrderRows.has(entry.id)) continue;
        basemapOrderRows.set(entry.id, {
          id: entry.id,
          kind: 'basemap-aux',
          basemapRenderGroup: entry.renderGroup,
          basemapRenderBelowThematic: entry.belowThematic
        });
      }

      // The flat panel order is the single source of truth: project the live
      // rows onto the persisted drag order (manual drags win, new rows slot in
      // at their default position, stale ids drop out), then draw the reverse —
      // top of the panel = front of the map. Any row can sit above or below any
      // other; there is no bucket clamp.
      const panelLayerOrder = mergeLayerOrder(
        [...thematicOrderRows.values(), ...basemapOrderRows.values()],
        layerOrderStore.order,
        activeVisualizations.map((viz) => viz.id)
      );
      // The join overlay colours the territories, so it sits right above the
      // front-most background row. Inheriting the rank of the row emitted
      // just before it put it under a second land layer (NUTS basemaps).
      const joinAnchorRowId =
        basemapBackgroundLayers
          .map((layer) => basemapRowIdByLayerId.get(String(layer.id)))
          .filter(
            (id): id is string =>
              id !== undefined && panelLayerOrder.includes(id)
          )
          .sort(
            (left, right) =>
              panelLayerOrder.indexOf(left) - panelLayerOrder.indexOf(right)
          )[0] ?? null;
      const rowIdForLayer = (layer: Layer): string | null =>
        String(layer.id).startsWith(JOIN_CONTROL_LAYER_PREFIX)
          ? joinAnchorRowId
          : (thematicRowIdByLayerId.get(String(layer.id)) ??
            basemapRowIdByLayerId.get(String(layer.id)) ??
            null);
      const orderedLayers = applyPanelRenderOrder(
        [
          ...basemapBackgroundLayers,
          ...joinControlTerritoryLayers,
          ...basemapForegroundBelowThematicLayers,
          ...basemapForegroundLayers,
          ...layers
        ],
        panelLayerOrder,
        rowIdForLayer
      );
      const maskedOrderedLayers = applyProjectionSphereMask(
        orderedLayers,
        projectionSphereMaskLayer
      );
      layers.length = 0;
      // Under everything pickable, so the visualizations answer first.
      layers.push(...referenceProbeLayers, ...maskedOrderedLayers);

      const hasExpectedActiveViz = activeVisualizations.some(
        visualizationHasEnabledPrimitive
      );
      const hasExpectedDatasetFallbacks =
        shouldRenderDatasetFallbacks && tables.size > 0;
      // The layer store always holds its eleven rows, so "one of them is visible"
      // says nothing about a basemap that draws none of them: it kept the
      // previous stack on screen after the user hid every row. What justifies
      // holding it is a visible layer whose table has not loaded yet.
      const hasPendingBasemapLayers =
        shouldKeepOrthographicBasemapLayers && hasPendingBasemapLayerSource;
      mapLoadingStore.setPreparingLayers(
        (shouldKeepOrthographicBasemapLayers && isBuildingBasemapLayer) ||
          isWaitingForRepresentativePoints
      );
      const hasExpectedVisibleLayers =
        hasExpectedActiveViz ||
        hasExpectedDatasetFallbacks ||
        hasPendingBasemapLayers;
      const previousLayersToPreserve = getPreservablePreviousLayers(
        shouldKeepOrthographicBasemapLayers
      );
      const shouldPreservePreviousLayers =
        !hasEmptyFilteredVisualization &&
        layers.length === 0 &&
        previousLayersToPreserve.length > 0 &&
        hasExpectedVisibleLayers;

      if (shouldPreservePreviousLayers) {
        const applied = setLayers(previousLayersToPreserve);
        if (!applied) {
          return;
        }
        lastAppliedLayers = previousLayersToPreserve;
      } else {
        const applied = setLayers(layers);
        if (!applied) {
          return;
        }
        if (layers.length > 0) {
          lastAppliedLayers = layers;
        } else if (
          !hasExpectedVisibleLayers ||
          previousLayersToPreserve.length !== lastAppliedLayers.length
        ) {
          lastAppliedLayers = previousLayersToPreserve;
        }
      }
    } catch (error) {
      logger.error(
        'Unexpected failure while updating map layers',
        LogCategory.MAP,
        error
      );

      if (lastAppliedLayers.length > 0) {
        setLayers(lastAppliedLayers);
      }
    }
  }

  return {
    updateLayers,
    syncInterleavedLayerOrder
  };
}
