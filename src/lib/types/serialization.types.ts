import type {
  AssetRef,
  ColumnTransformation
} from '$lib/features/commons/types/create-project.types';
import type { SerializedDataTabState } from '$lib/features/commons/types/data-tab.types';
import type { VisualizationConfig } from '$lib/features/commons/stores/visualization.store.svelte';
import type { ZoomMode } from '$lib/features/commons/stores/zoom-mode.store.svelte';
import type {
  ProjectionFilterId,
  ProjectionViewMode,
  StylingTools,
  ToolbarState,
  ToolbarStep,
  VisualizationTools
} from '$lib/features/commons/types/global';
import type { DatasetResult } from '$lib/features/data-pipeline';
import type { BasemapStyle } from '$lib/features/map/constants/basemap-styles';
import type { BasemapLayerConfig } from '$lib/features/map/stores/basemap-layers.store.svelte';
import type { MapProjectionType } from '$lib/features/map/stores/map-projection.store.svelte';
import type { BasemapMetadata } from '$lib/features/map/types/basemap.types';
import type { LabelLayouts } from '$lib/features/map/utils/label-layout.utils';
import type { AnnotationsState } from '$lib/features/step-toolbar/types/annotations.types';
import type { ColorBlindnessState } from '$lib/features/step-toolbar/types/color-blindness.types';
import type { FacetsState } from '$lib/features/step-toolbar/tools/facets/facets.store.svelte';
import type { FormatState } from '$lib/features/step-toolbar/types/format.types';
import type { GeoIndicationsState } from '$lib/features/step-toolbar/types/geo-indications.types';
import type { LegendState } from '$lib/features/step-toolbar/types/legend.types';
import type { ProjectionState } from '$lib/features/step-toolbar/types/projections.types';
import type { SearchState } from '$lib/features/step-toolbar/types/search.types';
import type { SimplificationState } from '$lib/features/step-toolbar/types/simplification.types';
import type { DataTableFilterInput } from '$lib/features/duckdb';
import type { DataToolsState } from '$lib/features/data-tab/stores/data-tools.store.svelte';
import type { DataTabWorkflowState } from '$lib/features/data-tab/stores/data-tab.store.svelte';

export interface SerializedProject {
  id: string;
  manifest: {
    version: string;
    createdAt: string; // ISO date string
    updatedAt: string; // ISO date string
    name: string;
    description?: string;
  };
  data?: SerializedProjectData;
}

export interface SerializedBasemapAttribute {
  raw: string;
  id: string;
  variant: string;
  normalized: string;
  basemap: string;
  basemap_count: number;
}

export interface SerializedBasemapAuxLayers {
  visibility: Record<string, boolean>;
}

export interface SerializedBasemapSettings {
  layers: BasemapLayerConfig[];
  auxLayers?: SerializedBasemapAuxLayers;
  style: BasemapStyle;
  mapProjection: MapProjectionType;
  lastSelectedTiledStyle?: BasemapStyle | null;
  referenceBasemapId?: string | null;
  showLabels?: boolean;
  groupVisibility?: Record<string, boolean>;
  /** Reference basemap opacity, 0 to 100. */
  opacity?: number;
  mapViewState?: SerializedMapViewState;
  osmBasemap?: string | null;
}

export type SerializedMapViewState =
  | {
      zoom: number;
      target: [number, number, number];
      /**
       * View center relative to the reference extent: offset from its center,
       * in extent widths and heights. Unlike `target`, it does not depend on the
       * size the map is drawn at (window, facet cell), so it is preferred on
       * restore. Absent from projects saved before it existed.
       */
      targetRatio?: [number, number];
      /**
       * Zoom of the automatic fit, shown as 100 %: past the fit of the
       * reference extent when the map frame closes in on the drawn map.
       * Absent when it is the reference fit, and in older projects.
       */
      baseZoom?: number;
      /** Centre of that fit, like `targetRatio`; absent when it is the reference centre. */
      baseTargetRatio?: [number, number];
      /**
       * The view still follows the automatic fit: it reopens as such and
       * keeps adapting to basemap, projection and page changes. Absent from
       * a view framed by hand and from older projects, which reopen as is.
       */
      auto?: boolean;
    }
  | {
      zoom: number;
      center: [number, number];
      baseZoom?: number;
      /**
       * Page display scale the zooms were read at: MapLibre draws at the
       * rendered page size, so the same zoom shows another extent at another
       * scale. Absent from older projects, which reopen at their raw zoom.
       */
      renderScale?: number;
    };

export interface SerializedVisualizationSettings {
  visualizations: VisualizationConfig[];
  selectedVisualizationId?: string;
  activeVisualizationIds: string[];
}

export interface SerializedLayoutSettings {
  format: FormatState;
  annotations: Omit<
    AnnotationsState,
    | 'selectedId'
    | 'textContent'
    | 'creationMode'
    | 'pendingType'
    | 'pendingContent'
    | 'pendingStyle'
    | 'previewGeometry'
    | 'drawingInProgress'
  >;
  legend: Omit<LegendState, 'activeTab'>;
  geoIndications: GeoIndicationsState;
  projection: Omit<ProjectionState, 'suggestions'>;
  /** Manual label positions and leader style, since schema 3.13.0. */
  labels?: LabelLayouts;
}

export interface SerializedGlobalUiState {
  selectedStep: ToolbarStep;
  selectedTool?: StylingTools | VisualizationTools;
  toolbarState: ToolbarState;
  projectionFilter?: ProjectionFilterId;
  projectionViewMode?: ProjectionViewMode;
  selectedSourceFileId?: string;
  pageZoomLevel: number;
  isPageZoomFitted?: boolean;
  pageZoomPercent?: number;
  pagePanOffset: {
    x: number;
    y: number;
  };
}

export interface SerializedDatasetsViewState {
  enabledSourceFileIds: string[];
  hiddenColumnsBySourceFileId: Record<string, string[]>;
  simplificationBySourceFileId: Record<
    string,
    NonNullable<DatasetResult['simplificationApplied']>
  >;
}

export interface SerializedTableFilterRecord extends DataTableFilterInput {
  id: string;
}

export interface SerializedTableFiltersState {
  filtersBySourceFileId: Record<string, SerializedTableFilterRecord[]>;
}

export type SerializedSearchState = Omit<
  SearchState,
  'results' | 'currentResultIndex' | 'isSearching'
>;

export type SerializedSimplificationState = Omit<
  SimplificationState,
  'isProcessing'
>;

export interface SerializedUiSettings {
  globalUi?: SerializedGlobalUiState;
  zoomMode?: ZoomMode;
  dataTab?: SerializedDataTabState;
  dataWorkflow?: DataTabWorkflowState;
  dataTools?: DataToolsState;
  datasetsView?: SerializedDatasetsViewState;
  tableFilters?: SerializedTableFiltersState;
  colorBlindness?: ColorBlindnessState;
  facets?: FacetsState;
  search?: SerializedSearchState;
  simplification?: SerializedSimplificationState;
}

export interface SerializedProjectData {
  sourceFiles?: SerializedUploadedFile[];
  customBasemaps?: {
    metadata: BasemapMetadata[];
    attributes: SerializedBasemapAttribute[];
  };
  basemapSettings?: SerializedBasemapSettings;
  visualizationSettings?: SerializedVisualizationSettings;
  layoutSettings?: SerializedLayoutSettings;
  uiSettings?: SerializedUiSettings;
  /** Flat layer stacking order (panel row ids, top→bottom = front→back). */
  layerOrder?: string[];
  [key: string]: unknown;
}

/**
 * Serialized uploaded file structure
 * ArrayBuffer content is stored as Uint8Array (IndexedDB) or number[] (legacy JSON)
 */
export interface SerializedUploadedFile {
  id: string;
  name: string;
  size: number;
  type: string;
  fileType: string;
  status: 'uploading' | 'processing' | 'complete' | 'error' | 'edit';
  errorMessage?: string;
  validation?: unknown;
  sourceType?: string;
  relatedFiles?: string[];
  assetRef?: AssetRef;
  companionAssetRefs?: AssetRef[];
  enrichmentSnapshot?: AssetRef;
  joinedColumnOrigins?: Record<string, string>;
  attachedTo?: { sourceFileId: string; datasetName: string };
  uploadProgress?: number;
  statistics?: unknown;
  columnTransformations?: ColumnTransformation[];
  deletedRowIds?: number[];
  csvOptions?: {
    header: boolean;
    decimalSeparator: string;
    thousandsSeparator?: string;
    delimiter?: string;
  };
  spreadsheetOptions?: {
    sheet: string;
    headerRow: number;
    hasHeader: boolean;
  };
  // Join state persistence
  joinedBasemap?: string;
  geoColumn?: string;
  gpsMode?: boolean;
  gpsColumns?: { lat: string; lon: string };
  joinCorrections?: Record<string, string>;
  // ZIP multi-file support
  sourceArchive?: string;
  duckdbTableName?: string;
  // Stable dataset ID — reused on restore so visualization.datasetId references remain valid
  datasetId?: string;
}
