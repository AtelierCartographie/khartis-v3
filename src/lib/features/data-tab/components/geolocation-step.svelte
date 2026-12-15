<script lang="ts">
  import { GEOID_SCORE_THRESHOLD } from '$lib/features/commons/components/advanced-data-table/column-type-styles';
  import { SvelteMap } from 'svelte/reactivity';
  import type { VariableBadgeType } from '$lib/features/commons/types/variable-badge.types';
  import { GeoreferenceType } from '$lib/features/commons/constants/ui.constants';
  import { DOC_LINK } from '$lib/features/commons/constants/doc-links.constants';
  import {
    GEO_COLUMN_TYPE,
    INTERNAL_COLUMN,
    JOINED_BASEMAP_COLUMNS
  } from '$lib/features/commons/constants/data.constants';
  import {
    dataTabActions,
    dataTabState
  } from '$lib/features/commons/stores/data-tab.store.svelte';
  import { datasetsStore } from '$lib/features/commons/stores/datasets.store.svelte';
  import { globalState } from '$lib/features/commons/stores/global.svelte';
  import { ToolbarState } from '$lib/features/commons/types/global';
  import {
    getGeoColumnDescription,
    pickLinkedVariable
  } from '$lib/features/commons/utils/geo-detection.utils';
  import {
    PERF_PHASE,
    perfMark,
    perfMeasure
  } from '$lib/features/commons/utils/perf-marks.utils';
  import {
    type AnalysisResult,
    detectGPSColumns,
    Duck,
    type GPSValidationResult,
    validateGPSColumns
  } from '$lib/features/duckdb';
  import { duckDBOrchestrator } from '$lib/features/duckdb/orchestrator/orchestrator.svelte';
  import * as m from '$lib/paraglide/messages';
  import { InlineNotification, Link } from 'carbon-components-svelte';
  import { Launch, Map as MapIcon } from 'carbon-icons-svelte';
  import MainToolBarHeader from '$lib/features/main-toolbar/components/main-toolbar-header.svelte';
  import GeocodeSettings from './geocode-settings.svelte';
  import { dataTabStore } from '../stores/data-tab.store.svelte';

  const isCompact = $derived(globalState.toolbarState === ToolbarState.Compact);
  const selectedDataset = $derived(datasetsStore.selectedDataset);
  const duckDBDatasetsVersion = $derived(duckDBOrchestrator.datasetsVersion);
  const geoDetection = $derived(selectedDataset?.geoDetection);

  let columnAnalysis = $state<AnalysisResult[]>([]);
  let columnAnalysisLoaded = $state(false);
  let settledAnalysisTableName = $state<string | undefined>(undefined);
  let columnAnalysisAbort: AbortController | null = null;

  async function loadColumnAnalysis() {
    columnAnalysisAbort?.abort();

    if (!selectedDataset?.tableName) {
      columnAnalysis = [];
      columnAnalysisLoaded = false;
      return;
    }

    const controller = new AbortController();
    columnAnalysisAbort = controller;
    const tableName = selectedDataset.tableName;

    perfMark(PERF_PHASE.GEOLOCATION_STEP);
    try {
      const result = await duckDBOrchestrator.getFullAnalysis(tableName, false);
      if (controller.signal.aborted) return;
      columnAnalysis = result;
      columnAnalysisLoaded = true;
      settledAnalysisTableName = tableName;
    } catch {
      if (controller.signal.aborted) return;
      columnAnalysis = [];
      columnAnalysisLoaded = false;
      settledAnalysisTableName = tableName;
    } finally {
      perfMeasure(PERF_PHASE.GEOLOCATION_STEP);
    }
  }

  const dataFieldItems = $derived(() => {
    if (!selectedDataset) return [];

    // A column the basemap join wrote is no link to it.
    const datasetColumnNames = selectedDataset.columns
      .filter(
        (col) =>
          col.name !== INTERNAL_COLUMN.GEOMETRY &&
          col.name !== INTERNAL_COLUMN.ID &&
          !JOINED_BASEMAP_COLUMNS.includes(col.name)
      )
      .map((col) => col.name);

    return datasetColumnNames.map((columnName, index) => {
      const geoCol = geoDetection?.geoColumns.find(
        (gc) => gc.columnName === columnName
      );

      let displayText = columnName;
      if (geoCol) {
        const description = getGeoColumnDescription(geoCol);
        displayText = `${columnName} ${m.separator_en_dash()} ${description}`;
      }

      return {
        id: index,
        text: displayText,
        columnName,
        isGeo: !!geoCol,
        confidence: geoCol?.confidence || 0
      };
    });
  });

  const availableColumnNames = $derived(
    new Set(dataFieldItems().map((item) => item.columnName))
  );

  const linkedVariableItems = $derived(() => {
    const geoRank = new SvelteMap<string, number>();
    geoDetection?.geoColumns.forEach((column, rank) =>
      geoRank.set(column.columnName, rank)
    );
    const rankOf = (item: { columnName: string }): number =>
      geoRank.get(item.columnName) ?? Number.POSITIVE_INFINITY;
    return [...dataFieldItems()].sort(
      (a, b) => rankOf(a) - rankOf(b) || a.id - b.id
    );
  });

  const suggestedColumn = $derived(() => {
    if (!columnAnalysisLoaded && !geoDetection?.suggestedPrimaryGeoColumn) {
      return undefined;
    }
    const columnName = pickLinkedVariable(
      geoDetection,
      columnAnalysis.map((column) => ({
        name: column.name,
        typeSimple: column.type_simple,
        shareUniques:
          typeof column.share_uniques === 'number'
            ? column.share_uniques
            : undefined
      }))
    );
    return dataFieldItems().find((item) => item.columnName === columnName);
  });

  // The detection can miss a code column that the join still matches, such as
  // a sheet with fewer distinct codes than the catalog check needs.
  const isJoinedByLinkedVariable = $derived.by(() => {
    const sourceFileId = selectedDataset?.sourceFileId;
    const duckDataset = sourceFileId
      ? duckDBOrchestrator.getDatasetBySourceFile(sourceFileId)
      : undefined;
    return Boolean(
      duckDataset &&
      !duckDataset.gpsMode &&
      duckDataset.geoColumn &&
      duckDataset.joinedBasemap
    );
  });

  // The user deleted the linked column: choosing the next one is theirs, not
  // an automatic pick of whatever column is left.
  const isLinkedColumnDeleted = $derived(
    dataTabStore.deletedLinkedColumn !== null
  );

  const hasNoGeographicColumn = $derived(
    Boolean(
      geoDetection &&
      !geoDetection.hasGeoColumns &&
      !selectedDataset?.geometry &&
      !isJoinedByLinkedVariable
    )
  );

  const hasCategorizedOrNonUnique = $derived.by(() => {
    const selected = suggestedColumn();
    if (!selected || columnAnalysis.length === 0) return false;

    const analysis = columnAnalysis.find(
      (col) => col.name === selected.columnName
    );
    if (!analysis) return false;

    const hasDuplicates =
      analysis.duplicates !== undefined && analysis.duplicates > 0;
    const isCategorical =
      analysis.semioType === 'QL' || analysis.semioType === 'QLO';

    return hasDuplicates || isCategorical;
  });

  function getColumnBadgeType(columnName: string): VariableBadgeType {
    const geoCol = geoDetection?.geoColumns.find(
      (gc) => gc.columnName === columnName
    );
    if (geoCol) return 'geo';

    const colAnalysis = columnAnalysis.find((col) => col.name === columnName);
    if (!colAnalysis) return 'string';

    const isGeoid =
      colAnalysis.semioType === 'geoid' &&
      (colAnalysis.semioScore ?? 0) >= GEOID_SCORE_THRESHOLD;
    if (isGeoid) return 'geo-ref';
    if (colAnalysis.type_simple === 'numeric') return 'numeric';
    if (colAnalysis.type_simple === 'boolean') return 'boolean';
    if (colAnalysis.type_simple === 'date') return 'date';
    return 'string';
  }

  const linkedVariableBadgeType = $derived.by((): VariableBadgeType => {
    const linkedName = dataTabState.geolocation.linkedVariableName;
    if (!linkedName) return 'string';
    return getColumnBadgeType(linkedName);
  });

  const latitudeBadgeType = $derived.by((): VariableBadgeType => {
    const latCol = dataTabState.geolocation.latitudeColumn;
    if (!latCol) return 'geo';
    return getColumnBadgeType(latCol);
  });

  const longitudeBadgeType = $derived.by((): VariableBadgeType => {
    const lonCol = dataTabState.geolocation.longitudeColumn;
    if (!lonCol) return 'geo';
    return getColumnBadgeType(lonCol);
  });

  const latitudeColumns = $derived(() => {
    const fallbackCoordinates = detectGPSColumns(columnAnalysis, geoDetection);

    return dataFieldItems().filter((item) => {
      const geoCol = geoDetection?.geoColumns.find(
        (gc) => gc.columnName === item.columnName
      );
      return (
        geoCol?.type === GEO_COLUMN_TYPE.LATITUDE ||
        fallbackCoordinates?.lat === item.columnName
      );
    });
  });

  const longitudeColumns = $derived(() => {
    const fallbackCoordinates = detectGPSColumns(columnAnalysis, geoDetection);

    return dataFieldItems().filter((item) => {
      const geoCol = geoDetection?.geoColumns.find(
        (gc) => gc.columnName === item.columnName
      );
      return (
        geoCol?.type === GEO_COLUMN_TYPE.LONGITUDE ||
        fallbackCoordinates?.lon === item.columnName
      );
    });
  });

  const geoFieldId = $derived(() => {
    const linkedVar = dataTabState.geolocation.linkedVariable;
    if (linkedVar !== undefined && linkedVar !== null) return linkedVar;

    // The combo box reports a new selectedId as a selection: showing the
    // suggestion would pick it in the user's place.
    if (!isLinkedColumnDeleted && suggestedColumn()) {
      return suggestedColumn()!.id;
    }

    return undefined;
  });

  const isCoordinatesMode = $derived(
    dataTabState.geolocation.geoReference === GeoreferenceType.COORDINATES
  );

  function handleReferenceModeChange(mode: GeoreferenceType): void {
    dataTabActions.setGeolocationState({ geoReference: mode });
  }

  function handleLinkedVariableSelect(id: number, columnName: string): void {
    dataTabStore.clearLinkedColumnDeletion();
    dataTabActions.setGeolocationState({
      linkedVariable: id,
      linkedVariableName: columnName
    });
  }

  function handleLongitudeSelect(id: number, columnName: string): void {
    longitudeFieldId = id;
    dataTabActions.setGeolocationState({ longitudeColumn: columnName });
  }

  function handleLatitudeSelect(id: number, columnName: string): void {
    latitudeFieldId = id;
    dataTabActions.setGeolocationState({ latitudeColumn: columnName });
  }

  let latitudeFieldId = $state<number | undefined>(undefined);
  let longitudeFieldId = $state<number | undefined>(undefined);
  let previousDatasetId: string | undefined = undefined;
  let gpsValidation = $state<GPSValidationResult | null>(null);
  let hasAutoGeoreferenceInitialization = false;

  $effect(() => {
    const currentDatasetId = selectedDataset?.id;
    if (currentDatasetId !== previousDatasetId) {
      if (previousDatasetId !== undefined) {
        dataTabStore.clearLinkedColumnDeletion();
      }
      previousDatasetId = currentDatasetId;
      latitudeFieldId = undefined;
      longitudeFieldId = undefined;
      columnAnalysis = [];
      columnAnalysisLoaded = false;
      settledAnalysisTableName = undefined;
      hasAutoGeoreferenceInitialization = false;

      if (
        !dataTabState.geolocation.autoDetected &&
        dataTabState.geolocation.linkedVariableName
      ) {
        return;
      }

      dataTabActions.setGeolocationState({
        geoReference: GeoreferenceType.ENTITIES,
        linkedVariable: null,
        linkedVariableName: '',
        latitudeColumn: undefined,
        longitudeColumn: undefined
      });
    }
  });

  $effect(() => {
    const tableName = selectedDataset?.tableName;
    void duckDBDatasetsVersion;
    if (tableName) {
      loadColumnAnalysis();
    }
  });

  // The georeference mode is decided once per dataset, from that dataset's own
  // analysis: the previous dataset's columns must not leak into the decision.
  const isColumnAnalysisSettled = $derived(
    Boolean(selectedDataset?.tableName) &&
      settledAnalysisTableName === selectedDataset?.tableName
  );

  $effect(() => {
    if (!isColumnAnalysisSettled) return;

    void duckDBDatasetsVersion;
    const sourceFileId = selectedDataset?.sourceFileId;
    const duckDataset = sourceFileId
      ? duckDBOrchestrator.getDatasetBySourceFile(sourceFileId)
      : undefined;
    const joinedCoordinates =
      duckDataset?.gpsMode &&
      duckDataset.gpsColumns &&
      availableColumnNames.has(duckDataset.gpsColumns.lat) &&
      availableColumnNames.has(duckDataset.gpsColumns.lon)
        ? duckDataset.gpsColumns
        : undefined;
    const fallbackCoordinates =
      joinedCoordinates ?? detectGPSColumns(columnAnalysis, geoDetection);
    const hasLatLon = Boolean(
      fallbackCoordinates?.lat && fallbackCoordinates?.lon
    );

    if (!geoDetection?.hasGeoColumns && !hasLatLon) {
      hasAutoGeoreferenceInitialization = false;
      return;
    }

    // A table holding both is geolocated by its coordinates by default, unless
    // this dataset is already joined through an entity variable.
    const keepsLinkedEntities =
      (!dataTabState.geolocation.autoDetected &&
        Boolean(dataTabState.geolocation.linkedVariableName)) ||
      Boolean(
        duckDataset &&
        !duckDataset.gpsMode &&
        duckDataset.geoColumn &&
        duckDataset.joinedBasemap
      );
    if (
      !hasAutoGeoreferenceInitialization &&
      hasLatLon &&
      (joinedCoordinates || !keepsLinkedEntities) &&
      dataTabState.geolocation.geoReference !== GeoreferenceType.COORDINATES
    ) {
      dataTabActions.setGeolocationState({
        geoReference: GeoreferenceType.COORDINATES,
        linkedVariable: null,
        linkedVariableName: ''
      });
    }

    hasAutoGeoreferenceInitialization = true;

    if (hasLatLon) {
      if (latitudeColumns().length > 0 && latitudeFieldId === undefined) {
        const col =
          latitudeColumns().find(
            (item) => item.columnName === fallbackCoordinates?.lat
          ) ?? latitudeColumns()[0];
        latitudeFieldId = col.id;
        dataTabActions.setGeolocationState({
          latitudeColumn: col.columnName
        });
      }

      if (longitudeColumns().length > 0 && longitudeFieldId === undefined) {
        const col =
          longitudeColumns().find(
            (item) => item.columnName === fallbackCoordinates?.lon
          ) ?? longitudeColumns()[0];
        longitudeFieldId = col.id;
        dataTabActions.setGeolocationState({
          longitudeColumn: col.columnName
        });
      }
    }
  });

  $effect(() => {
    const availableColumns = availableColumnNames;
    const geolocation = dataTabState.geolocation;

    if (availableColumns.size === 0) return;

    const geolocationUpdates: Partial<typeof geolocation> = {};
    let hasUpdates = false;

    if (
      geolocation.linkedVariableName &&
      !availableColumns.has(geolocation.linkedVariableName)
    ) {
      geolocationUpdates.linkedVariable = null;
      geolocationUpdates.linkedVariableName = '';
      hasUpdates = true;
    }

    if (
      geolocation.latitudeColumn &&
      !availableColumns.has(geolocation.latitudeColumn)
    ) {
      geolocationUpdates.latitudeColumn = undefined;
      latitudeFieldId = undefined;
      hasUpdates = true;
    }

    if (
      geolocation.longitudeColumn &&
      !availableColumns.has(geolocation.longitudeColumn)
    ) {
      geolocationUpdates.longitudeColumn = undefined;
      longitudeFieldId = undefined;
      hasUpdates = true;
    }

    if (!hasUpdates) return;

    dataTabActions.setGeolocationState(geolocationUpdates);
    dataTabActions.clearJoinStats();
    dataTabStore.resetStepCompletion(1);
    dataTabStore.resetStepCompletion(2);
  });

  $effect(() => {
    const linkedVar = dataTabState.geolocation.linkedVariable;
    const linkedName = dataTabState.geolocation.linkedVariableName;
    const suggested = suggestedColumn();

    if (isCoordinatesMode || isLinkedColumnDeleted) {
      return;
    }

    if (linkedVar === null && !linkedName) {
      const sourceFileId = selectedDataset?.sourceFileId;
      const duckDataset = sourceFileId
        ? duckDBOrchestrator.getDatasetBySourceFile(sourceFileId)
        : undefined;
      if (
        duckDataset &&
        !duckDataset.gpsMode &&
        duckDataset.geoColumn &&
        duckDataset.joinedBasemap
      ) {
        const existingJoinColumn = dataFieldItems().find(
          (item) => item.columnName === duckDataset.geoColumn
        );
        if (existingJoinColumn) {
          dataTabActions.setGeolocationState({
            linkedVariable: existingJoinColumn.id,
            linkedVariableName: existingJoinColumn.columnName
          });
          return;
        }
      }
    }

    if (linkedVar === null && !linkedName && suggested) {
      dataTabActions.setGeolocationState({
        linkedVariable: suggested.id,
        linkedVariableName: suggested.columnName
      });
    }
  });

  const isGeolocationConfigured = $derived.by(() => {
    const geo = dataTabState.geolocation;
    const isEntityConfigured =
      geo.linkedVariable !== null && geo.linkedVariable !== undefined;
    const isCoordinatesConfigured =
      geo.geoReference === 'coordinates' &&
      geo.latitudeColumn &&
      geo.longitudeColumn;
    return isEntityConfigured || isCoordinatesConfigured;
  });

  $effect(() => {
    if (isGeolocationConfigured) {
      dataTabStore.markStepComplete(1);
    } else {
      dataTabStore.resetStepCompletion(1);
    }
  });

  const stepTitle = $derived.by(() => {
    const stepNumber = dataTabStore.getDisplayedStepNumber('geolocate');
    const title = m.geo_step_title();

    return stepNumber === null ? title : `${stepNumber}. ${title}`;
  });

  $effect(() => {
    const geo = dataTabState.geolocation;
    const tableName = selectedDataset?.tableName;

    let cancelled = false;

    if (
      isCoordinatesMode &&
      tableName &&
      geo.latitudeColumn &&
      geo.longitudeColumn &&
      Duck
    ) {
      validateGPSColumns(
        tableName,
        geo.latitudeColumn,
        geo.longitudeColumn,
        Duck
      ).then((result) => {
        if (!cancelled) gpsValidation = result;
      });
    } else {
      gpsValidation = null;
    }

    return () => {
      cancelled = true;
    };
  });
</script>

<section id="geolocation-step">
  <MainToolBarHeader title={stepTitle} icon={MapIcon} showDivider />

  <p class="kh-help">
    {m.geo_step_description()}
  </p>

  <div class="step-content">
    <GeocodeSettings
      referenceMode={isCoordinatesMode
        ? GeoreferenceType.COORDINATES
        : GeoreferenceType.ENTITIES}
      onReferenceModeChange={handleReferenceModeChange}
      layout="single"
      isCompact={isCompact}
      referenceInfoText={m.geo_reference_info()}
      primary={{
        label: m.geo_linked_variable(),
        infoText: m.geo_linked_variable_info(),
        items: linkedVariableItems(),
        selectedId: geoFieldId(),
        selectedColumnName:
          dataTabState.geolocation.linkedVariableName || undefined,
        badgeType: linkedVariableBadgeType,
        placeholder: m.geo_select_variable(),
        onSelect: handleLinkedVariableSelect
      }}
      longitude={{
        label: m.geo_longitude(),
        infoText: m.geo_longitude_info(),
        items:
          longitudeColumns().length > 0 ? longitudeColumns() : dataFieldItems(),
        selectedId: longitudeFieldId,
        selectedColumnName: dataTabState.geolocation.longitudeColumn,
        badgeType: longitudeBadgeType,
        placeholder: m.geo_select_longitude(),
        onSelect: handleLongitudeSelect
      }}
      latitude={{
        label: m.geo_latitude(),
        infoText: m.geo_latitude_info(),
        items:
          latitudeColumns().length > 0 ? latitudeColumns() : dataFieldItems(),
        selectedId: latitudeFieldId,
        selectedColumnName: dataTabState.geolocation.latitudeColumn,
        badgeType: latitudeBadgeType,
        placeholder: m.geo_select_latitude(),
        onSelect: handleLatitudeSelect
      }}
    />

    <div class="kh-notification-stack">
      {#if !isCoordinatesMode && suggestedColumn() && !hasNoGeographicColumn && !isLinkedColumnDeleted}
        <InlineNotification
          closeButtonDescription={m.a11y_close_notification()}
          title={m.geo_notification_title()}
          subtitle={m.geo_notification_subtitle()}
          kind="info"
          lowContrast
          hideCloseButton={false}
        />
      {/if}

      {#if !isCoordinatesMode && isLinkedColumnDeleted && !dataTabState.geolocation.linkedVariableName}
        <InlineNotification
          title={m.geo_linked_variable_deleted_title()}
          subtitle={m.geo_linked_variable_deleted_message()}
          kind="warning"
          lowContrast
          hideCloseButton
        />
      {/if}

      {#if !isCoordinatesMode && hasNoGeographicColumn}
        <InlineNotification
          closeButtonDescription={m.a11y_close_notification()}
          title={m.warning_no_geo_column_title()}
          subtitle={m.warning_no_geo_column_message()}
          kind="warning"
          lowContrast
          hideCloseButton={false}
        />
      {/if}

      {#if isCoordinatesMode && latitudeColumns().length > 0 && longitudeColumns().length > 0}
        <InlineNotification
          closeButtonDescription={m.a11y_close_notification()}
          title={m.geo_notification_title()}
          subtitle={m.geo_coords_detected_subtitle()}
          kind="info"
          lowContrast
          hideCloseButton={false}
        />
      {/if}

      {#if !isCoordinatesMode && suggestedColumn() && hasCategorizedOrNonUnique}
        <InlineNotification
          closeButtonDescription={m.a11y_close_notification()}
          title={m.geo_attention_categorized_title()}
          subtitle={m.geo_attention_categorized_subtitle()}
          kind="warning"
          lowContrast
          hideCloseButton={false}
        />
      {/if}

      {#if isCoordinatesMode && gpsValidation?.warning}
        <InlineNotification
          closeButtonDescription={m.a11y_close_notification()}
          title={gpsValidation.possibleInversion
            ? m.geo_coords_inversion_detected()
            : m.warning_title()}
          subtitle={gpsValidation.warning}
          kind="warning"
          lowContrast
          hideCloseButton={false}
        />
      {/if}
    </div>

    <Link href={DOC_LINK.GEOLOCATE_DATA} target="_blank">
      {m.geo_learn_more_geocoding()}
      <Launch size={16} />
    </Link>
  </div>
</section>

<style>
  #geolocation-step {
    display: flex;
    flex-direction: column;
  }

  .kh-help {
    margin: 0 var(--kh-pad-panel) var(--kh-gap-param);
    padding-top: var(--kh-pad-panel);
  }

  .step-content {
    display: flex;
    flex-direction: column;
    gap: var(--kh-gap-param);
    padding: 0 var(--kh-pad-panel) var(--kh-pad-panel);
  }
</style>
