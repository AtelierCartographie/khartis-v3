import type { AsyncDuckDBConnection } from '@duckdb/duckdb-wasm';
import {
  sqlIdentifier,
  sqlString
} from '$lib/features/commons/utils/sql.utils';
import { LogCategory, logger } from '$lib/features/commons/utils/logger';
import { DUCK_CONST } from '../constants';
import { executeQuery } from '../core/query';
import type { RowsQuery } from './text-dates';

/**
 * Insee secret marker « s » (secret statistique). It is not a global null
 * token: as a value it is too common in text columns. It is read as missing
 * only in a column whose other values are all numbers.
 */
export const NUMERIC_SECRET_MARKERS = ['s'] as const;

export interface NumberFormatOptions {
  decimalSeparator: string;
  thousandsSeparator?: string;
  /** Replaces NUMERIC_SECRET_MARKERS for a source with its own conventions. */
  markers?: readonly string[];
}

function buildNumberText(
  columnRef: string,
  { decimalSeparator, thousandsSeparator }: NumberFormatOptions
): string {
  let text = `trim(${columnRef}::VARCHAR)`;
  if (thousandsSeparator) {
    text = `replace(${text}, ${sqlString(thousandsSeparator)}, '')`;
  }
  if (decimalSeparator !== '.') {
    text = `replace(${text}, ${sqlString(decimalSeparator)}, '.')`;
  }
  return text;
}

// Integers past this bound do not fit a BIGINT: such a column stays a number
// as a DOUBLE, as the XLSX reader types it, instead of casting to NULL.
const BIGINT_LIMIT = '9223372036854775807';

/**
 * Converts each text column made only of numbers and secret markers into a
 * number column, the markers emptied. Returns the converted column names.
 */
export async function promoteSecretMarkedNumberColumns(
  query: RowsQuery,
  tableName: string,
  format: NumberFormatOptions
): Promise<string[]> {
  return promoteNumberTextColumns(query, tableName, format, {
    requireMarker: true
  });
}

/**
 * Converts each text column made only of numbers (secret markers allowed)
 * into a number column, as the CSV sniffer types it. A CSV read again as text
 * after a malformed row gets back its number columns this way; codes with a
 * leading zero stay text, as read_csv keeps them.
 */
export async function promoteNumericTextColumns(
  query: RowsQuery,
  tableName: string,
  format: NumberFormatOptions
): Promise<string[]> {
  return promoteNumberTextColumns(query, tableName, format, {
    requireMarker: false
  });
}

async function promoteNumberTextColumns(
  query: RowsQuery,
  tableName: string,
  format: NumberFormatOptions,
  { requireMarker }: { requireMarker: boolean }
): Promise<string[]> {
  const table = sqlIdentifier(tableName);
  const markers = (format.markers ?? NUMERIC_SECRET_MARKERS)
    .map(sqlString)
    .join(', ');
  const columns = ((await query(
    `SELECT column_name FROM information_schema.columns WHERE table_name = ${sqlString(tableName)} AND data_type = 'VARCHAR'`
  )) ?? []) as Array<{ column_name?: unknown }>;
  const promoted: string[] = [];

  for (const { column_name: name } of columns) {
    if (typeof name !== 'string' || name.startsWith('__')) continue;
    const ref = sqlIdentifier(name);
    const value = `trim(${ref}::VARCHAR)`;
    const number = buildNumberText(ref, format);
    const rows = await query(
      `SELECT
         COUNT(*) FILTER (WHERE ${value} IN (${markers})) AS markers,
         COUNT(*) FILTER (WHERE ${value} <> '' AND ${value} NOT IN (${markers})) AS numbers,
         COUNT(*) FILTER (WHERE ${value} <> '' AND ${value} NOT IN (${markers}) AND TRY_CAST(${number} AS DOUBLE) IS NULL) AS others,
         COUNT(*) FILTER (WHERE regexp_matches(${value}, '^[+-]?0[0-9]')) AS codes,
         COUNT(*) FILTER (WHERE ${value} <> '' AND ${value} NOT IN (${markers}) AND TRY_CAST(${number} AS DOUBLE) <> trunc(TRY_CAST(${number} AS DOUBLE))) AS non_integers,
         COUNT(*) FILTER (WHERE abs(TRY_CAST(${number} AS DOUBLE)) >= ${BIGINT_LIMIT}) AS huge
       FROM ${table} WHERE ${ref} IS NOT NULL`
    );
    const row = rows[0] ?? {};
    if (
      (requireMarker && Number(row.markers ?? 0) === 0) ||
      Number(row.numbers ?? 0) === 0 ||
      Number(row.others ?? 0) > 0 ||
      // « 01 », « 06 » … are codes, not numbers.
      Number(row.codes ?? 0) > 0
    ) {
      continue;
    }
    const type =
      Number(row.non_integers ?? 0) === 0 && Number(row.huge ?? 0) === 0
        ? 'BIGINT'
        : 'DOUBLE';
    await query(
      `ALTER TABLE ${table} ALTER COLUMN ${ref} SET DATA TYPE ${type} USING CASE WHEN ${value} IN (${markers}) OR ${value} = '' THEN NULL ELSE TRY_CAST(${number} AS ${type}) END`
    );
    promoted.push(name);
  }

  return promoted;
}

/**
 * Import step after a CSV recovery read as text: recognition is best-effort
 * and never fails the import.
 */
export async function promoteImportedNumericText(
  connection: AsyncDuckDBConnection,
  tableName: string,
  format: NumberFormatOptions
): Promise<void> {
  const query: RowsQuery = async (sql) =>
    ((await executeQuery(connection, sql, {
      format: DUCK_CONST.QUERY_FORMAT.ARRAY
    })) ?? []) as Record<string, unknown>[];
  try {
    await promoteNumericTextColumns(query, tableName, format);
  } catch (error) {
    logger.warn('Number recognition failed', LogCategory.DUCKDB, {
      error,
      extra: { tableName }
    });
  }
}

/** Import step: recognition is best-effort and never fails the import. */
export async function promoteImportedSecretMarkedNumbers(
  connection: AsyncDuckDBConnection,
  tableName: string,
  format: NumberFormatOptions
): Promise<void> {
  const query: RowsQuery = async (sql) =>
    ((await executeQuery(connection, sql, {
      format: DUCK_CONST.QUERY_FORMAT.ARRAY
    })) ?? []) as Record<string, unknown>[];
  try {
    await promoteSecretMarkedNumberColumns(query, tableName, format);
  } catch (error) {
    logger.warn('Secret marker recognition failed', LogCategory.DUCKDB, {
      error,
      extra: { tableName }
    });
  }
}
