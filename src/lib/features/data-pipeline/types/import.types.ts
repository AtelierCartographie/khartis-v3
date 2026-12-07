import type { AssetRef } from '$lib/features/commons/types/create-project.types';
import type { FileFormatEnum } from '../types';

export interface CsvImportOptions {
  header: boolean;
  decimalSeparator: string;
  thousandsSeparator?: string;
  delimiter?: string;
}

/** Worksheet and header row of an .xlsx source, replayed on reload. */
export interface SpreadsheetImportOptions {
  sheet: string;
  /** Sheet row of the header (1-based), or of the first row without one. */
  headerRow: number;
  hasHeader: boolean;
}

export interface DatasetMetadata {
  processedAt: Date;
  fileType: string;
  parserUsed: string;
  processingDuration?: number;
  transformations?: string[];
  csvOptions?: CsvImportOptions;
  spreadsheetOptions?: SpreadsheetImportOptions;
}

export type FileFormat = `${FileFormatEnum}`;

export interface UploadedFilePayload {
  id: string;
  name: string;
  size: number;
  type: string;
  datasetId?: string;
  fileType?: string;
  relatedFileObjects?: File[];
  assetRef?: AssetRef;
  companionAssetRefs?: AssetRef[];
  csvOptions?: CsvImportOptions;
  spreadsheetOptions?: SpreadsheetImportOptions;
}

export type FileInfo = Pick<File, 'name' | 'size' | 'type'>;
