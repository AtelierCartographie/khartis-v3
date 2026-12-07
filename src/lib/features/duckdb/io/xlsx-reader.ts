import { NULL_VALUE_TOKENS } from '$lib/features/commons/constants/detection.constants';
import { DataValidationError } from '$lib/features/commons/pipeline.errors';
import {
  sqlIdentifier,
  sqlString,
  sqlTempName
} from '$lib/features/commons/utils/sql.utils';
import * as m from '$lib/paraglide/messages';
import { markTableMutated } from '../cache/cache-manager';
import { DUCK_CONST } from '../constants';
import { ensureExtension } from '../core/extensions';
import { executeQuery } from '../core/query';
import { runInTransaction } from '../core/transaction';
import type { DuckDBContext, FileWithId } from '../types';
import { dropRegisteredFile, registerFiles } from './file-registry';
import { addRowId } from './reader-utils';
import { LogCategory, logger } from '$lib/features/commons/utils/logger';
import {
  NUMERIC_SECRET_MARKERS,
  promoteSecretMarkedNumberColumns
} from './secret-markers';
import { promoteImportedTextDates, type RowsQuery } from './text-dates';

export const XLSX_PREVIEW_ROWS = 50;
// The preview reads the first 702 columns, then the widest range `read_xlsx`
// accepts only when a cell reaches the edge: 16 384 columns cost ~1 s.
const XLSX_PREVIEW_COLUMN = 'ZZ';
const XLSX_LAST_COLUMN = 'XFD';

/** Cell errors Excel stores as text: a missing value for a map. */
export const XLSX_ERROR_VALUES = [
  '#N/A',
  '#DIV/0!',
  '#VALUE!',
  '#REF!',
  '#NAME?',
  '#NUM!',
  '#NULL!',
  '#GETTING_DATA',
  '#SPILL!',
  '#CALC!'
] as const;

/**
 * Missing-value conventions of statistical workbooks (« .. » UN and World
 * Bank, « — » UNDP, « n.d. », « c » and « x » confidential). Read as missing
 * only in a column whose other values are all numbers.
 */
export const XLSX_NUMERIC_MISSING_MARKERS = [
  ...NUMERIC_SECRET_MARKERS,
  '..',
  '—',
  '–',
  'n.d.',
  'nd',
  'c',
  'x',
  'X'
] as const;

const EXCEL_EPOCH = '1899-12-30';
const EXCEL_1904_EPOCH = '1904-01-01';
const MICROSECONDS_PER_DAY = 86_400_000_000;
const BIGINT_LIMIT = 9.2e18;

export interface XlsxPreviewCell {
  row: number;
  column: number;
  value: string;
}

export interface XlsxPreview {
  cells: XlsxPreviewCell[];
  /** Last sheet row in use; trailing blank rows may be counted. */
  lastRow: number;
}

export interface XlsxTableOptions {
  sheet: string;
  /** First sheet row of data, 1-based. */
  firstRow: number;
  lastRow: number;
  /** 0-based column indexes, inclusive. */
  firstColumn: number;
  lastColumn: number;
  /** One per column, unique. */
  columnNames: string[];
  date1904?: boolean;
}

export function columnLetters(index: number): string {
  let letters = '';
  let rest = index + 1;
  while (rest > 0) {
    const remainder = (rest - 1) % 26;
    letters = String.fromCharCode(65 + remainder) + letters;
    rest = Math.floor((rest - 1) / 26);
  }
  return letters;
}

export function columnIndex(letters: string): number {
  let index = 0;
  for (const letter of letters.toUpperCase()) {
    index = index * 26 + (letter.charCodeAt(0) - 64);
  }
  return index - 1;
}

function readXlsxSql(
  path: string,
  sheet: string,
  range: string | undefined,
  options: { allVarchar: boolean }
): string {
  const args = [
    sqlString(path),
    `sheet=${sqlString(sheet)}`,
    'header=false',
    'stop_at_empty=false'
  ];
  if (options.allVarchar) args.push('all_varchar=true');
  if (range) args.push(`range=${sqlString(range)}`);
  return `read_xlsx(${args.join(', ')})`;
}

async function queryPreviewCells(
  rows: RowsQuery,
  path: string,
  sheet: string,
  lastColumn: string,
  previewRows: number
): Promise<XlsxPreviewCell[]> {
  const source = readXlsxSql(path, sheet, `A1:${lastColumn}${previewRows}`, {
    allVarchar: true
  });
  const cellRows = await rows(
    `SELECT __r AS row_number, __c AS column_name, __v AS value
     FROM (
       UNPIVOT (SELECT row_number() OVER () AS __r, * FROM ${source})
       ON COLUMNS(* EXCLUDE (__r)) INTO NAME __c VALUE __v
     )
     WHERE trim(__v) <> ''
     ORDER BY __r`
  );
  return cellRows.map((cell) => ({
    row: Number(cell.row_number),
    column: columnIndex(String(cell.column_name)),
    value: String(cell.value)
  }));
}

/**
 * Non-empty cells of the first rows, unpivoted so that a 16 384-column range
 * reaches JavaScript as a few hundred cells, and the last row in use.
 */
export async function queryXlsxPreview(
  rows: RowsQuery,
  path: string,
  sheet: string,
  previewRows = XLSX_PREVIEW_ROWS
): Promise<XlsxPreview> {
  let cells = await queryPreviewCells(
    rows,
    path,
    sheet,
    XLSX_PREVIEW_COLUMN,
    previewRows
  );
  const edge = columnIndex(XLSX_PREVIEW_COLUMN);
  if (cells.some((cell) => cell.column === edge)) {
    cells = await queryPreviewCells(
      rows,
      path,
      sheet,
      XLSX_LAST_COLUMN,
      previewRows
    );
  }
  if (cells.length === 0) return { cells, lastRow: 0 };

  // Without a range, read_xlsx starts at the first row holding a cell and
  // stops at the last one: the count locates the last row.
  const counted = await rows(
    `SELECT count(*) AS n FROM ${readXlsxSql(path, sheet, undefined, { allVarchar: true })}`
  );
  const firstRow = Math.min(...cells.map((cell) => cell.row));
  const lastRow = Math.max(
    firstRow - 1 + Number(counted[0]?.n ?? 0),
    ...cells.map((cell) => cell.row)
  );
  return { cells, lastRow };
}

// A list literal: an `IN (…)` list repeated on hundreds of columns takes the
// planner seconds, `list_contains` milliseconds.
function missingValueList(): string {
  return `[${[...NULL_VALUE_TOKENS, ...XLSX_ERROR_VALUES].map(sqlString).join(', ')}]`;
}

type ColumnType =
  'VARCHAR' | 'BIGINT' | 'DOUBLE' | 'DATE' | 'TIMESTAMP' | 'BOOLEAN';

interface ColumnStats {
  present: number;
  numeric: number;
  leadingZero: number;
  fractional: number;
  huge: number;
  boolean: number;
}

function chooseColumnType(sheetType: string, stats: ColumnStats): ColumnType {
  if (stats.present === 0) return 'VARCHAR';
  const allNumeric = stats.numeric === stats.present;
  if (sheetType === 'BOOLEAN' && stats.boolean === stats.present) {
    return 'BOOLEAN';
  }
  if ((sheetType === 'DATE' || sheetType === 'TIMESTAMP') && allNumeric) {
    return sheetType === 'TIMESTAMP' && stats.fractional > 0
      ? 'TIMESTAMP'
      : 'DATE';
  }
  // A leading zero marks a code (« 01001 »): it stays text, as read_csv does.
  if (!allNumeric || stats.leadingZero > 0) return 'VARCHAR';
  return stats.fractional === 0 && stats.huge === 0 ? 'BIGINT' : 'DOUBLE';
}

function castExpression(
  column: string,
  type: ColumnType,
  date1904: boolean
): string {
  const ref = sqlIdentifier(column);
  const number = `TRY_CAST(trim(${ref}) AS DOUBLE)`;
  const epoch = date1904 ? EXCEL_1904_EPOCH : EXCEL_EPOCH;
  switch (type) {
    case 'BIGINT':
      return `TRY_CAST(${number} AS BIGINT)`;
    case 'DOUBLE':
      return number;
    case 'DATE':
      return `(DATE '${epoch}' + CAST(floor(${number}) AS INTEGER))`;
    case 'TIMESTAMP':
      return `(TIMESTAMP '${epoch}' + to_microseconds(CAST(round(${number} * ${MICROSECONDS_PER_DAY}) AS BIGINT)))`;
    case 'BOOLEAN':
      return `(upper(trim(${ref})) IN ('1', 'TRUE'))`;
    default:
      return ref;
  }
}

/**
 * Builds `table` from a sheet range. Cells are read as text, so a column whose
 * first value is a number keeps its later text (« 2A004 ») instead of losing
 * it to a failed cast, then each column is typed from all its values.
 */
export async function buildXlsxTable(
  rows: RowsQuery,
  path: string,
  table: string,
  options: XlsxTableOptions
): Promise<void> {
  const {
    sheet,
    firstRow,
    lastRow,
    firstColumn,
    lastColumn,
    columnNames,
    date1904 = false
  } = options;
  const letters = columnNames.map((_, offset) =>
    columnLetters(firstColumn + offset)
  );
  if (letters.length !== lastColumn - firstColumn + 1) {
    throw new DataValidationError(m.pipeline_error_file_unreadable());
  }
  const target = sqlIdentifier(table);
  const columnsDefinition = columnNames
    .map((name) => `${sqlIdentifier(name)} VARCHAR`)
    .join(', ');

  if (firstRow > lastRow) {
    await rows(`CREATE OR REPLACE TABLE ${target} (${columnsDefinition})`);
    return;
  }

  const range = `${letters[0]}${firstRow}:${letters[letters.length - 1]}${lastRow}`;
  const raw = sqlIdentifier(sqlTempName('xlsx_raw', table));
  const missing = missingValueList();
  const cleaned = letters
    .map(
      (letter, index) =>
        `CASE WHEN list_contains(${missing}, trim(${sqlIdentifier(letter)})) THEN NULL ELSE ${sqlIdentifier(letter)} END AS ${sqlIdentifier(columnNames[index])}`
    )
    .join(', ');
  const filled = `len(list_filter([${columnNames.map(sqlIdentifier).join(', ')}], lambda value: value IS NOT NULL))`;
  // A note set directly under the table, without a blank row, fills the
  // first column alone.
  const noteRow =
    columnNames.length >= 3
      ? ` OR (__n = 1 AND ${sqlIdentifier(columnNames[0])} IS NOT NULL)`
      : '';

  try {
    await rows(
      `CREATE OR REPLACE TEMP TABLE ${raw} AS
       SELECT *, ${filled} AS __n FROM (
         SELECT row_number() OVER () AS __r, ${cleaned}
         FROM ${readXlsxSql(path, sheet, range, { allVarchar: true })}
       )`
    );

    // Notes below a table (« Source : … ») start after the last row holding
    // several values; blank rows inside the table are dropped.
    await rows(
      `CREATE OR REPLACE TABLE ${target} AS
       WITH bounds AS (
         SELECT max(__r) FILTER (WHERE __n > 1) AS last_wide FROM ${raw}
       ),
       footer AS (
         SELECT min(__r) AS start FROM ${raw}, bounds
         WHERE __r > bounds.last_wide AND (__n = 0${noteRow})
       )
       SELECT ${columnNames.map(sqlIdentifier).join(', ')}
       FROM ${raw}, footer
       WHERE __n > 0 AND (footer.start IS NULL OR __r < footer.start)
       ORDER BY __r`
    );
  } finally {
    await rows(`DROP TABLE IF EXISTS ${raw}`);
  }

  const sheetTypes = await readSheetTypes(rows, path, sheet, range);
  const stats = await readColumnStats(rows, table, columnNames);
  const casts = columnNames.map((name, index) => {
    const type = chooseColumnType(sheetTypes[index] ?? 'VARCHAR', stats[index]);
    return { name, type };
  });

  const emptyGenerated = new Set(
    columnNames.filter(
      (name, index) => /^column\d+$/.test(name) && stats[index].present === 0
    )
  );
  const select = casts
    .filter(({ name }) => !emptyGenerated.has(name))
    .map(({ name, type }) =>
      type === 'VARCHAR'
        ? sqlIdentifier(name)
        : `${castExpression(name, type, date1904)} AS ${sqlIdentifier(name)}`
    );
  if (
    select.length < columnNames.length ||
    casts.some(({ type }) => type !== 'VARCHAR')
  ) {
    await rows(
      `CREATE OR REPLACE TABLE ${target} AS SELECT ${select.join(', ')} FROM ${target}`
    );
  }

  try {
    await promoteSecretMarkedNumberColumns(rows, table, {
      decimalSeparator: '.',
      markers: XLSX_NUMERIC_MISSING_MARKERS
    });
  } catch (error) {
    logger.warn('Missing-value marker recognition failed', LogCategory.DUCKDB, {
      error,
      extra: { table }
    });
  }
}

/** Types read_xlsx infers from the first data row, by position. */
async function readSheetTypes(
  rows: RowsQuery,
  path: string,
  sheet: string,
  range: string
): Promise<string[]> {
  try {
    const described = await rows(
      `DESCRIBE SELECT * FROM ${readXlsxSql(path, sheet, range, { allVarchar: false })}`
    );
    return described.map((column) => String(column.column_type ?? 'VARCHAR'));
  } catch {
    return [];
  }
}

// One aggregate set over the unpivoted values: six aggregates per column on
// a 300-column sheet take the planner seconds.
async function readColumnStats(
  rows: RowsQuery,
  table: string,
  columnNames: string[]
): Promise<ColumnStats[]> {
  if (columnNames.length === 0) return [];
  const value = 'trim(__v)';
  const number = `TRY_CAST(${value} AS DOUBLE)`;
  const counted = await rows(
    `SELECT __c AS name,
       count(*) AS present,
       count(${number}) AS numeric,
       count(*) FILTER (WHERE regexp_matches(${value}, '^[+-]?0[0-9]')) AS leading_zero,
       count(*) FILTER (WHERE ${number} <> trunc(${number})) AS fractional,
       count(*) FILTER (WHERE abs(${number}) >= ${BIGINT_LIMIT}) AS huge,
       count(*) FILTER (WHERE list_contains(['0', '1', 'TRUE', 'FALSE'], upper(${value}))) AS boolean
     FROM (
       UNPIVOT ${sqlIdentifier(table)}
       ON COLUMNS(*) INTO NAME __c VALUE __v
     )
     GROUP BY __c`
  );
  const byName = new Map(counted.map((row) => [String(row.name), row]));
  return columnNames.map((name) => {
    const row = byName.get(name) ?? {};
    return {
      present: Number(row.present ?? 0),
      numeric: Number(row.numeric ?? 0),
      leadingZero: Number(row.leading_zero ?? 0),
      fractional: Number(row.fractional ?? 0),
      huge: Number(row.huge ?? 0),
      boolean: Number(row.boolean ?? 0)
    };
  });
}

function connectionRows(ctx: DuckDBContext): RowsQuery {
  return async (sql) =>
    ((await executeQuery(ctx.connection, sql, {
      format: DUCK_CONST.QUERY_FORMAT.ARRAY
    })) ?? []) as Record<string, unknown>[];
}

async function withRegisteredWorkbook<T>(
  ctx: DuckDBContext,
  file: File,
  action: (path: string) => Promise<T>
): Promise<T> {
  await ensureExtension(ctx, 'excel');
  await registerFiles(ctx.db, ctx.registered_files, [file]);
  const path = (file as FileWithId).id;
  try {
    return await action(path);
  } finally {
    await dropRegisteredFile(ctx.db, ctx.registered_files, path);
  }
}

export async function previewXlsx(
  ctx: DuckDBContext,
  file: File,
  sheet: string
): Promise<XlsxPreview> {
  return withRegisteredWorkbook(ctx, file, (path) =>
    queryXlsxPreview(connectionRows(ctx), path, sheet)
  );
}

export async function readXlsx(
  ctx: DuckDBContext,
  file: File,
  options: XlsxTableOptions & { tablename: string }
): Promise<string> {
  const { tablename } = options;
  await withRegisteredWorkbook(ctx, file, (path) =>
    runInTransaction(
      ctx.connection,
      async () => {
        await buildXlsxTable(connectionRows(ctx), path, tablename, options);
        await promoteImportedTextDates(ctx.connection, tablename);
        await addRowId(ctx.connection, tablename);
      },
      'read_xlsx'
    )
  );
  ctx.loaded_files.set(tablename, file.name);
  markTableMutated(ctx, tablename);
  return tablename;
}
