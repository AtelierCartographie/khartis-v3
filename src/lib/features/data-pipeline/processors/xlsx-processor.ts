import { ParseError } from '$lib/features/commons/pipeline.errors';
import { FileType } from '$lib/features/commons/utils/file-import.utils';
import { showInfo } from '$lib/features/commons/utils/notification.utils.svelte';
import { Duck } from '$lib/features/duckdb';
import * as m from '$lib/paraglide/messages';
import { normalizeFormattedNumericColumns } from '../operations/tabular-numeric-normalization';
import type { SpreadsheetImportOptions } from '../types';

import { detectXlsxTable } from '../utils/xlsx-table-detector';
import {
  detectXlsxContainer,
  pickDefaultSheet,
  readXlsxWorkbook,
  type XlsxWorkbookInfo
} from '../utils/xlsx-workbook';

/** A sheet to read; without a header row, the header is detected. */
export type SpreadsheetReadChoice = Pick<SpreadsheetImportOptions, 'sheet'> &
  Partial<Pick<SpreadsheetImportOptions, 'headerRow' | 'hasHeader'>>;

/** Lists the worksheets, refusing a legacy or encrypted file up front. */
export async function readWorkbookSheets(
  file: File
): Promise<XlsxWorkbookInfo> {
  const container = await detectXlsxContainer(file);
  if (container === 'ole') {
    throw new ParseError(m.pipeline_error_xlsx_legacy(), FileType.XLSX, {
      fileName: file.name
    });
  }
  let workbook: XlsxWorkbookInfo;
  try {
    if (container !== 'zip') throw new Error('Not a zip container');
    workbook = await readXlsxWorkbook(file);
  } catch (error) {
    throw new ParseError(m.pipeline_error_file_unreadable(), FileType.XLSX, {
      fileName: file.name,
      error: String(error)
    });
  }
  if (workbook.sheets.length === 0) {
    throw new ParseError(m.pipeline_error_xlsx_no_sheet(), FileType.XLSX, {
      fileName: file.name
    });
  }
  return workbook;
}

/**
 * Reads one worksheet into `tableName`: the chosen one, else the visible
 * sheet holding the most data, with its header row detected unless chosen.
 */
export async function readXlsxIntoTable(
  file: File,
  tableName: string,
  chosen: SpreadsheetReadChoice | undefined,
  options: { announceSheets?: boolean } = {}
): Promise<SpreadsheetImportOptions> {
  const workbook = await readWorkbookSheets(file);
  const sheet =
    workbook.sheets.find((candidate) => candidate.name === chosen?.sheet) ??
    pickDefaultSheet(workbook) ??
    workbook.sheets[0];

  const preview = await Duck.preview_xlsx(file, sheet.name);
  const chosenHeaderRow =
    chosen?.sheet === sheet.name ? chosen.headerRow : undefined;
  const layout = detectXlsxTable(
    preview.cells,
    chosenHeaderRow === undefined
      ? undefined
      : { headerRow: chosenHeaderRow, hasHeader: chosen?.hasHeader ?? true }
  );
  if (!layout) {
    throw new ParseError(
      m.pipeline_error_xlsx_empty_sheet({ sheet: sheet.name }),
      FileType.XLSX,
      { fileName: file.name, sheet: sheet.name }
    );
  }

  await Duck.read_xlsx(file, {
    tablename: tableName,
    sheet: sheet.name,
    firstRow: layout.dataRow,
    lastRow: preview.lastRow,
    firstColumn: layout.firstColumn,
    lastColumn: layout.lastColumn,
    columnNames: layout.columnNames,
    date1904: workbook.date1904
  });
  // Numbers typed as text in a cell (« 1 234,5 ») are not Excel numbers.
  await normalizeFormattedNumericColumns(tableName, Duck);

  const visibleSheets = workbook.sheets.filter((other) => !other.hidden);
  if (options.announceSheets && visibleSheets.length > 1) {
    showInfo(
      m.info_xlsx_sheet_imported_title({ sheet: sheet.name }),
      m.info_xlsx_sheet_imported_message({
        count: String(visibleSheets.length)
      })
    );
  }

  return {
    sheet: sheet.name,
    headerRow: layout.headerRow,
    hasHeader: layout.hasHeader
  };
}
