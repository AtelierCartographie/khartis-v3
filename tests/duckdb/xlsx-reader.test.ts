import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  buildXlsxTable,
  queryXlsxPreview
} from '$lib/features/duckdb/io/xlsx-reader';
import type { RowsQuery } from '$lib/features/duckdb/io/text-dates';
import { detectXlsxTable } from '$lib/features/data-pipeline/utils/xlsx-table-detector';
import {
  pickDefaultSheet,
  readXlsxWorkbook
} from '$lib/features/data-pipeline/utils/xlsx-workbook';
import {
  createTestInstance,
  destroyTestInstance,
  query,
  run,
  type TestDuckDB
} from '../pipeline/duckdb-node-helper';

const FIXTURES = resolve(__dirname, '../../tests-datasets/xlsx');

let db: TestDuckDB;
const rows: RowsQuery = (sql) =>
  query(db, sql) as Promise<Record<string, unknown>[]>;

function fixture(name: string): string {
  return resolve(FIXTURES, name);
}

async function workbook(name: string) {
  return readXlsxWorkbook(new Blob([await readFile(fixture(name))]));
}

async function importSheet(name: string, table: string, sheet?: string) {
  const info = await workbook(name);
  const sheetName = sheet ?? pickDefaultSheet(info)!.name;
  const preview = await queryXlsxPreview(rows, fixture(name), sheetName);
  const layout = detectXlsxTable(preview.cells)!;
  await buildXlsxTable(rows, fixture(name), table, {
    sheet: sheetName,
    firstRow: layout.dataRow,
    lastRow: preview.lastRow,
    firstColumn: layout.firstColumn,
    lastColumn: layout.lastColumn,
    columnNames: layout.columnNames,
    date1904: info.date1904
  });
  return { info, layout, preview };
}

async function columnTypes(table: string): Promise<Record<string, string>> {
  const result = await query(
    db,
    `SELECT column_name, data_type FROM information_schema.columns WHERE table_name = '${table}' ORDER BY ordinal_position`
  );
  return Object.fromEntries(
    result.map((row) => [String(row.column_name), String(row.data_type)])
  );
}

beforeAll(async () => {
  db = await createTestInstance();
  await run(db, 'LOAD excel;');
});

afterAll(async () => {
  await destroyTestInstance(db);
});

describe('xlsx workbook', () => {
  it('should open the largest visible worksheet when the workbook has several or hidden ones', async () => {
    const info = await workbook('insee-titles-notes-multisheet.xlsx');
    expect(info.sheets.map((sheet) => sheet.name)).toEqual([
      'Notes',
      'Données communes',
      'Méta'
    ]);
    expect(pickDefaultSheet(info)?.name).toBe('Données communes');

    const hidden = await workbook('cell-types-hidden-sheet.xlsx');
    expect(hidden.sheets).toMatchObject([
      { name: 'Hidden', hidden: true },
      { name: 'Data', hidden: false }
    ]);
    expect(pickDefaultSheet(hidden)?.name).toBe('Data');
  });
});

describe('xlsx table import', () => {
  it('should skip title rows and keep codes as text when the header sits under a group header', async () => {
    const { layout } = await importSheet(
      'insee-titles-notes-multisheet.xlsx',
      'insee'
    );
    expect(layout.headerRow).toBe(5);
    expect(await columnTypes('insee')).toEqual({
      CODGEO: 'VARCHAR',
      'Libellé commune': 'VARCHAR',
      Municipale: 'BIGINT',
      Totale: 'BIGINT',
      'Date maj': 'DATE',
      Densité: 'DOUBLE'
    });
    const result = await query(
      db,
      `SELECT CODGEO, "Date maj"::VARCHAR AS d, "Densité" AS density FROM insee ORDER BY CODGEO`
    );
    expect(result).toEqual([
      { CODGEO: '01001', d: '2023-03-15', density: 416 },
      { CODGEO: '01002', d: '2023-03-16', density: 133.5 },
      { CODGEO: '2A004', d: '2023-03-17', density: null },
      { CODGEO: '75056', d: '2023-03-18', density: 1066555.5 }
    ]);
  });

  it('should skip a unit row and trailing notes and read statistical markers as missing', async () => {
    const { layout } = await importSheet(
      'statistical-layouts.xlsx',
      'stats',
      'Indicateur'
    );
    expect(layout).toMatchObject({ headerRow: 3, dataRow: 5 });
    expect(await columnTypes('stats')).toEqual({
      Code: 'VARCHAR',
      Libellé: 'VARCHAR',
      Revenu: 'DOUBLE',
      Part: 'DOUBLE',
      Effectif: 'BIGINT'
    });
    const result = await query(
      db,
      `SELECT Code, Revenu, Part, Effectif::INTEGER AS n FROM stats ORDER BY Code`
    );
    expect(result).toEqual([
      { Code: '01001', Revenu: 21500, Part: 12.5, n: 300 },
      { Code: '2A004', Revenu: null, Part: null, n: 250 },
      { Code: '75056', Revenu: 30100.5, Part: 8.25, n: null }
    ]);
  });

  it('should read every column when a sheet is wider than the first preview window', async () => {
    await importSheet('statistical-layouts.xlsx', 'wide', 'Large');
    const types = await columnTypes('wide');
    expect(Object.keys(types)).toHaveLength(730);
    expect(types.v730).toBe('BIGINT');
  });

  it('should keep a later text value when a column starts with a number', async () => {
    await importSheet('cell-types-hidden-sheet.xlsx', 'edge');
    const types = await columnTypes('edge');
    expect(types).toMatchObject({
      code: 'VARCHAR',
      ok: 'BOOLEAN',
      err: 'BIGINT',
      pct: 'DOUBLE',
      big: 'DOUBLE',
      dt: 'TIMESTAMP'
    });
    const result = await query(
      db,
      `SELECT code, err::INTEGER AS err, dt::VARCHAR AS dt FROM edge ORDER BY code`
    );
    // The footnote below the blank row is not a data row; #DIV/0! is missing.
    expect(result).toEqual([
      { code: '1001', err: null, dt: '2023-03-15 12:00:00' },
      { code: '2A004', err: 3, dt: '2023-03-16 00:00:00' }
    ]);
  });
});
