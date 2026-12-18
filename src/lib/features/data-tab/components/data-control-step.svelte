<script lang="ts">
  import { untrack } from 'svelte';
  import AdvancedDataTable from '$lib/features/commons/components/advanced-data-table/advanced-data-table.svelte';
  import type { TableMutation } from '$lib/features/commons/components/advanced-data-table/types';
  import type { UploadedFile } from '$lib/features/commons/types/create-project.types';
  import { FileType } from '$lib/features/commons/types/create-project.types';
  import { datasetsStore } from '$lib/features/commons/stores/datasets.store.svelte';
  import { projectStore } from '$lib/features/commons/stores/project.store.svelte';
  import { visualizationStore } from '$lib/features/commons/stores/visualization.store.svelte';
  import {
    dataTabActions,
    dataTabState
  } from '$lib/features/commons/stores/data-tab.store.svelte';
  import type {
    EnrichDataState,
    GeolocationState
  } from '$lib/features/commons/types/data-tab.types';
  import {
    showError,
    showSuccess,
    showWarning
  } from '$lib/features/commons/utils/notification.utils.svelte';
  import { DataValidationError } from '$lib/features/commons/pipeline.errors';
  import {
    createFileFromUpload,
    detectDecimalSeparator,
    normalizeFormattedNumericColumns,
    normalizeToProcessedDataset,
    readWorkbookSheets,
    readXlsxIntoTable,
    type SpreadsheetReadChoice
  } from '$lib/features/data-pipeline';
  import { Duck } from '$lib/features/duckdb';
  import { duckDBOrchestrator } from '$lib/features/duckdb/orchestrator/orchestrator.svelte';
  import {
    INTERNAL_COLUMN,
    JOINED_BASEMAP_COLUMN
  } from '$lib/features/commons/constants/data.constants';
  import { basemapCatalogService } from '$lib/features/map/services/basemap-catalog.service.svelte';
  import { getLocale } from '$lib/paraglide/runtime';
  import {
    formatValue,
    isSingularCount
  } from '$lib/features/commons/utils/format.utils';
  import { LogCategory, logger } from '$lib/features/commons/utils/logger';
  import * as m from '$lib/paraglide/messages';
  import {
    DataTableSkeleton,
    InlineNotification,
    Modal
  } from 'carbon-components-svelte';
  import { mapHighlightStore } from '$lib/features/map/stores/map-highlight.store.svelte';
  import { joinControlStore } from '$lib/features/map';
  import { DataCheck } from 'carbon-icons-svelte';
  import MainToolBarHeader from '$lib/features/main-toolbar/components/main-toolbar-header.svelte';
  import CalculatorPanel from './calculator-panel.svelte';
  import CsvOptionsPanel, { type CsvOptions } from './csv-options-panel.svelte';
  import DataToolPanel from './data-tool-panel.svelte';
  import XlsxOptionsPanel, {
    type WorkbookSheet
  } from './xlsx-options-panel.svelte';
  import DataToolsBar from './data-tools-bar.svelte';
  import LongFormatPanel from './long-format-panel.svelte';
  import { longFormatStore } from '../stores/long-format.store.svelte';
  import { guessLongFormatRoles } from '../services/long-format-roles';
  import { ColumnType } from '$lib/features/data-pipeline';
  import { EXCLUDED_COLUMNS } from '$lib/features/commons/constants/data.constants';
  import ExpandedTableModal from './expanded-table-modal.svelte';
  import FiltersPanel from './filters-panel.svelte';
  import SearchPanel, {
    type SearchHighlightResult
  } from './search-panel.svelte';
  import { dataTabStore } from '../stores/data-tab.store.svelte';
  import {
    dataToolsStore,
    DataToolType
  } from '../stores/data-tools.store.svelte';
  import DeleteRowsModal from './delete-rows-modal.svelte';
  import ResetDataModal from './reset-data-modal.svelte';
  import { getReadableErrorMessage } from '$lib/features/create-project';
  import { refreshDatasetMetadata } from '../services/dataset-metadata.service';
  import { clearJoinOnMissingColumns } from '../services/stale-join.service';
  import { resolveSelectedDuckTableName } from '../utils/dataset-resolution.utils';
  import { UI_CONSTANTS } from '$lib/features/commons/constants/visualization.constants';

  const selectedDataset = $derived.by(() => {
    const dataset = datasetsStore.selectedDataset;
    return dataset;
  });
  const processedDataset = $derived.by(() =>
    selectedDataset ? normalizeToProcessedDataset(selectedDataset) : null
  );
  const affectedVisualizationCount = $derived(
    selectedDataset?.id
      ? visualizationStore.getVisualizationsByDataset(selectedDataset.id).length
      : 0
  );
  const isProcessingFiles = $derived(datasetsStore.isProcessing);

  const duckDBDatasetsVersion = $derived(duckDBOrchestrator.datasetsVersion);
  const isBatchProcessing = $derived(duckDBOrchestrator.isBatchProcessing);

  const currentDuckTable = $derived.by(() => {
    void duckDBDatasetsVersion;
    return resolveSelectedDuckTableName(
      selectedDataset,
      duckDBOrchestrator.getAllDatasets()
    );
  });

  const hasDataModifications = $derived(
    selectedDataset?.id
      ? datasetsStore.hasModifications(selectedDataset.id)
      : false
  );
  const hiddenColumnsCount = $derived.by(() => {
    if (!selectedDataset?.id) return 0;
    return datasetsStore.getHiddenColumns(selectedDataset.id).length;
  });
  const showSummaryPlots = $derived(dataTabState.dataControl.showSummaryPlots);
  const tableSortColumn = $derived(dataTabState.dataControl.sortColumn);
  const tableSortOrder = $derived(dataTabState.dataControl.sortOrder);

  let resetModalOpen = $state(false);
  let deleteModalOpen = $state(false);
  let deleteFilteredModalOpen = $state(false);
  let filteredRowsToDelete = $state(0);
  let variableTypesNotificationDismissed = $state(false);
  let duplicateRowCount = $state(0);
  let duplicateRowsNotificationDismissed = $state(false);
  let isModalOpen = $state(false);
  let isDeleteMode = $state(false);
  let selectedRowIds = $state<number[]>([]);

  $effect(() => {
    void selectedDataset?.id;
    selectedRowIds = [];
    isDeleteMode = false;
    variableTypesNotificationDismissed = false;
    duplicateRowsNotificationDismissed = false;
  });

  $effect(() => {
    const tableName = currentDuckTable;
    void duckDBDatasetsVersion;
    duplicateRowCount = 0;
    if (!tableName) return;

    let cancelled = false;
    duckDBOrchestrator
      .countDuplicateRows(tableName)
      .then((count) => {
        if (!cancelled) duplicateRowCount = count;
      })
      .catch((error: unknown) => {
        logger.warn('Failed to count duplicate rows', LogCategory.DATA, {
          tableName,
          error
        });
      });

    return () => {
      cancelled = true;
    };
  });

  // A long table describes each entity over several rows. Detection reads
  // the import statistics; the panel then profiles it in SQL.
  $effect(() => {
    const dataset = selectedDataset;
    const tableName = currentDuckTable;
    if (!dataset?.id || !tableName || dataTabStore.isGeographicMode) return;
    if (dataset.geometry) return;
    const datasetId = dataset.id;
    const known = untrack(() => longFormatStore.get(datasetId));
    if (known && known.tableName === tableName) return;
    const guess = guessLongFormatRoles(
      dataset.columns
        .filter(
          (column) =>
            !(EXCLUDED_COLUMNS as readonly string[]).includes(column.name) &&
            column.type !== ColumnType.GEOMETRY
        )
        .map((column) => ({
          name: column.name,
          numeric: column.type === ColumnType.NUMBER,
          distinct: column.stats?.uniques ?? 0
        })),
      dataset.rowCount
    );
    if (!guess.isLong) return;
    untrack(() => {
      longFormatStore.setDetected(datasetId, tableName, guess.roles);
      dataToolsStore.openTool(DataToolType.LongFormat);
    });
  });

  const hasLongFormat = $derived(
    Boolean(longFormatStore.get(selectedDataset?.id))
  );

  let currentCsvOptions = $state<CsvOptions>({
    header: true,
    decimalSeparator: '.',
    thousandsSeparator: undefined,
    delimiter: undefined
  });

  let confirmReimportOpen = $state(false);

  $effect(() => () => joinControlStore.setHoverTarget(null));
  // A re-import waiting for the user to accept losing the transformations.
  let pendingReimport = $state<(() => Promise<void>) | null>(null);

  $effect(() => {
    const csvOpts = selectedDataset?.metadata?.csvOptions;
    if (csvOpts) {
      currentCsvOptions = {
        header: csvOpts.header,
        decimalSeparator: csvOpts.decimalSeparator,
        thousandsSeparator: csvOpts.thousandsSeparator,
        delimiter: csvOpts.delimiter
      };
    }
  });

  const isCsvFile = $derived.by(() => {
    if (!selectedDataset) return false;
    const format = selectedDataset.format?.toLowerCase();
    if (format === 'csv') return true;
    const sf = projectStore.currentProject?.data?.sourceFiles?.find(
      (f: { id: string }) => f.id === selectedDataset.sourceFileId
    );
    return sf?.fileType === FileType.CSV;
  });

  const isXlsxFile = $derived.by(() => {
    if (!selectedDataset) return false;
    if (selectedDataset.format?.toLowerCase() === 'xlsx') return true;
    const sf = projectStore.currentProject?.data?.sourceFiles?.find(
      (f: { id: string }) => f.id === selectedDataset.sourceFileId
    );
    return sf?.fileType === FileType.XLSX;
  });

  const sourceFile = $derived.by(() => {
    if (!selectedDataset) return null;
    return (
      projectStore.currentProject?.data?.sourceFiles?.find(
        (f: { id: string }) => f.id === selectedDataset.sourceFileId
      ) || null
    );
  });
  // A basemap join names its entities in a column of its own: the badge says
  // which basemap they come from.
  const joinedBasemapTitle = $derived.by(() => {
    const basemapId = selectedDataset?.joinedBasemap;
    if (!basemapId) return undefined;
    const basemap = basemapCatalogService.getBasemapById(basemapId);
    if (!basemap) return undefined;
    const isFrench = getLocale() === 'fr';
    const title = isFrench ? basemap.title_fr : basemap.title_en;
    const subtitle = (
      isFrench ? basemap.subtitle_fr : basemap.subtitle_en
    )?.trim();
    return subtitle ? `${title}${m.aria_label_separator()}${subtitle}` : title;
  });
  const columnOrigins = $derived(
    joinedBasemapTitle
      ? {
          ...sourceFile?.joinedColumnOrigins,
          [JOINED_BASEMAP_COLUMN.NAME]: joinedBasemapTitle
        }
      : sourceFile?.joinedColumnOrigins
  );

  // An archive layer's asset is a Parquet snapshot, not the CSV it came from.
  function hasReimportableSourceAsset(file: UploadedFile): boolean {
    return Boolean(file.assetRef && !file.sourceArchive);
  }

  const canReimportCsv = $derived(
    isCsvFile &&
      !!sourceFile &&
      Boolean(sourceFile.originalFile || hasReimportableSourceAsset(sourceFile))
  );

  const canReimportXlsx = $derived(
    isXlsxFile &&
      !!sourceFile &&
      Boolean(sourceFile.originalFile || hasReimportableSourceAsset(sourceFile))
  );

  let forceRefreshKey = $state(0);

  function refreshTable() {
    forceRefreshKey++;
  }

  async function syncDatasetMetadataFromDuck(
    options: { force?: boolean } = {}
  ) {
    if (!selectedDataset?.id || !currentDuckTable) {
      return null;
    }

    try {
      return await refreshDatasetMetadata(
        selectedDataset.id,
        currentDuckTable,
        {
          force: options.force
        }
      );
    } catch {
      return null;
    }
  }

  async function handleCalculatedColumnCreated() {
    refreshTable();
    await syncDatasetMetadataFromDuck({ force: true });
  }

  function handleOpenReset() {
    resetModalOpen = true;
  }

  function handleShowHiddenColumns() {
    if (!selectedDataset?.id) return;
    const hiddenColumns = datasetsStore.getHiddenColumns(selectedDataset.id);
    if (!hiddenColumns.length) return;
    for (const columnName of hiddenColumns) {
      datasetsStore.showColumn(selectedDataset.id, columnName);
    }
    refreshTable();
  }

  function clearSortForColumn(columnName: string) {
    if (dataTabState.dataControl.sortColumn !== columnName) {
      return;
    }

    dataTabActions.setDataControlState({
      sortColumn: null,
      sortOrder: null
    });
  }

  function renameReferencedColumns(previousName: string, nextName: string) {
    if (dataTabState.dataControl.sortColumn === previousName) {
      dataTabActions.setDataControlState({
        sortColumn: nextName
      });
    }

    const geolocationUpdates: Partial<GeolocationState> = {};
    if (dataTabState.geolocation.linkedVariableName === previousName) {
      geolocationUpdates.linkedVariableName = nextName;
    }
    if (dataTabState.geolocation.latitudeColumn === previousName) {
      geolocationUpdates.latitudeColumn = nextName;
    }
    if (dataTabState.geolocation.longitudeColumn === previousName) {
      geolocationUpdates.longitudeColumn = nextName;
    }
    if (Object.keys(geolocationUpdates).length > 0) {
      dataTabActions.setGeolocationState(geolocationUpdates);
    }

    const enrichUpdates: Partial<EnrichDataState> = {};
    if (dataTabState.enrichData.targetColumn === previousName) {
      enrichUpdates.targetColumn = nextName;
    }
    if (dataTabState.enrichData.enrichmentColumn === previousName) {
      enrichUpdates.enrichmentColumn = nextName;
    }
    if (Object.keys(enrichUpdates).length > 0) {
      dataTabActions.setEnrichDataState(enrichUpdates);
    }
  }

  function clearDeletedColumnReferences(columnName: string) {
    clearSortForColumn(columnName);

    const geolocationUpdates: Partial<GeolocationState> = {};
    let geolocationChanged = false;

    if (dataTabState.geolocation.linkedVariableName === columnName) {
      geolocationUpdates.linkedVariable = null;
      geolocationUpdates.linkedVariableName = '';
      geolocationChanged = true;
      dataTabStore.markLinkedColumnDeleted(columnName);
    }

    if (dataTabState.geolocation.latitudeColumn === columnName) {
      geolocationUpdates.latitudeColumn = undefined;
      geolocationChanged = true;
    }

    if (dataTabState.geolocation.longitudeColumn === columnName) {
      geolocationUpdates.longitudeColumn = undefined;
      geolocationChanged = true;
    }

    if (geolocationChanged) {
      dataTabActions.setGeolocationState(geolocationUpdates);
      dataTabActions.clearJoinStats();
      dataTabStore.resetStepCompletion(1);
      dataTabStore.resetStepCompletion(2);
    }

    const enrichUpdates: Partial<EnrichDataState> = {};
    let enrichChanged = false;

    if (dataTabState.enrichData.targetColumn === columnName) {
      enrichUpdates.targetColumn = undefined;
      enrichChanged = true;
    }

    if (dataTabState.enrichData.enrichmentColumn === columnName) {
      enrichUpdates.enrichmentColumn = undefined;
      enrichChanged = true;
    }

    if (enrichChanged) {
      dataTabActions.setEnrichDataState(enrichUpdates);
    }
  }

  async function handleTableMutation(mutation: TableMutation) {
    if (!selectedDataset?.id) {
      return;
    }

    switch (mutation.type) {
      case 'rename':
        renameReferencedColumns(mutation.oldName, mutation.newName);
        visualizationStore.renameDatasetColumnReferences(
          selectedDataset.id,
          mutation.oldName,
          mutation.newName
        );
        break;
      case 'delete':
        clearDeletedColumnReferences(mutation.columnName);
        visualizationStore.removeDatasetColumnReferences(
          selectedDataset.id,
          mutation.columnName
        );
        break;
      default:
        break;
    }

    await syncDatasetMetadataFromDuck({ force: true });
  }

  async function confirmThenReimport(
    reimport: () => Promise<void>
  ): Promise<void> {
    const hasTransformations =
      selectedDataset?.metadata?.transformations?.length ?? 0;
    if (hasTransformations > 0) {
      pendingReimport = reimport;
      confirmReimportOpen = true;
      return;
    }
    await reimport();
  }

  async function handleApplyCsvOptions(options: CsvOptions): Promise<void> {
    await confirmThenReimport(() => executeReimport(options));
  }

  async function handleApplyXlsxOptions(
    choice: SpreadsheetReadChoice
  ): Promise<void> {
    await confirmThenReimport(() => executeXlsxReimport(choice));
  }

  async function resolveReimportSourceFile(): Promise<File> {
    if (!sourceFile || !currentDuckTable || !selectedDataset) {
      throw new DataValidationError(m.csv_error_no_source(), 'sourceFile', {
        hasSourceFile: Boolean(sourceFile),
        hasDuckTable: Boolean(currentDuckTable),
        hasSelectedDataset: Boolean(selectedDataset)
      });
    }

    let file = sourceFile.originalFile;

    // A restored project keeps the source bytes in IndexedDB only.
    if (!file && hasReimportableSourceAsset(sourceFile)) {
      file = await createFileFromUpload(sourceFile);
    }

    if (!file) {
      throw new DataValidationError(
        m.csv_error_file_not_available(),
        'sourceFile',
        { sourceFileId: sourceFile.id }
      );
    }
    return file;
  }

  /**
   * After a re-import replaced the table: refreshes the metadata and drops a
   * geolocation bound to a column that no longer exists.
   */
  async function finishReimport(): Promise<void> {
    const snapshot = await syncDatasetMetadataFromDuck({ force: true });
    const newRowCount = snapshot?.rowCount ?? 0;

    if (newRowCount === 0) {
      showWarning(m.csv_warning_empty_after_reimport(), '');
    }

    // A stale linked variable pointing at a now-missing column makes the join
    // effects recompute forever, and a persisted join on it fails on reload.
    if (!sourceFile || !selectedDataset) return;
    await clearJoinOnMissingColumns({
      sourceFileId: sourceFile.id,
      datasetId: selectedDataset.id,
      columnNames: new Set(
        (snapshot?.enrichedColumns ?? []).map((col) => col.name)
      )
    });
  }

  async function executeXlsxReimport(
    choice: SpreadsheetReadChoice
  ): Promise<void> {
    const file = await resolveReimportSourceFile();
    if (!sourceFile || !currentDuckTable || !selectedDataset) return;

    try {
      const applied = await readXlsxIntoTable(file, currentDuckTable, choice);
      await finishReimport();

      datasetsStore.updateDatasetSpreadsheetOptions(
        selectedDataset.id,
        applied
      );
      await projectStore.updateFileSpreadsheetOptions(sourceFile.id, applied);
      datasetsStore.recordTransformation(
        selectedDataset.id,
        m.xlsx_options_reimport_success()
      );

      duckDBOrchestrator.bumpDatasetsVersion();
      refreshTable();

      showSuccess(m.xlsx_options_reimport_success(), '');
    } catch (error) {
      showError(
        m.xlsx_options_reimport_error(),
        error instanceof Error ? error.message : ''
      );
      throw error;
    }
  }

  async function loadWorkbookSheets(): Promise<WorkbookSheet[]> {
    const workbook = await readWorkbookSheets(
      await resolveReimportSourceFile()
    );
    return workbook.sheets.map(({ name, hidden }) => ({ name, hidden }));
  }

  async function executeReimport(options: CsvOptions): Promise<void> {
    const file = await resolveReimportSourceFile();
    if (!currentDuckTable || !selectedDataset || !sourceFile) return;

    const previousOptions = currentCsvOptions;

    try {
      const previousColumns = await Duck.describe_table(currentDuckTable);
      const previousDataColumnCount = previousColumns.name.filter(
        (name) => name !== INTERNAL_COLUMN.ID
      ).length;
      // « Détection automatique » finds the delimiter as the import does: the
      // engine's own sniffing misses it on a file with an uneven line.
      const detectedDelimiter =
        options.delimiter && previousOptions.delimiter
          ? undefined
          : (await detectDecimalSeparator(file)).delimiter;

      await Duck.read_tabular(file, {
        tablename: currentDuckTable,
        header: options.header,
        decimal_separator: options.decimalSeparator,
        thousands_separator: options.thousandsSeparator,
        delimiter: options.delimiter ?? detectedDelimiter,
        report_skipped_lines: true
      });

      // A wrong delimiter can collapse a multi-column CSV into a single column.
      // Propagating that degenerate shape to the reactive store loops the join
      // effects and freezes the UI, so roll back to the previous options and
      // warn instead of applying it. (normalize_names rewrites the unsplit
      // delimiter inside the column name, so detect it by column count.)
      const reimportedColumns = await Duck.describe_table(currentDuckTable);
      const reimportedDataColumnCount = reimportedColumns.name.filter(
        (name) => name !== INTERNAL_COLUMN.ID
      ).length;
      if (reimportedDataColumnCount === 1 && previousDataColumnCount > 1) {
        await Duck.read_tabular(file, {
          tablename: currentDuckTable,
          header: previousOptions.header,
          decimal_separator: previousOptions.decimalSeparator,
          thousands_separator: previousOptions.thousandsSeparator,
          delimiter: previousOptions.delimiter ?? detectedDelimiter,
          report_skipped_lines: true
        });
        showWarning(m.csv_warning_delimiter_collapsed(), '');
        return;
      }

      await normalizeFormattedNumericColumns(currentDuckTable, Duck);
      await finishReimport();

      const chosenCsvOptions = {
        header: options.header,
        decimalSeparator: options.decimalSeparator,
        thousandsSeparator: options.thousandsSeparator,
        delimiter: options.delimiter
      };
      datasetsStore.updateDatasetCsvOptions(
        selectedDataset.id,
        chosenCsvOptions
      );
      await projectStore.updateFileCsvOptions(sourceFile.id, chosenCsvOptions);
      datasetsStore.recordTransformation(
        selectedDataset.id,
        m.csv_options_reimport_success()
      );

      currentCsvOptions = options;
      duckDBOrchestrator.bumpDatasetsVersion();
      refreshTable();

      showSuccess(m.csv_options_reimport_success(), '');
    } catch (error) {
      showError(
        m.csv_options_reimport_error(),
        getReadableErrorMessage(error),
        error
      );
      throw error;
    }
  }

  async function handleConfirmReimport() {
    confirmReimportOpen = false;
    if (pendingReimport) {
      const reimport = pendingReimport;
      pendingReimport = null;
      await reimport();
    }
  }

  let searchHighlight = $state<SearchHighlightResult>({
    cellHighlights: [],
    currentCell: null,
    highlightedRowIds: []
  });

  function handleSearchResults(result: SearchHighlightResult) {
    searchHighlight = result;
  }

  async function handleReplace(
    searchValue: string,
    replaceValue: string,
    source: string
  ) {
    if (!currentDuckTable || !selectedDataset) return;

    try {
      let totalReplaced = 0;
      const replacedColumns: string[] = [];

      if (source === 'all') {
        const textColumns =
          selectedDataset.columns?.filter((col) => {
            const type = String(col.type).toLowerCase();
            return type === 'text' || type === 'varchar' || type === 'string';
          }) ?? [];

        for (const col of textColumns) {
          const count = await duckDBOrchestrator.replaceInColumn(
            currentDuckTable,
            col.name,
            searchValue,
            replaceValue
          );
          totalReplaced += count;
          if (count > 0) {
            replacedColumns.push(col.name);
          }
        }
      } else {
        totalReplaced = await duckDBOrchestrator.replaceInColumn(
          currentDuckTable,
          source,
          searchValue,
          replaceValue
        );
        if (totalReplaced > 0) {
          replacedColumns.push(source);
        }
      }

      if (totalReplaced > 0) {
        datasetsStore.recordTransformation(
          selectedDataset.id,
          (isSingularCount(totalReplaced)
            ? m.history_replaced_values_one
            : m.history_replaced_values)({
            searchValue,
            replaceValue,
            totalReplaced: formatValue(totalReplaced)
          })
        );

        const timestamp = new Date().toISOString();
        for (const column of replacedColumns) {
          await projectStore.addColumnTransformation(
            selectedDataset.sourceFileId,
            {
              type: 'replace',
              column,
              searchValue,
              newValue: replaceValue,
              timestamp
            }
          );
        }

        await syncDatasetMetadataFromDuck({ force: true });
        duckDBOrchestrator.bumpDatasetsVersion();
        refreshTable();
      } else {
        showError(m.replace_no_match_title(), m.replace_no_match_message());
      }
    } catch (error) {
      showError(
        m.replace_error_title(),
        error instanceof Error ? error.message : m.replace_error_message()
      );
    }
  }

  function handleSelectionChange(ids: number[], _count: number) {
    selectedRowIds = ids;
  }

  function handleSortChange(
    column: string | null,
    order: 'ASC' | 'DESC' | null
  ) {
    dataTabActions.setDataControlState({
      sortColumn: column,
      sortOrder: order
    });
  }

  function handleDeleteAction() {
    if (!isDeleteMode) {
      isDeleteMode = true;
      return;
    }

    if (selectedRowIds.length > 0) {
      deleteModalOpen = true;
      return;
    }

    isDeleteMode = false;
    selectedRowIds = [];
  }

  async function handleDeleteRows() {
    if (!currentDuckTable || selectedRowIds.length === 0 || !selectedDataset)
      return;

    const count = selectedRowIds.length;
    const rowIdsToDelete = [...selectedRowIds];

    try {
      await duckDBOrchestrator.dropRows(currentDuckTable, rowIdsToDelete);

      const snapshot = await syncDatasetMetadataFromDuck({ force: true });
      const newRowCount =
        snapshot?.rowCount ??
        (Duck ? await Duck.get_row_count(currentDuckTable) : 0);

      datasetsStore.recordTransformation(
        selectedDataset.id,
        (isSingularCount(count)
          ? m.history_deleted_rows_one
          : m.history_deleted_rows)({
          count: formatValue(count),
          newRowCount: formatValue(newRowCount)
        })
      );

      await projectStore.addDeletedRows(
        selectedDataset.sourceFileId,
        rowIdsToDelete
      );

      selectedRowIds = [];
      isDeleteMode = false;
      refreshTable();
      showSuccess(
        m.rows_deleted_success_title(),
        m.rows_deleted_success_message({ count: formatValue(count) })
      );
    } catch (error) {
      showError(
        m.rows_deleted_error_title(),
        error instanceof Error ? error.message : m.rows_deleted_error_message()
      );
    }
  }

  function handleOpenDeleteFilteredModal(count: number) {
    filteredRowsToDelete = count;
    deleteFilteredModalOpen = true;
  }

  async function handleDeleteFilteredRows() {
    if (!currentDuckTable || !selectedDataset) return;

    try {
      const { count, rowIds } =
        await duckDBOrchestrator.deleteFilteredRows(currentDuckTable);

      if (count > 0) {
        const snapshot = await syncDatasetMetadataFromDuck({ force: true });
        const newRowCount =
          snapshot?.rowCount ??
          (Duck ? await Duck.get_row_count(currentDuckTable) : 0);

        datasetsStore.recordTransformation(
          selectedDataset.id,
          (isSingularCount(count)
            ? m.history_deleted_filtered_rows_one
            : m.history_deleted_filtered_rows)({
            count: formatValue(count),
            newRowCount: formatValue(newRowCount)
          })
        );
        await projectStore.addDeletedRows(selectedDataset.sourceFileId, rowIds);

        refreshTable();
        showSuccess(
          m.rows_deleted_success_title(),
          m.rows_deleted_success_message({ count: formatValue(count) })
        );
      }
    } catch (error) {
      showError(
        m.rows_deleted_error_title(),
        error instanceof Error ? error.message : m.rows_deleted_error_message()
      );
    }
  }

  async function handleResetSuccess() {
    if (selectedDataset?.id) longFormatStore.forget(selectedDataset.id);
    refreshTable();
    await syncDatasetMetadataFromDuck({ force: true });
    // The original data brings the original geolocation back: the geolocation
    // step relinks the join kept through the reset, or else picks the column
    // detected in the reimported file, as at import.
    dataTabStore.clearLinkedColumnDeletion();
    dataTabActions.setGeolocationState({
      linkedVariable: null,
      linkedVariableName: ''
    });
  }

  const isToolOpen = $derived(dataToolsStore.isOpen);
  const activeTool = $derived(dataToolsStore.activeTool);
  const DATA_TABLE_SKELETON_HEADER_KEY = 'skeleton';

  // Opening another tool ends row deletion; only the tool change triggers
  // this, so deletion can still start while a tool window is open.
  $effect(() => {
    if (activeTool === DataToolType.None) return;
    untrack(() => {
      if (!isDeleteMode) return;
      isDeleteMode = false;
      selectedRowIds = [];
    });
  });

  $effect(() => {
    if (activeTool !== DataToolType.Search) {
      searchHighlight = {
        cellHighlights: [],
        currentCell: null,
        highlightedRowIds: []
      };
    }
  });

  $effect(() => {
    const currentRowId = searchHighlight.currentCell?.rowId ?? null;

    if (currentRowId === null) {
      mapHighlightStore.clearHighlights();
      return;
    }

    mapHighlightStore.setHighlightedRows([currentRowId]);
  });

  $effect(() => {
    if (selectedDataset && currentDuckTable) {
      dataTabStore.markStepComplete(0);
    }
  });

  const stepTitle = $derived.by(() => {
    const stepNumber = dataTabStore.getDisplayedStepNumber('control');
    const title = m.data_control_step_title();

    return stepNumber === null ? title : `${stepNumber}. ${title}`;
  });
</script>

<section id="data-control-step">
  <MainToolBarHeader title={stepTitle} icon={DataCheck} />

  {#if isToolOpen}
    {#if activeTool === DataToolType.Search}
      <DataToolPanel title={m.data_tool_search()}>
        <SearchPanel
          tableName={currentDuckTable || undefined}
          onSearchResults={handleSearchResults}
          onReplace={handleReplace}
        />
      </DataToolPanel>
    {:else if activeTool === DataToolType.Calculator}
      <DataToolPanel title={m.data_tool_calculator()}>
        <CalculatorPanel
          tableName={currentDuckTable || undefined}
          onColumnCreated={handleCalculatedColumnCreated}
        />
      </DataToolPanel>
    {:else if activeTool === DataToolType.Filters}
      <DataToolPanel title={m.data_tool_filters()}>
        <FiltersPanel
          tableName={currentDuckTable || undefined}
          datasetVersion={duckDBDatasetsVersion}
          onFilterChange={refreshTable}
          onDeleteFilteredRows={handleOpenDeleteFilteredModal}
        />
      </DataToolPanel>
    {:else if activeTool === DataToolType.LongFormat && hasLongFormat && selectedDataset?.id && currentDuckTable}
      <DataToolPanel title={m.long_format_tool_title()} wide>
        <LongFormatPanel
          datasetId={selectedDataset.id}
          tableName={currentDuckTable}
          onTableChanged={handleCalculatedColumnCreated}
        />
      </DataToolPanel>
    {:else if activeTool === DataToolType.CsvOptions && canReimportCsv}
      <DataToolPanel title={m.csv_options_title()}>
        <CsvOptionsPanel
          currentOptions={currentCsvOptions}
          onClose={() => dataToolsStore.closeTool()}
          onApply={handleApplyCsvOptions}
        />
      </DataToolPanel>
    {:else if activeTool === DataToolType.XlsxOptions && canReimportXlsx}
      <DataToolPanel title={m.xlsx_options_button()}>
        <XlsxOptionsPanel
          currentOptions={selectedDataset?.metadata?.spreadsheetOptions}
          loadSheets={loadWorkbookSheets}
          onClose={() => dataToolsStore.closeTool()}
          onApply={handleApplyXlsxOptions}
        />
      </DataToolPanel>
    {/if}
  {/if}

  {#if selectedDataset}
    {#if selectedDataset.id}
      <ResetDataModal
        bind:open={resetModalOpen}
        datasetId={selectedDataset.id}
        onSuccess={handleResetSuccess}
      />
    {/if}

    <DeleteRowsModal
      bind:open={deleteModalOpen}
      rowCount={selectedRowIds.length}
      affectedVisualizationCount={affectedVisualizationCount}
      onConfirm={handleDeleteRows}
    />

    <DeleteRowsModal
      bind:open={deleteFilteredModalOpen}
      rowCount={filteredRowsToDelete}
      affectedVisualizationCount={affectedVisualizationCount}
      onConfirm={handleDeleteFilteredRows}
    />

    {#if isCsvFile || isXlsxFile}
      <Modal
        preventCloseOnClickOutside={false}
        iconDescription={m.a11y_close_dialog()}
        bind:open={confirmReimportOpen}
        modalHeading={m.csv_confirm_reimport_title()}
        primaryButtonText={m.csv_options_apply()}
        secondaryButtonText={m.csv_options_cancel()}
        on:click:button--secondary={() => {
          confirmReimportOpen = false;
          pendingReimport = null;
        }}
        on:click:button--primary={handleConfirmReimport}
        on:close={() => {
          confirmReimportOpen = false;
          pendingReimport = null;
        }}
        size="sm"
        danger
      >
        <p>{m.csv_confirm_reimport_description()}</p>
      </Modal>
    {/if}

    <DataToolsBar
      onDelete={handleDeleteAction}
      onReset={handleOpenReset}
      onExpand={() => (isModalOpen = true)}
      onToggleSummaryPlots={() =>
        dataTabActions.setDataControlState({
          showSummaryPlots: !showSummaryPlots
        })}
      onShowHiddenColumns={handleShowHiddenColumns}
      selectionCount={selectedRowIds.length}
      deleteActive={isDeleteMode}
      deleteDisabled={false}
      resetDisabled={!hasDataModifications}
      showCsvOptions={canReimportCsv}
      showXlsxOptions={canReimportXlsx}
      showHiddenColumns={hiddenColumnsCount > 0}
      showSummaryPlots={showSummaryPlots}
      showLongFormat={hasLongFormat}
    />
  {/if}

  <div class="content-area">
    {#if processedDataset && !isBatchProcessing}
      {#key forceRefreshKey}
        <AdvancedDataTable
          dataset={processedDataset}
          tableName={currentDuckTable || undefined}
          datasetVersion={duckDBDatasetsVersion}
          showSummaryPlots={showSummaryPlots}
          cellHighlights={searchHighlight.cellHighlights}
          currentCell={searchHighlight.currentCell}
          highlightedRowIds={searchHighlight.highlightedRowIds}
          activeJoinColumn={dataTabState.geolocation.linkedVariableName ||
            undefined}
          columnOrigins={columnOrigins}
          isExpanded={false}
          isSelectable={isDeleteMode}
          initialSortColumn={tableSortColumn}
          initialSortOrder={tableSortOrder}
          onTableMutation={handleTableMutation}
          onSelectionChange={handleSelectionChange}
          onSortChange={handleSortChange}
          onRowHover={(rowId) =>
            joinControlStore.setHoverTarget(
              rowId === null ? null : { rowIds: [rowId] }
            )}
        />
      {/key}
    {:else if selectedDataset || isProcessingFiles || isBatchProcessing}
      <div class="table-skeleton-wrapper">
        <DataTableSkeleton
          key={DATA_TABLE_SKELETON_HEADER_KEY}
          empty
          columns={UI_CONSTANTS.DATA_TABLE_SKELETON_COLUMNS}
          rows={UI_CONSTANTS.DATA_TABLE_SKELETON_ROWS}
        />
      </div>
    {:else}
      <div class="empty-state">
        <p class="empty-message">{m.data_control_empty_title()}</p>
        <p class="empty-help">
          {m.data_control_empty_help()}
        </p>
      </div>
    {/if}
  </div>

  <div class="kh-notification-stack data-control-notifications">
    {#if processedDataset && !variableTypesNotificationDismissed}
      <InlineNotification
        closeButtonDescription={m.a11y_close_notification()}
        title={m.data_control_variable_types_title()}
        subtitle={m.data_control_variable_types_subtitle()}
        kind="info"
        lowContrast
        hideCloseButton={false}
        on:close={() => (variableTypesNotificationDismissed = true)}
      />
    {/if}

    {#if duplicateRowCount > 0 && !duplicateRowsNotificationDismissed}
      <InlineNotification
        closeButtonDescription={m.a11y_close_notification()}
        title={m.data_control_duplicate_rows_title()}
        subtitle={duplicateRowCount === 1
          ? m.data_control_duplicate_rows_subtitle_one()
          : m.data_control_duplicate_rows_subtitle({
              count: formatValue(duplicateRowCount)
            })}
        kind="warning"
        lowContrast
        hideCloseButton={false}
        on:close={() => (duplicateRowsNotificationDismissed = true)}
      />
    {/if}

    {#if isDeleteMode}
      <InlineNotification
        title={m.data_control_delete_mode_title()}
        subtitle={m.data_control_delete_mode_subtitle()}
        kind="info"
        lowContrast
        hideCloseButton
      />
    {/if}
  </div>

  <ExpandedTableModal
    bind:open={isModalOpen}
    dataset={processedDataset || undefined}
    tableName={currentDuckTable || undefined}
    datasetVersion={duckDBDatasetsVersion}
    showSummaryPlots={showSummaryPlots}
    initialSortColumn={tableSortColumn}
    initialSortOrder={tableSortOrder}
    cellHighlights={searchHighlight.cellHighlights}
    currentCell={searchHighlight.currentCell}
    highlightedRowIds={searchHighlight.highlightedRowIds}
    isSelectable={isDeleteMode}
    columnOrigins={columnOrigins}
    onTableMutation={handleTableMutation}
    onSelectionChange={handleSelectionChange}
    onSortChange={handleSortChange}
    onClose={() => (isModalOpen = false)}
  />
</section>

<style>
  #data-control-step {
    display: flex;
    flex-direction: column;
    position: relative;
    min-height: 0;
  }

  .data-control-notifications {
    margin-block: 1rem;
  }

  .content-area {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    overflow-x: hidden;
  }

  .empty-state {
    padding: 16px;
    text-align: center;
    color: var(--cds-text-secondary);
  }

  .empty-message {
    margin: 0 0 8px 0;
    font-size: 16px;
    font-weight: 500;
    color: var(--cds-text-primary, #161616);
  }

  .empty-help {
    margin: 0;
    font-size: 14px;
    color: var(--cds-text-secondary);
  }

  .table-skeleton-wrapper {
    flex: 1;
    min-height: 0;
    overflow: hidden;
  }

  .table-skeleton-wrapper :global(.bx--data-table-header),
  .table-skeleton-wrapper :global(.bx--table-toolbar) {
    display: none;
  }
</style>
