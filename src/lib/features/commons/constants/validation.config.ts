import { FileType } from '../types/create-project.types';

interface StorageLimits {
  maxFileSize: number;
  warningFileSize: number;
  maxProjectSize: number;
  maxStorageSize: number;
  maxTotalFileSize: number;
  maxFileCount: number;
}

// Sources reach DuckDB as file handles, so these bound DuckDB WASM memory, not
// the JS heap. Geometry formats are bounded by vertex count rather than bytes.
export const FILE_SIZE_LIMITS: Record<FileType, number> = {
  [FileType.CSV]: 400 * 1024 * 1024,
  [FileType.TSV]: 400 * 1024 * 1024,
  // A worksheet inflates about tenfold when DuckDB reads its XML.
  [FileType.XLSX]: 50 * 1024 * 1024,
  [FileType.GEOJSON]: 250 * 1024 * 1024,
  [FileType.SHAPEFILE]: 200 * 1024 * 1024,
  [FileType.GEOPACKAGE]: 200 * 1024 * 1024,
  [FileType.GEOPARQUET]: 200 * 1024 * 1024,
  [FileType.KML]: 150 * 1024 * 1024,
  [FileType.KMZ]: 150 * 1024 * 1024,
  [FileType.GPX]: 150 * 1024 * 1024,
  [FileType.ZIP]: 100 * 1024 * 1024,
  [FileType.UNKNOWN]: 100 * 1024 * 1024
};

/** Longest project name kept; a longer one is cut and the cut announced. */
export const PROJECT_NAME_MAX_LENGTH = 255;

export const STORAGE_LIMITS: StorageLimits = {
  maxFileSize: 400 * 1024 * 1024,
  warningFileSize: 120 * 1024 * 1024,
  maxProjectSize: 150 * 1024 * 1024,
  maxStorageSize: 500 * 1024 * 1024,
  maxTotalFileSize: 400 * 1024 * 1024,
  maxFileCount: 20
};

// Byte size says nothing about row count once a format is compressed: a 13 MB
// Parquet holds what a 374 MB CSV would, so volume is gated on rows too.
// Long-format prototype: the cap is lifted so full INSEE Melodi files
// (2 to 4 million rows) can be tested before a level is chosen.
export const IMPORT_ROW_LIMITS = {
  WARNING: 250_000,
  MAX: 50_000_000
} as const;

// Measured in Chrome on 161-vertex polygons: 6.4 M vertices render, 9.7 M
// exhaust DuckDB WASM memory while the layer streams.
export const IMPORT_VERTEX_LIMITS = {
  WARNING: 5_000_000
} as const;

export const FILE_VALIDATION_INSPECTION = {
  CSV_LARGE_WARNING_SIZE_BYTES: 10 * 1024 * 1024,
  GEOJSON_LARGE_WARNING_SIZE_BYTES: 20 * 1024 * 1024,
  CSV_SAMPLE_LINE_COUNT: 10,
  GEOJSON_PARSE_SIZE_LIMIT_BYTES: 1024 * 1024,
  SHAPEFILE_MIN_SIZE_BYTES: 100,
  GEOPACKAGE_MIN_SIZE_BYTES: 1024,
  GEOPACKAGE_SUSPICIOUS_SMALL_SIZE_BYTES: 10 * 1024,
  // Leading "PAR1", 4-byte footer length, trailing "PAR1": the smallest
  // structurally possible Parquet file. A one-row tabular Parquet is ~300 B.
  PARQUET_MIN_SIZE_BYTES: 12,
  HEADER_READ_BYTES: 512,
  MAGIC_NUMBER_BYTES: 8,
  SHP_MAGIC_NUMBER: 0x0000270a,
  UTF8_BOM_BYTES: [0xef, 0xbb, 0xbf] as readonly number[],
  DBF_VALID_VERSIONS: [0x03, 0x83, 0x8b, 0xcb, 0xf5, 0xfb] as readonly number[]
} as const;

export function getMaxFileSizeForType(fileType: FileType): number {
  return FILE_SIZE_LIMITS[fileType] ?? STORAGE_LIMITS.maxFileSize;
}

export function getWarningFileSizeForType(fileType: FileType): number {
  return Math.floor(getMaxFileSizeForType(fileType) * 0.8);
}
