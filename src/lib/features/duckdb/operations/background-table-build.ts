import { LogCategory, logger } from '$lib/features/commons/utils/logger';
import { registerTableMutationCallback } from '../cache/cache-manager';
import { waitForQueryIdle } from '../core/query-activity';
import { sqlIdentifier } from '$lib/features/commons/utils/sql.utils';
import type { DuckClient } from '../duck';

// DuckDB WASM runs one query at a time: a batch only starts once the connection
// is idle, so a foreground query waits for one short batch at most.
const BATCH_ROW_COUNT = 1000;
const FOREGROUND_IDLE_MS = 30;

export interface BackgroundTableBuildOptions {
  sourceTable: string;
  targetTable: string;
  projection: string;
  /** Another background build this one starts after. */
  after?: Promise<unknown>;
}

interface BackgroundTableBuild {
  sourceTable: string;
  stale: boolean;
  pending: boolean;
  settled: Promise<boolean>;
}

const buildsByTarget = new Map<string, BackgroundTableBuild>();
let buildCount = 0;

registerTableMutationCallback((table: string) => {
  for (const build of buildsByTarget.values()) {
    if (build.sourceTable === table) {
      build.stale = true;
    }
  }
});

/**
 * Materializes `SELECT projection FROM sourceTable` into targetTable without
 * holding the DuckDB queue, in source row order. The target only ever holds a
 * complete result: rows are written to a staging table swapped in at the end.
 */
export function buildTableInBackground(
  duck: DuckClient,
  options: BackgroundTableBuildOptions
): void {
  buildCount += 1;
  const stagingTable = `${options.targetTable}__building_${buildCount}`;
  const build: BackgroundTableBuild = {
    sourceTable: options.sourceTable,
    stale: false,
    pending: true,
    settled: Promise.resolve(false)
  };
  const isCurrent = () =>
    buildsByTarget.get(options.targetTable) === build && !build.stale;

  buildsByTarget.set(options.targetTable, build);
  build.settled = buildInBatches(duck, options, stagingTable, isCurrent)
    .catch(async (error) => {
      logger.warn(
        `Building ${options.targetTable} in a single pass`,
        LogCategory.DUCKDB,
        error
      );
      await dropTable(duck, stagingTable);
      if (!isCurrent()) return false;
      await duck.mutate(
        options.targetTable,
        `
        CREATE OR REPLACE TABLE ${sqlIdentifier(options.targetTable)} AS
        SELECT ${options.projection} FROM ${sqlIdentifier(options.sourceTable)}
      `
      );
      return isCurrent();
    })
    .catch((error) => {
      logger.error(
        `Failed to build ${options.targetTable}`,
        LogCategory.DUCKDB,
        error
      );
      return false;
    })
    .finally(() => {
      build.pending = false;
    });
}

/**
 * Runs a build that cannot be split into batches once the connection has been
 * idle for idleMs, and marks its target tables pending until it settles. A
 * single query of the build holds the connection to its end, so the longer
 * idle delay lets the queries a step fires on opening go first.
 */
export function runTableBuildInBackground(
  sourceTable: string,
  targetTables: readonly string[],
  run: (isCurrent: () => boolean) => Promise<void>,
  idleMs: number
): Promise<boolean> {
  const build: BackgroundTableBuild = {
    sourceTable,
    stale: false,
    pending: true,
    settled: Promise.resolve(false)
  };
  for (const targetTable of targetTables) {
    buildsByTarget.set(targetTable, build);
  }

  build.settled = (async () => {
    const isCurrent = () => !build.stale;
    await waitForQueryIdle(idleMs);
    if (!isCurrent()) return false;
    await run(isCurrent);
    return isCurrent();
  })()
    .catch((error) => {
      logger.error(
        `Failed to build ${targetTables.join(', ')}`,
        LogCategory.DUCKDB,
        error
      );
      return false;
    })
    .finally(() => {
      build.pending = false;
    });
  return build.settled;
}

async function buildInBatches(
  duck: DuckClient,
  { sourceTable, targetTable, projection, after }: BackgroundTableBuildOptions,
  stagingTable: string,
  isCurrent: () => boolean
): Promise<boolean> {
  await after;
  const selectBatch = (start: number) => `
    SELECT ${projection} FROM ${sqlIdentifier(sourceTable)}
    WHERE rowid >= ${start} AND rowid < ${start + BATCH_ROW_COUNT}
  `;

  await waitForQueryIdle(FOREGROUND_IDLE_MS);
  const rows = (await duck.query(
    `SELECT MAX(rowid) AS max_row_id FROM ${sqlIdentifier(sourceTable)}`,
    { format: 'array' }
  )) as Array<{ max_row_id: number | bigint | null }>;
  const maxRowId = Number(rows[0]?.max_row_id ?? -1);

  await duck.query(
    `CREATE OR REPLACE TABLE ${sqlIdentifier(stagingTable)} AS ${selectBatch(0)}`
  );
  for (
    let start = BATCH_ROW_COUNT;
    start <= maxRowId;
    start += BATCH_ROW_COUNT
  ) {
    await waitForQueryIdle(FOREGROUND_IDLE_MS);
    if (!isCurrent()) {
      await dropTable(duck, stagingTable);
      return false;
    }
    await duck.query(
      `INSERT INTO ${sqlIdentifier(stagingTable)} ${selectBatch(start)}`
    );
  }

  if (!isCurrent()) {
    await dropTable(duck, stagingTable);
    return false;
  }
  await duck.mutate(
    [targetTable, stagingTable],
    `
    DROP TABLE IF EXISTS ${sqlIdentifier(targetTable)};
    ALTER TABLE ${sqlIdentifier(stagingTable)} RENAME TO ${sqlIdentifier(targetTable)};
  `
  );
  return true;
}

async function dropTable(duck: DuckClient, table: string): Promise<void> {
  await duck
    .query(`DROP TABLE IF EXISTS ${sqlIdentifier(table)}`)
    .catch(() => undefined);
}

export function isTableBuildPending(targetTable: string): boolean {
  return buildsByTarget.get(targetTable)?.pending ?? false;
}

/** A build waits for an idle connection before it starts: pending covers that wait. */
export function hasPendingTableBuilds(): boolean {
  for (const build of buildsByTarget.values()) {
    if (build.pending) return true;
  }
  return false;
}

export async function waitForTableBuild(targetTable: string): Promise<void> {
  await buildsByTarget.get(targetTable)?.settled;
}

export async function isBuiltTableFresh(targetTable: string): Promise<boolean> {
  const build = buildsByTarget.get(targetTable);
  if (!build) return false;
  const built = await build.settled;
  return built && buildsByTarget.get(targetTable) === build && !build.stale;
}
