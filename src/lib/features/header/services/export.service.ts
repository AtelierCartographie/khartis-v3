import {
  downloadFile,
  exportProcessedDatasets,
  generateExportFilename,
  getExportableColumnNames,
  type GeoJsonExportDataset
} from '$lib/features/commons/utils/file-export.utils';
import { FILE_EXTENSION_GROUPS } from '$lib/features/commons/constants/file-types.constants';
import { LogCategory, logger } from '$lib/features/commons/utils/logger';
import { m } from '$lib/paraglide/messages';
import { DATA_FORMAT, type DataExportFormat } from '../types';
import { Duck, duckDBOrchestrator, initDuckDB } from '$lib/features/duckdb';
import { basemapService } from '$lib/features/map/services/basemap.service.svelte';
import { parseGeoJsonGeometry } from '$lib/features/map/io/geometry-parser';
import { resolveGPSCoordinateColumns } from '$lib/features/commons/utils/gps-columns.utils';
import type {
  DatasetResult,
  ProcessedDataset
} from '$lib/features/data-pipeline';
import { normalizeDatasets } from '$lib/features/data-pipeline';
import {
  CANONICAL_ID_COLUMN,
  COLUMN_TYPE_GEOMETRY,
  INTERNAL_COLUMN,
  JOINED_BASEMAP_COLUMN,
  JOINED_BASEMAP_COLUMNS
} from '$lib/features/commons/constants/data.constants';
import { isDatasetGeometryColumn } from '$lib/features/commons/utils/geometry-column.utils';
import { projectStore } from '$lib/features/commons/stores/project.store.svelte';
import { datasetsStore } from '$lib/features/commons/stores/datasets.store.svelte';
import { mapInstanceStore } from '$lib/features/commons/stores/map-instance.store.svelte';
import {
  exportGeoPackageLayers,
  type GeoPackageFeatureRow,
  type GeoPackageLayerExportOptions
} from '$lib/features/commons/utils/geopackage-export.utils';
import { normalizeProj4CrsCode } from '$lib/features/commons/utils/proj4-crs.utils';
import {
  exportMapToJpg,
  exportMapToSvg,
  type MapExportPlacement
} from '$lib/features/commons/utils/map-export.utils';
import {
  encodePolygonWkb,
  formatGdalAuxXml,
  formatWorldFile
} from '$lib/features/commons/utils/georeference.utils';
import { showWarning } from '$lib/features/commons/utils/notification.utils.svelte';
import {
  buildMapGeoreference,
  formatGeoreferenceReadme
} from '$lib/features/step-toolbar/tools/projections';
import { strToU8, zipSync } from 'fflate';
import {
  DataValidationError,
  DuckDBError
} from '$lib/features/commons/pipeline.errors';
import { shouldUseGpsGeometryExport } from './export-source-selection';
import {
  sqlIdentifier,
  sqlString,
  sqlTempName
} from '$lib/features/commons/utils/sql.utils';

export class ExportError extends Error {
  title: string;

  constructor(title: string, message: string) {
    super(message);
    this.name = 'ExportError';
    this.title = title;
    Error.captureStackTrace?.(this, ExportError);
  }
}

interface JoinedGeometryExportSource {
  joinedBasemap: string;
  tableName?: string;
}

interface GeoPackageExportSource {
  layerName: string;
  sourceCrs: string | null;
  propertyColumns: string[];
  tempViewName?: string;
  buildSelect: () => string;
}

const WGS84_CRS = 'EPSG:4326';
const GEOPACKAGE_WKB_COLUMN = '__khartis_wkb_geometry';

const EXPORT_PAGE_SELECTOR = '.page-container, .facets-page';
const EXPORT_MAP_CANVAS_SELECTOR =
  '.map-canvas canvas, .shared-facets-canvas canvas, canvas';

export async function exportProject(fileName: string): Promise<void> {
  if (!projectStore.currentProject) {
    return;
  }

  await projectStore.exportProject(fileName);
}

export interface MapFileExportOptions {
  /** Ship the image in a .zip with its CRS, position and a memo. */
  georeference?: boolean;
}

export async function exportMapAsSvg(
  fileName: string,
  width: number = 1920,
  height: number = 1080,
  { georeference = false }: MapFileExportOptions = {}
): Promise<void> {
  validateMapExportPrerequisites();

  let placement: MapExportPlacement | undefined;
  const blob = await exportMapToSvg({
    width,
    height,
    georeferenceFrame: georeference,
    onMapPlacement: (value) => (placement = value)
  });
  const filename = generateExportFilename(fileName, 'svg');

  await downloadMapExport(blob, filename, {
    georeference,
    placement,
    raster: false
  });
}

export async function exportMapAsJpg(
  fileName: string,
  width: number = 1920,
  height: number = 1080,
  { georeference = false }: MapFileExportOptions = {}
): Promise<void> {
  validateMapExportPrerequisites();

  let placement: MapExportPlacement | undefined;
  const blob = await exportMapToJpg({
    width,
    height,
    onMapPlacement: (value) => (placement = value)
  });
  const filename = generateExportFilename(fileName, 'jpg');

  await downloadMapExport(blob, filename, {
    georeference,
    placement,
    raster: true
  });
}

async function downloadMapExport(
  blob: Blob,
  filename: string,
  {
    georeference,
    placement,
    raster
  }: {
    georeference: boolean;
    placement: MapExportPlacement | undefined;
    raster: boolean;
  }
): Promise<void> {
  if (!georeference) {
    downloadFile(blob, filename);
    return;
  }

  const result = placement ? buildMapGeoreference(placement) : null;
  if (result?.status !== 'ok') {
    showWarning(
      m.export_georeference_failed_title(),
      m.export_georeference_failed()
    );
    downloadFile(blob, filename);
    return;
  }

  const { georeference: fit } = result;
  const baseName = filename.replace(/\.[^.]+$/, '');
  const files: Record<string, Uint8Array> = {
    [filename]: new Uint8Array(await blob.arrayBuffer())
  };
  // GDAL reads the CRS and the geotransform from the .aux.xml; the world
  // file is for the software that only reads that.
  const aux = raster ? `${filename}.aux.xml` : undefined;
  const world = raster ? `${baseName}.jgw` : undefined;
  if (aux && world) {
    files[aux] = strToU8(formatGdalAuxXml(fit.srs, fit.transform));
    files[world] = strToU8(formatWorldFile(fit.transform));
  }
  const frame = fit.geoPackageSrs ? `${baseName}-cadre.gpkg` : undefined;
  if (frame && fit.geoPackageSrs) {
    const srs = fit.geoPackageSrs;
    const geoPackage = await exportGeoPackageLayers([
      {
        layerName: m.georeference_frame_layer(),
        sourceCrs: 'epsg' in srs ? `EPSG:${srs.epsg}` : null,
        customSrs: 'epsg' in srs ? undefined : srs,
        features: [
          {
            properties: { image: filename },
            wkb: encodePolygonWkb(fit.frameRing)
          }
        ]
      }
    ]);
    files[frame] = new Uint8Array(await geoPackage.arrayBuffer());
  }
  files[`${baseName}.txt`] = strToU8(
    formatGeoreferenceReadme(fit, { image: filename, aux, world, frame })
  );

  downloadFile(
    new Blob([zipSync(files, { level: 0 })], { type: 'application/zip' }),
    `${baseName}.zip`
  );
}

export async function exportData(
  fileName: string,
  format: DataExportFormat
): Promise<void> {
  if (datasetsStore.datasets.length === 0) {
    throw new ExportError(m.export_data_error(), m.export_data_no_data());
  }

  const normalizedDatasets = normalizeDatasets(datasetsStore.datasets);
  let blob: Blob;
  let extension: string;

  if (format === DATA_FORMAT.GEOPACKAGE) {
    blob = await exportDatasetsToGeoPackage(
      normalizedDatasets.map(withoutJoinColumns)
    );
    extension = 'gpkg';
  } else {
    const formatConfig = getDataFormatConfig(format);
    blob = await exportProcessedDatasets(
      format === DATA_FORMAT.GEOJSON
        ? await fetchDatasetsWithGeometry(
            normalizedDatasets.map(withoutJoinColumns)
          )
        : normalizedDatasets,
      formatConfig.format
    );
    extension = formatConfig.extension;
  }

  const filename = generateExportFilename(fileName, extension);

  downloadFile(blob, filename);
}

// The join's bookkeeping columns stay out of a data export, as in the CSV one:
// a joined export names each basemap entity in its own basemap_id column.
function withoutJoinColumns(dataset: ProcessedDataset): ProcessedDataset {
  return {
    ...dataset,
    columns: dataset.columns.filter(
      (column) => !JOINED_BASEMAP_COLUMNS.includes(column.name)
    )
  };
}

function validateMapExportPrerequisites(): void {
  if (!mapInstanceStore.isMapLoaded && !hasRenderableMapOutput()) {
    throw new ExportError(m.export_map_error(), m.export_map_not_loaded());
  }

  if (datasetsStore.datasets.length === 0) {
    throw new ExportError(m.export_map_error(), m.export_map_no_data());
  }
}

function hasRenderableMapOutput(): boolean {
  if (typeof document === 'undefined') {
    return false;
  }

  const pageContainer = document.querySelector(EXPORT_PAGE_SELECTOR);
  const canvas = pageContainer?.querySelector(EXPORT_MAP_CANVAS_SELECTOR);

  return (
    canvas instanceof HTMLCanvasElement && canvas.width > 0 && canvas.height > 0
  );
}

function getDataFormatConfig(format: Exclude<DataExportFormat, 'geopackage'>): {
  format: Exclude<DataExportFormat, 'geopackage'>;
  extension: string;
} {
  switch (format) {
    case DATA_FORMAT.CSV:
      return { format: DATA_FORMAT.CSV, extension: DATA_FORMAT.CSV };
    case DATA_FORMAT.GEOJSON:
      return { format: DATA_FORMAT.GEOJSON, extension: DATA_FORMAT.GEOJSON };
  }
}

function resolveDatasetGeometryColumn(
  dataset: ProcessedDataset
): ProcessedDataset['columns'][0] | undefined {
  return dataset.columns.find((column) =>
    isDatasetGeometryColumn(dataset, column)
  );
}

function resolveJoinedGeometryExportSource(
  dataset: ProcessedDataset
): JoinedGeometryExportSource | null {
  const candidates = [
    dataset.sourceFileId
      ? duckDBOrchestrator.getDatasetBySourceFile(dataset.sourceFileId)
      : undefined,
    duckDBOrchestrator.getDatasetById(dataset.id),
    duckDBOrchestrator.getDataset(dataset.id),
    dataset.duckdbTableName
      ? duckDBOrchestrator.getDatasetByTable(dataset.duckdbTableName)
      : undefined
  ];

  const duckDataset = candidates.find((candidate) =>
    Boolean(candidate?.joinedBasemap)
  );
  if (!duckDataset?.joinedBasemap) {
    return null;
  }

  return {
    joinedBasemap: duckDataset.joinedBasemap,
    tableName: duckDataset.tableName
  };
}

function resolveDuckDataset(dataset: ProcessedDataset) {
  const candidates = [
    dataset.sourceFileId
      ? duckDBOrchestrator.getDatasetBySourceFile(dataset.sourceFileId)
      : undefined,
    duckDBOrchestrator.getDatasetById(dataset.id),
    duckDBOrchestrator.getDataset(dataset.id),
    dataset.duckdbTableName
      ? duckDBOrchestrator.getDatasetByTable(dataset.duckdbTableName)
      : undefined
  ];

  return candidates.find(Boolean);
}

function resolveOriginalDataset(
  dataset: ProcessedDataset
): DatasetResult | undefined {
  return datasetsStore.datasets.find(
    (candidate) =>
      candidate.id === dataset.id ||
      candidate.sourceFileId === dataset.sourceFileId ||
      candidate.tableName === dataset.duckdbTableName
  );
}

function resolveDatasetGeometryCrs(dataset: ProcessedDataset): string | null {
  const originalDataset = resolveOriginalDataset(dataset);
  return normalizeCrsName(originalDataset?.geometry?.crs) ?? null;
}

function normalizeCrsName(crs: string | null | undefined): string | null {
  const trimmed = crs?.trim();
  if (!trimmed) {
    return null;
  }

  if (isWgs84LikeCrs(trimmed)) {
    return WGS84_CRS;
  }

  return normalizeProj4CrsCode(trimmed);
}

function isWgs84LikeCrs(crs: string | null | undefined): boolean {
  if (!crs) {
    return false;
  }

  const normalized = crs.trim();
  return (
    /^EPSG:4326$/i.test(normalized) ||
    /^urn:ogc:def:crs:EPSG::4326$/i.test(normalized) ||
    /(^|:)CRS84$/i.test(normalized)
  );
}

function resolveDatasetGpsColumns(dataset: ProcessedDataset): {
  lat: string;
  lon: string;
} | null {
  const duckDataset = resolveDuckDataset(dataset);
  if (duckDataset?.gpsColumns) {
    return duckDataset.gpsColumns;
  }

  return resolveGPSCoordinateColumns(
    dataset.columns.map((column) => ({ name: column.name })),
    dataset.geoDetection
  );
}

async function getDuckDBColumnType(
  tableName: string,
  columnName: string
): Promise<string | null> {
  const rows = (await Duck.query(
    `SELECT data_type
     FROM information_schema.columns
     WHERE table_name = ${sqlString(tableName)}
       AND column_name = ${sqlString(columnName)}
     LIMIT 1`,
    { format: 'array' }
  )) as Array<{ data_type: string }>;

  return rows[0]?.data_type ?? null;
}

function buildGeometryExportSelect(
  columnName: string,
  duckDBType: string | null,
  sourceCrs: string | null = null
): string {
  const geometryExpression = buildGeometryValueExpression(
    columnName,
    duckDBType,
    { sourceCrs, targetCrs: WGS84_CRS }
  );
  return `ST_AsGeoJSON(${geometryExpression}) AS ${sqlIdentifier(columnName)}`;
}

function buildGeometryValueExpression(
  columnName: string,
  duckDBType: string | null,
  options: { sourceCrs?: string | null; targetCrs?: string | null } = {}
): string {
  const normalizedType = duckDBType?.replace(/\s+/g, ' ').toUpperCase() ?? '';
  let expression: string;

  if (normalizedType.startsWith('GEOMETRY')) {
    expression = `${sqlIdentifier(columnName)}::GEOMETRY`;
  } else if (normalizedType === 'BLOB' || normalizedType.includes('WKB')) {
    expression = `ST_GeomFromWKB(${sqlIdentifier(columnName)})`;
  } else {
    expression = sqlIdentifier(columnName);
  }

  const sourceCrs = normalizeCrsName(options.sourceCrs);
  const targetCrs = normalizeCrsName(options.targetCrs);
  if (sourceCrs && targetCrs && sourceCrs !== targetCrs) {
    return `ST_Transform(${expression}, ${sqlString(sourceCrs)}, ${sqlString(targetCrs)}, true)`;
  }

  return expression;
}

function buildGpsGeometryValueExpression(gpsColumns: {
  lat: string;
  lon: string;
}): string {
  const latValue = `TRY_CAST(${sqlIdentifier(gpsColumns.lat)} AS DOUBLE)`;
  const lonValue = `TRY_CAST(${sqlIdentifier(gpsColumns.lon)} AS DOUBLE)`;

  return `CASE
    WHEN ${latValue} BETWEEN -90 AND 90
      AND ${lonValue} BETWEEN -180 AND 180
    THEN ST_Point(${lonValue}, ${latValue})::GEOMETRY
    ELSE NULL
  END`;
}

function buildPrefixedColumnSelect(
  columns: ProcessedDataset['columns'],
  prefix: string
): string {
  return columns
    .map((column) => {
      return `${prefix}.${sqlIdentifier(column.name)} AS ${sqlIdentifier(column.name)}`;
    })
    .join(', ');
}

function buildAlignedPropertySelect(
  allPropertyColumns: string[],
  availablePropertyColumns: string[],
  sourcePrefix: string = ''
): string {
  const available = new Set(availablePropertyColumns);
  return allPropertyColumns
    .map((columnName) => {
      return available.has(columnName)
        ? `${sourcePrefix}${sqlIdentifier(columnName)} AS ${sqlIdentifier(columnName)}`
        : `NULL AS ${sqlIdentifier(columnName)}`;
    })
    .join(', ');
}

function normalizeWkbValue(value: unknown): Uint8Array | null {
  if (value instanceof Uint8Array) {
    return value;
  }

  if (value instanceof ArrayBuffer) {
    return new Uint8Array(value);
  }

  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }

  return null;
}

const BASEMAP_ID_EXPORT_COLUMN = 'basemap_id';

interface BasemapIdentityColumn {
  sourceColumn: string;
  exportName: string;
}

function resolveBasemapIdentityColumn(
  dataset: ProcessedDataset,
  nativeIdColumnName: string | null
): BasemapIdentityColumn | null {
  if (!nativeIdColumnName) {
    return null;
  }
  const existing = new Set(dataset.columns.map((c) => c.name));
  let exportName = BASEMAP_ID_EXPORT_COLUMN;
  let suffix = 1;
  while (existing.has(exportName)) {
    exportName = `${BASEMAP_ID_EXPORT_COLUMN}_${suffix}`;
    suffix += 1;
  }
  return { sourceColumn: nativeIdColumnName, exportName };
}

async function createJoinedGeometryExportView(options: {
  dataset: ProcessedDataset;
  joinedBasemapId: string;
  sourceTableName?: string;
  viewName: string;
  geometryExpression: (geometrySql: string) => string;
}): Promise<BasemapIdentityColumn | null> {
  const datasetTableName =
    options.sourceTableName ?? options.dataset.duckdbTableName;
  if (!datasetTableName) {
    throw new DataValidationError(
      'Missing DuckDB source table for joined export',
      'duckdbTableName',
      { datasetId: options.dataset.id }
    );
  }

  const geometryTable = await basemapService.loadGeometryIntoDuckDB(
    options.joinedBasemapId
  );

  const geomColumnsFull = (await Duck.query(
    `SELECT column_name, data_type FROM information_schema.columns
     WHERE table_name = ${sqlString(geometryTable)}`,
    { format: 'array' }
  )) as Array<{ column_name: string; data_type: string }>;

  const featureIdColumn = geomColumnsFull.find(
    (c) => c.column_name === INTERNAL_COLUMN.FEATURE_ID
  );
  const nativeIdColumn = geomColumnsFull.find(
    (c) => c.column_name.toLowerCase() === CANONICAL_ID_COLUMN
  );
  const datasetColumns = buildPrefixedColumnSelect(
    options.dataset.columns,
    'd'
  );
  const basemapIdentity = resolveBasemapIdentityColumn(
    options.dataset,
    nativeIdColumn?.column_name ?? null
  );
  const basemapIdSelectFrom = (alias: string): string =>
    basemapIdentity
      ? `, CAST(${alias}.${sqlIdentifier(basemapIdentity.sourceColumn)} AS VARCHAR) AS ${sqlIdentifier(basemapIdentity.exportName)}`
      : '';

  if (featureIdColumn || nativeIdColumn) {
    const joinColumn =
      featureIdColumn?.column_name ?? nativeIdColumn?.column_name;
    if (!joinColumn) {
      throw new Error('Unreachable: join column presence already verified');
    }
    await Duck.query(`
      CREATE OR REPLACE TEMP VIEW ${sqlIdentifier(options.viewName)} AS
      SELECT ${datasetColumns}${basemapIdSelectFrom('g')}, ${options.geometryExpression('g.geom::GEOMETRY')} AS geom
      FROM ${sqlIdentifier(geometryTable)} g
      LEFT JOIN ${sqlIdentifier(datasetTableName)} d
        ON CAST(d.${sqlIdentifier(JOINED_BASEMAP_COLUMN.ID)} AS VARCHAR) = CAST(g.${sqlIdentifier(joinColumn)} AS VARCHAR)
      WHERE g.geom IS NOT NULL
    `);
    return basemapIdentity;
  }

  const textColumns = geomColumnsFull.filter((c) => {
    const name = c.column_name;
    const type = c.data_type.toUpperCase();
    if (
      name === INTERNAL_COLUMN.GEOM ||
      name === INTERNAL_COLUMN.GEOMETRY ||
      name === INTERNAL_COLUMN.WKB_GEOMETRY ||
      name === INTERNAL_COLUMN.THE_GEOM
    ) {
      return false;
    }
    return type === 'VARCHAR' || type === 'TEXT';
  });

  if (textColumns.length === 0) {
    await Duck.query(`
      CREATE OR REPLACE TEMP VIEW ${sqlIdentifier(options.viewName)} AS
      SELECT ${datasetColumns}${basemapIdSelectFrom('g')}, ${options.geometryExpression('g.geom::GEOMETRY')} AS geom
      FROM ${sqlIdentifier(geometryTable)} g
      LEFT JOIN ${sqlIdentifier(datasetTableName)} d ON FALSE
      WHERE g.geom IS NOT NULL
    `);
    return basemapIdentity;
  }

  const colList = textColumns
    .map((c) => sqlIdentifier(c.column_name))
    .join(', ');

  const unpivotBasemapIdSelect = basemapIdentity
    ? `, CAST(gu._attr_val AS VARCHAR) AS ${sqlIdentifier(basemapIdentity.exportName)}`
    : '';

  await Duck.query(`
    CREATE OR REPLACE TEMP VIEW ${sqlIdentifier(options.viewName)} AS
    WITH geometry_rows AS (
      SELECT ROW_NUMBER() OVER () AS _geometry_row_id, *
      FROM ${sqlIdentifier(geometryTable)}
    ),
    geom_unpivot AS (
      UNPIVOT geometry_rows
      ON ${colList}
      INTO NAME _attr_col VALUE _attr_val
    )
    SELECT ${datasetColumns}${unpivotBasemapIdSelect}, ${options.geometryExpression('gu.geom::GEOMETRY')} AS geom
    FROM geom_unpivot gu
    LEFT JOIN ${sqlIdentifier(datasetTableName)} d
      ON CAST(d.${sqlIdentifier(JOINED_BASEMAP_COLUMN.ID)} AS VARCHAR) = CAST(gu._attr_val AS VARCHAR)
    WHERE gu.geom IS NOT NULL
    QUALIFY ROW_NUMBER() OVER (
      PARTITION BY gu._geometry_row_id
      ORDER BY CASE WHEN d.${sqlIdentifier(JOINED_BASEMAP_COLUMN.ID)} IS NULL THEN 1 ELSE 0 END
    ) = 1
  `);
  return basemapIdentity;
}

async function fetchJoinedDatasetWithGeometry(
  dataset: ProcessedDataset,
  joinedBasemapId: string,
  sourceTableName?: string
): Promise<GeoJsonExportDataset> {
  const viewName = sqlTempName(
    'export_joined',
    sourceTableName ?? dataset.duckdbTableName ?? dataset.id
  );

  const basemapIdentity = await createJoinedGeometryExportView({
    dataset,
    joinedBasemapId,
    sourceTableName,
    viewName,
    geometryExpression: (geometrySql) => `ST_AsGeoJSON(${geometrySql})`
  });

  const rows = (await Duck.query(`SELECT * FROM ${sqlIdentifier(viewName)}`, {
    format: 'array'
  })) as Record<string, unknown>[];

  await Duck.query(`DROP VIEW IF EXISTS ${sqlIdentifier(viewName)}`).catch(
    () => {}
  );

  const allColumnNames = [
    ...dataset.columns.map((c) => c.name),
    ...(basemapIdentity ? [basemapIdentity.exportName] : []),
    INTERNAL_COLUMN.GEOM
  ];

  const dataWithParsedGeometry = rows.map((row) => {
    const newRow: Record<string, unknown> = {};
    for (const colName of allColumnNames) {
      newRow[colName] = row[colName];
    }
    const geomValue = newRow[INTERNAL_COLUMN.GEOM];
    const parsedGeometry = parseGeoJsonGeometry(geomValue);
    if (parsedGeometry) {
      newRow[INTERNAL_COLUMN.GEOM] = parsedGeometry;
    } else if (geomValue != null) {
      newRow[INTERNAL_COLUMN.GEOM] = null;
    }
    return newRow;
  });

  const basemapIdentityColumn = basemapIdentity
    ? ({
        name: basemapIdentity.exportName,
        type: 'string',
        label: basemapIdentity.exportName,
        originalType: 'VARCHAR',
        nullable: false,
        unique: false
      } as (typeof dataset.columns)[0])
    : null;

  return {
    ...dataset,
    geometry: 'Polygon',
    rows: dataWithParsedGeometry,
    columns: [
      ...dataset.columns,
      ...(basemapIdentityColumn ? [basemapIdentityColumn] : []),
      {
        name: INTERNAL_COLUMN.GEOM,
        type: COLUMN_TYPE_GEOMETRY,
        label: INTERNAL_COLUMN.GEOM,
        originalType: 'GEOMETRY',
        nullable: true,
        unique: false
      } as (typeof dataset.columns)[0]
    ]
  };
}

async function fetchGpsDatasetWithGeometry(
  dataset: ProcessedDataset,
  gpsColumns: { lat: string; lon: string }
): Promise<GeoJsonExportDataset> {
  if (!dataset.duckdbTableName) {
    throw new DataValidationError(
      'Missing DuckDB source table for GPS export',
      'duckdbTableName',
      { datasetId: dataset.id }
    );
  }

  const geometryColumnName = INTERNAL_COLUMN.GEOM;
  const geometryExpression = buildGpsGeometryValueExpression(gpsColumns);
  const selectList = [
    ...dataset.columns.map((column) => sqlIdentifier(column.name)),
    `ST_AsGeoJSON(${geometryExpression}) AS ${sqlIdentifier(geometryColumnName)}`
  ].join(', ');
  const query = `SELECT ${selectList} FROM ${sqlIdentifier(dataset.duckdbTableName)}`;

  const rows = (await Duck.query(query, { format: 'array' })) as Record<
    string,
    unknown
  >[];
  const columnNames = dataset.columns.map((c) => c.name);
  const dataWithParsedGeometry = rows.map((row) => {
    const newRow: Record<string, unknown> = {};
    for (const colName of columnNames) {
      newRow[colName] = row[colName];
    }
    const geomValue = row[geometryColumnName];
    newRow[geometryColumnName] = parseGeoJsonGeometry(geomValue);
    return newRow;
  });

  return {
    ...dataset,
    geometry: 'Point',
    rows: dataWithParsedGeometry,
    columns: [
      ...dataset.columns,
      {
        name: geometryColumnName,
        type: COLUMN_TYPE_GEOMETRY,
        label: geometryColumnName,
        originalType: 'GEOMETRY',
        nullable: true,
        unique: false
      } as (typeof dataset.columns)[0]
    ]
  };
}

/** A dataset is named after its file: its layer drops the file extension. */
function getGeoPackageLayerName(dataset: ProcessedDataset): string {
  const name = dataset.name.toLowerCase();
  const extension = FILE_EXTENSION_GROUPS.ALL.find(
    (candidate) => name.endsWith(candidate) && name.length > candidate.length
  );
  return extension ? dataset.name.slice(0, -extension.length) : dataset.name;
}

async function buildJoinedGeoPackageExportSource(
  dataset: ProcessedDataset,
  joinedGeometrySource: JoinedGeometryExportSource
): Promise<GeoPackageExportSource> {
  const viewName = sqlTempName(
    'export_joined_gpkg',
    joinedGeometrySource.tableName ?? dataset.duckdbTableName ?? dataset.id
  );

  const basemapIdentity = await createJoinedGeometryExportView({
    dataset,
    joinedBasemapId: joinedGeometrySource.joinedBasemap,
    sourceTableName: joinedGeometrySource.tableName,
    viewName,
    geometryExpression: (geometrySql) => geometrySql
  });

  const propertyColumns = [
    ...getExportableColumnNames(dataset),
    ...(basemapIdentity ? [basemapIdentity.exportName] : [])
  ];
  return {
    layerName: getGeoPackageLayerName(dataset),
    sourceCrs: WGS84_CRS,
    propertyColumns,
    tempViewName: viewName,
    buildSelect: () => {
      const propertySelect = buildAlignedPropertySelect(
        propertyColumns,
        propertyColumns
      );
      const selectColumns = [
        propertySelect,
        `ST_AsWKB("geom"::GEOMETRY) AS "${GEOPACKAGE_WKB_COLUMN}"`
      ].filter(Boolean);
      return `SELECT ${selectColumns.join(', ')} FROM ${sqlIdentifier(viewName)} WHERE "geom" IS NOT NULL`;
    }
  };
}

async function buildDirectGeoPackageExportSource(
  dataset: ProcessedDataset,
  geomColumn: ProcessedDataset['columns'][0]
): Promise<GeoPackageExportSource | null> {
  if (!dataset.duckdbTableName) {
    return null;
  }

  const tableIdentifier = sqlIdentifier(dataset.duckdbTableName);
  const geometryDuckDBType = await getDuckDBColumnType(
    dataset.duckdbTableName,
    geomColumn.name
  );
  const sourceCrs = resolveDatasetGeometryCrs(dataset);
  const targetCrs = sourceCrs ?? WGS84_CRS;
  const geometryExpression = buildGeometryValueExpression(
    geomColumn.name,
    geometryDuckDBType,
    { sourceCrs, targetCrs }
  );
  const propertyColumns = getExportableColumnNames(dataset);

  return {
    layerName: getGeoPackageLayerName(dataset),
    sourceCrs: targetCrs,
    propertyColumns,
    buildSelect: () => {
      const propertySelect = buildAlignedPropertySelect(
        propertyColumns,
        propertyColumns
      );
      const selectColumns = [
        propertySelect,
        `ST_AsWKB(${geometryExpression}) AS "${GEOPACKAGE_WKB_COLUMN}"`
      ].filter(Boolean);
      return `SELECT ${selectColumns.join(', ')} FROM ${tableIdentifier} WHERE ${geometryExpression} IS NOT NULL`;
    }
  };
}

function buildGpsGeoPackageExportSource(
  dataset: ProcessedDataset,
  gpsColumns: { lat: string; lon: string }
): GeoPackageExportSource | null {
  if (!dataset.duckdbTableName) {
    return null;
  }

  const tableIdentifier = sqlIdentifier(dataset.duckdbTableName);
  const geometryExpression = buildGpsGeometryValueExpression(gpsColumns);
  const propertyColumns = getExportableColumnNames(dataset);

  return {
    layerName: getGeoPackageLayerName(dataset),
    sourceCrs: WGS84_CRS,
    propertyColumns,
    buildSelect: () => {
      const propertySelect = buildAlignedPropertySelect(
        propertyColumns,
        propertyColumns
      );
      const selectColumns = [
        propertySelect,
        `ST_AsWKB(${geometryExpression}) AS "${GEOPACKAGE_WKB_COLUMN}"`
      ].filter(Boolean);
      return `SELECT ${selectColumns.join(', ')} FROM ${tableIdentifier} WHERE ${geometryExpression} IS NOT NULL`;
    }
  };
}

async function buildGeoPackageExportSource(
  dataset: ProcessedDataset
): Promise<GeoPackageExportSource | null> {
  const geomColumn = resolveDatasetGeometryColumn(dataset);
  const joinedGeometrySource = resolveJoinedGeometryExportSource(dataset);
  const gpsColumns = resolveDatasetGpsColumns(dataset);
  const duckDataset = resolveDuckDataset(dataset);

  if (geomColumn) {
    return buildDirectGeoPackageExportSource(dataset, geomColumn);
  }

  if (
    gpsColumns &&
    shouldUseGpsGeometryExport({
      hasGeometryColumn: false,
      hasJoinedGeometry: Boolean(joinedGeometrySource),
      hasGpsColumns: true,
      gpsMode: duckDataset?.gpsMode
    })
  ) {
    return buildGpsGeoPackageExportSource(dataset, gpsColumns);
  }

  if (joinedGeometrySource) {
    return buildJoinedGeoPackageExportSource(dataset, joinedGeometrySource);
  }

  return null;
}

async function exportDatasetsToGeoPackage(
  datasets: ProcessedDataset[]
): Promise<Blob> {
  await initDuckDB();
  if (!Duck.db) {
    throw new DuckDBError(m.error_duckdb_not_initialized());
  }

  const sources = (
    await Promise.all(
      datasets.map((dataset) => buildGeoPackageExportSource(dataset))
    )
  ).filter((source): source is GeoPackageExportSource => Boolean(source));

  if (sources.length === 0) {
    throw new DataValidationError(
      m.error_no_geometric_data_export(),
      'geometry',
      { format: DATA_FORMAT.GEOPACKAGE }
    );
  }

  try {
    const layers: GeoPackageLayerExportOptions[] = [];
    for (const source of sources) {
      const rows = (await Duck.query(source.buildSelect(), {
        format: 'array'
      })) as Record<string, unknown>[];
      const features: GeoPackageFeatureRow[] = rows.flatMap((row) => {
        const wkb = normalizeWkbValue(row[GEOPACKAGE_WKB_COLUMN]);
        if (!wkb) {
          return [];
        }

        const properties: Record<string, unknown> = {};
        for (const columnName of source.propertyColumns) {
          properties[columnName] = row[columnName];
        }

        return [{ properties, wkb }];
      });

      if (features.length > 0) {
        layers.push({
          layerName: source.layerName,
          sourceCrs: source.sourceCrs,
          propertyColumns: source.propertyColumns,
          features
        });
      }
    }

    if (layers.length === 0) {
      throw new DataValidationError(
        m.error_no_geometric_data_export(),
        'geometry',
        { format: DATA_FORMAT.GEOPACKAGE }
      );
    }

    return exportGeoPackageLayers(layers);
  } finally {
    await Promise.all(
      sources
        .flatMap((source) => (source.tempViewName ? [source.tempViewName] : []))
        .map((viewName) =>
          Duck.query(`DROP VIEW IF EXISTS ${sqlIdentifier(viewName)}`).catch(
            () => {}
          )
        )
    );
  }
}

async function fetchDatasetsWithGeometry(
  datasets: ProcessedDataset[]
): Promise<GeoJsonExportDataset[]> {
  const results: GeoJsonExportDataset[] = [];

  for (const dataset of datasets) {
    const geomColumn = resolveDatasetGeometryColumn(dataset);
    const joinedGeometrySource = resolveJoinedGeometryExportSource(dataset);
    const gpsColumns = resolveDatasetGpsColumns(dataset);
    const duckDataset = resolveDuckDataset(dataset);
    const shouldExportGps = shouldUseGpsGeometryExport({
      hasGeometryColumn: Boolean(geomColumn),
      hasJoinedGeometry: Boolean(joinedGeometrySource),
      hasGpsColumns: Boolean(gpsColumns),
      gpsMode: duckDataset?.gpsMode
    });

    if (shouldExportGps && dataset.duckdbTableName && gpsColumns) {
      try {
        results.push(await fetchGpsDatasetWithGeometry(dataset, gpsColumns));
      } catch (error) {
        logger.error(
          'Failed to fetch GPS geometry for export',
          LogCategory.EXPORT,
          {
            datasetId: dataset.id,
            tableName: dataset.duckdbTableName,
            error: error instanceof Error ? error.message : String(error)
          },
          { feature: 'export', flow: 'fetch_gps_geometry' }
        );
        results.push(dataset);
      }
      continue;
    }

    if (joinedGeometrySource && !geomColumn) {
      try {
        const joinedDataset = await fetchJoinedDatasetWithGeometry(
          dataset,
          joinedGeometrySource.joinedBasemap,
          joinedGeometrySource.tableName
        );
        results.push(joinedDataset);
      } catch (error) {
        logger.error(
          'Failed to fetch joined geometry for export',
          LogCategory.EXPORT,
          {
            datasetId: dataset.id,
            joinedBasemap: joinedGeometrySource.joinedBasemap,
            error: error instanceof Error ? error.message : String(error)
          },
          { feature: 'export', flow: 'fetch_joined_geometry' }
        );
        results.push(dataset);
      }
      continue;
    }

    if (
      !dataset.duckdbTableName ||
      (!dataset.geometry && !dataset.analysis.hasGeoData)
    ) {
      results.push(dataset);
      continue;
    }

    if (!geomColumn) {
      results.push(dataset);
      continue;
    }

    try {
      const geometryDuckDBType = await getDuckDBColumnType(
        dataset.duckdbTableName,
        geomColumn.name
      );
      const sourceCrs = resolveDatasetGeometryCrs(dataset);
      const selectList = dataset.columns
        .map((column) => {
          if (column.name === geomColumn.name) {
            return buildGeometryExportSelect(
              column.name,
              geometryDuckDBType,
              sourceCrs
            );
          }
          return sqlIdentifier(column.name);
        })
        .join(', ');

      const query = `SELECT ${selectList} FROM ${sqlIdentifier(dataset.duckdbTableName)}`;

      const rows = (await Duck.query(query, { format: 'array' })) as Record<
        string,
        unknown
      >[];

      const columnNames = dataset.columns.map((c) => c.name);
      const dataWithParsedGeometry = rows.map((row) => {
        const newRow: Record<string, unknown> = {};
        for (const colName of columnNames) {
          newRow[colName] = row[colName];
        }
        const geomValue = newRow[geomColumn.name];
        const parsedGeometry = parseGeoJsonGeometry(geomValue);
        if (parsedGeometry) {
          newRow[geomColumn.name] = parsedGeometry;
        } else if (geomValue != null) {
          newRow[geomColumn.name] = null;
        }
        return newRow;
      });

      results.push({
        ...dataset,
        columns: dataset.columns.map((column) =>
          column.name === geomColumn.name
            ? { ...column, type: COLUMN_TYPE_GEOMETRY }
            : column
        ),
        rows: dataWithParsedGeometry
      });
    } catch (error) {
      logger.error(
        'Failed to fetch geometry data from DuckDB',
        LogCategory.EXPORT,
        {
          datasetId: dataset.id,
          tableName: dataset.duckdbTableName,
          error: error instanceof Error ? error.message : String(error)
        },
        { feature: 'export', flow: 'fetch_geometry_duckdb' }
      );
      results.push(dataset);
    }
  }

  return results;
}

/**
 * Where the map finds a dataset's geometry, as SQL: its own geometry column,
 * its GPS columns or the basemap it is joined to. The dataset rows are the
 * relation `d`, kept to `rowFilter` before the basemap join.
 */
export interface DatasetGeometrySource {
  /** FROM clause; the dataset columns are `d."…"`. */
  from: string;
  /** The geometry, in `sourceCrs`. */
  geometry: string;
  sourceCrs: string;
  /** Dataset columns worth exporting as attributes. */
  attributeColumns: string[];
  datasetTableName: string;
  /** The basemap the geometry comes from, when the dataset is joined. */
  joined?: {
    basemap: string;
    /** Relation `g` of `from`, matched on `joinColumn`. */
    joinColumn: string;
  };
}

export async function resolveDatasetGeometrySource(
  datasetId: string,
  rowFilter: string | null
): Promise<DatasetGeometrySource | null> {
  const original = datasetsStore.datasets.find(
    (candidate) =>
      candidate.id === datasetId || candidate.sourceFileId === datasetId
  );
  if (!original) {
    return null;
  }
  const [dataset] = normalizeDatasets([original]);
  const duckDataset = resolveDuckDataset(dataset);
  const tableName = duckDataset?.tableName ?? dataset.duckdbTableName;
  if (!dataset || !tableName) {
    return null;
  }
  const geomColumn = resolveDatasetGeometryColumn(dataset);
  const joinedGeometrySource = resolveJoinedGeometryExportSource(dataset);
  const gpsColumns = resolveDatasetGpsColumns(dataset);
  const rows = `(SELECT * FROM ${sqlIdentifier(tableName)}${rowFilter ? ` WHERE ${rowFilter}` : ''}) d`;
  const attributeColumns = dataset.columns
    .map((column) => column.name)
    .filter((name) => name !== geomColumn?.name);

  if (geomColumn) {
    const type = await getDuckDBColumnType(tableName, geomColumn.name);
    return {
      from: rows,
      // `d` is the only relation: bare column names are unambiguous.
      geometry: buildGeometryValueExpression(geomColumn.name, type),
      sourceCrs: resolveDatasetGeometryCrs(dataset) ?? WGS84_CRS,
      attributeColumns,
      datasetTableName: tableName
    };
  }

  if (
    gpsColumns &&
    shouldUseGpsGeometryExport({
      hasGeometryColumn: false,
      hasJoinedGeometry: Boolean(joinedGeometrySource),
      hasGpsColumns: true,
      gpsMode: duckDataset?.gpsMode
    })
  ) {
    return {
      from: rows,
      geometry: buildGpsGeometryValueExpression(gpsColumns),
      sourceCrs: WGS84_CRS,
      attributeColumns,
      datasetTableName: tableName
    };
  }

  if (!joinedGeometrySource) {
    return null;
  }
  const geometryTable = await basemapService.loadGeometryIntoDuckDB(
    joinedGeometrySource.joinedBasemap
  );
  const geometryColumns = (await Duck.query(
    `SELECT column_name FROM information_schema.columns
     WHERE table_name = ${sqlString(geometryTable)}`,
    { format: 'array' }
  )) as Array<{ column_name: string }>;
  const joinColumn =
    geometryColumns.find((c) => c.column_name === INTERNAL_COLUMN.FEATURE_ID)
      ?.column_name ??
    geometryColumns.find(
      (c) => c.column_name.toLowerCase() === CANONICAL_ID_COLUMN
    )?.column_name;
  if (!joinColumn) {
    return null;
  }
  return {
    from: `${rows} JOIN ${sqlIdentifier(geometryTable)} g ON CAST(d.${sqlIdentifier(JOINED_BASEMAP_COLUMN.ID)} AS VARCHAR) = CAST(g.${sqlIdentifier(joinColumn)} AS VARCHAR)`,
    geometry: 'g.geom::GEOMETRY',
    sourceCrs: WGS84_CRS,
    attributeColumns,
    datasetTableName: tableName,
    joined: { basemap: joinedGeometrySource.joinedBasemap, joinColumn }
  };
}
