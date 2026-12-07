import * as m from '$lib/paraglide/messages';
import type { ProcessedDataset } from '$lib/features/data-pipeline';
import { type AnalysisResult } from '$lib/features/duckdb';
import { duckDBOrchestrator } from '$lib/features/duckdb/orchestrator/orchestrator.svelte';
import { SvelteMap } from 'svelte/reactivity';
import { LogCategory, logger } from '../../../utils/logger';
import {
  EXCLUDED_COLUMNS,
  JOINED_BASEMAP_COLUMN,
  JOINED_BASEMAP_COLUMNS
} from '../../../constants/data.constants';
import type { ColumnInfo, SortOrder, TableRow } from '../types';
import {
  type HookValue,
  isMissingRequestedTableError,
  isRequestedTableAvailable,
  resolveHookValue
} from './table-hook.utils';

// The joined entity name stays visible: it is how a basemap join shows in the
// table.
const TABLE_HIDDEN_COLUMN_NAMES = new Set<string>([
  ...EXCLUDED_COLUMNS,
  ...JOINED_BASEMAP_COLUMNS.filter(
    (column) => column !== JOINED_BASEMAP_COLUMN.NAME
  )
]);

export interface UseTableDataProps {
  tableName?: HookValue<string | undefined>;
  dataset?: HookValue<ProcessedDataset | undefined>;
  startIndex: HookValue<number>;
  rowIndices: HookValue<number[]>;
  sortColumn?: HookValue<string | null>;
  sortOrder?: HookValue<SortOrder>;
}

export interface UseTableDataReturn {
  columns: ColumnInfo[];
  columnAnalysis: Map<string, AnalysisResult>;
  /** Analysis of the rows the table filters let through, for summary plots. */
  summaryAnalysis: Map<string, AnalysisResult>;
  tableData: TableRow[];
  numRows: number;
  isLoading: boolean;
  isLoadingRows: boolean;
  isFullyLoaded: boolean;
  error: string | null;
  loadColumnsInfo: () => Promise<void>;
  loadRowsData: () => Promise<void>;
  validateSortColumn: (
    currentSortColumn: string | null,
    onReset: () => void
  ) => void;
}

function normalizeRowId(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isInteger(value)) {
    return value;
  }

  if (typeof value === 'bigint') {
    return Number(value);
  }

  if (typeof value === 'string') {
    const parsed = Number.parseInt(value, 10);
    return Number.isInteger(parsed) ? parsed : undefined;
  }

  return undefined;
}

export function useTableData(props: UseTableDataProps): UseTableDataReturn {
  let columns = $state<ColumnInfo[]>([]);
  let columnAnalysis = $state.raw(new SvelteMap<string, AnalysisResult>());
  let summaryAnalysis = $state.raw(new SvelteMap<string, AnalysisResult>());
  let tableData = $state<TableRow[]>([]);
  let numRows = $state<number>(0);
  let isLoading = $state<boolean>(false);
  let isLoadingRows = $state<boolean>(false);
  let initialLoadComplete = $state<boolean>(false);
  let error = $state<string | null>(null);
  let columnsRequestId = 0;
  let rowsRequestId = 0;

  function isRequestStale(requestId: number, activeRequestId: number): boolean {
    return requestId !== activeRequestId;
  }

  function shouldIgnoreTransientTableError(
    err: unknown,
    requestId: number,
    activeRequestId: number,
    requestedTableName: string | undefined,
    _requestedDatasetId: string | undefined
  ): boolean {
    if (isRequestStale(requestId, activeRequestId)) {
      return true;
    }

    return isMissingRequestedTableError(err, requestedTableName);
  }

  async function loadSummaryAnalysis(
    tableName: string,
    fullAnalysis: AnalysisResult[]
  ): Promise<AnalysisResult[]> {
    try {
      return await duckDBOrchestrator.getFilteredAnalysis(tableName);
    } catch (err) {
      if (isMissingRequestedTableError(err, tableName)) throw err;
      logger.warn(
        'Failed to analyse the filtered rows, summaries show the whole table',
        LogCategory.UI,
        err
      );
      return fullAnalysis;
    }
  }

  async function loadColumnsInfo(): Promise<void> {
    const tableName = resolveHookValue(props.tableName);
    const dataset = resolveHookValue(props.dataset);
    const requestedDatasetId = dataset?.id;
    const requestId = ++columnsRequestId;

    try {
      isLoading = true;
      initialLoadComplete = false;
      error = null;

      columns = [];
      tableData = [];
      columnAnalysis = new SvelteMap();
      summaryAnalysis = new SvelteMap();

      if (tableName) {
        const analysis = await duckDBOrchestrator.getFullAnalysis(tableName);
        if (isRequestStale(requestId, columnsRequestId)) {
          return;
        }

        if (!isRequestedTableAvailable(tableName)) {
          columns = [];
          columnAnalysis = new SvelteMap();
          summaryAnalysis = new SvelteMap();
          numRows = 0;
          return;
        }

        const filteredAnalysis = analysis.filter(
          (a: AnalysisResult) => !TABLE_HIDDEN_COLUMN_NAMES.has(a.name)
        );

        columns = filteredAnalysis.map((a: AnalysisResult) => ({
          name: a.name,
          type: a.type_simple
        }));

        const analysisMap = new SvelteMap<string, AnalysisResult>();
        filteredAnalysis.forEach((a: AnalysisResult) => {
          analysisMap.set(a.name, a);
        });
        const summaryResults = await loadSummaryAnalysis(tableName, analysis);
        if (isRequestStale(requestId, columnsRequestId)) {
          return;
        }

        columnAnalysis = analysisMap;
        summaryAnalysis = new SvelteMap(
          summaryResults
            .filter((a) => analysisMap.has(a.name))
            .map((a) => [a.name, a])
        );

        if (!isRequestedTableAvailable(tableName)) {
          columns = [];
          columnAnalysis = new SvelteMap();
          summaryAnalysis = new SvelteMap();
          numRows = 0;
          return;
        }

        const count = await duckDBOrchestrator.getFilteredRowCount(tableName);
        if (isRequestStale(requestId, columnsRequestId)) {
          return;
        }
        numRows = count;
      } else {
        columns = [];
        columnAnalysis = new SvelteMap();
        summaryAnalysis = new SvelteMap();
        numRows = 0;
      }
    } catch (err) {
      if (
        shouldIgnoreTransientTableError(
          err,
          requestId,
          columnsRequestId,
          tableName,
          requestedDatasetId
        )
      ) {
        error = null;
        columns = [];
        columnAnalysis = new SvelteMap();
        summaryAnalysis = new SvelteMap();
        numRows = 0;
        return;
      }

      logger.error('Error loading columns info', LogCategory.UI, err);
      error =
        err instanceof Error ? err.message : m.history_failed_load_columns();
      columns = [];
      columnAnalysis = new SvelteMap();
      summaryAnalysis = new SvelteMap();
      numRows = 0;
    } finally {
      if (requestId === columnsRequestId) {
        isLoading = false;
      }
    }
  }

  async function loadRowsData(): Promise<void> {
    const tableName = resolveHookValue(props.tableName);
    const dataset = resolveHookValue(props.dataset);
    const requestedDatasetId = dataset?.id;
    const rowIndices = resolveHookValue(props.rowIndices);
    const sortColumn = resolveHookValue(props.sortColumn);
    const sortOrder = resolveHookValue(props.sortOrder);
    const requestId = ++rowsRequestId;

    if (!tableName && !dataset) {
      tableData = [];
      return;
    }

    if (rowIndices.length === 0) {
      tableData = [];
      initialLoadComplete = true;
      return;
    }

    try {
      isLoadingRows = true;
      const sortColumnType =
        sortColumn !== null && sortColumn !== undefined
          ? (columns.find((column) => column.name === sortColumn)?.type ?? null)
          : null;

      if (tableName) {
        if (!isRequestedTableAvailable(tableName)) {
          tableData = [];
          return;
        }

        const data = await duckDBOrchestrator.getTableData(tableName, {
          offset: rowIndices[0],
          limit: rowIndices.length,
          orderBy: sortColumn,
          orderByType: sortColumnType,
          order: sortOrder
        });
        if (isRequestStale(requestId, rowsRequestId)) {
          return;
        }

        if (data && data.numRows > 0) {
          const rows: TableRow[] = [];
          for (let i = 0; i < data.numRows; i++) {
            const rowProxy = data.get(i);
            const row: Record<string, unknown> = {};

            for (const col of columns) {
              row[col.name] = rowProxy[col.name];
            }

            const normalizedRowId = normalizeRowId(rowProxy.__id);

            if (normalizedRowId !== undefined) {
              row.__id = normalizedRowId;
            }

            rows.push(row);
          }
          tableData = rows;
        } else {
          tableData = [];
        }
      }
    } catch (err) {
      if (
        shouldIgnoreTransientTableError(
          err,
          requestId,
          rowsRequestId,
          tableName,
          requestedDatasetId
        )
      ) {
        error = null;
        tableData = [];
        return;
      }

      logger.error('Error loading row data', LogCategory.UI, err);
      error = err instanceof Error ? err.message : m.history_failed_load_data();
      tableData = [];
    } finally {
      if (requestId === rowsRequestId) {
        isLoadingRows = false;
      }
      if (requestId === rowsRequestId && !initialLoadComplete) {
        initialLoadComplete = true;
      }
    }
  }

  function validateSortColumn(
    currentSortColumn: string | null,
    onReset: () => void
  ): void {
    if (
      currentSortColumn &&
      !columns.some((c) => c.name === currentSortColumn)
    ) {
      onReset();
    }
  }

  return {
    get columns() {
      return columns;
    },
    get columnAnalysis() {
      return columnAnalysis;
    },
    get summaryAnalysis() {
      return summaryAnalysis;
    },
    get tableData() {
      return tableData;
    },
    get numRows() {
      return numRows;
    },
    get isLoading() {
      return isLoading;
    },
    get isLoadingRows() {
      return isLoadingRows;
    },
    get isFullyLoaded() {
      return initialLoadComplete;
    },
    get error() {
      return error;
    },
    loadColumnsInfo,
    loadRowsData,
    validateSortColumn
  };
}
