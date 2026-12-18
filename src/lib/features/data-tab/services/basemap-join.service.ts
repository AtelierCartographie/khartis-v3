import { SYNTHETIC_AUX_LAYER_KEY } from '$lib/features/commons/constants/basemap.constants';
import { JOINED_BASEMAP_COLUMNS } from '$lib/features/commons/constants/data.constants';
import {
  BasemapSource,
  GeoreferenceType
} from '$lib/features/commons/constants/ui.constants';
import { basemapStyleStore } from '$lib/features/commons/stores/basemap-style.store.svelte';
import {
  dataTabActions,
  dataTabState
} from '$lib/features/commons/stores/data-tab.store.svelte';
import { datasetsStore } from '$lib/features/commons/stores/datasets.store.svelte';
import { projectStore } from '$lib/features/commons/stores/project.store.svelte';
import { hasGPSCoordinateColumns } from '$lib/features/commons/utils/gps-columns.utils';
import { LogCategory, logger } from '$lib/features/commons/utils/logger';
import { showError } from '$lib/features/commons/utils/notification.utils.svelte';
import {
  type AnalysisResults,
  Duck,
  duckDBOrchestrator,
  matchesDuckDBError
} from '$lib/features/duckdb';
import {
  basemapAuxLayersStore,
  basemapService,
  BasemapStyle,
  osmBasemapStore,
  type BasemapMetadata
} from '$lib/features/map';
import {
  persistenceRegistry,
  SavePriority
} from '$lib/features/project-management/core';
import * as m from '$lib/paraglide/messages';
import { dataTabStore } from '../stores/data-tab.store.svelte';
import { waitForDatasetAvailability } from '../utils/dataset-availability.utils';
import { resolveDatasetIdForOrchestrator } from '../utils/dataset-resolution.utils';
import { PERSISTED_BASEMAP_TYPE } from './persisted-basemap.service';
import { persistSourceFileState } from './source-file-state.service';

export type PersistedJoinSnapshot = {
  joinedBasemap?: string;
  geoColumn?: string;
  gpsMode?: boolean;
  gpsColumns?: { lat: string; lon: string };
  joinCorrections?: Record<string, string>;
};

export type SourceSnapshot = {
  sourceFileId: string;
  tableName: string;
};

/** What the join step shows while a join computes, kept by its component. */
export interface JoinView {
  trackLoading<T>(run: () => Promise<T>): Promise<T>;
  /** A new grading is on screen: what is derived from it follows. */
  onJoinStats(datasetId: string, linkedVariableName: string): void;
  clearBasemapValues(): void;
}

const NO_JOIN_VIEW: JoinView = {
  trackLoading: (run) => run(),
  onJoinStats: () => undefined,
  clearBasemapValues: () => undefined
};

function selectedDatasetId(): string | undefined {
  return resolveDatasetIdForOrchestrator(datasetsStore.selectedDataset);
}

/** A table holding coordinates may still be geolocated by its entities. */
export function isGeolocatedByCoordinates(): boolean {
  const dataset = datasetsStore.selectedDataset;
  if (!dataset) return false;
  if (dataTabState.geolocation.geoReference !== GeoreferenceType.COORDINATES) {
    return false;
  }
  return hasGPSCoordinateColumns(dataset.columns || [], dataset.geoDetection);
}

export function getIgnoredJoinValues(): string[] {
  return dataTabState.basemapJoin.ignoredEntities.map((e) => e.dataValue);
}

export function isOSMBasemapId(basemapId: string): boolean {
  return basemapId.startsWith('osm_');
}

export function isDatasetNotFoundError(
  error: unknown,
  datasetId = selectedDatasetId()
): boolean {
  if (!(error instanceof Error)) {
    return false;
  }

  if (error.message === m.error_dataset_not_found()) {
    return true;
  }

  if (!datasetId || !matchesDuckDBError(error, 'missing-table')) {
    return false;
  }

  return (
    !datasetsStore.getDatasetBySourceFile(datasetId) &&
    !duckDBOrchestrator.getDatasetBySourceFile(datasetId) &&
    !duckDBOrchestrator.getDataset(datasetId)
  );
}

export function applyCatalogReferenceBasemap(basemap: BasemapMetadata): void {
  basemapStyleStore.setReferenceBasemap(basemap.file);
  projectStore.updateProjectData({
    basemap: {
      id: basemap.file,
      type: basemap.isCustom
        ? PERSISTED_BASEMAP_TYPE.CUSTOM
        : PERSISTED_BASEMAP_TYPE.CATALOG,
      data: basemap.isCustom ? { ...basemap } : undefined
    }
  });
}

// Leaving the reference basemap also leaves its tiled style, which would
// otherwise keep MapLibre on and hide the next basemap behind the tiles.
export function clearReferenceBasemap(): void {
  const wasActive = osmBasemapStore.isActive;
  osmBasemapStore.clear();
  if (wasActive) basemapStyleStore.setStyle(BasemapStyle.BLANK_WHITE);
}

export function resolveSourceSnapshot(): SourceSnapshot | null {
  const sourceFileId = datasetsStore.selectedDataset?.sourceFileId;
  const tableName = datasetsStore.selectedDataset?.tableName;

  if (!sourceFileId || !tableName) {
    return null;
  }

  return {
    sourceFileId,
    tableName
  };
}

export function getCurrentDuckDataset(resolvedDatasetId = selectedDatasetId()) {
  if (!resolvedDatasetId) {
    return null;
  }

  return (
    duckDBOrchestrator.getDatasetBySourceFile(resolvedDatasetId) ??
    duckDBOrchestrator.getDataset(resolvedDatasetId)
  );
}

// A CSV re-import replaces the table while the join stats compute: a linked
// variable gone from the table is a stale join the re-import clears, not a
// join to finalize (that would fail and show a join error).
export function isLinkedColumnInTable(
  resolvedDatasetId: string,
  linkedVariableName: string
): boolean {
  return Boolean(
    getCurrentDuckDataset(resolvedDatasetId)?.columns?.some(
      (column) => column.name === linkedVariableName
    )
  );
}

export function resolveGPSJoinSnapshot(
  fallbackBasemapId: string,
  resolvedDatasetId = selectedDatasetId()
): PersistedJoinSnapshot {
  const duckDataset = getCurrentDuckDataset(resolvedDatasetId);

  return {
    joinedBasemap: duckDataset?.joinedBasemap ?? fallbackBasemapId,
    geoColumn: undefined,
    gpsMode: true,
    gpsColumns: duckDataset?.gpsColumns
  };
}

export function isGPSJoinFinalizedForBasemap(
  basemapId: string,
  resolvedDatasetId = selectedDatasetId()
): boolean {
  const duckDataset = getCurrentDuckDataset(resolvedDatasetId);

  return Boolean(
    duckDataset?.gpsMode &&
    duckDataset.joinedBasemap === basemapId &&
    duckDataset.gpsColumns?.lat &&
    duckDataset.gpsColumns?.lon
  );
}

export function isCatalogJoinFinalizedForBasemap(
  basemapId: string,
  geoColumn: string,
  resolvedDatasetId = selectedDatasetId()
): boolean {
  const duckDataset = getCurrentDuckDataset(resolvedDatasetId);

  return Boolean(
    duckDataset &&
    !duckDataset.gpsMode &&
    duckDataset.joinedBasemap === basemapId &&
    duckDataset.geoColumn === geoColumn
  );
}

export async function finalizeGPSJoinIfNeeded(
  basemap: BasemapMetadata,
  resolvedDatasetId: string
): Promise<void> {
  if (isGPSJoinFinalizedForBasemap(basemap.file, resolvedDatasetId)) {
    return;
  }

  await duckDBOrchestrator.finalizeJoin(resolvedDatasetId, basemap, '');
}

export async function capturePreFinalizeAnalysis(
  sourceSnapshot: SourceSnapshot | null
): Promise<AnalysisResults | undefined> {
  if (!sourceSnapshot || !Duck) {
    return undefined;
  }

  return Duck.analyse(sourceSnapshot.tableName);
}

export async function persistJoinSnapshot(
  joinState: PersistedJoinSnapshot = {},
  sourceSnapshot = resolveSourceSnapshot(),
  preFinalizeColumns?: AnalysisResults
) {
  if (!sourceSnapshot || !Duck) {
    return;
  }

  const { sourceFileId, tableName } = sourceSnapshot;

  const columns = preFinalizeColumns ?? (await Duck.analyse(tableName));
  const duckColumns = columns.filter(
    (column) => !JOINED_BASEMAP_COLUMNS.includes(column.name)
  );

  await persistSourceFileState({
    sourceFileId,
    tableName,
    duckColumns,
    joinState
  });
}

export function syncSelectedDatasetJoinedBasemap(joinedBasemap: string): void {
  const datasetId = datasetsStore.selectedDataset?.id;
  if (!datasetId) return;
  datasetsStore.updateDatasetJoinBasemap(datasetId, joinedBasemap);
}

// A composite basemap sets several territories side by side: a sea
// around each inset weighs on the page, so it starts hidden. Only a fresh
// pick applies it, never a user choice already made for that basemap.
export function hideSeaOnCompositeBasemap(basemap: BasemapMetadata): void {
  if (basemap.proj_to?.type !== 'composite') return;
  if (
    basemapAuxLayersStore.hasVisibility(
      basemap.file,
      SYNTHETIC_AUX_LAYER_KEY.MERS
    )
  ) {
    return;
  }
  basemapAuxLayersStore.setVisible(
    basemap.file,
    SYNTHETIC_AUX_LAYER_KEY.MERS,
    false
  );
}

/**
 * Grades the join of the selected dataset on a basemap, and finalizes it when
 * entities match; true once finalized.
 */
export async function computeAndAutoFinalizeJoin(
  basemap: BasemapMetadata,
  abortSignal: AbortSignal,
  linkedVariableName = dataTabState.geolocation.linkedVariableName,
  view: JoinView = NO_JOIN_VIEW
): Promise<boolean> {
  const selectedDataset = datasetsStore.selectedDataset;
  const resolvedDatasetId = selectedDatasetId();
  const sourceSnapshot = resolveSourceSnapshot();
  const stepIndex = dataTabStore.basemapStepIndex;
  if (!selectedDataset || !resolvedDatasetId || !linkedVariableName) {
    return false;
  }
  // Guard against a stale linked variable that no longer maps to a real
  // column (e.g. a CSV re-import collapsed the table). Computing the join on
  // a missing column never settles and pins the reactive effects in a loop,
  // freezing the UI.
  if (
    !selectedDataset.columns?.some((col) => col.name === linkedVariableName)
  ) {
    return false;
  }
  if (isOSMBasemapId(basemap.file) || isGeolocatedByCoordinates()) {
    return false;
  }

  return view.trackLoading(async () => {
    let joinStateMutated = false;
    try {
      return await persistenceRegistry.withPersistenceSuspended(async () => {
        const datasetReady = await waitForDatasetAvailability(
          resolvedDatasetId,
          { abortSignal }
        );

        if (abortSignal.aborted) return false;

        if (!datasetReady) {
          return false;
        }

        const stats = await duckDBOrchestrator.computeJoinStats(
          resolvedDatasetId,
          basemap,
          linkedVariableName,
          { excludedValues: getIgnoredJoinValues() }
        );

        if (abortSignal.aborted) {
          return false;
        }

        joinStateMutated = true;
        dataTabActions.setJoinStats(stats);
        view.onJoinStats(resolvedDatasetId, linkedVariableName);

        if (stats.unrecognizedCount === 0 && stats.joinedCount === 0) {
          view.clearBasemapValues();
        }

        if (stats.joinedCount === 0) {
          dataTabStore.resetStepCompletion(stepIndex);
          return false;
        }

        if (
          dataTabState.geolocation.linkedVariableName !== linkedVariableName
        ) {
          return false;
        }

        if (!isLinkedColumnInTable(resolvedDatasetId, linkedVariableName)) {
          return false;
        }

        try {
          const preFinalizeColumns =
            await capturePreFinalizeAnalysis(sourceSnapshot);
          await duckDBOrchestrator.finalizeJoin(
            resolvedDatasetId,
            basemap,
            linkedVariableName,
            { excludedValues: getIgnoredJoinValues() }
          );
          if (abortSignal.aborted) return false;

          await persistJoinSnapshot(
            {
              joinedBasemap: basemap.file,
              geoColumn: linkedVariableName,
              gpsMode: false,
              gpsColumns: undefined
            },
            sourceSnapshot,
            preFinalizeColumns
          );
          if (abortSignal.aborted) return false;

          syncSelectedDatasetJoinedBasemap(basemap.file);
          dataTabStore.markStepComplete(stepIndex);
          return true;
        } catch (finalizeError) {
          if (
            abortSignal.aborted ||
            isDatasetNotFoundError(finalizeError, resolvedDatasetId)
          ) {
            return false;
          }

          logger.error(
            'Failed to auto-finalize join',
            LogCategory.MAP,
            finalizeError
          );
          showError(m.join_error_title(), m.join_error_message());
          return false;
        }
      });
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        return false;
      }

      if (
        abortSignal.aborted ||
        isDatasetNotFoundError(error, resolvedDatasetId)
      ) {
        return false;
      }

      logger.error('Failed to compute join stats', LogCategory.MAP, error);
      showError(m.join_error_title(), m.join_error_message());
      return false;
    } finally {
      // Suspended notifications never mark dirty: without this notify the batch is never saved.
      if (joinStateMutated) {
        persistenceRegistry.notifyChange('dataTab', SavePriority.IMMEDIATE);
      } else if (persistenceRegistry.isDirty) {
        persistenceRegistry.notifyChange('dataTab', SavePriority.DEBOUNCED);
      }
    }
  });
}

/** A GPS join finalized on this basemap, which the map already shows. */
export function isGPSJoinShown(basemapId: string): boolean {
  const resolvedDatasetId = selectedDatasetId();
  return Boolean(
    isGeolocatedByCoordinates() &&
    resolvedDatasetId &&
    dataTabState.basemapJoin.selectedBasemap === basemapId &&
    isGPSJoinFinalizedForBasemap(basemapId, resolvedDatasetId) &&
    basemapStyleStore.referenceBasemapId === basemapId
  );
}

/**
 * Picking a basemap in the join step: the selected dataset is joined to it,
 * the join finalized when entities match, and the basemap shown.
 */
export async function selectBasemapForJoin(
  basemap: BasemapMetadata,
  {
    abortSignal,
    source = BasemapSource.CATALOG,
    view = NO_JOIN_VIEW
  }: { abortSignal: AbortSignal; source?: BasemapSource; view?: JoinView }
): Promise<void> {
  const resolvedDatasetId = selectedDatasetId();
  const sourceSnapshot = resolveSourceSnapshot();
  const hasGPSMode = isGeolocatedByCoordinates();
  const stepIndex = dataTabStore.basemapStepIndex;

  clearReferenceBasemap();
  dataTabActions.clearJoinStats();
  view.clearBasemapValues();
  dataTabStore.resetStepCompletion(stepIndex);
  dataTabActions.setBasemapJoinState({
    selectedBasemap: basemap.file,
    basemapSource: source
  });

  hideSeaOnCompositeBasemap(basemap);

  // Non-blocking prefetch: fetch the basemap geometry while the join
  // computes; the render path awaits the same deduplicated load later.
  if (!isOSMBasemapId(basemap.file)) {
    void basemapService
      .getBasemapGeometryArrow(basemap.file)
      .catch(() => undefined);
  }

  const previousReferenceBasemapId = basemapStyleStore.referenceBasemapId;
  const isCached = basemapService.getCachedBasemap(basemap.file) !== null;
  if (isCached) {
    basemapStyleStore.setReferenceBasemap(basemap.file);
  }
  // When not cached: keep previousReferenceBasemapId rendering during the
  // async join so the map does not flash empty. applyCatalogReferenceBasemap
  // will swap to the new basemap once the join is finalized.

  if (hasGPSMode && resolvedDatasetId) {
    try {
      const preFinalizeColumns =
        await capturePreFinalizeAnalysis(sourceSnapshot);
      await finalizeGPSJoinIfNeeded(basemap, resolvedDatasetId);
      if (abortSignal.aborted) return;

      await persistJoinSnapshot(
        resolveGPSJoinSnapshot(basemap.file, resolvedDatasetId),
        sourceSnapshot,
        preFinalizeColumns
      );
      if (abortSignal.aborted) return;

      syncSelectedDatasetJoinedBasemap(basemap.file);
      dataTabStore.markStepComplete(stepIndex);
      applyCatalogReferenceBasemap(basemap);
    } catch (error) {
      if (
        abortSignal.aborted ||
        isDatasetNotFoundError(error, resolvedDatasetId)
      ) {
        return;
      }

      if (isCached) {
        basemapStyleStore.setReferenceBasemap(previousReferenceBasemapId);
      }
      logger.error(
        'Failed to finalize GPS mode for catalog basemap',
        LogCategory.MAP,
        error
      );
      showError(m.join_error_title(), m.join_error_message());
    }
  } else {
    const didFinalizeJoin = await computeAndAutoFinalizeJoin(
      basemap,
      abortSignal,
      undefined,
      view
    );
    if (abortSignal.aborted) return;
    // Always apply the basemap the user explicitly picked, even if the join
    // produced zero matches. Without this, clicking a basemap that does not
    // match the data (e.g. country-coded dataset on a canton basemap) would
    // silently keep the previous basemap, making the catalog feel broken.
    // The join stats panel surfaces the mismatch separately.
    applyCatalogReferenceBasemap(basemap);
    if (!didFinalizeJoin) {
      dataTabStore.resetStepCompletion(stepIndex);
      if (resolvedDatasetId) {
        const duckDataset =
          duckDBOrchestrator.getDatasetBySourceFile(resolvedDatasetId) ??
          duckDBOrchestrator.getDataset(resolvedDatasetId);
        if (duckDataset) {
          duckDBOrchestrator.updateDatasetJoinInfo(duckDataset.id, {
            joinedBasemap: undefined,
            geoColumn: undefined,
            gpsMode: false,
            gpsColumns: undefined
          });
        }
      }
    }
  }
}
