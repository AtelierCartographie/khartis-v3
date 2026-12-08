export { Duck, initDuckDB } from './duck';
export type { DuckClient } from './duck';
export type {
  XlsxPreview,
  XlsxPreviewCell,
  XlsxTableOptions
} from './io/xlsx-reader';
export { waitForQueryIdle } from './core/query-activity';
export { duckDBOrchestrator } from './orchestrator/orchestrator.svelte';
export type { CoordinateSystemEntry } from './orchestrator/crs-ops';
export { detectGPSColumns, validateGPSColumns } from './orchestrator/gps-ops';
export {
  buildFilterClause,
  buildFilterWhereClause,
  combineFilterClauses
} from './orchestrator/filter-ops';
export type { GPSValidationResult } from './orchestrator/gps-ops';
export type {
  JoinFuzzyPassEstimate,
  JoinTarget,
  JoinTerritoryStatus,
  JoinTerritoryStatusRow
} from './orchestrator/join-ops';
export type {
  LongFormatEntityNames,
  LongFormatLabels,
  LongFormatLevel,
  LongFormatMetadataSource,
  LongFormatModality,
  LongFormatProfile,
  LongFormatRoles,
  LongFormatSelection,
  LongFormatSlicePreview,
  LongFormatVariable
} from './orchestrator/long-format-ops';
export { selectBasemapJoinKeyColumns } from './utils/basemap-join-key-columns.utils';
export type { MissingValueColumn } from './orchestrator/table-data-ops';
export { DuckDBSimplifiedType, RefineOperation } from './types';
export { GEO_CONSTANTS } from './constants';
export {
  buildTableInBackground,
  isBuiltTableFresh,
  isTableBuildPending,
  runTableBuildInBackground,
  waitForTableBuild
} from './operations/background-table-build';
export {
  isGeometryColumnName,
  isGeometryColumnType
} from './utils/geometry-column.utils';
export {
  matchesDuckDBError,
  type DuckDBErrorKind
} from './utils/duckdb-error.utils';
export type {
  AnalysisResult,
  AnalysisResults,
  DataTableFilter,
  DataTableFilterInput,
  DuckDBDataset,
  FileWithId,
  FilterOperator,
  FilterStats,
  GPSBounds,
  SearchStats
} from './types';
