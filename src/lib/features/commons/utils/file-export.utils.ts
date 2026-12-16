import type { ProcessedDataset } from '$lib/features/data-pipeline';
import { Duck, initDuckDB } from '$lib/features/duckdb';
import * as m from '$lib/paraglide/messages';
import { bigIntReplacer } from './clone.utils';
import { generateFilename } from './string.utils';
import { MIME } from '../constants';
import {
  INTERNAL_COLUMN,
  JOINED_BASEMAP_COLUMNS
} from '../constants/data.constants';
import { isDatasetGeometryColumn } from './geometry-column.utils';
import { isGeometryColumnType } from '$lib/features/duckdb/utils/geometry-column.utils';
import {
  DataValidationError,
  DuckDBError
} from '$lib/features/commons/pipeline.errors';
import {
  sqlIdentifier,
  sqlString,
  sqlTempName
} from '$lib/features/commons/utils/sql.utils';

// Deliberate: without the BOM, Excel reads UTF-8 CSV as ANSI and garbles accents.
const CSV_BOM = '\uFEFF';
const CSV_MIME_TYPE_UTF8 = `${MIME.CSV};charset=utf-8`;
const DOWNLOAD_URL_REVOKE_DELAY_MS = 30000;
const SOURCE_DATASET_COLUMN = '_source_dataset';
const INTERNAL_ROW_COLUMNS = new Set<string>([
  INTERNAL_COLUMN.ID,
  INTERNAL_COLUMN.FEATURE_ID
]);

export const generateExportFilename = generateFilename;

export async function exportToCsv(
  data: Record<string, unknown>[] | string,
  headers?: string[]
): Promise<Blob> {
  if (typeof data === 'string') {
    const tableName = data;

    await initDuckDB();
    if (!Duck) {
      throw new DuckDBError(m.error_duckdb_not_initialized());
    }

    const csvString = await Duck.copy_to_csv_as_string(tableName, {
      delimiter: ',',
      header: true
    });

    return new Blob([CSV_BOM + csvString], { type: CSV_MIME_TYPE_UTF8 });
  }

  const rows = data as Record<string, unknown>[];
  const fields = headers || (rows.length > 0 ? Object.keys(rows[0]) : []);

  const csvRows: string[] = [];

  csvRows.push(fields.map(escapeCSVField).join(','));

  for (const row of rows) {
    const values = fields.map((field) => {
      const value = row[field];
      return escapeCSVField(value);
    });
    csvRows.push(values.join(','));
  }

  const csv = csvRows.join('\n');
  return new Blob([CSV_BOM + csv], { type: CSV_MIME_TYPE_UTF8 });
}

function escapeCSVField(value: unknown): string {
  if (value === null || value === undefined) {
    return '';
  }

  const str = String(value);

  if (
    str.includes(',') ||
    str.includes('"') ||
    str.includes('\n') ||
    str.includes('\r')
  ) {
    return `"${str.replace(/"/g, '""')}"`;
  }

  return str;
}

export async function exportDatasetToCsv(
  dataset: ProcessedDataset
): Promise<Blob> {
  if (dataset.duckdbTableName) {
    await initDuckDB();
    if (!Duck) {
      throw new DuckDBError(m.error_duckdb_not_initialized());
    }

    const viewName = sqlTempName('export_view');
    const nonGeomColumnNames = await getDuckDbExportableColumnNames(dataset);
    if (nonGeomColumnNames.length === 0) {
      throw new DataValidationError(m.error_no_valid_data_export(), 'columns', {
        datasetId: dataset.id,
        format: 'csv'
      });
    }

    const nonGeomColumns = nonGeomColumnNames.map(sqlIdentifier).join(', ');

    try {
      await Duck.query(`
        CREATE TEMPORARY VIEW ${sqlIdentifier(viewName)} AS
        SELECT ${nonGeomColumns} FROM ${sqlIdentifier(dataset.duckdbTableName!)}
      `);

      const blob = await exportToCsv(viewName);

      await Duck.query(`DROP VIEW IF EXISTS ${sqlIdentifier(viewName)}`);

      return blob;
    } catch (error) {
      if (Duck) {
        await Duck.query(
          `DROP VIEW IF EXISTS ${sqlIdentifier(viewName)}`
        ).catch(() => {});
      }
      throw error;
    }
  }

  throw new DataValidationError(m.error_no_valid_data_export(), 'columns', {
    datasetId: dataset.id,
    format: 'csv'
  });
}

/** The columns a data export writes: neither internal row ids nor geometry. */
export function getExportableColumnNames(dataset: ProcessedDataset): string[] {
  return dataset.columns
    .filter(
      (col) =>
        !INTERNAL_ROW_COLUMNS.has(col.name) &&
        !isDatasetGeometryColumn(dataset, col)
    )
    .map((col) => col.name);
}

async function getDuckDbExportableColumnNames(
  dataset: ProcessedDataset
): Promise<string[]> {
  if (!dataset.duckdbTableName || !Duck) {
    return getExportableColumnNames(dataset);
  }

  const tableInfo = await Duck.describe_table(dataset.duckdbTableName);
  const datasetColumns = new Map(
    dataset.columns.map((column) => [column.name, column])
  );
  const joinedBasemapColumns = new Set<string>(JOINED_BASEMAP_COLUMNS);

  return tableInfo.name.filter((columnName, index) => {
    if (
      joinedBasemapColumns.has(columnName) ||
      INTERNAL_ROW_COLUMNS.has(columnName)
    ) {
      return false;
    }

    const columnType = String(tableInfo.type[index] ?? '').toUpperCase();
    if (isGeometryColumnType(columnType)) {
      return false;
    }

    const datasetColumn = datasetColumns.get(columnName);
    return !datasetColumn || !isDatasetGeometryColumn(dataset, datasetColumn);
  });
}

function resolveSourceDatasetColumnName(columnNames: string[]): string {
  const usedNames = new Set(columnNames.map((name) => name.toLowerCase()));
  if (!usedNames.has(SOURCE_DATASET_COLUMN)) {
    return SOURCE_DATASET_COLUMN;
  }

  let index = 2;
  let candidate = `${SOURCE_DATASET_COLUMN}_${index}`;
  while (usedNames.has(candidate.toLowerCase())) {
    index += 1;
    candidate = `${SOURCE_DATASET_COLUMN}_${index}`;
  }
  return candidate;
}

function buildAlignedUnionSelect(
  dataset: ProcessedDataset,
  allHeaders: string[],
  sourceDatasetColumn: string,
  exportableColumns: ReadonlySet<string>
): string {
  const selectColumns = allHeaders.map((columnName) => {
    return exportableColumns.has(columnName)
      ? sqlIdentifier(columnName)
      : `NULL AS ${sqlIdentifier(columnName)}`;
  });

  const selectList = [
    ...selectColumns,
    `${sqlString(dataset.name)} as ${sqlIdentifier(sourceDatasetColumn)}`
  ];

  return `SELECT ${selectList.join(', ')} FROM ${sqlIdentifier(dataset.duckdbTableName!)}`;
}

/** A feature of the GeoJSON export, its properties in column order. */
interface GeoJsonExportFeature {
  geometry: unknown;
  properties: Array<[string, unknown]>;
}

function toJson(value: unknown): string {
  return JSON.stringify(value, bigIntReplacer) ?? 'null';
}

// Written by hand: JSON.stringify lists the keys that read as integers
// (« 2020 ») before the others, and the properties follow the columns. One
// feature per line, as GDAL writes it.
function writeFeatureCollection(features: GeoJsonExportFeature[]): Blob {
  const parts = ['{"type":"FeatureCollection","features":[\n'];
  features.forEach(({ geometry, properties }, index) => {
    const members = properties
      .filter(([, value]) => value !== undefined)
      .map(([name, value]) => `${JSON.stringify(name)}:${toJson(value)}`);
    parts.push(
      index === 0 ? '' : ',\n',
      `{"type":"Feature","geometry":${toJson(geometry)},"properties":{${members.join(',')}}}`
    );
  });
  parts.push('\n]}\n');
  return new Blob(parts, { type: MIME.GEOJSON });
}

/** A dataset with its rows read from DuckDB, geometry parsed as GeoJSON. */
export type GeoJsonExportDataset = ProcessedDataset & {
  rows?: Record<string, unknown>[];
};

export async function exportProcessedDatasets(
  datasets: GeoJsonExportDataset[],
  format: 'csv' | 'geojson'
): Promise<Blob> {
  if (datasets.length === 0) {
    throw new DataValidationError(m.error_no_datasets_to_export(), 'datasets', {
      format
    });
  }

  if (format === 'csv') {
    if (datasets.length === 1) {
      return exportDatasetToCsv(datasets[0]);
    }

    const haveDuckDBTables = datasets.every((d) => d.duckdbTableName);

    if (haveDuckDBTables) {
      await initDuckDB();
      if (!Duck) {
        throw new DuckDBError(m.error_duckdb_not_initialized());
      }

      const unionViewName = sqlTempName('export_union');

      try {
        const exportableColumnsByDataset = await Promise.all(
          datasets.map(getDuckDbExportableColumnNames)
        );
        const allHeaders = Array.from(
          new Set(exportableColumnsByDataset.flat())
        );
        const sourceDatasetColumn = resolveSourceDatasetColumnName(allHeaders);
        const unionParts = datasets.map((dataset, index) => {
          return buildAlignedUnionSelect(
            dataset,
            allHeaders,
            sourceDatasetColumn,
            new Set(exportableColumnsByDataset[index])
          );
        });

        const unionQuery = `
          CREATE TEMPORARY VIEW ${sqlIdentifier(unionViewName)} AS
          ${unionParts.join(' UNION ALL ')}
        `;

        await Duck.query(unionQuery);
        const blob = await exportToCsv(unionViewName);
        await Duck.query(`DROP VIEW IF EXISTS ${sqlIdentifier(unionViewName)}`);

        return blob;
      } catch (error) {
        if (Duck) {
          await Duck.query(
            `DROP VIEW IF EXISTS ${sqlIdentifier(unionViewName)}`
          ).catch(() => {});
        }
        throw error;
      }
    }

    throw new DataValidationError(m.error_no_valid_data_export(), 'columns', {
      format
    });
  }

  const allFeatures: GeoJsonExportFeature[] = [];
  const allPropertyColumns = Array.from(
    new Set(datasets.flatMap(getExportableColumnNames))
  );
  const sourceDatasetColumn =
    resolveSourceDatasetColumnName(allPropertyColumns);

  for (const dataset of datasets) {
    if (!dataset.geometry && !dataset.analysis.hasGeoData) {
      continue;
    }

    const geometryColumn = dataset.columns.find((col) =>
      isDatasetGeometryColumn(dataset, col)
    );
    const columnNames = getExportableColumnNames(dataset);
    (dataset.rows ?? []).forEach((row) => {
      const properties = columnNames.map((columnName): [string, unknown] => [
        columnName,
        row[columnName]
      ]);
      // As in the CSV export, only a merge of several datasets names its source.
      if (datasets.length > 1) {
        properties.push([sourceDatasetColumn, dataset.name]);
      }

      allFeatures.push({
        geometry: geometryColumn
          ? normalizeGeoJsonGeometry(row[geometryColumn.name])
          : null,
        properties
      });
    });
  }

  if (allFeatures.length === 0) {
    throw new DataValidationError(
      m.error_no_geometric_data_export(),
      'geometry',
      { format: 'geojson' }
    );
  }

  return writeFeatureCollection(allFeatures);
}

function isGeoJsonGeometryValue(value: unknown): boolean {
  if (!value || typeof value !== 'object') {
    return false;
  }

  const geometry = value as { type?: unknown; coordinates?: unknown };
  return (
    typeof geometry.type === 'string' && Array.isArray(geometry.coordinates)
  );
}

function normalizeGeoJsonGeometry(value: unknown): unknown {
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return isGeoJsonGeometryValue(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  return isGeoJsonGeometryValue(value) ? value : null;
}

export function downloadFile(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();

  window.setTimeout(() => {
    a.remove();
    URL.revokeObjectURL(url);
  }, DOWNLOAD_URL_REVOKE_DELAY_MS);
}
