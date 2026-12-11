import { FileType } from '$lib/features/commons/utils/file-import.utils';
import { ParseError } from '$lib/features/commons/pipeline.errors';
import { LogCategory, logger } from '$lib/features/commons/utils/logger';
import type { FileWithId } from '$lib/features/duckdb';
import { Duck } from '$lib/features/duckdb';
import {
  createCompanionFilesFromAssetRefs,
  createFileFromAssetRef
} from '$lib/features/project-management/services/asset-store.service';
import * as m from '$lib/paraglide/messages';
import { isGeospatialFile } from '../constants';
import { FileFormatEnum } from '../enums';
import { detectFileFormat, generateTableName } from '../core/format-detector';
import { buildDatasetFromDuckTable } from '../operations/analysis';
import { normalizeFormattedNumericColumns } from '../operations/tabular-numeric-normalization';
import { isGpxFile, readGpxIntoTable } from './gpx-processor';
import { readXlsxIntoTable } from './xlsx-processor';
import type {
  CsvImportOptions,
  DatasetResult,
  FileFormat,
  FileInfo,
  SpreadsheetImportOptions,
  UploadedFilePayload
} from '../types';
import { detectCsvHeader } from '../utils/csv-header-detector';
import {
  detectDecimalSeparator,
  readFileHead
} from '../utils/decimal-detector';
import { MIME } from '$lib/features/commons/constants';
import { readGeoParquetMetadataFromDuck } from '$lib/features/map/services/geo-parquet-metadata.service';
import { normalizeGeoParquetTable } from '../operations/geoparquet';
import { normalizeGeometryColumnName } from '../operations/geometry-column';
import {
  assertImportRowCountWithinLimit,
  readParquetRowCount,
  warnOnDenseGeometry,
  warnOnLargeImport
} from '../operations/import-volume';

export interface ProcessFileOptions {
  originalName?: string;
  companionFiles?: File[];
  sourceFileId?: string;
  /** Layer of a multi-layer source; the preferred spatial layer otherwise. */
  layer?: string;
  csvOptions?: CsvImportOptions;
  spreadsheetOptions?: SpreadsheetImportOptions;
  /** A first import by the user, as opposed to a replay of a known file. */
  reportSkippedLines?: boolean;
}

export interface ReadFileIntoTableOptions {
  tableName: string;
  originalName?: string;
  companionFiles?: File[];
  layer?: string;
  csvOptions?: CsvImportOptions;
  spreadsheetOptions?: SpreadsheetImportOptions;
  reportSkippedLines?: boolean;
}

export interface FileTableRead {
  tableName: string;
  fileInfo: FileInfo;
  isGeoFile: boolean;
  format: FileFormat;
  csvOptions?: CsvImportOptions;
  spreadsheetOptions?: SpreadsheetImportOptions;
}

/**
 * Reads a file into a DuckDB table with the readers every import path shares,
 * so a dataset and an imported basemap see the same table for the same file.
 */
export async function readFileIntoTable(
  file: File,
  options: ReadFileIntoTableOptions
): Promise<FileTableRead> {
  const fileInfo: FileInfo = {
    name: options.originalName ?? file.name,
    size: file.size,
    type: file.type
  };
  const { tableName, companionFiles } = options;
  const isGeoFile = isGeospatialFile(fileInfo.name);
  const isShapefile = fileInfo.name.toLowerCase().endsWith('.shp');
  const format = detectFileFormat(fileInfo.name);

  if (isShapefile && (!companionFiles || companionFiles.length === 0)) {
    throw new ParseError(
      m.pipeline_error_shp_standalone(),
      FileType.SHAPEFILE,
      {
        fileName: fileInfo.name
      }
    );
  }

  if (format === FileFormatEnum.XLSX) {
    const spreadsheetOptions = await readXlsxIntoTable(
      file,
      tableName,
      options.spreadsheetOptions,
      { announceSheets: options.reportSkippedLines }
    );
    return {
      tableName,
      fileInfo,
      isGeoFile: false,
      format,
      spreadsheetOptions
    };
  }

  if (isGeoFile && isGpxFile(fileInfo.name)) {
    return {
      tableName: await readGpxIntoTable(file, tableName, fileInfo.name),
      fileInfo,
      isGeoFile: true,
      format
    };
  }

  await registerFilesForDuckDB(file, isShapefile, companionFiles);

  if (isGeoFile) {
    try {
      await Duck.read_geofile(file, {
        tablename: tableName,
        shapefile: isShapefile,
        ...(options.layer ? { layer: options.layer } : {})
      });
      await normalizeGeometryColumnName(tableName, Duck);
      return { tableName, fileInfo, isGeoFile, format };
    } catch (geoReadError) {
      if (!fileInfo.name.toLowerCase().endsWith('.json')) {
        throw geoReadError;
      }
      // A .json defaults to GeoJSON; plain JSON records fall back to a
      // tabular read (team decision on P10).
      try {
        await Duck.read_json_tabular(file, { tablename: tableName });
      } catch {
        throw new ParseError(
          m.pipeline_error_json_unreadable(),
          FileType.GEOJSON,
          { fileName: fileInfo.name, geoReadError: String(geoReadError) }
        );
      }
      return {
        tableName,
        fileInfo,
        isGeoFile: false,
        format: FileFormatEnum.JSON
      };
    }
  }

  await assertParquetVolumeBeforeRead(fileInfo, file);
  const geoParquetMetadata = await readUploadedGeoParquetMetadata(
    fileInfo,
    file
  );
  const csvOptions = await readTabularFile(
    file,
    tableName,
    fileInfo.name,
    options.csvOptions,
    options.reportSkippedLines ?? false
  );
  if (geoParquetMetadata) {
    await normalizeGeoParquetTable(tableName, geoParquetMetadata, Duck);
  }
  if (isParquetFileName(fileInfo.name)) {
    await normalizeGeometryColumnName(
      tableName,
      Duck,
      geoParquetMetadata?.primary_column
    );
  }
  return { tableName, fileInfo, isGeoFile, format, csvOptions };
}

export async function processFileInternal(
  file: File,
  options: ProcessFileOptions = {}
): Promise<DatasetResult> {
  const sourceName = options.originalName ?? file.name;
  const read = await readFileIntoTable(file, {
    tableName: generateTableName(
      options.layer ?? sourceName,
      options.sourceFileId
    ),
    originalName: options.originalName,
    companionFiles: options.companionFiles,
    layer: options.layer,
    csvOptions: options.csvOptions,
    spreadsheetOptions: options.spreadsheetOptions,
    reportSkippedLines: options.reportSkippedLines
  });

  const { dataset, vertexCount } = await buildDatasetFromDuckTable({
    file: read.fileInfo,
    tableName: read.tableName,
    isGeoFile: read.isGeoFile,
    format: read.format
  });

  assertImportRowCountWithinLimit(dataset.rowCount, read.fileInfo.name);
  warnOnLargeImport(dataset.rowCount);
  warnOnDenseGeometry(vertexCount);

  if (read.csvOptions) {
    dataset.metadata.csvOptions = read.csvOptions;
  }
  if (read.spreadsheetOptions) {
    dataset.metadata.spreadsheetOptions = read.spreadsheetOptions;
  }

  return dataset;
}

function isParquetFileName(fileName: string): boolean {
  const lowerFileName = fileName.toLowerCase();
  return (
    lowerFileName.endsWith('.parquet') ||
    lowerFileName.endsWith('.geoparquet') ||
    lowerFileName.endsWith('.gpq')
  );
}

// Parquet compresses hard, so the footer row count is the only volume signal
// available before the whole file is materialized into WASM memory.
async function assertParquetVolumeBeforeRead(
  fileInfo: FileInfo,
  file: File
): Promise<void> {
  if (!isParquetFileName(fileInfo.name)) {
    return;
  }

  const fileId = (file as FileWithId).id;
  if (!fileId) {
    return;
  }

  const rowCount = await readParquetRowCount(Duck, fileId);
  if (rowCount !== null) {
    assertImportRowCountWithinLimit(rowCount, fileInfo.name);
  }
}

async function readUploadedGeoParquetMetadata(fileInfo: FileInfo, file: File) {
  if (!isParquetFileName(fileInfo.name)) {
    return null;
  }

  const fileId = (file as FileWithId).id;
  if (!fileId) {
    return null;
  }

  return readGeoParquetMetadataFromDuck(
    Duck,
    fileId,
    'Failed to read uploaded GeoParquet metadata'
  );
}

async function registerFilesForDuckDB(
  file: File,
  isShapefile: boolean,
  companionFiles?: File[]
): Promise<void> {
  if (isShapefile) {
    const allShapefileFiles = companionFiles?.length
      ? [file, ...companionFiles]
      : [file];
    await Duck.register_files(allShapefileFiles, { shapefile: true });
  } else {
    await Duck.register_files([file]);
  }
}

async function readTabularFile(
  file: File,
  tableName: string,
  fileName: string,
  chosenOptions: CsvImportOptions | undefined,
  reportSkippedLines: boolean
): Promise<CsvImportOptions | undefined> {
  if (isParquetFileName(fileName)) {
    await Duck.read_tabular(file, {
      tablename: tableName,
      format: 'parquet'
    });
    return undefined;
  }

  if (chosenOptions) {
    await Duck.read_tabular(file, {
      tablename: tableName,
      header: chosenOptions.header,
      decimal_separator: chosenOptions.decimalSeparator,
      thousands_separator: chosenOptions.thousandsSeparator,
      delimiter: chosenOptions.delimiter,
      report_skipped_lines: reportSkippedLines
    });
    return chosenOptions;
  }

  // Read file head once, share between decimal and header detection (avoids double file.slice + decode)
  const cachedHead = await readFileHead(file, 20);
  const detection = await detectDecimalSeparator(file, { cachedHead });
  const headerDetection = await detectCsvHeader(file, detection.delimiter, {
    cachedHead
  });

  await Duck.read_tabular(file, {
    tablename: tableName,
    header: headerDetection.hasHeader,
    decimal_separator: detection.separator,
    delimiter: detection.delimiter,
    thousands_separator: detection.thousandsSeparator,
    report_skipped_lines: reportSkippedLines
  });

  await normalizeFormattedNumericColumns(tableName, Duck);

  return {
    header: headerDetection.hasHeader,
    decimalSeparator: detection.separator,
    thousandsSeparator: detection.thousandsSeparator,
    delimiter: detection.delimiter
  };
}

export async function createFileFromUploadContent(
  content: string | ArrayBuffer,
  name: string,
  type: string
): Promise<File> {
  const resolvedType = type || MIME.BINARY;
  if (typeof content === 'string') {
    return new File([content], name, { type: resolvedType });
  }
  const blob = new Blob([content], { type: resolvedType });
  return new File([blob], name, { type: resolvedType });
}

export async function createFileFromUpload(
  uploadedFile: UploadedFilePayload
): Promise<File> {
  if (uploadedFile.assetRef) {
    return createFileFromAssetRef(uploadedFile.assetRef);
  }

  logger.error('Uploaded file has no persisted source', LogCategory.DATA, {
    fileId: uploadedFile.id,
    fileName: uploadedFile.name
  });
  throw new ParseError(
    m.pipeline_error_no_content(),
    uploadedFile.fileType ?? FileType.UNKNOWN,
    {
      fileId: uploadedFile.id,
      fileName: uploadedFile.name
    }
  );
}

export async function createCompanionFilesFromUpload(
  uploadedFile: UploadedFilePayload
): Promise<File[] | undefined> {
  if (!uploadedFile.companionAssetRefs?.length) return undefined;
  return createCompanionFilesFromAssetRefs(uploadedFile.companionAssetRefs);
}
