import {
  buildProjectionFromSuggestion,
  pickPreferredSuggestion,
  type ProjectionSuggestion,
  suggestProjectionsForBbox,
  suggestProjectionsForFeatureBounds
} from './projection-suggest.service';
import { duckDBOrchestrator } from '$lib/features/duckdb/orchestrator/orchestrator.svelte';
import { canUseBoundsForProjectionSuggestion } from '$lib/features/map/utils/dataset-crs.utils';
import {
  getAvailableProjectionIds,
  resolveProjectionAvailabilityContext,
  resolveProjectionSuggestionBoundsFromBasemap,
  supportsCustomProjectionCode,
  supportsProjectionSuggestions
} from '$lib/features/map/utils/projection-availability.utils';
import {
  getCompositeProjectionSelectionId,
  usesMercatorMapProjection
} from '$lib/features/map/utils/user-projection.utils';
import { ViewMode } from '$lib/features/commons/constants/ui.constants';
import type { DatasetResult } from '$lib/features/data-pipeline';
import { datasetsStore } from '$lib/features/commons/stores/datasets.store.svelte';
import { MAP_PROJECTION_TYPE } from '$lib/features/commons/constants';
import { basemapStyleStore } from '$lib/features/commons/stores/basemap-style.store.svelte';
import { getStyleConfig } from '$lib/features/map/constants/carte-facile-layer-groups';
import { globalActions } from '$lib/features/commons/stores/global.svelte';
import {
  cloneD3UsageConfig,
  getProjectionById,
  type ProjectionInfo,
  PROJECTIONS,
  resolveProjectionDefaultOrientation
} from '$lib/features/commons/utils/projection.utils';
import { createToolStore } from '$lib/features/commons/utils/store.utils.svelte';
import {
  basemapService,
  mapProjectionStore,
  osmBasemapStore,
  projectionStore as mapRenderProjectionStore
} from '$lib/features/map';
import type { ProjectionState } from '../../types/projections.types';
import {
  getDrawnAsIsCrs,
  getNativeCrs,
  getNativeCrsEpsg
} from './native-projection.utils';
import { diagnoseProjectionCode } from './projection-code.utils';

const DEFAULT_PROJECTION = 'mercator';

const DEFAULT_STATE: ProjectionState = {
  selected: DEFAULT_PROJECTION,
  overrideActive: false,
  overrideSource: undefined,
  viewMode: ViewMode.LIST,
  longitude: 0,
  latitude: 0,
  rotation: 0,
  center: undefined,
  customCode: undefined,
  activeSuggestionId: undefined,
  suggestionD3Config: undefined,
  suggestionScale: undefined,
  suggestions: undefined
};

let suggestionRequestId = 0;

type ProjectionActions = {
  setSelected: (projectionId: string) => void;
  toggleSelected: (projectionId: string) => void;
  setCustomCode: (code: string | null) => void;
  setViewMode: (mode: ViewMode) => void;
  setCenter: (longitude: number, latitude: number) => void;
  setRotation: (rotation: number) => void;
  resetSettings: () => void;
  suggestProjectionForCurrentData: () => Promise<void>;
  applySuggestion: (suggestion: ProjectionSuggestion) => void;
  applyBasemapPreferredProjection: () => void;
  resetToBasemapProjection: () => void;
  restoreImportedBasemapProjection: (
    catalogueProjectionId: string | undefined
  ) => void;
  getCurrentProjectionInfo: () => ProjectionInfo | undefined;
};

const MERCATOR_PROJECTION_TYPE = 'mercator';

function toBoundsFromGpsBounds(gpsBounds: {
  minLon: number;
  minLat: number;
  maxLon: number;
  maxLat: number;
}): [number, number, number, number] {
  return [
    gpsBounds.minLon,
    gpsBounds.minLat,
    gpsBounds.maxLon,
    gpsBounds.maxLat
  ];
}

function getSuggestionCandidates(): DatasetResult[] {
  const candidates: DatasetResult[] = [];
  const seen = new Set<string>();

  const pushCandidate = (dataset: DatasetResult | null | undefined) => {
    if (!dataset || seen.has(dataset.id)) {
      return;
    }

    seen.add(dataset.id);
    candidates.push(dataset);
  };

  pushCandidate(datasetsStore.selectedDataset);

  for (const dataset of datasetsStore.getDatasetsByType(true)) {
    pushCandidate(dataset);
  }

  for (const dataset of datasetsStore.enabledDatasets) {
    pushCandidate(dataset);
  }

  for (const dataset of datasetsStore.datasets) {
    pushCandidate(dataset);
  }

  return candidates;
}

/** The catalogue of « Autres projections » the tool lists for this map. */
export function listCatalogueProjectionIds(): string[] {
  return getAvailableProjectionIds(
    getProjectionAvailabilityContext(),
    PROJECTIONS.map((projection) => projection.id)
  );
}

export type ReferenceBasemapProjection = 'mercator' | 'globe';

/**
 * The projections a tiled basemap offers, as the Web Mercator and globe cards
 * of the Projection tool: the globe in the world zone only.
 */
export function listReferenceBasemapProjections(): ReferenceBasemapProjection[] {
  const zone = getStyleConfig(basemapStyleStore.selectedStyle)?.zone ?? 'monde';
  return zone === 'monde' ? ['mercator', 'globe'] : ['mercator'];
}

export function selectReferenceBasemapProjection(
  projection: ReferenceBasemapProjection
): void {
  if (
    projection === 'globe' &&
    listReferenceBasemapProjections().includes('globe')
  ) {
    mapProjectionStore.setProjection(MAP_PROJECTION_TYPE.GLOBE, {
      explicit: true
    });
    return;
  }
  mapProjectionStore.setProjection(MAP_PROJECTION_TYPE.MERCATOR);
}

export function getProjectionAvailabilityContext() {
  return resolveProjectionAvailabilityContext({
    requiresMapLibre: basemapStyleStore.requiresMapLibre,
    hasOSMBasemap: osmBasemapStore.isActive,
    currentStyle: basemapStyleStore.selectedStyle,
    preferredStyle: basemapStyleStore.preferredTiledStyle,
    referenceBasemapId: basemapStyleStore.referenceBasemapId,
    referenceProjectionPresetId: basemapStyleStore.referenceBasemapId
      ? (basemapService.currentMetadata?.proj_to?.preset ?? null)
      : null,
    osmBasemapBbox: osmBasemapStore.activeOSMBasemap?.bbox ?? null,
    projectionBbox: mapRenderProjectionStore.isProjectedCoordinates
      ? null
      : mapRenderProjectionStore.referenceBbox,
    projectionPresets: basemapService.projectionPresets
  });
}

// The lon/lat extent the map is fitted to, approximated as the render path
// does: the reference geometry when it is still in lon/lat, then the WGS84
// bounds of the selected dataset, then the basemap's curated bbox.
export function getProjectionCodeCoverageBbox():
  [number, number, number, number] | null {
  if (
    !mapRenderProjectionStore.isProjectedCoordinates &&
    mapRenderProjectionStore.referenceBbox
  ) {
    return mapRenderProjectionStore.referenceBbox;
  }

  const geometry = datasetsStore.selectedDataset?.geometry;
  if (geometry?.bounds && canUseBoundsForProjectionSuggestion(geometry.crs)) {
    return geometry.bounds;
  }

  return basemapService.currentMetadata?.bbox ?? null;
}

type SuggestionBounds =
  | { kind: 'single'; bbox: [number, number, number, number] }
  | { kind: 'features'; boxes: Array<[number, number, number, number]> };

async function resolveSuggestionBounds(): Promise<SuggestionBounds | null> {
  const candidates = getSuggestionCandidates();

  for (const dataset of candidates) {
    const duckDataset = dataset.sourceFileId
      ? duckDBOrchestrator.getDatasetBySourceFile(dataset.sourceFileId)
      : null;

    // Prefer the per-feature bbox proxy: passing one bbox per feature lets
    // proj-suggest discard detached territories (Alaska, DOM-TOM…) that would
    // otherwise inflate the extent to world scale. Geometry is stored in its
    // source CRS, so a non-WGS84 dataset is reprojected to WGS84 in DuckDB.
    if (duckDataset) {
      const featureBounds =
        await duckDBOrchestrator.getGeometryPerFeatureBounds(duckDataset.id, {
          reprojectToWgs84: !canUseBoundsForProjectionSuggestion(
            dataset.geometry?.crs
          )
        });
      if (featureBounds && featureBounds.length > 1) {
        return { kind: 'features', boxes: featureBounds };
      }
    }

    // WGS84-like datasets already carry WGS84 bounds — use them directly, no
    // DuckDB round-trip. Non-WGS84 sources fall through to getGeometryExtent,
    // which reprojects to WGS84 via ST_Transform (PROJ).
    if (
      dataset.geometry?.bounds &&
      canUseBoundsForProjectionSuggestion(dataset.geometry.crs)
    ) {
      return { kind: 'single', bbox: dataset.geometry.bounds };
    }

    if (!duckDataset) {
      continue;
    }

    const gpsBounds = await duckDBOrchestrator.getGPSBounds(duckDataset.id);
    if (gpsBounds) {
      return { kind: 'single', bbox: toBoundsFromGpsBounds(gpsBounds) };
    }

    const geomExtent = await duckDBOrchestrator.getGeometryExtent(
      duckDataset.id
    );
    if (geomExtent) {
      return { kind: 'single', bbox: geomExtent };
    }
  }

  const basemapBounds = resolveProjectionSuggestionBoundsFromBasemap({
    currentStyle: basemapStyleStore.selectedStyle,
    preferredStyle: basemapStyleStore.preferredTiledStyle,
    referenceBasemapBbox: basemapStyleStore.referenceBasemapId
      ? (basemapService.currentMetadata?.bbox ?? null)
      : null,
    currentBasemapBbox: basemapService.currentMetadata?.bbox ?? null,
    osmBasemapBbox: osmBasemapStore.activeOSMBasemap?.bbox ?? null
  });

  return basemapBounds ? { kind: 'single', bbox: basemapBounds } : null;
}

function toMapProjectionType(projectionId: string): 'mercator' | 'globe' {
  return usesMercatorMapProjection(projectionId)
    ? MERCATOR_PROJECTION_TYPE
    : 'globe';
}

// Building suggestions registers projections in reactive stores, which a
// $derived must not trigger: the pick is computed once per basemap, from the
// effect that follows the reference basemap, and only read in a $derived.
const preferredSuggestionByBasemap = new Map<
  string,
  ProjectionSuggestion | undefined
>();

function getPreferredSuggestionForBasemap(
  metadata: NonNullable<typeof basemapService.currentMetadata>
): ProjectionSuggestion | undefined {
  if (!preferredSuggestionByBasemap.has(metadata.file)) {
    const result = suggestProjectionsForBbox(metadata.bbox);
    preferredSuggestionByBasemap.set(
      metadata.file,
      result ? pickPreferredSuggestion(result) : undefined
    );
  }
  return preferredSuggestionByBasemap.get(metadata.file);
}

const { actions, getState } = createToolStore<
  ProjectionState,
  ProjectionActions
>(
  DEFAULT_STATE,
  (s) => {
    const activateManualProjectionOverride = () => {
      if (!s.overrideActive) {
        // Capture the basemap's effective projection so settings rotate it
        // instead of silently switching the render to `selected` (mercator).
        const projTo = basemapService.currentMetadata?.proj_to;
        if (projTo?.type === 'simple' && projTo.proj4) {
          s.customCode = projTo.proj4;
        } else {
          // A file drawn in its own CRS: the settings orient that CRS.
          const nativeCode = getNativeCrsCode();
          if (nativeCode) {
            s.customCode = nativeCode.code;
            s.selected = nativeCode.projectionId;
          }
        }
      }
      s.activeSuggestionId = undefined;
      s.overrideActive = true;
      s.overrideSource = 'manual';
    };

    const seedOrientationFromProjection = () => {
      const [longitude, latitude] = resolveProjectionDefaultOrientation({
        selected: s.selected,
        customCode: s.customCode,
        suggestionD3Config: s.suggestionD3Config
      });
      s.longitude = longitude;
      s.latitude = latitude;
      s.rotation = 0;
      s.center =
        longitude === 0 && latitude === 0 ? undefined : [longitude, latitude];
    };

    const setSelectedInternal = (
      projectionId: string,
      applyToMap: boolean,
      overrideSource: ProjectionState['overrideSource'] = 'manual'
    ) => {
      s.selected = projectionId;
      s.customCode = undefined;
      s.suggestionD3Config = undefined;
      s.activeSuggestionId = undefined;
      s.overrideActive = overrideSource !== undefined;
      s.overrideSource = overrideSource;
      seedOrientationFromProjection();
      if (applyToMap) {
        mapProjectionStore.setProjection(toMapProjectionType(projectionId), {
          explicit: true
        });
      }
    };

    const clearSelectedInternal = (applyToMap: boolean) => {
      s.selected = DEFAULT_PROJECTION;
      s.customCode = undefined;
      s.suggestionD3Config = undefined;
      s.activeSuggestionId = undefined;
      s.overrideActive = false;
      s.overrideSource = undefined;
      seedOrientationFromProjection();
      if (applyToMap) {
        mapProjectionStore.setProjection(MERCATOR_PROJECTION_TYPE);
      }
    };

    const setSelected = (projectionId: string) => {
      setSelectedInternal(projectionId, true);
    };

    // The suggestion applied by itself to an imported WGS84 basemap, kept for
    // the session only: once another basemap is chosen it gives way to that
    // basemap's own projection, unlike a suggestion the user picked.
    let autoAppliedSuggestion: {
      basemapFile: string;
      suggestionId: string;
    } | null = null;

    // An imported WGS84 basemap drawn as is would be a plate carrée: it gets
    // the projection Khartis suggests for its extent.
    const applyPreferredSuggestionForBasemap = (
      metadata: NonNullable<typeof basemapService.currentMetadata>
    ): boolean => {
      if (
        getDrawnAsIsCrs(metadata) !== 'EPSG:4326' ||
        !supportsProjectionSuggestions(getProjectionAvailabilityContext())
      ) {
        return false;
      }
      const suggestion = getPreferredSuggestionForBasemap(metadata);
      if (!suggestion) {
        return false;
      }
      applyProjectionSuggestion(suggestion, 'manual');
      autoAppliedSuggestion = {
        basemapFile: metadata.file,
        suggestionId: suggestion.id
      };
      return true;
    };

    const applyBasemapPreferredProjection = (): void => {
      const metadata = basemapService.currentMetadata;
      if (metadata && getDrawnAsIsCrs(metadata) === 'EPSG:4326') {
        getPreferredSuggestionForBasemap(metadata);
      }
      if (
        autoAppliedSuggestion &&
        autoAppliedSuggestion.basemapFile !== metadata?.file
      ) {
        if (
          s.overrideSource === 'manual' &&
          s.activeSuggestionId === autoAppliedSuggestion.suggestionId
        ) {
          clearSelectedInternal(true);
        }
        autoAppliedSuggestion = null;
      }
      if (s.overrideSource === 'manual') {
        return;
      }
      if (metadata && applyPreferredSuggestionForBasemap(metadata)) {
        return;
      }
      const projectionMetadata = metadata?.proj_to;
      const presetId = projectionMetadata?.preset;
      if (!presetId) {
        return;
      }
      const projectionId =
        projectionMetadata.type === 'composite'
          ? getCompositeProjectionSelectionId(presetId)
          : presetId;
      if (s.selected === projectionId) {
        return;
      }
      setSelectedInternal(projectionId, true, 'auto');
    };

    return {
      setSelected,
      applyBasemapPreferredProjection,
      // Draws an imported basemap in the projection of its file again. WGS84
      // gets the equirectangular catalogue projection, a manual choice that a
      // reopened project keeps, rather than no override, which would bring
      // the suggestion back.
      restoreImportedBasemapProjection: (
        catalogueProjectionId: string | undefined
      ) => {
        autoAppliedSuggestion = null;
        if (catalogueProjectionId) {
          setSelectedInternal(catalogueProjectionId, true);
          return;
        }
        clearSelectedInternal(true);
      },
      // Drops every manual choice (catalogue, suggestion, code, settings):
      // the basemap draws in its own projection again, a catalogue preset
      // or the CRS an imported file is projected in.
      resetToBasemapProjection: () => {
        clearSelectedInternal(true);
        applyBasemapPreferredProjection();
      },
      toggleSelected: (projectionId: string) => {
        if (s.overrideActive && !s.customCode && s.selected === projectionId) {
          clearSelectedInternal(true);
          return;
        }

        setSelectedInternal(projectionId, true);
      },
      setCustomCode: (code: string | null) => {
        if (!supportsCustomProjectionCode(getProjectionAvailabilityContext())) {
          return;
        }

        s.customCode = code?.trim() || undefined;
        s.suggestionD3Config = undefined;
        s.activeSuggestionId = undefined;
        s.overrideActive = Boolean(s.customCode);
        s.overrideSource = s.customCode ? 'manual' : undefined;
        seedOrientationFromProjection();
        if (s.customCode) {
          mapProjectionStore.setProjection(MERCATOR_PROJECTION_TYPE);
        }
      },
      setViewMode: (mode: ViewMode) => {
        s.viewMode = mode;
        globalActions.setProjectionViewMode(mode);
      },
      setCenter: (longitude: number, latitude: number) => {
        s.center = [longitude, latitude];
        s.longitude = longitude;
        s.latitude = latitude;
        activateManualProjectionOverride();
      },
      setRotation: (rotation: number) => {
        s.rotation = rotation;
        activateManualProjectionOverride();
      },
      resetSettings: () => {
        if (
          s.overrideSource === 'manual' &&
          s.customCode &&
          (s.customCode === basemapService.currentMetadata?.proj_to?.proj4 ||
            s.customCode === getNativeCrsCode()?.code)
        ) {
          s.selected = DEFAULT_PROJECTION;
          s.customCode = undefined;
          s.overrideActive = false;
          s.overrideSource = undefined;
        }
        seedOrientationFromProjection();
      },
      suggestProjectionForCurrentData: async () => {
        const requestId = ++suggestionRequestId;
        if (
          !supportsProjectionSuggestions(getProjectionAvailabilityContext())
        ) {
          if (requestId === suggestionRequestId) {
            s.suggestions = undefined;
          }
          return;
        }

        const bounds = await resolveSuggestionBounds();
        if (!bounds) return;

        const result =
          bounds.kind === 'features'
            ? suggestProjectionsForFeatureBounds(bounds.boxes)
            : suggestProjectionsForBbox(bounds.bbox);

        if (!result) return;

        if (requestId !== suggestionRequestId) {
          return;
        }

        s.suggestions = result;

        if (s.overrideSource === 'auto') {
          clearSelectedInternal(true);
        }
      },
      applySuggestion: (suggestion: ProjectionSuggestion) => {
        if (
          !supportsProjectionSuggestions(getProjectionAvailabilityContext())
        ) {
          return;
        }

        // The file is already drawn in this projection: going back to the
        // native rendering is exact, whereas a d3 or proj4 rebuild would pass
        // the geometry through WGS84 for nothing.
        if (
          suggestion.epsg &&
          suggestion.epsg ===
            getNativeCrsEpsg(basemapService.currentBasemap?.metadata)
        ) {
          clearSelectedInternal(true);
          return;
        }

        applyProjectionSuggestion(suggestion, 'manual');
      },
      getCurrentProjectionInfo: (): ProjectionInfo | undefined => {
        return getProjectionById(s.selected);
      }
    };

    function applyProjectionSuggestion(
      suggestion: ProjectionSuggestion,
      overrideSource: ProjectionState['overrideSource']
    ) {
      if (
        overrideSource === 'manual' &&
        s.overrideActive &&
        s.activeSuggestionId === suggestion.id
      ) {
        clearSelectedInternal(true);
        return;
      }

      const builtProjection = buildProjectionFromSuggestion(suggestion);
      const activeSuggestionId = suggestion.id;

      if (builtProjection?.source === 'proj4' && suggestion.proj4String) {
        s.customCode = suggestion.proj4String;
        s.suggestionD3Config = undefined;
        s.suggestionScale = undefined;
        s.activeSuggestionId = activeSuggestionId;
        s.selected = DEFAULT_PROJECTION;
        s.overrideActive = true;
        s.overrideSource = overrideSource;
        seedOrientationFromProjection();
        mapProjectionStore.setProjection(MERCATOR_PROJECTION_TYPE);
        return;
      }

      if (builtProjection?.source === 'd3' && suggestion.d3Config) {
        s.selected = DEFAULT_PROJECTION;
        s.customCode = undefined;
        s.suggestionD3Config = cloneD3UsageConfig(suggestion.d3Config);
        s.suggestionScale = suggestion.scale;
        s.activeSuggestionId = activeSuggestionId;
        s.overrideActive = true;
        s.overrideSource = overrideSource;
        seedOrientationFromProjection();
        mapProjectionStore.setProjection(MERCATOR_PROJECTION_TYPE);
        return;
      }
    }
  },
  {
    key: 'projection',
    serializeFilter: ({ suggestions: _suggestions, ...persisted }) => persisted
  }
);

export const projectionActions = actions;
export const getProjectionState = getState;

/**
 * Whether the suggestion on screen is the one Khartis applies by itself to the
 * imported WGS84 basemap. Read from the suggestion rather than the session, so
 * that it holds after a reload; safe in a $derived.
 */
export function isSuggestionAutoApplied(): boolean {
  const metadata = basemapService.currentMetadata;
  const state = getState();
  if (
    !metadata ||
    getDrawnAsIsCrs(metadata) !== 'EPSG:4326' ||
    state.overrideSource !== 'manual' ||
    !state.activeSuggestionId
  ) {
    return false;
  }
  return (
    preferredSuggestionByBasemap.get(metadata.file)?.id ===
    state.activeSuggestionId
  );
}

// The CRS the orientation settings act on: the applied code, or the basemap's
// own proj4 projection, which the first setting change captures as a code.
export function getOrientableCrsCode(): string | undefined {
  const state = getState();
  if (state.customCode) {
    return state.customCode;
  }
  if (state.overrideActive) {
    return undefined;
  }
  const projTo = basemapService.currentMetadata?.proj_to;
  return projTo?.type === 'simple' && projTo.proj4
    ? projTo.proj4
    : getNativeCrsCode()?.code;
}

// The CRS of a file drawn as is, in the form a pasted code is applied (an
// EPSG code read from the PROJ database becomes its PROJJSON).
function getNativeCrsCode():
  { code: string; projectionId: string } | undefined {
  const nativeCrs = getNativeCrs(basemapService.currentBasemap?.metadata);
  const diagnosis = nativeCrs ? diagnoseProjectionCode(nativeCrs) : undefined;
  return diagnosis?.status === 'valid'
    ? { code: diagnosis.normalizedCode, projectionId: diagnosis.projectionId }
    : undefined;
}
