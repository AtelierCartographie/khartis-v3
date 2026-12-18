import {
  getTableMetadata,
  markTableMutated,
  type TableMutationOptions
} from './cache/cache-manager';
import {
  getContext,
  initEngine,
  isInitialized,
  loadMacros
} from './core/engine';
import { ensureExtension } from './core/extensions';
import { executeQuery, executeQueryStreaming } from './core/query';
import { exportToCsv, exportToParquet } from './io/exporters';
import { dropRegisteredFile, registerFiles } from './io/file-registry';
import { rowIdSequenceName } from './io/reader-utils';
import {
  listGeofileSpatialLayers,
  readGeofile,
  previewXlsx,
  readJsonTabular,
  readTabular,
  readXlsx,
  skippedLinesWarningKey
} from './io';
import type { XlsxPreview, XlsxTableOptions } from './io/xlsx-reader';
import { analyse, analyseRows, describeColumns } from './operations/analysis';
import { searchInTable } from './operations/search';
import { describeTable, dropRows, getRowCount } from './operations/table-ops';

import { analyse as analyseMacros } from './macros/analyse';
import { breaks as breaksMacros } from './macros/breaks';
import { density_macros } from './macros/density';
import { join_macros } from './macros/join';
import { search_macros } from './macros/search';
import { simplification_macros } from './macros/simplification';
import { DERIVED_GEOMETRY_TABLE_SUFFIX } from '$lib/features/commons/constants/basemap.constants';
import { notificationManager } from '$lib/features/commons/utils/notification.utils.svelte';

import type {
  AnalyseOptions,
  AnalysisResults,
  DuckDBMetadata,
  ExtensionName,
  QueryOptions,
  ReadGeofileOptions,
  ReadTabularOptions,
  RegisterFilesOptions,
  SearchStats,
  TableMetadata
} from './types';
import { sqlIdentifier } from '$lib/features/commons/utils/sql.utils';

async function query(
  sql: string,
  options: QueryOptions & { format: 'array' }
): Promise<unknown[]>;
async function query(
  sql: string,
  options: QueryOptions & { format: 'arrow-ipc' }
): Promise<Uint8Array | ArrayBuffer>;
async function query(sql: string, options?: QueryOptions): Promise<unknown>;
async function query(sql: string, options?: QueryOptions): Promise<unknown> {
  const ctx = getContext();
  return executeQuery(ctx.connection, sql, options);
}

/** Legacy DuckDB facade for engine setup, ingestion, querying, analysis, and metadata. */
export const Duck = {
  get db() {
    return isInitialized() ? getContext().db : null;
  },

  get connection() {
    return isInitialized() ? getContext().connection : null;
  },

  get loaded_files() {
    return getContext().loaded_files;
  },

  get registered_files(): Set<string> {
    return getContext().registered_files;
  },

  get table_metadata() {
    return getContext().table_metadata;
  },

  query,

  /** Loads an extension once per engine (see `ensureExtension`). */
  async loadExtension(name: ExtensionName): Promise<void> {
    return ensureExtension(getContext(), name);
  },

  /** Execute a streaming query and return raw Arrow IPC bytes. */
  async queryStreaming(sql: string): Promise<Uint8Array> {
    const ctx = getContext();
    return executeQueryStreaming(ctx.connection, sql);
  },

  async register_files(
    files: File[],
    options?: RegisterFilesOptions
  ): Promise<void> {
    const ctx = getContext();
    return registerFiles(ctx.db, ctx.registered_files, files, options);
  },

  async read_tabular(
    input: string | File,
    options?: ReadTabularOptions
  ): Promise<string> {
    const ctx = getContext();
    return readTabular(ctx, input, options);
  },

  async read_geofile(
    geofile: File,
    options?: ReadGeofileOptions
  ): Promise<DuckDBMetadata | string> {
    const ctx = getContext();
    return readGeofile(ctx, geofile, options);
  },

  async list_geofile_layers(geofile: File): Promise<string[]> {
    return listGeofileSpatialLayers(getContext(), geofile);
  },

  /** First rows of a worksheet as non-empty cells, and its last row in use. */
  async preview_xlsx(file: File, sheet: string): Promise<XlsxPreview> {
    return previewXlsx(getContext(), file, sheet);
  },

  async read_xlsx(
    file: File,
    options: XlsxTableOptions & { tablename: string }
  ): Promise<string> {
    return readXlsx(getContext(), file, options);
  },

  async read_json_tabular(
    file: File,
    options: { tablename: string }
  ): Promise<string> {
    const ctx = getContext();
    return readJsonTabular(ctx, file, options);
  },

  async describe_table(
    table: string
  ): Promise<{ name: string[]; type: string[] }> {
    const ctx = getContext();
    return describeTable(ctx, table);
  },

  async get_row_count(table: string): Promise<number> {
    const ctx = getContext();
    return getRowCount(ctx, table);
  },

  async drop_rows(table: string, rowsId: number[]): Promise<void> {
    const ctx = getContext();
    return dropRows(ctx, table, rowsId);
  },

  async copy_to_csv_as_string(
    table: string,
    options?: { delimiter?: string; header?: boolean }
  ): Promise<string> {
    const ctx = getContext();
    return exportToCsv(ctx, table, options);
  },

  async copy_to_parquet_bytes(
    table: string,
    columns: string[]
  ): Promise<Uint8Array> {
    const ctx = getContext();
    return exportToParquet(ctx, table, columns);
  },

  async describeColumns(table: string): Promise<AnalysisResults> {
    const ctx = getContext();
    return describeColumns(ctx, table);
  },

  async analyse(
    table: string,
    options?: AnalyseOptions
  ): Promise<AnalysisResults> {
    const ctx = getContext();
    return analyse(ctx, table, options);
  },

  async analyseRows(table: string, where: string): Promise<AnalysisResults> {
    const ctx = getContext();
    return analyseRows(ctx, table, where);
  },

  async searchInTable(
    table: string,
    searchQuery: string,
    options?: { threshold?: number; column?: string; signal?: AbortSignal }
  ): Promise<SearchStats> {
    const ctx = getContext();
    return searchInTable(ctx, table, searchQuery, options);
  },

  /**
   * Runs a statement that changes `tables`, then invalidates every cache
   * derived from them, even when the statement fails part-way. Reads and
   * temporary tables that nothing caches go through `query`.
   */
  async mutate(
    tables: string | readonly string[],
    sql: string,
    options?: QueryOptions & TableMutationOptions
  ): Promise<unknown> {
    const ctx = getContext();
    try {
      return await executeQuery(ctx.connection, sql, options);
    } finally {
      for (const table of typeof tables === 'string' ? [tables] : tables) {
        markTableMutated(ctx, table, options);
      }
    }
  },

  /** For a table changed outside `mutate`, such as by a file reader. */
  invalidateTableCache(table: string, options?: TableMutationOptions): void {
    const ctx = getContext();
    markTableMutated(ctx, table, options);
  },

  /**
   * Drop a tracked table with its derived geometry tables and invalidate their
   * metadata caches atomically.
   */
  async dropTable(table: string): Promise<void> {
    const ctx = getContext();
    const derivedTables = Object.values(DERIVED_GEOMETRY_TABLE_SUFFIX).map(
      (suffix) => `${table}${suffix}`
    );
    await executeQuery(
      ctx.connection,
      [table, ...derivedTables]
        .map((name) => `DROP TABLE IF EXISTS ${sqlIdentifier(name)};`)
        .join('\n')
    );
    await executeQuery(
      ctx.connection,
      `DROP SEQUENCE IF EXISTS ${sqlIdentifier(rowIdSequenceName(table))}`
    );
    markTableMutated(ctx, table);
    for (const derivedTable of derivedTables) {
      markTableMutated(ctx, derivedTable);
    }
  },

  get_table_metadata(table: string): TableMetadata {
    const ctx = getContext();
    return getTableMetadata(ctx, table);
  },

  cleanupTableResources(tableName: string): void {
    if (!isInitialized()) return;
    const ctx = getContext();

    ctx.loaded_files.delete(tableName);
    notificationManager.removeByKey(skippedLinesWarningKey(tableName));

    const registeredFileId = ctx.table_files.get(tableName);
    if (registeredFileId) {
      ctx.table_files.delete(tableName);
      void dropRegisteredFile(ctx.db, ctx.registered_files, registeredFileId);
    }

    ctx.table_metadata.delete(tableName);
    ctx.describeCache.delete(tableName);
    ctx.rowCountCache.delete(tableName);
  }
};

/** What the orchestrator and pipeline operations receive: the facade itself. */
export type DuckClient = typeof Duck;

let duckInitPromise: Promise<void> | null = null;

export async function initDuckDB(): Promise<void> {
  if (duckInitPromise) {
    await duckInitPromise;
    return;
  }
  if (isInitialized()) return;

  duckInitPromise = (async () => {
    try {
      await initEngine();
      const allMacros =
        breaksMacros +
        analyseMacros +
        join_macros +
        search_macros +
        simplification_macros +
        density_macros;
      await loadMacros(allMacros);
    } catch (error) {
      duckInitPromise = null;
      throw error;
    }
  })();

  await duckInitPromise;
}
