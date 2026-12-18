import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DuckDBContext } from '$lib/features/duckdb/types';

const {
  executeQueryMock,
  registerFilesMock,
  dropRegisteredFileMock,
  addRowIdMock,
  restoreNormalizedColumnNamesMock,
  runInTransactionMock
} = vi.hoisted(() => ({
  executeQueryMock: vi.fn(),
  registerFilesMock: vi.fn(),
  dropRegisteredFileMock: vi.fn(),
  addRowIdMock: vi.fn(),
  restoreNormalizedColumnNamesMock: vi.fn(),
  runInTransactionMock: vi.fn(
    async (_connection: unknown, callback: () => Promise<void>) => callback()
  )
}));

vi.mock('$lib/features/duckdb/core/query', () => ({
  executeQuery: executeQueryMock
}));

vi.mock('$lib/features/duckdb/core/transaction', () => ({
  runInTransaction: runInTransactionMock
}));

vi.mock('$lib/features/duckdb/io/file-registry', () => ({
  dropRegisteredFile: dropRegisteredFileMock,
  generateUniqueTableName: vi.fn(() => 'generated_table'),
  registerFiles: registerFilesMock
}));

vi.mock('$lib/features/duckdb/io/reader-utils', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$lib/features/duckdb/io/reader-utils')
  >()),
  addRowId: addRowIdMock,
  dropBlankRows: vi.fn(),
  restoreNormalizedColumnNames: restoreNormalizedColumnNamesMock
}));

import { readTabular } from '$lib/features/duckdb/io/tabular-reader';

function createContext(): DuckDBContext {
  return {
    db: {
      registerFileText: vi.fn()
    } as unknown as DuckDBContext['db'],
    connection: {} as DuckDBContext['connection'],
    loaded_files: new Map(),
    registered_files: new Set(),
    table_files: new Map(),
    table_metadata: new Map(),
    describeCache: new Map(),
    rowCountCache: new Map(),
    extensionLoads: new Map([['spatial', Promise.resolve()]]),
    localExtensionRepositoryConfigured: false,
    bundleVariant: 'eh'
  };
}

describe('readTabular', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    registerFilesMock.mockImplementation(
      async (_db, _registeredFiles, files: File[]) => {
        files.forEach((file) => {
          Object.assign(file, { id: `registered:${file.name}'suffix` });
        });
      }
    );
    executeQueryMock.mockImplementation(async (_connection, sql: string) =>
      sql.includes('COUNT(*)') ? [{ cnt: 1 }] : undefined
    );
    addRowIdMock.mockResolvedValue(undefined);
    restoreNormalizedColumnNamesMock.mockResolvedValue(undefined);
  });

  it('escapes table and file identifiers while allowlisting CSV options', async () => {
    const ctx = createContext();
    const file = new File(['a|b\n1|2'], 'quoted.csv', { type: 'text/csv' });

    await readTabular(ctx, file, {
      tablename: 'table"name',
      delimiter: '|',
      decimal_separator: '"',
      thousands_separator: "'"
    });

    const queries = executeQueryMock.mock.calls.map(([, sql]) => String(sql));
    const importQuery = queries.find((sql) => sql.includes('read_csv'));

    expect(importQuery).toContain('CREATE OR REPLACE TABLE "table""name"');
    expect(importQuery).toContain("read_csv('registered:quoted.csv''suffix'");
    expect(importQuery).toContain("decimal_separator='.'");
    expect(importQuery).toContain("delim='|'");
    expect(importQuery).not.toContain('thousands=');
    expect(addRowIdMock).toHaveBeenCalledWith(ctx.connection, 'table"name');
  });

  it('should read a Windows-1252 file again in UTF-8 when its headers are off', async () => {
    const ctx = createContext();
    // "Département|Préfecture" with é as the single Windows-1252 byte 0xE9.
    const bytes = new Uint8Array([
      ...[0x44, 0xe9, 0x70, 0x61, 0x72, 0x74, 0x65, 0x6d, 0x65, 0x6e, 0x74],
      0x7c,
      ...[0x50, 0x72, 0xe9, 0x66, 0x65, 0x63, 0x74, 0x75, 0x72, 0x65],
      0x0a,
      ...[0x41, 0x69, 0x6e, 0x7c, 0x42, 0x6f, 0x75, 0x72, 0x67, 0x0a]
    ]);
    const file = new File([bytes], 'latin1-pipe.csv', { type: 'text/csv' });
    const registered: File[] = [];
    registerFilesMock.mockImplementation(
      async (_db, _registeredFiles, files: File[]) => {
        files.forEach((registeredFile) => {
          registered.push(registeredFile);
          Object.assign(registeredFile, {
            id: `registered:${registered.length}`
          });
        });
      }
    );
    executeQueryMock.mockImplementation(async (_connection, sql: string) => {
      if (sql.includes("read_csv('registered:1'")) {
        throw new Error('Invalid unicode (byte sequence mismatch) detected');
      }
      return sql.includes('COUNT(*)') ? [{ cnt: 2 }] : undefined;
    });

    await readTabular(ctx, file, {
      tablename: 'departements',
      header: false,
      delimiter: '|'
    });

    expect(registered).toHaveLength(2);
    expect(await registered[1].text()).toContain('Département|Préfecture');
  });

  it('should read a header-less CSV again without its invalid lines when the first read fails', async () => {
    const ctx = createContext();
    const file = new File(
      ['code,nom\nA1,Alpha\nC3,Charlie,extra\nD4,Delta\n'],
      'entiers-une-ligne-invalide.csv',
      { type: 'text/csv' }
    );
    executeQueryMock.mockImplementation(async (_connection, sql: string) => {
      if (sql.includes('read_csv') && !sql.includes('ignore_errors=true')) {
        throw new Error('Invalid Input Error: Error when sniffing file');
      }
      return sql.includes('COUNT(*)') ? [{ cnt: 3 }] : [];
    });

    await readTabular(ctx, file, {
      tablename: 'sans_entete',
      header: false,
      delimiter: ','
    });

    const reads = executeQueryMock.mock.calls
      .map(([, sql]) => String(sql))
      .filter((sql) => sql.includes('read_csv'));
    expect(reads.at(-1)).toContain('ignore_errors=true');
    expect(reads.at(-1)).toContain('header=false');
  });

  it('rejects unsupported CSV delimiters before building SQL', async () => {
    const ctx = createContext();
    const file = new File(['a,b\n1,2'], 'data.csv', { type: 'text/csv' });

    await expect(
      readTabular(ctx, file, {
        tablename: 'tbl',
        delimiter: "'"
      })
    ).rejects.toThrow();

    expect(executeQueryMock).not.toHaveBeenCalled();
  });
});
