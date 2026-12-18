<script lang="ts">
  import { LogCategory, logger } from '$lib/features/commons/utils/logger';
  import {
    GEO_COLUMN_TYPE,
    JOINED_BASEMAP_COLUMNS
  } from '$lib/features/commons/constants/data.constants';
  import { showError } from '$lib/features/commons/utils/notification.utils.svelte';
  import { normalizeToProcessedDataset } from '$lib/features/data-pipeline';

  import {
    type AnalysisResults,
    Duck,
    type JoinFuzzyPassEstimate
  } from '$lib/features/duckdb';
  import { duckDBOrchestrator } from '$lib/features/duckdb/orchestrator/orchestrator.svelte';
  import { matchesDuckDBError } from '$lib/features/duckdb/utils/duckdb-error.utils';
  import { BasemapStyle } from '$lib/features/map/constants';
  import {
    basemapCatalogService,
    rankBasemapsByJoinSynthesis,
    refineGPSSuggestionsByPoints,
    selectRelevantBasemapSuggestions,
    shouldPreferTextBasemapRefinementForGPS
  } from '$lib/features/map/services/basemap-catalog.service.svelte';
  import { basemapStyleStore } from '$lib/features/commons/stores/basemap-style.store.svelte';
  import { basemapService } from '$lib/features/map/services/basemap.service.svelte';
  import { mapProjectionStore } from '$lib/features/map/stores/map-projection.store.svelte';
  import { osmBasemapStore } from '$lib/features/map/stores/osm-basemap.store.svelte';
  import { basemapAuxLayersStore } from '$lib/features/map/stores/basemap-aux-layers.store.svelte';
  import { SYNTHETIC_AUX_LAYER_KEY } from '$lib/features/commons/constants/basemap.constants';
  import { projectionStore } from '$lib/features/map/stores/projection.store.svelte';
  import type {
    BasemapMetadata,
    BasemapSuggestion
  } from '$lib/features/map/types/basemap.types';
  import {
    bundleBasemapImportFiles,
    createOSMBasemap,
    loadBasemapFromUrl,
    processBasemapImport,
    removeImportedBasemapTables
  } from '$lib/features/map/services/basemap-import.service';
  import * as m from '$lib/paraglide/messages';
  import { Earth } from 'carbon-icons-svelte';
  import BasemapCatalogTab from './basemap-join/basemap-catalog-tab.svelte';
  import BasemapImportTab from './basemap-join/basemap-import-tab.svelte';
  import BasemapPanelContent from './basemap-join/basemap-panel-content.svelte';
  import ActiveBasemapBanner from './basemap-join/active-basemap-banner.svelte';
  import JoinAssistedSection from './basemap-join/join-assisted-section.svelte';
  import OSMBasemapSelector from './osm-basemap-selector.svelte';
  import MainToolBarHeader from '$lib/features/main-toolbar/components/main-toolbar-header.svelte';
  import { dataTabStore } from '../stores/data-tab.store.svelte';
  import type { UploadedFile } from '$lib/features/commons/types/create-project.types';
  import type {
    EntityValidation,
    IgnoredEntity,
    JoinedEntity
  } from '$lib/features/commons/types/data-tab.types';
  import { resolveSuggestedBasemapAutoSelectionTarget } from '../utils/basemap-auto-selection.utils';
  import {
    getDatasetIdentity,
    shouldResetJoinState
  } from '../utils/dataset-identity.utils';
  import {
    PERSISTED_BASEMAP_TYPE,
    type PersistedProjectBasemap,
    resolveBasemapSource,
    resolveRelevantPersistedBasemap,
    restorePersistedBasemapSelection
  } from '../services/persisted-basemap.service';
  import { resolveNextBasemapSelectionId } from '../utils/basemap-selection.utils';
  import { resolveActiveBasemapOrigin } from '../utils/active-basemap.utils';
  import { waitForDatasetAvailability } from '../utils/dataset-availability.utils';
  import { resolveDatasetIdForOrchestrator } from '../utils/dataset-resolution.utils';
  import { persistSourceFileState } from '../services/source-file-state.service';
  import {
    listProjectGeoBasemapOptions,
    mergeProjectGeoSuggestions,
    type ProjectGeoMatch,
    scoreProjectGeoBasemapOptions
  } from '../services/project-geo-basemap.service';
  import { openDatasetTab } from '../services/dataset-navigation.service';
  import { longFormatStore } from '../stores/long-format.store.svelte';
  import {
    dataToolsStore,
    DataToolType
  } from '../stores/data-tools.store.svelte';
  import { enrichmentRequestStore } from '../stores/enrichment-request.store.svelte';
  import {
    InlineNotification,
    NotificationActionButton
  } from 'carbon-components-svelte';
  import {
    persistenceRegistry,
    SavePriority
  } from '$lib/features/project-management/core';
  import { persistCustomBasemapSource } from '$lib/features/project-management';
  import { useBasemapJoinAttributes } from '../hooks/use-basemap-join-attributes.svelte';
  import { tick, untrack } from 'svelte';
  import {
    dataTabActions,
    dataTabState
  } from '$lib/features/commons/stores/data-tab.store.svelte';
  import { datasetsStore } from '$lib/features/commons/stores/datasets.store.svelte';
  import { globalActions } from '$lib/features/commons/stores/global.svelte';
  import { projectStore } from '$lib/features/commons/stores/project.store.svelte';
  import { ToolbarStep } from '$lib/features/commons/types/global';
  import { MAP_PROJECTION_TYPE } from '$lib/features/commons/constants';
  import {
    BasemapSource,
    GeoreferenceType
  } from '$lib/features/commons/constants/ui.constants';
  import { hasGPSCoordinateColumns } from '$lib/features/commons/utils/gps-columns.utils';
  import type { SerializedProjectData } from '$lib/types/serialization.types';

  const BASEMAP_SUGGESTION_LIMIT = 3;
  // The rankers return every candidate: relevance and the limit are applied
  // once, after the project geo files join the ranking.
  const RANK_ALL = Number.POSITIVE_INFINITY;

  function handleBasemapSourceChange(source: BasemapSource): void {
    dataTabActions.setBasemapSource(source);
  }

  const basemapStepIndex = $derived(dataTabStore.basemapStepIndex);
  const basemapSelected = $derived(dataTabState.basemapJoin.selectedBasemap);
  const selectedDataset = $derived(datasetsStore.selectedDataset);

  const duckDBDatasetsVersion = $derived(duckDBOrchestrator.datasetsVersion);
  const datasetIdForOrchestrator = $derived.by(() =>
    resolveDatasetIdForOrchestrator(selectedDataset)
  );
  let basemapSuggestions = $state<BasemapSuggestion[]>([]);
  // Undefined until the user or an interaction elsewhere decides: the
  // catalogue tab then opens the suggestions when it has some.
  let suggestionsOpen = $state<boolean | undefined>(undefined);
  let joinSectionZone = $state<HTMLDivElement | null>(null);

  // Working on the join means a basemap is chosen: the suggestions fold away.
  $effect(() => {
    const zone = joinSectionZone;
    if (!zone) return;
    const collapseSuggestions = () => {
      suggestionsOpen = false;
    };
    zone.addEventListener('click', collapseSuggestions);
    return () => zone.removeEventListener('click', collapseSuggestions);
  });
  // Suggestions and join grading follow the table filters (see JoinRowScope).
  const tableFilterKey = $derived.by(() => {
    void duckDBDatasetsVersion;
    const tableName = getCurrentDuckDataset(
      datasetIdForOrchestrator
    )?.tableName;
    if (!tableName) return '';
    return duckDBOrchestrator
      .getFilters(tableName)
      .map((filter) => filter.sql)
      .join(' AND ');
  });

  const joinRows = $derived(dataTabState.basemapJoin.joinMappings);
  const duplicates = $derived(dataTabState.basemapJoin.duplicateEntities);
  const unknowns = $derived(dataTabState.basemapJoin.unrecognizedEntities);
  const joinedCount = $derived(dataTabState.basemapJoin.joinedEntities);
  const toVerifyCount = $derived(dataTabState.basemapJoin.entitiesToVerify);
  const duplicateTotal = $derived(dataTabState.basemapJoin.duplicateTotal);
  const unrecognizedTotal = $derived(
    dataTabState.basemapJoin.unrecognizedTotal
  );
  const ignoredEntities = $derived(
    dataTabState.basemapJoin.ignoredEntities.map((entity) => ({
      dataValue: entity.dataValue,
      lines: entity.lines ?? []
    }))
  );

  let fuzzyPassEstimate = $state.raw<JoinFuzzyPassEstimate | null>(null);
  let fuzzyPassRunning = $state(false);
  let fuzzyPassController: AbortController | null = null;

  async function refreshFuzzyPassEstimate(
    datasetId: string,
    geoColumn: string
  ): Promise<void> {
    try {
      fuzzyPassEstimate = await duckDBOrchestrator.estimateJoinFuzzyPass(
        datasetId,
        geoColumn
      );
    } catch (error) {
      // The estimate only drives an optional call to action: a failure must
      // never take the join step down with it.
      fuzzyPassEstimate = null;
      logger.warn('Failed to estimate the fuzzy join pass', LogCategory.DATA, {
        error
      });
    }
  }

  /**
   * The pass itself cannot be interrupted (single-threaded WASM never yields
   * inside the cross join), so the controller only decides whether a result
   * that arrived after the user moved on still gets applied.
   */
  async function handleRunFullFuzzyPass(): Promise<void> {
    const resolvedDatasetId = datasetIdForOrchestrator;
    const linkedVariableName = dataTabState.geolocation.linkedVariableName;
    const basemap = allBasemapsForLookup.find(
      (candidate) => candidate.file === basemapSelected
    );
    if (!resolvedDatasetId || !linkedVariableName || !basemap) return;

    fuzzyPassController?.abort();
    const controller = new AbortController();
    fuzzyPassController = controller;
    fuzzyPassRunning = true;
    try {
      await duckDBOrchestrator.runFullFuzzyPass(
        resolvedDatasetId,
        linkedVariableName
      );
      if (controller.signal.aborted) return;

      const stats = await duckDBOrchestrator.computeJoinStats(
        resolvedDatasetId,
        basemap,
        linkedVariableName,
        { excludedValues: getIgnoredJoinValues() }
      );
      if (controller.signal.aborted) return;
      dataTabActions.setJoinStats(stats);
      void refreshFuzzyPassEstimate(resolvedDatasetId, linkedVariableName);
      resetJoinedEntitiesView();
    } catch (error) {
      if (controller.signal.aborted) return;
      logger.error(
        'Failed to run the full fuzzy join pass',
        LogCategory.DATA,
        error
      );
      showError(m.join_fuzzy_pass_error());
    } finally {
      if (fuzzyPassController === controller) {
        fuzzyPassController = null;
        fuzzyPassRunning = false;
      }
    }
  }

  const JOINED_ENTITIES_PAGE_SIZE = 100;
  let joinedPage = $state(1);
  let joinedPageRows = $state.raw<JoinedEntity[]>([]);
  let joinedBasemapValues = $state.raw<string[]>([]);
  let joinedViewRequestId = 0;
  let joinedViewLoading = false;

  function resetJoinedEntitiesView(): void {
    joinedViewRequestId += 1;
    joinedViewLoading = false;
    joinedPage = 1;
    joinedPageRows = [];
    joinedBasemapValues = [];
  }

  async function loadJoinedEntitiesView(page: number): Promise<void> {
    const resolvedDatasetId = datasetIdForOrchestrator;
    const linkedVariableName = dataTabState.geolocation.linkedVariableName;
    const basemap = allBasemapsForLookup.find(
      (b) => b.file === basemapSelected
    );
    if (!resolvedDatasetId || !linkedVariableName || !basemap) return;
    if (isOSMBasemapId(basemap.file) || hasGPSCoordinates) return;
    if (joinedViewLoading) return;

    const requestId = ++joinedViewRequestId;
    joinedViewLoading = true;
    try {
      const excludedValues = getIgnoredJoinValues();
      const [rows, values] = await Promise.all([
        duckDBOrchestrator.getJoinedEntitiesPage(
          resolvedDatasetId,
          basemap,
          linkedVariableName,
          {
            offset: (page - 1) * JOINED_ENTITIES_PAGE_SIZE,
            limit: JOINED_ENTITIES_PAGE_SIZE,
            excludedValues
          }
        ),
        duckDBOrchestrator.getJoinedBasemapValues(
          resolvedDatasetId,
          basemap,
          linkedVariableName,
          { excludedValues }
        )
      ]);
      if (requestId !== joinedViewRequestId) return;
      joinedPage = page;
      joinedPageRows = rows;
      joinedBasemapValues = values;
    } catch (error) {
      if (requestId !== joinedViewRequestId) return;
      if (isDatasetNotFoundError(error, resolvedDatasetId)) return;
      logger.error(
        'Failed to load joined entities page',
        LogCategory.MAP,
        error
      );
    } finally {
      if (requestId === joinedViewRequestId) {
        joinedViewLoading = false;
      }
    }
  }

  function handleJoinedPageChange(page: number): void {
    void loadJoinedEntitiesView(page);
  }

  function handleRequestJoinedEntities(): void {
    if (joinedCount > 0 && joinedPageRows.length === 0) {
      void loadJoinedEntitiesView(1);
    }
  }

  $effect(() => {
    void joinedCount;
    void basemapSelected;
    void dataTabState.geolocation.linkedVariableName;
    resetJoinedEntitiesView();
  });

  const allBasemaps = $derived(basemapCatalogService.catalogBasemaps);
  const allBasemapsForLookup = $derived(basemapCatalogService.basemaps);
  const activeBasemap = $derived(
    basemapSelected
      ? (allBasemapsForLookup.find(
          (basemap) => basemap.file === basemapSelected
        ) ?? null)
      : null
  );
  const activeBasemapOrigin = $derived(
    activeBasemap ? resolveActiveBasemapOrigin(activeBasemap) : null
  );
  // The Import tab already shows the imported basemap's card.
  const showActiveBasemapBanner = $derived(activeBasemap !== null);
  // Shown from the persisted selection, so it survives a tab switch or reload.
  const activeImportedBasemap = $derived(
    activeBasemapOrigin === 'import' ? activeBasemap : null
  );
  const projectBasemap = $derived(
    (projectStore.currentProject?.data?.basemap as
      PersistedProjectBasemap | undefined) ?? undefined
  );
  const runtimePersistedBasemap = $derived.by(() =>
    resolveRelevantPersistedBasemap({
      selectedDataset,
      sourceFiles: projectStore.currentProject?.data?.sourceFiles,
      projectBasemap,
      selectedBasemapId: basemapSelected,
      selectedBasemapSource: dataTabState.basemapJoin.basemapSource,
      hasMultipleDatasets: datasetsStore.datasets.length > 1
    })
  );
  const persistedReferenceBasemapId = $derived.by(() => {
    const data = projectStore.currentProject?.data as
      SerializedProjectData | undefined;
    const savedReferenceBasemapId =
      data?.basemapSettings?.referenceBasemapId?.trim();
    if (savedReferenceBasemapId) {
      return savedReferenceBasemapId;
    }

    const projectBasemapId = projectBasemap?.id?.trim();
    const persistedBasemapId = runtimePersistedBasemap?.id?.trim();
    if (projectBasemapId && projectBasemapId !== persistedBasemapId) {
      return projectBasemapId;
    }

    return undefined;
  });
  let importFiles = $state<File[]>([]);
  let importUploading = $state(false);
  let importError = $state<string | null>(null);
  let joinLoading = $state(false);
  let joinLoadingRequestId = 0;
  let suggestionsDatasetIdentity = $state<string | null>(null);
  let suggestionsGeoColumn = $state<string | null>(null);
  let suggestionsTableFilterKey: string | null = null;

  let currentJoinAbortController: AbortController | null = null;
  let previousJoinContext: string | null = null;
  let previousLinkedVariableName: string | null = null;
  let loadSuggestionsAbortController: AbortController | null = null;
  let hasDismissedSuggestedBasemap = $state(false);
  let suggestionsRankedBy = $state<'values' | 'extent'>('values');
  // A table holding coordinates may still be geolocated by its entities.
  const hasGPSCoordinates = $derived.by(() => {
    if (!selectedDataset) return false;
    if (dataTabState.geolocation.geoReference !== GeoreferenceType.COORDINATES)
      return false;
    const columns = selectedDataset.columns || [];
    return hasGPSCoordinateColumns(columns, selectedDataset.geoDetection);
  });
  const isGPSModeActive = $derived(hasGPSCoordinates);

  let projectGeoScores = $state.raw(new Map<string, ProjectGeoMatch>());
  const projectGeoOptions = $derived(
    listProjectGeoBasemapOptions(datasetsStore.datasets, selectedDataset?.id)
  );
  const projectGeoBasemapCards = $derived(
    projectGeoOptions
      .map((option) => ({
        basemap: option.basemap,
        score: projectGeoScores.get(option.dataset.id)?.score
      }))
      .sort((left, right) => (right.score ?? 0) - (left.score ?? 0))
  );

  const suggestedBasemaps = $derived.by(() => {
    const basemapsByFile = new Map(
      allBasemapsForLookup.map((basemap) => [basemap.file, basemap])
    );
    const catalogSuggestions = basemapSuggestions.flatMap(
      (suggestion: BasemapSuggestion) => {
        const basemap = basemapsByFile.get(suggestion.file);
        return basemap
          ? [
              {
                basemap,
                score: suggestion.matchScore,
                matchesData: suggestion.matchesData
              }
            ]
          : [];
      }
    );
    const projectSuggestions = projectGeoBasemapCards.flatMap(
      ({ basemap, score }) =>
        score === undefined ? [] : [{ basemap, score, matchesData: true }]
    );
    return selectRelevantBasemapSuggestions(
      mergeProjectGeoSuggestions(catalogSuggestions, projectSuggestions),
      { limit: BASEMAP_SUGGESTION_LIMIT, rankedBy: suggestionsRankedBy }
    );
  });

  const stepTitle = $derived.by(() => {
    const stepNumber = dataTabStore.getDisplayedStepNumber('basemap');
    const title = m.basemap_step_title();

    return stepNumber === null ? title : `${stepNumber}. ${title}`;
  });

  const basemapAttributes = useBasemapJoinAttributes({
    getSelectedBasemapId: () => dataTabState.basemapJoin.selectedBasemap,
    getBasemaps: () => allBasemapsForLookup,
    getDisplayedValues: () => joinedPageRows.map((row) => row.basemapValue)
  });

  // Non-blocking prefetch: start the basemap_attributes load on step entry so
  // the similarity-cache build awaits an already-warm table instead of the
  // network. Errors surface later through the awaited join path.
  void basemapService.ensureAttributesLoaded().catch(() => undefined);

  function hasAvailableBasemap(basemapId: string): boolean {
    if (!basemapId) return false;
    return allBasemapsForLookup.some((basemap) => basemap.file === basemapId);
  }

  function applyCatalogReferenceBasemap(basemap: BasemapMetadata): void {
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

  // Joining a project geo file opens its tab, so it is offered rather than
  // preselected: an automatic tab switch would lose the user.
  const proposedProjectGeoOption = $derived.by(() => {
    const first = suggestedBasemaps[0]?.basemap;
    return first ? findProjectGeoOption(first) : undefined;
  });

  async function autoSelectFirstSuggestedBasemap(): Promise<void> {
    const firstSuggestion = suggestedBasemaps[0]?.basemap;
    if (!firstSuggestion || findProjectGeoOption(firstSuggestion)) return;

    await handleSelectBasemap(firstSuggestion, { allowToggleOff: false });
  }

  function findProjectGeoOption(basemap: BasemapMetadata) {
    return projectGeoOptions.find(
      (option) => option.basemap.file === basemap.file
    );
  }

  async function handleSelectSuggestedBasemap(
    basemap: BasemapMetadata
  ): Promise<void> {
    if (findProjectGeoOption(basemap)) {
      handleSelectProjectGeoBasemap(basemap);
      return;
    }
    await handleSelectBasemap(basemap);
  }

  /**
   * The table joins a geo file of the project by enriching it: the join is
   * checked and validated in the tab of that file, which then holds both.
   */
  function handleSelectProjectGeoBasemap(basemap: BasemapMetadata): void {
    const option = findProjectGeoOption(basemap);
    const table = selectedDataset;
    if (!option || !table) return;

    enrichmentRequestStore.request({
      geoDatasetId: option.dataset.id,
      tableDatasetId: table.id,
      sourceColumn: dataTabState.geolocation.linkedVariableName || undefined,
      targetColumn: projectGeoScores.get(option.dataset.id)?.targetColumn
    });
    openDatasetTab(option.dataset.id);
  }

  function isDatasetNotFoundError(
    error: unknown,
    datasetId = datasetIdForOrchestrator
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

  function beginJoinLoading(): number {
    const requestId = ++joinLoadingRequestId;
    joinLoading = true;
    return requestId;
  }

  function endJoinLoading(requestId: number): void {
    if (requestId === joinLoadingRequestId) {
      joinLoading = false;
    }
  }

  function cancelJoinLoading(): void {
    joinLoadingRequestId += 1;
    joinLoading = false;
  }

  function abortCurrentJoin(): void {
    if (currentJoinAbortController) {
      currentJoinAbortController.abort();
      currentJoinAbortController = null;
    }
    cancelJoinLoading();
  }

  // Leaving the reference basemap also leaves its tiled style, which would
  // otherwise keep MapLibre on and hide the next basemap behind the tiles.
  function clearReferenceBasemap(): void {
    const wasActive = osmBasemapStore.isActive;
    osmBasemapStore.clear();
    if (wasActive) basemapStyleStore.setStyle(BasemapStyle.BLANK_WHITE);
  }

  function isOSMBasemapId(basemapId: string): boolean {
    return basemapId.startsWith('osm_');
  }

  function abortLoadSuggestions(): void {
    if (!loadSuggestionsAbortController) {
      return;
    }

    loadSuggestionsAbortController.abort();
    loadSuggestionsAbortController = null;
  }

  type PersistedJoinSnapshot = {
    joinedBasemap?: string;
    geoColumn?: string;
    gpsMode?: boolean;
    gpsColumns?: { lat: string; lon: string };
    joinCorrections?: Record<string, string>;
  };

  type SourceSnapshot = {
    sourceFileId: string;
    tableName: string;
  };

  function resolveSourceSnapshot(): SourceSnapshot | null {
    const sourceFileId = selectedDataset?.sourceFileId;
    const tableName = selectedDataset?.tableName;

    if (!sourceFileId || !tableName) {
      return null;
    }

    return {
      sourceFileId,
      tableName
    };
  }

  function getCurrentDuckDataset(resolvedDatasetId = datasetIdForOrchestrator) {
    if (!resolvedDatasetId) {
      return null;
    }

    return (
      duckDBOrchestrator.getDatasetBySourceFile(resolvedDatasetId) ??
      duckDBOrchestrator.getDataset(resolvedDatasetId)
    );
  }

  function resolveGPSJoinSnapshot(
    fallbackBasemapId: string,
    resolvedDatasetId = datasetIdForOrchestrator
  ): PersistedJoinSnapshot {
    const duckDataset = getCurrentDuckDataset(resolvedDatasetId);

    return {
      joinedBasemap: duckDataset?.joinedBasemap ?? fallbackBasemapId,
      geoColumn: undefined,
      gpsMode: true,
      gpsColumns: duckDataset?.gpsColumns
    };
  }

  function isGPSJoinFinalizedForBasemap(
    basemapId: string,
    resolvedDatasetId = datasetIdForOrchestrator
  ): boolean {
    const duckDataset = getCurrentDuckDataset(resolvedDatasetId);

    return Boolean(
      duckDataset?.gpsMode &&
      duckDataset.joinedBasemap === basemapId &&
      duckDataset.gpsColumns?.lat &&
      duckDataset.gpsColumns?.lon
    );
  }

  // A CSV re-import replaces the table while the join stats compute: a linked
  // variable gone from the table is a stale join the re-import clears, not a
  // join to finalize (that would fail and show a join error).
  function isLinkedColumnInTable(
    resolvedDatasetId: string,
    linkedVariableName: string
  ): boolean {
    return Boolean(
      getCurrentDuckDataset(resolvedDatasetId)?.columns?.some(
        (column) => column.name === linkedVariableName
      )
    );
  }

  function isCatalogJoinFinalizedForBasemap(
    basemapId: string,
    geoColumn: string,
    resolvedDatasetId = datasetIdForOrchestrator
  ): boolean {
    const duckDataset = getCurrentDuckDataset(resolvedDatasetId);

    return Boolean(
      duckDataset &&
      !duckDataset.gpsMode &&
      duckDataset.joinedBasemap === basemapId &&
      duckDataset.geoColumn === geoColumn
    );
  }

  async function refreshFinalizedJoinStats(
    basemap: BasemapMetadata,
    datasetId: string,
    linkedVariableName: string,
    abortSignal: AbortSignal,
    stepIndex: number
  ): Promise<void> {
    const loadingRequestId = beginJoinLoading();
    try {
      const stats = await duckDBOrchestrator.computeJoinStats(
        datasetId,
        basemap,
        linkedVariableName,
        { excludedValues: getIgnoredJoinValues() }
      );
      if (abortSignal.aborted) return;
      dataTabActions.setJoinStats(stats);
      void refreshFuzzyPassEstimate(datasetId, linkedVariableName);
      resetJoinedEntitiesView();
      if (stats.joinedCount === 0) {
        dataTabStore.resetStepCompletion(stepIndex);
      }
    } catch (error) {
      if (abortSignal.aborted) return;
      logger.error('Failed to restore join stats', LogCategory.MAP, error);
    } finally {
      endJoinLoading(loadingRequestId);
    }
  }

  function hasCurrentJoinStats(): boolean {
    return (
      joinedCount > 0 ||
      toVerifyCount > 0 ||
      duplicateTotal > 0 ||
      unrecognizedTotal > 0 ||
      duplicates.length > 0 ||
      unknowns.length > 0 ||
      ignoredEntities.length > 0 ||
      joinRows.length > 0
    );
  }

  async function finalizeGPSJoinIfNeeded(
    basemap: BasemapMetadata,
    resolvedDatasetId: string
  ): Promise<void> {
    if (isGPSJoinFinalizedForBasemap(basemap.file, resolvedDatasetId)) {
      return;
    }

    await duckDBOrchestrator.finalizeJoin(resolvedDatasetId, basemap, '');
  }

  async function refinalizeGPSJoin(
    basemap: BasemapMetadata,
    resolvedDatasetId: string,
    abortSignal: AbortSignal
  ): Promise<void> {
    const sourceSnapshot = resolveSourceSnapshot();
    const stepIndex = basemapStepIndex;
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
    } catch (error) {
      if (
        abortSignal.aborted ||
        isDatasetNotFoundError(error, resolvedDatasetId)
      )
        return;
      logger.error(
        'Failed to finalize GPS mode after a reference change',
        LogCategory.MAP,
        error
      );
      showError(m.join_error_title(), m.join_error_message());
    }
  }

  async function capturePreFinalizeAnalysis(
    sourceSnapshot: SourceSnapshot | null
  ): Promise<AnalysisResults | undefined> {
    if (!sourceSnapshot || !Duck) {
      return undefined;
    }

    return Duck.analyse(sourceSnapshot.tableName);
  }

  async function persistJoinSnapshot(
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

  async function computeAndAutoFinalizeJoin(
    basemap: BasemapMetadata,
    abortSignal: AbortSignal,
    linkedVariableName = dataTabState.geolocation.linkedVariableName
  ): Promise<boolean> {
    const resolvedDatasetId = datasetIdForOrchestrator;
    const sourceSnapshot = resolveSourceSnapshot();
    const stepIndex = basemapStepIndex;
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
    if (isOSMBasemapId(basemap.file) || hasGPSCoordinates) {
      return false;
    }

    const loadingRequestId = beginJoinLoading();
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
        void refreshFuzzyPassEstimate(resolvedDatasetId, linkedVariableName);
        resetJoinedEntitiesView();

        if (stats.unrecognizedCount === 0 && stats.joinedCount === 0) {
          basemapAttributes.clearValues();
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
      endJoinLoading(loadingRequestId);
    }
  }

  // A composite basemap sets several territories side by side: a sea
  // around each inset weighs on the page, so it starts hidden. Only a fresh
  // pick applies it, never a user choice already made for that basemap.
  function hideSeaOnCompositeBasemap(basemap: BasemapMetadata): void {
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

  async function handleSelectBasemap(
    basemap: BasemapMetadata,
    options: { allowToggleOff?: boolean; source?: BasemapSource } = {}
  ) {
    const resolvedDatasetId = datasetIdForOrchestrator;
    const sourceSnapshot = resolveSourceSnapshot();
    const hasGPSMode = hasGPSCoordinates;
    const stepIndex = basemapStepIndex;
    const nextBasemapId = resolveNextBasemapSelectionId(
      basemapSelected || undefined,
      basemap.file,
      options
    );

    if (!nextBasemapId) {
      clearSelectedBasemap();
      hasDismissedSuggestedBasemap = true;
      return;
    }

    hasDismissedSuggestedBasemap = false;

    if (
      hasGPSMode &&
      resolvedDatasetId &&
      nextBasemapId === basemapSelected &&
      isGPSJoinFinalizedForBasemap(basemap.file, resolvedDatasetId) &&
      basemapStyleStore.referenceBasemapId === basemap.file
    ) {
      dataTabStore.markStepComplete(stepIndex);
      return;
    }

    abortCurrentJoin();
    currentJoinAbortController = new AbortController();
    const abortSignal = currentJoinAbortController.signal;

    clearReferenceBasemap();
    dataTabActions.clearJoinStats();
    basemapAttributes.clearValues();
    dataTabStore.resetStepCompletion(stepIndex);
    dataTabActions.setBasemapJoinState({
      selectedBasemap: basemap.file,
      basemapSource: options.source ?? BasemapSource.CATALOG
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
        abortSignal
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

  function clearSelectedBasemap(): void {
    abortCurrentJoin();

    const resolvedDatasetId = datasetIdForOrchestrator;
    const duckDataset = resolvedDatasetId
      ? (duckDBOrchestrator.getDatasetBySourceFile(resolvedDatasetId) ??
        duckDBOrchestrator.getDataset(resolvedDatasetId))
      : null;

    if (duckDataset) {
      duckDBOrchestrator.updateDatasetJoinInfo(duckDataset.id, {
        joinedBasemap: undefined,
        geoColumn: undefined,
        gpsMode: false,
        gpsColumns: undefined
      });
    }

    clearReferenceBasemap();
    dataTabActions.clearJoinStats();
    basemapAttributes.clearValues();
    dataTabActions.setBasemapJoinState({
      selectedBasemap: '',
      basemapSource: dataTabState.basemapJoin.basemapSource
    });
    basemapStyleStore.setReferenceBasemap(null);
    dataTabStore.resetStepCompletion(basemapStepIndex);
    projectStore.updateProjectData({ basemap: undefined });
    projectionStore.clear();
    previousJoinContext = null;
    previousLinkedVariableName = null;
  }

  let removingImportedBasemap = $state(false);

  /**
   * Removes the imported basemap from the project, then joins the data to the
   * first suggested basemap. A basemap another dataset is joined to is only
   * detached from this one.
   */
  async function handleRemoveImportedBasemap(): Promise<void> {
    const basemap = activeImportedBasemap;
    if (!basemap || removingImportedBasemap) return;
    removingImportedBasemap = true;
    try {
      const datasetId = selectedDataset?.id;
      const usedElsewhere = datasetsStore.datasets.some(
        (dataset) =>
          dataset.id !== datasetId && dataset.joinedBasemap === basemap.file
      );
      clearSelectedBasemap();
      importError = null;
      if (!usedElsewhere) {
        basemapService.forgetCustomBasemap(basemap.file);
        await removeImportedBasemapTables(basemap.file);
      }
      dataTabActions.setBasemapSource(BasemapSource.CATALOG);
      await tick();
      await autoSelectFirstSuggestedBasemap();
    } catch (error) {
      logger.error('Failed to remove the imported basemap', LogCategory.MAP, {
        basemapId: basemap.file,
        error
      });
    } finally {
      removingImportedBasemap = false;
    }
  }

  function handleFileDrop(event: DragEvent) {
    const files = event.dataTransfer?.files;
    if (files && files.length > 0) {
      importFiles = Array.from(files);
      handleImportFile();
    }
  }

  function handleFileInputChange(event: Event) {
    const target = event.target as HTMLInputElement;
    if (target.files && target.files.length > 0) {
      importFiles = Array.from(target.files);
      handleImportFile();
    }
  }

  async function handleImportFile() {
    if (importFiles.length === 0) {
      importError = m.basemap_import_modal_error_select_file();
      return;
    }

    const resolvedDatasetId = datasetIdForOrchestrator;
    const sourceSnapshot = resolveSourceSnapshot();
    const hasGPSMode = hasGPSCoordinates;
    const stepIndex = basemapStepIndex;

    abortCurrentJoin();
    currentJoinAbortController = new AbortController();
    const abortSignal = currentJoinAbortController.signal;

    importUploading = true;
    importError = null;
    dataTabActions.clearJoinStats();
    dataTabStore.resetStepCompletion(stepIndex);

    try {
      const file = await bundleBasemapImportFiles(importFiles);
      const { basemap: processedBasemap, geometryTable } =
        await processBasemapImport(file);

      if (abortSignal.aborted) return;

      const customBasemap = await persistCustomBasemapSource(
        processedBasemap,
        file
      );

      if (abortSignal.aborted) return;

      basemapCatalogService.addCustomBasemap(customBasemap);
      hasDismissedSuggestedBasemap = false;
      clearReferenceBasemap();
      dataTabActions.setBasemapJoinState({
        selectedBasemap: customBasemap.file,
        basemapSource: BasemapSource.IMPORT
      });
      await basemapService.registerCustomBasemap(customBasemap, geometryTable);
      basemapStyleStore.setReferenceBasemap(customBasemap.file);

      projectStore.updateProjectData({
        basemap: {
          id: customBasemap.file,
          type: PERSISTED_BASEMAP_TYPE.CUSTOM,
          data: { ...customBasemap }
        }
      });

      if (hasGPSMode && resolvedDatasetId) {
        const preFinalizeColumns =
          await capturePreFinalizeAnalysis(sourceSnapshot);
        await finalizeGPSJoinIfNeeded(customBasemap, resolvedDatasetId);
        if (abortSignal.aborted) return;

        await persistJoinSnapshot(
          resolveGPSJoinSnapshot(customBasemap.file, resolvedDatasetId),
          sourceSnapshot,
          preFinalizeColumns
        );
        if (abortSignal.aborted) return;

        syncSelectedDatasetJoinedBasemap(customBasemap.file);
        dataTabStore.markStepComplete(stepIndex);
      } else {
        await computeAndAutoFinalizeJoin(customBasemap, abortSignal);
      }
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return;
      logger.error('Error importing custom basemap', LogCategory.MAP, err);
      importError =
        err instanceof Error ? err.message : m.basemap_custom_error();
    } finally {
      importUploading = false;
    }
  }

  async function handleLoadUrl(url: string) {
    if (!url) return;

    importUploading = true;
    importError = null;

    try {
      const file = await loadBasemapFromUrl(url);
      importFiles = [file];
      await handleImportFile();
    } catch (err) {
      logger.error('Error loading URL', LogCategory.MAP, err);
      importError =
        err instanceof Error ? err.message : m.basemap_url_error_generic();
    } finally {
      importUploading = false;
    }
  }

  async function handleSelectOSM() {
    if (!hasGPSCoordinates) {
      return;
    }

    if (!selectedDataset) {
      return;
    }

    abortCurrentJoin();
    currentJoinAbortController = new AbortController();
    const abortSignal = currentJoinAbortController.signal;

    const resolvedDatasetId = datasetIdForOrchestrator;
    const sourceSnapshot = resolveSourceSnapshot();
    const stepIndex = basemapStepIndex;

    dataTabActions.clearJoinStats();
    dataTabStore.resetStepCompletion(stepIndex);

    const referenceStyle =
      basemapStyleStore.lastSelectedTiledStyle ?? BasemapStyle.MONDE_COULEURS;
    const osmBasemap = createOSMBasemap(referenceStyle);

    hasDismissedSuggestedBasemap = false;
    basemapCatalogService.addCustomBasemap(osmBasemap);
    osmBasemapStore.setOSMBasemap(osmBasemap);
    if (mapProjectionStore.isGlobe) {
      mapProjectionStore.setProjection(MAP_PROJECTION_TYPE.MERCATOR);
    }
    dataTabActions.setBasemapJoinState({
      selectedBasemap: osmBasemap.file,
      basemapSource: BasemapSource.OSM
    });
    basemapStyleStore.setReferenceBasemap(null);
    basemapStyleStore.setStyle(referenceStyle);

    projectStore.updateProjectData({
      basemap: {
        id: osmBasemap.file,
        type: PERSISTED_BASEMAP_TYPE.OSM,
        data: { ...osmBasemap }
      }
    });

    if (!resolvedDatasetId) {
      return;
    }

    try {
      const preFinalizeColumns =
        await capturePreFinalizeAnalysis(sourceSnapshot);
      await finalizeGPSJoinIfNeeded(osmBasemap, resolvedDatasetId);
      if (abortSignal.aborted) return;

      await persistJoinSnapshot(
        resolveGPSJoinSnapshot(osmBasemap.file, resolvedDatasetId),
        sourceSnapshot,
        preFinalizeColumns
      );
      if (abortSignal.aborted) return;

      syncSelectedDatasetJoinedBasemap(osmBasemap.file);
      dataTabStore.markStepComplete(stepIndex);
    } catch (error) {
      if (
        abortSignal.aborted ||
        isDatasetNotFoundError(error, resolvedDatasetId)
      ) {
        return;
      }

      logger.error('Failed to activate OSM GPS mode', LogCategory.MAP, error);
      showError(m.join_error_title(), m.join_error_message());
    }
  }

  function handleGoToVisualize() {
    globalActions.setNavigationState(ToolbarStep.Visualizations);
  }

  function getSourceFileForSnapshot(
    sourceSnapshot: SourceSnapshot | null
  ): UploadedFile | undefined {
    if (!sourceSnapshot) return undefined;
    return projectStore.currentProject?.data?.sourceFiles?.find(
      (file) => file.id === sourceSnapshot.sourceFileId
    );
  }

  function mergeJoinCorrections(
    existing: Record<string, string> | undefined,
    addition: Record<string, string>
  ): Record<string, string> {
    const merged: Record<string, string> = { ...(existing ?? {}) };
    for (const [original, corrected] of Object.entries(addition)) {
      if (corrected === original) delete merged[original];
      else merged[original] = corrected;
    }
    return merged;
  }

  function handleManualCorrection(
    dataValue: string,
    basemapValue: string
  ): Promise<void> {
    return applyManualCorrections({ [dataValue]: basemapValue });
  }

  async function applyManualCorrections(
    correction: Record<string, string>
  ): Promise<void> {
    const resolvedDatasetId = datasetIdForOrchestrator;
    const linkedVariableName = dataTabState.geolocation.linkedVariableName;
    const selectedBasemapId = basemapSelected;
    const sourceSnapshot = resolveSourceSnapshot();
    const stepIndex = basemapStepIndex;

    if (!selectedDataset || !resolvedDatasetId || !linkedVariableName) return;

    abortCurrentJoin();
    currentJoinAbortController = new AbortController();
    const abortSignal = currentJoinAbortController.signal;

    const existingSourceFile = getSourceFileForSnapshot(sourceSnapshot);
    const persistedCorrections = mergeJoinCorrections(
      existingSourceFile?.joinCorrections,
      correction
    );

    const loadingRequestId = beginJoinLoading();
    try {
      await duckDBOrchestrator.applyJoinCorrections(
        resolvedDatasetId,
        linkedVariableName,
        correction
      );
      if (abortSignal.aborted) return;

      await persistJoinSnapshot(
        {
          joinedBasemap: selectedBasemapId || undefined,
          geoColumn: linkedVariableName,
          gpsMode: false,
          gpsColumns: undefined,
          joinCorrections: persistedCorrections
        },
        sourceSnapshot
      );

      if (abortSignal.aborted) return;

      const basemap = allBasemapsForLookup.find(
        (b) => b.file === selectedBasemapId
      );
      if (basemap) {
        const stats = await duckDBOrchestrator.computeJoinStats(
          resolvedDatasetId,
          basemap,
          linkedVariableName,
          { excludedValues: getIgnoredJoinValues() }
        );

        if (abortSignal.aborted) return;

        dataTabActions.setJoinStats(stats);
        void refreshFuzzyPassEstimate(resolvedDatasetId, linkedVariableName);
        resetJoinedEntitiesView();

        if (stats.unrecognizedCount === 0 && stats.joinedCount === 0) {
          basemapAttributes.clearValues();
        }

        if (stats.joinedCount > 0) {
          const preFinalizeColumns =
            await capturePreFinalizeAnalysis(sourceSnapshot);
          await duckDBOrchestrator.finalizeJoin(
            resolvedDatasetId,
            basemap,
            linkedVariableName,
            { excludedValues: getIgnoredJoinValues() }
          );
          if (abortSignal.aborted) return;

          await persistJoinSnapshot(
            {
              joinedBasemap: basemap.file,
              geoColumn: linkedVariableName,
              gpsMode: false,
              gpsColumns: undefined,
              joinCorrections: persistedCorrections
            },
            sourceSnapshot,
            preFinalizeColumns
          );
          if (abortSignal.aborted) return;

          syncSelectedDatasetJoinedBasemap(basemap.file);
          dataTabStore.markStepComplete(stepIndex);
        }
      }
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') return;
      logger.error('Failed to apply manual correction', LogCategory.MAP, error);
      showError(m.join_error_title(), m.join_error_message());
    } finally {
      endJoinLoading(loadingRequestId);
    }
  }

  function getIgnoredJoinValues(): string[] {
    return dataTabState.basemapJoin.ignoredEntities.map((e) => e.dataValue);
  }

  async function handleIgnoreEntities(entries: IgnoredEntity[]): Promise<void> {
    if (entries.length === 0) return;
    for (const entry of entries) dataTabActions.ignoreEntity(entry);
    await tick();
    await handleFinalizeJoin();
  }

  // The unrecognized list stops at MAX_JOIN_BUCKET_LIST_VALUES: past it, the
  // whole bucket is read from the graded table.
  async function resolveAllUnrecognized(listed: string[]): Promise<string[]> {
    let dataValues = listed;
    const resolvedDatasetId = datasetIdForOrchestrator;
    const linkedVariableName = dataTabState.geolocation.linkedVariableName;
    const basemap = allBasemapsForLookup.find(
      (b) => b.file === basemapSelected
    );
    if (
      unrecognizedTotal > listed.length &&
      resolvedDatasetId &&
      linkedVariableName &&
      basemap
    ) {
      try {
        dataValues = await duckDBOrchestrator.getUnrecognizedValues(
          resolvedDatasetId,
          basemap,
          linkedVariableName,
          { excludedValues: getIgnoredJoinValues() }
        );
      } catch (error) {
        logger.error(
          'Failed to load every unrecognized entity',
          LogCategory.MAP,
          error
        );
      }
    }
    return dataValues;
  }

  async function handleRestoreEntities(dataValues: string[]): Promise<void> {
    if (dataValues.length === 0) return;
    for (const dataValue of dataValues) dataTabActions.restoreEntity(dataValue);
    await tick();
    const basemap = allBasemapsForLookup.find(
      (b) => b.file === basemapSelected
    );
    if (!basemap) return;
    abortCurrentJoin();
    currentJoinAbortController = new AbortController();
    await computeAndAutoFinalizeJoin(
      basemap,
      currentJoinAbortController.signal
    );
  }

  async function handleValidateEntities(
    entries: EntityValidation[]
  ): Promise<void> {
    const corrections: Record<string, string> = {};
    let validatedCount = 0;
    for (const { dataValue, basemapValue } of entries) {
      if (!basemapValue) continue;
      dataTabActions.promoteToJoined(dataValue);
      validatedCount++;
      if (dataValue !== basemapValue) corrections[dataValue] = basemapValue;
    }
    if (validatedCount === 0) return;
    if (Object.keys(corrections).length > 0) {
      await applyManualCorrections(corrections);
      return;
    }
    await handleFinalizeJoin();
  }

  function syncSelectedDatasetJoinedBasemap(joinedBasemap: string): void {
    const datasetId = selectedDataset?.id;
    if (!datasetId) return;
    datasetsStore.updateDatasetJoinBasemap(datasetId, joinedBasemap);
  }

  async function handleFinalizeJoin() {
    const resolvedDatasetId = datasetIdForOrchestrator;
    const linkedVariableName = dataTabState.geolocation.linkedVariableName;
    const sourceSnapshot = resolveSourceSnapshot();
    const stepIndex = basemapStepIndex;

    if (!selectedDataset || !resolvedDatasetId || !linkedVariableName) return;

    const basemap = allBasemapsForLookup.find(
      (b) => b.file === basemapSelected
    );
    if (!basemap) {
      return;
    }

    if (
      joinedCount === 0 &&
      !isCatalogJoinFinalizedForBasemap(
        basemap.file,
        linkedVariableName,
        resolvedDatasetId
      )
    ) {
      return;
    }

    const loadingRequestId = beginJoinLoading();
    try {
      const preFinalizeColumns =
        await capturePreFinalizeAnalysis(sourceSnapshot);
      await duckDBOrchestrator.finalizeJoin(
        resolvedDatasetId,
        basemap,
        linkedVariableName,
        { excludedValues: getIgnoredJoinValues() }
      );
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
      syncSelectedDatasetJoinedBasemap(basemap.file);

      dataTabStore.markStepComplete(stepIndex);
    } catch (error) {
      logger.error('Failed to finalize join', LogCategory.MAP, error);
      showError(m.join_error_title(), m.join_error_message());
    } finally {
      endJoinLoading(loadingRequestId);
    }
  }

  async function loadSuggestions() {
    if (!selectedDataset) return;

    abortLoadSuggestions();
    const controller = new AbortController();
    loadSuggestionsAbortController = controller;
    const datasetSnapshot = selectedDataset;
    const requestedDatasetIdentity = getDatasetIdentity(datasetSnapshot);
    const resolvedDatasetId = datasetIdForOrchestrator;
    const rawGeoColumn = dataTabState.geolocation.linkedVariableName;
    // Ignore a linked variable that no longer exists as a column (e.g. after a
    // CSV re-import collapsed the table) so we never grade the join on a
    // phantom column, which loops the reactive effects and freezes the UI.
    const geoColumn =
      rawGeoColumn &&
      datasetSnapshot.columns?.some((col) => col.name === rawGeoColumn)
        ? rawGeoColumn
        : '';
    const hasGPSMode = hasGPSCoordinates;
    const selectedBasemapId = dataTabState.basemapJoin.selectedBasemap;
    const persistedBasemapId = runtimePersistedBasemap?.id;
    const hasDatasetGeometry = Boolean(datasetSnapshot.geometry);
    const processedDataset = normalizeToProcessedDataset(datasetSnapshot);
    const requestedTableFilterKey = tableFilterKey;

    try {
      if (
        selectedBasemapId &&
        basemapSuggestions.length > 0 &&
        suggestionsDatasetIdentity === requestedDatasetIdentity &&
        suggestionsGeoColumn === (geoColumn ?? null) &&
        suggestionsTableFilterKey === requestedTableFilterKey &&
        hasAvailableBasemap(selectedBasemapId)
      ) {
        return;
      }

      if (!basemapCatalogService.isLoaded) {
        await basemapCatalogService.loadCatalog();
        if (controller.signal.aborted) return;
      }

      if (resolvedDatasetId) {
        const datasetReady = await waitForDatasetAvailability(
          resolvedDatasetId,
          { abortSignal: controller.signal }
        );
        if (controller.signal.aborted) return;

        if (!datasetReady) {
          basemapSuggestions = [];
          suggestionsGeoColumn = null;
          return;
        }
      }

      let suggestions: BasemapSuggestion[] = [];
      let rankedBy: 'values' | 'extent' = 'values';

      if (hasGPSMode && resolvedDatasetId) {
        let gpsSuggestions: BasemapSuggestion[] = [];
        const gpsBounds =
          await duckDBOrchestrator.getGPSBounds(resolvedDatasetId);
        if (controller.signal.aborted) return;

        if (gpsBounds) {
          gpsSuggestions = await refineGPSSuggestionsByPoints(
            basemapCatalogService.getSuggestionsByGPSBbox(gpsBounds, RANK_ALL),
            (basemapId) =>
              duckDBOrchestrator.getGPSPointShareInBasemap(
                resolvedDatasetId,
                basemapId
              )
          );
          if (controller.signal.aborted) return;
        }
        suggestions = gpsSuggestions;
        rankedBy = 'extent';

        const textGeoColumns =
          processedDataset.geoDetection?.geoColumns?.filter(
            (column) =>
              column.type !== GEO_COLUMN_TYPE.LATITUDE &&
              column.type !== GEO_COLUMN_TYPE.LONGITUDE
          ) ?? [];
        let bestTextSuggestions: BasemapSuggestion[] = [];
        let bestTextScore = 0;

        for (const column of textGeoColumns) {
          try {
            const synthesis = await duckDBOrchestrator.computeJoinSynthesis(
              resolvedDatasetId,
              column.columnName
            );
            if (controller.signal.aborted) return;

            const ranked = rankBasemapsByJoinSynthesis(
              basemapCatalogService.basemaps,
              synthesis,
              RANK_ALL
            );
            const topScore = ranked[0]?.matchScore ?? 0;

            if (topScore > bestTextScore) {
              bestTextScore = topScore;
              bestTextSuggestions = ranked;
            }
          } catch (error) {
            if (isDatasetNotFoundError(error)) {
              continue;
            }
          }
        }

        if (
          shouldPreferTextBasemapRefinementForGPS(
            gpsSuggestions,
            bestTextScore
          ) &&
          bestTextSuggestions.length > 0
        ) {
          suggestions = bestTextSuggestions;
          rankedBy = 'values';
        }
      } else {
        if (geoColumn && resolvedDatasetId) {
          try {
            const synthesis = await duckDBOrchestrator.computeJoinSynthesis(
              resolvedDatasetId,
              geoColumn
            );
            if (controller.signal.aborted) return;

            suggestions = rankBasemapsByJoinSynthesis(
              basemapCatalogService.basemaps,
              synthesis,
              RANK_ALL
            );
          } catch (err) {
            if (isDatasetNotFoundError(err)) {
              return;
            }
          }
        }

        if (suggestions.length === 0) {
          suggestions = basemapCatalogService.getSuggestions(
            processedDataset,
            RANK_ALL,
            geoColumn
          );
        }
      }

      let projectScores = new Map<string, ProjectGeoMatch>();
      const sourceTableName =
        getCurrentDuckDataset(resolvedDatasetId)?.tableName;
      if (
        !hasGPSMode &&
        geoColumn &&
        sourceTableName &&
        projectGeoOptions.length > 0
      ) {
        projectScores = await scoreProjectGeoBasemapOptions({
          sourceTableName,
          sourceColumn: geoColumn,
          options: projectGeoOptions
        });
      }

      if (controller.signal.aborted) return;

      basemapSuggestions = suggestions;
      suggestionsRankedBy = rankedBy;
      projectGeoScores = projectScores;
      suggestionsGeoColumn = geoColumn ?? null;
      suggestionsTableFilterKey = requestedTableFilterKey;

      const isDatasetChanged =
        suggestionsDatasetIdentity !== requestedDatasetIdentity;
      suggestionsDatasetIdentity = requestedDatasetIdentity;

      const autoSelectionTarget = resolveSuggestedBasemapAutoSelectionTarget({
        hasDismissedSuggestedBasemap,
        suggestionCount: suggestedBasemaps.length,
        topSuggestionMatchesData: suggestedBasemaps[0]?.matchesData ?? false,
        isOSMActive: osmBasemapStore.isActive,
        hasDatasetGeometry,
        persistedBasemapId,
        selectedBasemapId,
        hasSelectedAvailableBasemap: hasAvailableBasemap(selectedBasemapId),
        shouldRetryForDatasetChange: isDatasetChanged
      });

      if (controller.signal.aborted) return;

      if (autoSelectionTarget === 'suggested') {
        await autoSelectFirstSuggestedBasemap();
      }
    } catch (error) {
      logger.error(
        'Failed to load basemap suggestions',
        LogCategory.MAP,
        error
      );
      basemapSuggestions = [];
    } finally {
      if (loadSuggestionsAbortController === controller) {
        loadSuggestionsAbortController = null;
      }
    }
  }

  $effect(() => {
    const controller = new AbortController();
    // Reactive dep: restore the active dataset's persisted basemap on tab switch too, not only on mount (else blank map).
    void getDatasetIdentity(selectedDataset);

    async function initializeBasemapCatalog() {
      const stepIndex = basemapStepIndex;

      try {
        await basemapCatalogService.loadCatalog();
        if (controller.signal.aborted) return;

        await loadSuggestions();
        if (controller.signal.aborted) return;

        const savedBasemap = runtimePersistedBasemap;
        if (savedBasemap?.id) {
          await restorePersistedBasemapSelection(savedBasemap, {
            referenceBasemapId: persistedReferenceBasemapId
          });
          if (controller.signal.aborted) return;

          dataTabActions.setBasemapSource(
            resolveBasemapSource(savedBasemap.type)
          );

          const resolvedDatasetId = datasetIdForOrchestrator;
          const linkedVariableName =
            dataTabState.geolocation.linkedVariableName || null;
          const sourceSnapshot = resolveSourceSnapshot();

          if (!selectedDataset || !resolvedDatasetId) return;

          const basemap = allBasemapsForLookup.find(
            (b) => b.file === savedBasemap.id
          );
          if (!basemap) return;

          const shouldRestoreOSMGPSJoin =
            hasGPSCoordinates &&
            (savedBasemap.type === PERSISTED_BASEMAP_TYPE.OSM ||
              isOSMBasemapId(basemap.file));

          if (shouldRestoreOSMGPSJoin) {
            const datasetReady = await waitForDatasetAvailability(
              resolvedDatasetId,
              { abortSignal: controller.signal }
            );
            if (controller.signal.aborted || !datasetReady) return;

            const loadingRequestId = beginJoinLoading();
            try {
              const preFinalizeColumns =
                await capturePreFinalizeAnalysis(sourceSnapshot);
              await finalizeGPSJoinIfNeeded(basemap, resolvedDatasetId);
              if (controller.signal.aborted) return;

              await persistJoinSnapshot(
                resolveGPSJoinSnapshot(basemap.file, resolvedDatasetId),
                sourceSnapshot,
                preFinalizeColumns
              );
              if (controller.signal.aborted) return;

              syncSelectedDatasetJoinedBasemap(basemap.file);
              dataTabActions.clearJoinStats();
              dataTabStore.markStepComplete(stepIndex);
              previousJoinContext = `${resolvedDatasetId}::${basemap.file}`;
              previousLinkedVariableName = linkedVariableName;
            } catch (error) {
              if (controller.signal.aborted) return;
              logger.error(
                'Failed to restore GPS/OSM join',
                LogCategory.MAP,
                error
              );
            } finally {
              endJoinLoading(loadingRequestId);
            }
            return;
          }

          if (!linkedVariableName) return;

          const datasetReady = await waitForDatasetAvailability(
            resolvedDatasetId,
            { abortSignal: controller.signal }
          );
          if (controller.signal.aborted || !datasetReady) return;

          // Corrections live beside the source data, which keeps its values:
          // every later grading or finalization of this column reads them.
          const persistedCorrections =
            getSourceFileForSnapshot(sourceSnapshot)?.joinCorrections;
          if (
            persistedCorrections &&
            Object.keys(persistedCorrections).length > 0
          ) {
            await duckDBOrchestrator.applyJoinCorrections(
              resolvedDatasetId,
              linkedVariableName,
              persistedCorrections
            );
            if (controller.signal.aborted) return;
          }

          const joinContext = `${resolvedDatasetId}::${basemap.file}`;
          if (
            isCatalogJoinFinalizedForBasemap(
              basemap.file,
              linkedVariableName,
              resolvedDatasetId
            )
          ) {
            syncSelectedDatasetJoinedBasemap(basemap.file);
            dataTabStore.markStepComplete(stepIndex);
            previousJoinContext = joinContext;
            previousLinkedVariableName = linkedVariableName;

            if (hasCurrentJoinStats()) {
              return;
            }

            await refreshFinalizedJoinStats(
              basemap,
              resolvedDatasetId,
              linkedVariableName,
              controller.signal,
              stepIndex
            );
            return;
          }

          const loadingRequestId = beginJoinLoading();
          try {
            const stats = await duckDBOrchestrator.computeJoinStats(
              resolvedDatasetId,
              basemap,
              linkedVariableName,
              { excludedValues: getIgnoredJoinValues() }
            );
            if (controller.signal.aborted) return;
            dataTabActions.setJoinStats(stats);
            void refreshFuzzyPassEstimate(
              resolvedDatasetId,
              linkedVariableName
            );
            resetJoinedEntitiesView();
            previousJoinContext = joinContext;
            previousLinkedVariableName = linkedVariableName;

            if (stats.joinedCount === 0) {
              dataTabStore.resetStepCompletion(stepIndex);
              return;
            }
            if (!isLinkedColumnInTable(resolvedDatasetId, linkedVariableName)) {
              return;
            }

            await duckDBOrchestrator.finalizeJoin(
              resolvedDatasetId,
              basemap,
              linkedVariableName,
              { excludedValues: getIgnoredJoinValues() }
            );
            if (controller.signal.aborted) return;
            syncSelectedDatasetJoinedBasemap(basemap.file);
            dataTabStore.markStepComplete(stepIndex);
          } catch (error) {
            if (controller.signal.aborted) return;
            logger.error(
              'Failed to restore join stats',
              LogCategory.MAP,
              error
            );
          } finally {
            endJoinLoading(loadingRequestId);
          }
        }
      } catch (error) {
        if (controller.signal.aborted) return;
        logger.error(
          'Failed to initialize basemap catalog',
          LogCategory.MAP,
          error
        );
      }
    }

    void initializeBasemapCatalog();

    return () => {
      controller.abort();
      abortLoadSuggestions();
    };
  });

  $effect(() => {
    const datasetSnapshot = selectedDataset;
    const columnsKey =
      datasetSnapshot?.columns
        ?.map((column) => `${column.name}:${column.type}`)
        .join('|') ?? '';

    void duckDBDatasetsVersion;
    void dataTabState.geolocation.linkedVariableName;
    void getDatasetIdentity(datasetSnapshot);
    void datasetSnapshot?.tableName;
    void datasetSnapshot?.rowCount;
    void datasetSnapshot?.geometry;
    void columnsKey;

    if (selectedDataset) {
      void untrack(() => loadSuggestions());
    } else {
      abortLoadSuggestions();
    }

    return () => {
      abortLoadSuggestions();
    };
  });

  $effect(() => {
    void suggestedBasemaps.length;
    void basemapSelected;

    const autoSelectionTarget = resolveSuggestedBasemapAutoSelectionTarget({
      hasDismissedSuggestedBasemap,
      suggestionCount: suggestedBasemaps.length,
      topSuggestionMatchesData: suggestedBasemaps[0]?.matchesData ?? false,
      isOSMActive: osmBasemapStore.isActive,
      hasDatasetGeometry: Boolean(selectedDataset?.geometry),
      persistedBasemapId: runtimePersistedBasemap?.id,
      selectedBasemapId: basemapSelected,
      hasSelectedAvailableBasemap: hasAvailableBasemap(basemapSelected)
    });

    if (autoSelectionTarget === 'suggested') {
      void autoSelectFirstSuggestedBasemap();
    }
  });

  $effect(() => {
    void duckDBDatasetsVersion;
    const linkedVariableName = dataTabState.geolocation.linkedVariableName;
    const selectedBasemapId = basemapSelected;
    const resolvedDatasetId = datasetIdForOrchestrator;

    if (!selectedDataset || !selectedBasemapId || !resolvedDatasetId) {
      previousJoinContext = null;
      previousLinkedVariableName = null;
      return;
    }

    if (isOSMBasemapId(selectedBasemapId) || hasGPSCoordinates) {
      dataTabActions.clearJoinStats();
      previousJoinContext = `${resolvedDatasetId}::${selectedBasemapId}`;
      // Back to entities, the linked variable joins again.
      previousLinkedVariableName = null;
      // Back to coordinates, the points replace the entity join.
      const basemap = allBasemapsForLookup.find(
        (b) => b.file === selectedBasemapId
      );
      if (
        hasGPSCoordinates &&
        basemap &&
        !isGPSJoinFinalizedForBasemap(basemap.file, resolvedDatasetId)
      ) {
        abortCurrentJoin();
        currentJoinAbortController = new AbortController();
        void refinalizeGPSJoin(
          basemap,
          resolvedDatasetId,
          currentJoinAbortController.signal
        );
      }
      return;
    }

    const joinContext = `${resolvedDatasetId}::${selectedBasemapId}`;
    if (previousJoinContext !== joinContext) {
      previousJoinContext = joinContext;
      previousLinkedVariableName = linkedVariableName || null;
      return;
    }

    const linkedVariableChanged =
      linkedVariableName !== previousLinkedVariableName;

    if (!linkedVariableName || !linkedVariableChanged) {
      previousLinkedVariableName = linkedVariableName || null;
      return;
    }

    previousLinkedVariableName = linkedVariableName;

    const basemap = allBasemapsForLookup.find(
      (b) => b.file === selectedBasemapId
    );
    if (!basemap) return;

    abortCurrentJoin();
    currentJoinAbortController = new AbortController();
    const abortSignal = currentJoinAbortController.signal;

    // The stats on screen may belong to the variable picked before this one.
    if (
      isCatalogJoinFinalizedForBasemap(
        selectedBasemapId,
        linkedVariableName,
        resolvedDatasetId
      )
    ) {
      dataTabStore.markStepComplete(basemapStepIndex);
      void refreshFinalizedJoinStats(
        basemap,
        resolvedDatasetId,
        linkedVariableName,
        abortSignal,
        basemapStepIndex
      );
      return;
    }

    dataTabActions.clearJoinStats();
    dataTabStore.resetStepCompletion(basemapStepIndex);

    void computeAndAutoFinalizeJoin(basemap, abortSignal, linkedVariableName);
  });

  // Row mutations (deleting rows, removing filtered rows) change which entities
  // exist but leave the linked variable and filters untouched, so the main join
  // effect above short-circuits and the grading buckets go stale. Re-grade when
  // the dataset row count changes. Loop-safe: finalizing a join never changes
  // the row count, and the baseline resets on dataset switch (handled above).
  let gradeBaselineDatasetId: string | null | undefined = null;
  let gradeBaselineRowCount: number | null = null;
  $effect(() => {
    const datasetId = datasetIdForOrchestrator;
    const rowCount = selectedDataset?.rowCount ?? null;

    if (datasetId !== gradeBaselineDatasetId) {
      gradeBaselineDatasetId = datasetId;
      gradeBaselineRowCount = rowCount;
      return;
    }
    if (rowCount === gradeBaselineRowCount) return;
    gradeBaselineRowCount = rowCount;

    const selectedBasemapId = basemapSelected;
    const linkedVariableName = dataTabState.geolocation.linkedVariableName;
    if (!datasetId || !selectedBasemapId || !linkedVariableName) return;
    if (isOSMBasemapId(selectedBasemapId) || hasGPSCoordinates) return;

    const basemap = allBasemapsForLookup.find(
      (b) => b.file === selectedBasemapId
    );
    if (!basemap) return;

    abortCurrentJoin();
    currentJoinAbortController = new AbortController();
    void computeAndAutoFinalizeJoin(
      basemap,
      currentJoinAbortController.signal,
      linkedVariableName
    );
  });

  $effect(() => {
    void duckDBDatasetsVersion;
    if (dataTabStore.hasCompletedStep[basemapStepIndex]) return;
    const id = datasetIdForOrchestrator;
    if (!id) return;

    const duckDataset = duckDBOrchestrator.getDatasetBySourceFile(id);
    if (duckDataset?.gpsMode && duckDataset.joinedBasemap) {
      dataTabStore.markStepComplete(basemapStepIndex);
    }
  });

  let previousTableFilterKey: string | null = null;

  // A filter change regrades the join on the rows left visible; the join itself
  // still covers the full table. A join left unfinalized (every entity repeated,
  // say) is computed again, since the filter may leave one row per entity.
  $effect(() => {
    const filterKey = tableFilterKey;
    const previousKey = previousTableFilterKey;
    previousTableFilterKey = filterKey;
    if (previousKey === null || previousKey === filterKey) return;

    untrack(() => {
      const resolvedDatasetId = datasetIdForOrchestrator;
      const linkedVariableName = dataTabState.geolocation.linkedVariableName;
      if (!resolvedDatasetId || !linkedVariableName || hasGPSCoordinates) {
        return;
      }
      if (!basemapSelected || isOSMBasemapId(basemapSelected)) return;
      const basemap = allBasemapsForLookup.find(
        (candidate) => candidate.file === basemapSelected
      );
      if (!basemap) return;

      abortCurrentJoin();
      currentJoinAbortController = new AbortController();
      const abortSignal = currentJoinAbortController.signal;
      if (
        isCatalogJoinFinalizedForBasemap(
          basemapSelected,
          linkedVariableName,
          resolvedDatasetId
        )
      ) {
        void refreshFinalizedJoinStats(
          basemap,
          resolvedDatasetId,
          linkedVariableName,
          abortSignal,
          basemapStepIndex
        );
        return;
      }
      void computeAndAutoFinalizeJoin(basemap, abortSignal, linkedVariableName);
    });
  });

  let previousDatasetIdentity: string | null = null;

  $effect(() => {
    const currentDatasetIdentity = getDatasetIdentity(selectedDataset);
    const hasDatasets = datasetsStore.datasets.length > 0;

    if (
      shouldResetJoinState({
        previousIdentity: previousDatasetIdentity,
        currentIdentity: currentDatasetIdentity,
        hasDatasets
      })
    ) {
      abortCurrentJoin();

      clearReferenceBasemap();
      dataTabActions.clearJoinStats();
      basemapAttributes.clearValues();
      dataTabActions.setBasemapJoinState({
        selectedBasemap: '',
        basemapSource: BasemapSource.CATALOG
      });
      basemapStyleStore.setReferenceBasemap(null);
      dataTabStore.resetStepCompletion(basemapStepIndex);
      importError = null;
      projectGeoScores = new Map();
      previousJoinContext = null;
      previousLinkedVariableName = null;
      hasDismissedSuggestedBasemap = false;
    }

    if (currentDatasetIdentity !== null || !hasDatasets) {
      previousDatasetIdentity = currentDatasetIdentity;
    }
  });
</script>

{#snippet catalogContent()}
  <BasemapCatalogTab
    suggestedBasemaps={suggestedBasemaps}
    allBasemaps={allBasemaps}
    basemapSelected={basemapSelected}
    onSelectBasemap={handleSelectSuggestedBasemap}
    suggestionsOpen={suggestionsOpen}
    onSuggestionsToggle={(expanded) => (suggestionsOpen = expanded)}
  />
{/snippet}

{#snippet importContent()}
  <BasemapImportTab
    projectGeoBasemaps={projectGeoBasemapCards}
    basemapSelected={basemapSelected}
    onSelectProjectGeoBasemap={handleSelectProjectGeoBasemap}
    importedBasemap={activeImportedBasemap}
    importError={importError}
    importUploading={importUploading}
    onFileDrop={handleFileDrop}
    onFileInputChange={handleFileInputChange}
    onLoadUrl={handleLoadUrl}
  />
{/snippet}

{#snippet osmContent()}
  <OSMBasemapSelector
    hasGPSCoordinates={hasGPSCoordinates}
    isActive={dataTabState.basemapJoin.basemapSource === BasemapSource.OSM &&
      isOSMBasemapId(basemapSelected)}
    onSelectOSM={handleSelectOSM}
    onGoToVisualize={handleGoToVisualize}
  />
{/snippet}

{#snippet activeBasemapBanner()}
  {#if activeBasemap && activeBasemapOrigin}
    <ActiveBasemapBanner
      basemap={activeBasemap}
      origin={activeBasemapOrigin}
      onRemove={handleRemoveImportedBasemap}
      removeDisabled={importUploading || removingImportedBasemap}
    />
  {/if}
{/snippet}

{#snippet joinSection()}
  <div class="join-section-zone" bind:this={joinSectionZone}>
    <JoinAssistedSection
      joinRows={joinRows}
      duplicates={duplicates}
      unknowns={unknowns}
      joinedCount={joinedCount}
      toVerifyCount={toVerifyCount}
      duplicateTotal={duplicateTotal}
      unrecognizedTotal={unrecognizedTotal}
      fuzzyPassEstimate={fuzzyPassEstimate}
      fuzzyPassRunning={fuzzyPassRunning}
      onRunFullFuzzyPass={handleRunFullFuzzyPass}
      linkedVariableName={dataTabState.geolocation.linkedVariableName}
      basemapValues={basemapAttributes.values}
      loading={joinLoading}
      joinFinalized={dataTabStore.hasCompletedStep[basemapStepIndex]}
      joinedEntitiesList={joinedPageRows}
      joinedPage={joinedPage}
      joinedPageSize={JOINED_ENTITIES_PAGE_SIZE}
      joinedBasemapValues={joinedBasemapValues}
      onJoinedPageChange={handleJoinedPageChange}
      onRequestJoinedEntities={handleRequestJoinedEntities}
      ignoredEntities={ignoredEntities}
      duplicateLines={dataTabState.basemapJoin.duplicateLines}
      basemapAliasesByValue={basemapAttributes.aliasesByValue}
      basemapValuesLoading={basemapAttributes.loading}
      onRequestBasemapValues={basemapAttributes.requestValues}
      onFinalizeJoin={handleFinalizeJoin}
      onManualCorrection={handleManualCorrection}
      onMappingChange={dataTabActions.updateJoinMapping}
      onIgnoreEntities={handleIgnoreEntities}
      resolveAllUnrecognized={resolveAllUnrecognized}
      onRestoreEntities={handleRestoreEntities}
      onValidateEntities={handleValidateEntities}
    />
  </div>
{/snippet}

<section id="basemap-join-step">
  <MainToolBarHeader title={stepTitle} icon={Earth} showDivider />

  <p class="kh-help">{m.basemap_step_description()}</p>

  <div class="step-content">
    {#if longFormatStore.isAwaitingReshape(selectedDataset?.id)}
      <InlineNotification
        kind="warning"
        lowContrast
        hideCloseButton
        title={m.long_format_join_notice_title()}
        subtitle={m.long_format_join_notice_subtitle()}
      >
        <NotificationActionButton
          slot="actions"
          on:click={() => dataToolsStore.openTool(DataToolType.LongFormat)}
        >
          {m.long_format_join_notice_action()}
        </NotificationActionButton>
      </InlineNotification>
    {/if}
    {#if proposedProjectGeoOption && !basemapSelected}
      <InlineNotification
        kind="info"
        lowContrast
        hideCloseButton
        title={m.basemap_project_file_proposal_title({
          name: proposedProjectGeoOption.basemap.title_fr
        })}
        subtitle={m.basemap_project_file_proposal_subtitle()}
      >
        <NotificationActionButton
          slot="actions"
          on:click={() =>
            handleSelectProjectGeoBasemap(proposedProjectGeoOption.basemap)}
        >
          {m.basemap_project_file_proposal_action()}
        </NotificationActionButton>
      </InlineNotification>
    {/if}
    <BasemapPanelContent
      selectedSource={dataTabState.basemapJoin.basemapSource}
      onSourceChange={handleBasemapSourceChange}
      catalogContent={catalogContent}
      importContent={importContent}
      osmContent={osmContent}
      activeBasemapBanner={showActiveBasemapBanner
        ? activeBasemapBanner
        : undefined}
      joinSection={joinSection}
      showJoinSection={!!basemapSelected && !isGPSModeActive}
    />
  </div>
</section>

<style>
  #basemap-join-step {
    display: flex;
    flex-direction: column;
  }

  .kh-help {
    margin: 0 var(--kh-pad-panel) var(--kh-gap-param);
    padding-top: var(--kh-pad-panel);
  }

  .join-section-zone {
    display: contents;
  }

  .step-content {
    padding: 0 var(--kh-pad-panel) var(--kh-pad-panel);
  }

  .step-content > :global(.bx--inline-notification) {
    margin-bottom: var(--kh-gap-param);
  }
</style>
