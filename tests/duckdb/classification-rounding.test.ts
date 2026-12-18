import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { breaks as breaksMacros } from '$lib/features/duckdb/macros/breaks';
import {
  createTestInstance,
  destroyTestInstance,
  query,
  run,
  type TestDuckDB
} from '../pipeline/duckdb-node-helper';

const state = vi.hoisted(() => ({ db: null as TestDuckDB | null }));

vi.mock('$lib/features/duckdb', () => ({
  Duck: {
    query: async (sql: string) => {
      const rows = await query(state.db!, sql);
      return {
        numRows: rows.length,
        getChild: (name: string) => ({
          get: (index: number) => rows[index]?.[name]
        })
      };
    }
  }
}));

vi.mock('$lib/features/commons/stores/visualization.store.svelte', () => ({
  ClassificationMethod: {
    EQUAL_INTERVAL: 'equal_interval',
    QUANTILES: 'quantiles',
    KMEANS: 'kmeans',
    MANUAL: 'manual',
    Q6: 'q6',
    NESTED_MEANS: 'nested_means',
    HEAD_TAIL: 'head_tail'
  }
}));

vi.mock('$lib/features/duckdb/orchestrator/orchestrator.svelte', () => ({
  duckDBOrchestrator: {
    getDatasetBySourceFile: (tableName: string) => ({ tableName }),
    datasetsVersion: 1
  }
}));

vi.mock('$lib/features/commons/utils/logger', () => ({
  logger: { warn: vi.fn(), debug: vi.fn(), error: vi.fn() },
  LogCategory: { DATA: 'DATA', DUCKDB: 'DUCKDB' }
}));

import {
  calculateBreaks,
  calculateDivergingBreaks,
  sanitizeBreaks
} from '$lib/features/commons/services/classification.service';
import type { ClassificationMethod } from '$lib/features/commons/stores/visualization.store.svelte';
import { logger } from '$lib/features/commons/utils/logger';

/** Deterministic pseudo-random numbers in [0, 1[, so a failure can be replayed. */
function createRandom(seed: number): () => number {
  let current = seed;
  return () => {
    current = (current * 16807) % 2147483647;
    return (current - 1) / 2147483646;
  };
}

function series(
  seed: number,
  size: number,
  draw: (random: number, index: number) => number
): number[] {
  const random = createRandom(seed);
  return Array.from({ length: size }, (_, index) => draw(random(), index));
}

const SERIES: Record<string, number[]> = {
  sparse: [0.2, 1.0, 1.1, 3.4, 7.3, 12.8],
  one_decimal: series(1, 96, (r) => Math.round(r * 300) / 10),
  long_decimals: series(2, 200, (r) => r / 97),
  stretched: series(3, 150, (r) => Math.round(Math.exp(r * 14))),
  negative: series(4, 80, (r) => -Math.round(r * 5000) / 100),
  crossing_zero: series(5, 120, (r) => Math.round((r - 0.4) * 800) / 10),
  zero_inflated: series(6, 100, (r, i) => (i % 3 ? 0 : Math.round(r * 90))),
  repeated: series(7, 100, (r) => Math.floor(r * 12)),
  tiny: series(8, 60, (r) => r * 1e-6),
  outlier: [...series(9, 100, (_, i) => i + 1), 27367]
};

const METHODS: Array<[method: string, macro: string, classes: number[]]> = [
  ['kmeans', 'kmeans', [3, 5, 8]],
  ['quantiles', 'quantile', [3, 5, 8]],
  ['equal_interval', 'equi_width', [3, 5, 8]],
  ['q6', 'q6', [6]],
  ['nested_means', 'nested_means', [2, 4, 8]],
  ['head_tail', 'headtail2', [12]]
];

/** Class sizes as the map draws them: [a, b[, on the values and breaks JavaScript holds. */
function countClasses(values: number[], breaks: number[]): number[] {
  const counts = new Array<number>(breaks.length + 1).fill(0);
  for (const value of values) {
    counts[breaks.filter((threshold) => threshold <= value).length] += 1;
  }
  return counts;
}

async function rawBreaks(
  table: string,
  macro: string,
  classes: number
): Promise<number[]> {
  const values = SERIES[table];
  const [row] = await query(
    state.db!,
    `SELECT ${macro}('${table}', 'v', ${classes})::DOUBLE[] AS breaks`
  );
  return sanitizeBreaks(
    row.breaks as number[],
    Math.min(...values),
    Math.max(...values)
  );
}

beforeAll(async () => {
  state.db = await createTestInstance();
  await state.db.connection.run(breaksMacros);
  for (const [table, values] of Object.entries(SERIES)) {
    await run(state.db, `CREATE TABLE ${table} (v DOUBLE)`);
    // Cast from text: a plain decimal literal can lose the last digit of a double.
    const rows = values.map((value) => `('${value}'::DOUBLE)`).join(', ');
    await run(state.db, `INSERT INTO ${table} VALUES ${rows}`);
  }
});

afterAll(async () => {
  await destroyTestInstance(state.db!);
});

describe('rounding never moves a value to another class', () => {
  // The service lowers a class count that reaches the distinct values: leave those out.
  const cases = Object.entries(SERIES).flatMap(([table, values]) =>
    METHODS.flatMap(([method, macro, counts]) =>
      counts
        .filter((classes) => classes < new Set(values).size)
        .map((classes) => [table, method, macro, classes] as const)
    )
  );

  it.each(cases)('%s, %s (%s), %i classes', async (...args) => {
    const [table, method, macro, classes] = args;
    const raw = await rawBreaks(table, macro, classes);
    const result = await calculateBreaks({
      datasetId: table,
      columnName: 'v',
      method: method as ClassificationMethod,
      numClasses: classes
    });

    if (raw.length === 0) {
      expect(result).toBeNull();
      return;
    }
    const expected = countClasses(SERIES[table], raw);
    expect(countClasses(SERIES[table], result!.breaks)).toEqual(expected);
    expect(result!.counts).toEqual(expected);
    // A warning means the whole rounding was thrown away.
    expect(logger.warn).not.toHaveBeenCalled();
  });
});

describe('rounding around a breakpoint', () => {
  it.each(['kmeans', 'quantiles', 'equal_interval'])(
    'keeps the breakpoint as typed and every value on its side (%s)',
    async (method) => {
      const values = SERIES.crossing_zero;
      const breakpointValue = 3.17;
      const result = await calculateDivergingBreaks({
        datasetId: 'crossing_zero',
        columnName: 'v',
        method: method as ClassificationMethod,
        breakpointValue,
        lowerClassCount: 3,
        upperClassCount: 4
      });

      const { breaks, counts, breakpointLowerClassCount } = result!;
      expect(breakpointLowerClassCount).toBe(3);
      expect(breaks).toHaveLength(6);
      expect(breaks[2]).toBe(breakpointValue);
      expect(breaks).toEqual([...breaks].sort((a, b) => a - b));
      expect(countClasses(values, breaks)).toEqual(counts);
    }
  );
});
