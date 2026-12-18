import { INTERNAL_COLUMN } from '$lib/features/commons/constants/data.constants';
import {
  sqlIdentifier,
  sqlString
} from '$lib/features/commons/utils/sql.utils';
import type { DuckClient } from '../duck';
import type { ArrowTableLike } from '../types';

/** Columns of a long table, by the part they play in a slice. */
export interface LongFormatRoles {
  entity: string;
  level: string | null;
  value: string;
  dimensions: string[];
}

export interface LongFormatLevel {
  value: string;
  entities: number;
  rows: number;
}

export interface LongFormatProfile {
  rowCount: number;
  entityCount: number;
  minRowsPerEntity: number;
  maxRowsPerEntity: number;
  levels: LongFormatLevel[];
  /** Codes used by more than one level, such as "11" for Aude and Île-de-France. */
  sharedEntityCount: number;
  /** Rows that share their entity, level and dimensions with another row. */
  duplicateKeyRows: number;
}

/** One modality chosen per dimension; `null` is the missing modality. */
export type LongFormatSelection = Record<string, string | null>;

export interface LongFormatModality {
  value: string | null;
  rows: number;
}

export interface LongFormatSlicePreview {
  rows: number;
  entities: number;
  nonNullValues: number;
  total: number | null;
}

function toNumber(value: unknown): number {
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'number') return value;
  if (typeof value === 'string' && value.trim() !== '') return Number(value);
  return 0;
}

function toText(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return String(value);
}

function rowsOf(result: unknown): Record<string, unknown>[] {
  return (result as ArrowTableLike).toArray();
}

function textOf(column: string): string {
  return `CAST(${sqlIdentifier(column)} AS VARCHAR)`;
}

function equalsModality(column: string, value: string | null): string {
  return value === null
    ? `${sqlIdentifier(column)} IS NULL`
    : `${textOf(column)} = ${sqlString(value)}`;
}

function sliceWhere(
  roles: LongFormatRoles,
  level: string | null,
  selection: LongFormatSelection
): string {
  const conditions: string[] = [];
  if (roles.level && level !== null) {
    conditions.push(equalsModality(roles.level, level));
  }
  for (const dimension of roles.dimensions) {
    if (dimension in selection) {
      conditions.push(equalsModality(dimension, selection[dimension]));
    }
  }
  return conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
}

export async function profileLongTable(
  tableName: string,
  roles: LongFormatRoles,
  Duck: DuckClient
): Promise<LongFormatProfile> {
  const table = sqlIdentifier(tableName);
  const entity = sqlIdentifier(roles.entity);
  const entityKey = roles.level
    ? `${entity}, ${sqlIdentifier(roles.level)}`
    : entity;
  const keyColumns = [
    roles.entity,
    ...(roles.level ? [roles.level] : []),
    ...roles.dimensions
  ]
    .map(sqlIdentifier)
    .join(', ');

  const summary = rowsOf(
    await Duck.query(`
      WITH per_entity AS (
        SELECT COUNT(*) AS n FROM ${table} GROUP BY ${entityKey}
      )
      SELECT
        (SELECT COUNT(*) FROM ${table}) AS row_count,
        COUNT(*) AS entity_count,
        MIN(n) AS min_rows,
        MAX(n) AS max_rows,
        (SELECT COUNT(*) FROM ${table})
          - (SELECT COUNT(*) FROM (SELECT DISTINCT ${keyColumns} FROM ${table}))
          AS duplicate_key_rows
      FROM per_entity
    `)
  )[0];

  let levels: LongFormatLevel[] = [];
  let sharedEntityCount = 0;
  if (roles.level) {
    const level = sqlIdentifier(roles.level);
    levels = rowsOf(
      await Duck.query(`
        SELECT ${textOf(roles.level)} AS level,
               COUNT(DISTINCT ${entity}) AS entities,
               COUNT(*) AS n
        FROM ${table}
        GROUP BY ${level}
        ORDER BY entities DESC
      `)
    ).map((row) => ({
      value: toText(row.level) ?? '',
      entities: toNumber(row.entities),
      rows: toNumber(row.n)
    }));
    sharedEntityCount = toNumber(
      rowsOf(
        await Duck.query(`
          SELECT COUNT(*) AS shared FROM (
            SELECT ${entity} FROM ${table}
            GROUP BY ${entity}
            HAVING COUNT(DISTINCT ${level}) > 1
          )
        `)
      )[0]?.shared
    );
  }

  return {
    rowCount: toNumber(summary?.row_count),
    entityCount: toNumber(summary?.entity_count),
    minRowsPerEntity: toNumber(summary?.min_rows),
    maxRowsPerEntity: toNumber(summary?.max_rows),
    levels,
    sharedEntityCount,
    duplicateKeyRows: toNumber(summary?.duplicate_key_rows)
  };
}

/**
 * Modalities of `dimension` that exist once the level and the dimensions
 * chosen before it are fixed, so a list never offers an empty slice.
 */
export async function listLongFormatModalities(
  tableName: string,
  roles: LongFormatRoles,
  level: string | null,
  selection: LongFormatSelection,
  dimension: string,
  Duck: DuckClient
): Promise<LongFormatModality[]> {
  const { [dimension]: _ignored, ...others } = selection;
  const rows = rowsOf(
    await Duck.query(`
      SELECT ${textOf(dimension)} AS modality, COUNT(*) AS n
      FROM ${sqlIdentifier(tableName)}
      ${sliceWhere(roles, level, others)}
      GROUP BY ALL
      ORDER BY modality NULLS LAST
      LIMIT 500
    `)
  );
  return rows.map((row) => ({
    value: toText(row.modality),
    rows: toNumber(row.n)
  }));
}

export async function previewLongFormatSlice(
  tableName: string,
  roles: LongFormatRoles,
  level: string | null,
  selection: LongFormatSelection,
  Duck: DuckClient
): Promise<LongFormatSlicePreview> {
  const value = `TRY_CAST(${sqlIdentifier(roles.value)} AS DOUBLE)`;
  const row = rowsOf(
    await Duck.query(`
      SELECT COUNT(*) AS n,
             COUNT(DISTINCT ${sqlIdentifier(roles.entity)}) AS entities,
             COUNT(${value}) AS non_null,
             SUM(${value}) AS total
      FROM ${sqlIdentifier(tableName)}
      ${sliceWhere(roles, level, selection)}
    `)
  )[0];
  return {
    rows: toNumber(row?.n),
    entities: toNumber(row?.entities),
    nonNullValues: toNumber(row?.non_null),
    total:
      row?.total === null || row?.total === undefined
        ? null
        : toNumber(row.total)
  };
}

/** Columns of a SDMX-style labels file (INSEE Melodi `_metadata.csv`). */
export interface LongFormatMetadataSource {
  tableName: string;
  variable: string;
  variableLabel: string;
  modality: string;
  modalityLabel: string;
  /** Level of a geographic code, when one code names several places. */
  level: string | null;
}

export interface LongFormatLabels {
  variables: Record<string, string>;
  modalities: Record<string, Record<string, string>>;
}

/** Where each entity gets its name in the entity table. */
export type LongFormatEntityNames =
  | { kind: 'column'; column: string }
  | {
      kind: 'metadata';
      metadata: LongFormatMetadataSource;
      columnName: string;
    };

/**
 * Labels of the variables and of their modalities, for the columns given.
 * The entity column is left out: its thousands of names are joined in SQL.
 */
export async function readLongFormatLabels(
  metadata: LongFormatMetadataSource,
  variables: string[],
  Duck: DuckClient
): Promise<LongFormatLabels> {
  const labels: LongFormatLabels = { variables: {}, modalities: {} };
  if (variables.length === 0) return labels;
  const list = variables.map(sqlString).join(', ');
  const rows = rowsOf(
    await Duck.query(`
      SELECT ${textOf(metadata.variable)} AS var,
             ANY_VALUE(${textOf(metadata.variableLabel)}) AS var_label,
             ${textOf(metadata.modality)} AS modality,
             ANY_VALUE(${textOf(metadata.modalityLabel)}) AS modality_label
      FROM ${sqlIdentifier(metadata.tableName)}
      WHERE ${textOf(metadata.variable)} IN (${list})
      GROUP BY ALL
      LIMIT 20000
    `)
  );
  for (const row of rows) {
    const variable = toText(row.var);
    if (!variable) continue;
    const variableLabel = toText(row.var_label);
    if (variableLabel) labels.variables[variable] = variableLabel;
    const modality = toText(row.modality);
    const modalityLabel = toText(row.modality_label);
    if (modality !== null && modalityLabel) {
      (labels.modalities[variable] ??= {})[modality] = modalityLabel;
    }
  }
  return labels;
}

/** A few rows of one entity, to show the user what the long table looks like. */
export async function sampleLongFormatEntity(
  tableName: string,
  roles: LongFormatRoles,
  level: string | null,
  limit: number,
  Duck: DuckClient
): Promise<Record<string, unknown>[]> {
  const table = sqlIdentifier(tableName);
  const entity = sqlIdentifier(roles.entity);
  const where = sliceWhere(roles, level, {});
  const order = roles.dimensions.map(sqlIdentifier).join(', ');
  return rowsOf(
    await Duck.query(`
      WITH first_entity AS (
        SELECT ${entity} AS k FROM ${table} ${where} ORDER BY ${entity} LIMIT 1
      )
      SELECT * EXCLUDE (${INTERNAL_COLUMN.ID})
      FROM ${table}
      ${where ? `${where} AND` : 'WHERE'} ${entity} = (SELECT k FROM first_entity)
      ${order ? `ORDER BY ${order}` : ''}
      LIMIT ${Math.max(1, Math.floor(limit))}
    `)
  );
}

/**
 * Keeps the long rows in `sourceTableName` and turns `tableName` into one row
 * per entity of the chosen level, named from a column or a labels file.
 */
export async function createLongFormatEntityTable(
  tableName: string,
  sourceTableName: string,
  roles: LongFormatRoles,
  level: string | null,
  names: LongFormatEntityNames | null,
  Duck: DuckClient
): Promise<void> {
  const table = sqlIdentifier(tableName);
  const source = sqlIdentifier(sourceTableName);
  const entity = sqlIdentifier(roles.entity);
  const where = sliceWhere(roles, level, {});

  await Duck.mutate(
    sourceTableName,
    `CREATE OR REPLACE TABLE ${source} AS
       SELECT * EXCLUDE (${INTERNAL_COLUMN.ID}) FROM ${table} ${where}`
  );

  let nameSelect = '';
  let nameJoin = '';
  if (names?.kind === 'column') {
    nameSelect = `, ANY_VALUE(s.${sqlIdentifier(names.column)}) AS ${sqlIdentifier(names.column)}`;
  } else if (names?.kind === 'metadata') {
    const meta = names.metadata;
    const levelFilter =
      meta.level && level !== null
        ? `AND ${textOf(meta.level)} = ${sqlString(level)}`
        : '';
    nameSelect = `, ANY_VALUE(n.name) AS ${sqlIdentifier(names.columnName)}`;
    nameJoin = `LEFT JOIN (
        SELECT ${textOf(meta.modality)} AS k, ANY_VALUE(${textOf(meta.modalityLabel)}) AS name
        FROM ${sqlIdentifier(meta.tableName)}
        WHERE ${textOf(meta.variable)} = ${sqlString(roles.entity)} ${levelFilter}
        GROUP BY 1
      ) n ON n.k = CAST(s.${entity} AS VARCHAR)`;
  }

  await Duck.mutate(
    tableName,
    `CREATE OR REPLACE TABLE ${table} AS
       SELECT CAST(ROW_NUMBER() OVER (ORDER BY ${entity}) AS INTEGER) AS ${INTERNAL_COLUMN.ID}, *
       FROM (
         SELECT s.${entity}${nameSelect}
         FROM ${source} s
         ${nameJoin}
         GROUP BY s.${entity}
       )`
  );
}

export interface LongFormatVariable {
  name: string;
  selection: LongFormatSelection;
}

function variableJoins(
  sourceTableName: string,
  roles: LongFormatRoles,
  variables: LongFormatVariable[],
  entityFilter: string
): { columns: string; joins: string } {
  const source = sqlIdentifier(sourceTableName);
  const entity = sqlIdentifier(roles.entity);
  const value = sqlIdentifier(roles.value);
  const joins = variables.map((variable, index) => {
    const where = sliceWhere(roles, null, variable.selection);
    const filter = entityFilter
      ? `${where ? `${where} AND` : 'WHERE'} ${entity} IN (${entityFilter})`
      : where;
    return `
      LEFT JOIN (
        SELECT ${entity} AS k, ANY_VALUE(${value}) AS v
        FROM ${source}
        ${filter}
        GROUP BY ${entity}
      ) s${index} ON s${index}.k IS NOT DISTINCT FROM t.${entity}`;
  });
  const columns = variables
    .map((variable, index) => `s${index}.v AS ${sqlIdentifier(variable.name)}`)
    .join(', ');
  return { columns, joins: joins.join('\n') };
}

/** Adds one column per slice; each slice must give one value per entity. */
export async function extractLongFormatVariables(
  tableName: string,
  sourceTableName: string,
  roles: LongFormatRoles,
  variables: LongFormatVariable[],
  Duck: DuckClient
): Promise<void> {
  if (variables.length === 0) return;
  const table = sqlIdentifier(tableName);
  const { columns, joins } = variableJoins(
    sourceTableName,
    roles,
    variables,
    ''
  );
  await Duck.mutate(
    tableName,
    `CREATE OR REPLACE TABLE ${table} AS
       SELECT t.*, ${columns}
       FROM ${table} t
       ${joins}
       ORDER BY t.${INTERNAL_COLUMN.ID}`
  );
}

/**
 * The first rows of the entity table as they would read once `variables` are
 * added, without changing it.
 */
export async function previewLongFormatVariables(
  tableName: string,
  sourceTableName: string,
  roles: LongFormatRoles,
  variables: LongFormatVariable[],
  limit: number,
  Duck: DuckClient
): Promise<Record<string, unknown>[]> {
  const rows = Math.max(1, Math.floor(limit));
  const head = `(SELECT * FROM ${sqlIdentifier(tableName)} ORDER BY ${INTERNAL_COLUMN.ID} LIMIT ${rows})`;
  if (variables.length === 0) {
    return rowsOf(await Duck.query(`SELECT * FROM ${head} t`));
  }
  const { columns, joins } = variableJoins(
    sourceTableName,
    roles,
    variables,
    `SELECT ${sqlIdentifier(roles.entity)} FROM ${head}`
  );
  return rowsOf(
    await Duck.query(`
      SELECT t.*, ${columns}
      FROM ${head} t
      ${joins}
      ORDER BY t.${INTERNAL_COLUMN.ID}
    `)
  );
}

/** Removes columns added from the long table. */
export async function dropLongFormatVariables(
  tableName: string,
  columns: string[],
  Duck: DuckClient
): Promise<void> {
  if (columns.length === 0) return;
  const table = sqlIdentifier(tableName);
  await Duck.mutate(
    tableName,
    `CREATE OR REPLACE TABLE ${table} AS
       SELECT * EXCLUDE (${columns.map(sqlIdentifier).join(', ')})
       FROM ${table}
       ORDER BY ${INTERNAL_COLUMN.ID}`
  );
}
