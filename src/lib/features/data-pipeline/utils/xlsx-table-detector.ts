import { NULL_VALUE_TOKENS } from '$lib/features/commons/constants/detection.constants';
import type { XlsxPreviewCell } from '$lib/features/duckdb';

export interface XlsxTableLayout {
  /** Sheet row of the header, or of the first data row without a header. */
  headerRow: number;
  hasHeader: boolean;
  /** Sheet row of the first data row: unit or code rows under the header are skipped. */
  dataRow: number;
  firstColumn: number;
  lastColumn: number;
  /** One name per column from firstColumn to lastColumn, unique. */
  columnNames: string[];
}

const NUMBER_PATTERN = /^[+-]?(\d+([.,]\d+)?|[.,]\d+)([eE][+-]?\d+)?%?$/;
const YEAR_MIN = 1800;
const YEAR_MAX = 2100;
const DENSE_ROW_RATIO = 0.5;
const MISSING_TOKENS: ReadonlySet<string> = new Set(NULL_VALUE_TOKENS);

interface PreviewRow {
  row: number;
  cells: Map<number, string>;
}

/**
 * A number that is not a plausible year: header rows of yearly series are
 * made of years, data rows are not.
 */
function isValueLike(value: string): boolean {
  const trimmed = value.trim();
  if (!NUMBER_PATTERN.test(trimmed)) return false;
  const year = Number(trimmed);
  return !(Number.isInteger(year) && year >= YEAR_MIN && year <= YEAR_MAX);
}

function groupRows(cells: readonly XlsxPreviewCell[]): PreviewRow[] {
  const rows = new Map<number, Map<number, string>>();
  for (const cell of cells) {
    if (cell.value.trim() === '') continue;
    let row = rows.get(cell.row);
    if (!row) {
      row = new Map();
      rows.set(cell.row, row);
    }
    row.set(cell.column, cell.value);
  }
  return [...rows.entries()]
    .sort(([a], [b]) => a - b)
    .map(([row, rowCells]) => ({ row, cells: rowCells }));
}

export function cleanHeaderName(value: string | undefined): string {
  return (value ?? '').replace(/\s+/g, ' ').trim();
}

function fillForward(
  row: PreviewRow | undefined,
  firstColumn: number,
  lastColumn: number
): string[] {
  const labels: string[] = [];
  let current = '';
  for (let column = firstColumn; column <= lastColumn; column++) {
    const value = cleanHeaderName(row?.cells.get(column));
    if (value) current = value;
    labels.push(current);
  }
  return labels;
}

function buildColumnNames(
  header: PreviewRow | undefined,
  group: PreviewRow | undefined,
  firstColumn: number,
  lastColumn: number
): string[] {
  const raw: string[] = [];
  for (let column = firstColumn; column <= lastColumn; column++) {
    raw.push(cleanHeaderName(header?.cells.get(column)));
  }

  // A repeated name under a merged group header (« 2020 » under « Hommes »
  // and « Femmes ») takes the group label as a prefix.
  const occurrences = new Map<string, number>();
  for (const name of raw) {
    if (name) occurrences.set(name, (occurrences.get(name) ?? 0) + 1);
  }
  const groups = fillForward(group, firstColumn, lastColumn);
  const prefixed = raw.map((name, index) =>
    name && (occurrences.get(name) ?? 0) > 1 && groups[index]
      ? `${groups[index]} ${name}`
      : name
  );

  const used = new Set<string>();
  return prefixed.map((name, index) => {
    const base = name || `column${index + 1}`;
    let unique = base;
    let suffix = 2;
    while (used.has(unique.toLowerCase())) {
      unique = `${base}_${suffix++}`;
    }
    used.add(unique.toLowerCase());
    return unique;
  });
}

/**
 * Finds the table of a sheet from its first rows: the widest run of rows is
 * the table, title and notes above it are skipped, and the header is the
 * fullest all-text row before the first row holding values.
 */
export function detectXlsxTable(
  cells: readonly XlsxPreviewCell[],
  chosen?: { headerRow: number; hasHeader: boolean }
): XlsxTableLayout | null {
  const rows = groupRows(cells);
  if (rows.length === 0) return null;

  if (chosen) {
    const index = rows.findIndex((row) => row.row >= chosen.headerRow);
    if (index === -1) return null;
    if (rows[index].row !== chosen.headerRow) {
      // A blank row chosen as the start: the table begins at the next one.
      return layoutFrom(rows, rows[index], index, false);
    }
    return layoutFrom(rows, rows[index], index, chosen.hasHeader);
  }

  const widest = Math.max(...rows.map((row) => row.cells.size));
  const denseThreshold =
    widest === 1 ? 1 : Math.max(2, Math.ceil(widest * DENSE_ROW_RATIO));
  const firstDense = rows.findIndex((row) => row.cells.size >= denseThreshold);
  const tableRows = rows.slice(firstDense);

  const firstValueIndex = tableRows.findIndex((row) =>
    [...row.cells.values()].some(isValueLike)
  );
  const textRows =
    firstValueIndex === -1 ? tableRows : tableRows.slice(0, firstValueIndex);

  let headerIndex = -1;
  textRows.forEach((row, index) => {
    if (
      row.cells.size >= denseThreshold &&
      (headerIndex === -1 || row.cells.size > textRows[headerIndex].cells.size)
    ) {
      headerIndex = index;
    }
  });

  if (headerIndex === -1 && firstDense > 0) {
    // A header narrower than the data (blank labels over the first columns)
    // sits just above the first dense row.
    const above = rows[firstDense - 1];
    const isTextOnly = ![...above.cells.values()].some(isValueLike);
    if (
      isTextOnly &&
      above.cells.size >= 2 &&
      above.row === rows[firstDense].row - 1
    ) {
      return layoutFrom(rows, above, firstDense - 1, true);
    }
  }

  if (headerIndex === -1) {
    return layoutFrom(rows, tableRows[0], firstDense, false);
  }
  return layoutFrom(
    rows,
    tableRows[headerIndex],
    firstDense + headerIndex,
    true
  );
}

/**
 * The first row after the header that is not a header continuation. A unit
 * row (« en euros ») or a row of variable codes (« P22_POP ») puts text in
 * the columns that hold numbers further down; a data row with missing values
 * leaves them empty.
 */
function findDataIndex(rows: PreviewRow[], headerIndex: number): number {
  const start = headerIndex + 1;
  const valueIndex = rows.findIndex(
    (row, index) => index >= start && [...row.cells.values()].some(isValueLike)
  );
  if (valueIndex <= start) return start;

  const numericColumns = new Set<number>();
  for (const row of rows.slice(valueIndex)) {
    for (const [column, value] of row.cells) {
      if (isValueLike(value)) numericColumns.add(column);
    }
  }
  const isContinuation = (row: PreviewRow) =>
    [...row.cells].some(
      ([column, value]) =>
        numericColumns.has(column) && !MISSING_TOKENS.has(value.trim())
    );
  let index = start;
  while (index < valueIndex && isContinuation(rows[index])) index++;
  return index;
}

function layoutFrom(
  rows: PreviewRow[],
  header: PreviewRow,
  headerIndex: number,
  hasHeader: boolean
): XlsxTableLayout {
  const dataIndex = hasHeader ? findDataIndex(rows, headerIndex) : headerIndex;
  const dataRow =
    rows[dataIndex]?.row ?? (hasHeader ? header.row + 1 : header.row);
  const body = rows.slice(headerIndex);
  let firstColumn = Infinity;
  let lastColumn = -Infinity;
  for (const row of body) {
    for (const column of row.cells.keys()) {
      firstColumn = Math.min(firstColumn, column);
      lastColumn = Math.max(lastColumn, column);
    }
  }

  const previous = rows[headerIndex - 1];
  const group =
    hasHeader && previous && previous.row === header.row - 1
      ? previous
      : undefined;

  return {
    headerRow: header.row,
    hasHeader,
    dataRow,
    firstColumn,
    lastColumn,
    columnNames: hasHeader
      ? buildColumnNames(header, group, firstColumn, lastColumn)
      : buildColumnNames(undefined, undefined, firstColumn, lastColumn)
  };
}
