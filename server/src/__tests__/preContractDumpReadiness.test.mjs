/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, jest, test } from '@jest/globals';
import {
  assessDumpConnection, assessDumpTools, checkPreContractDumpReadiness, dumpConnectionEnvironment, parseToolVersion,
  PRE_CONTRACT_DUMP_TOOLS, probeDumpTools, readDumpCatalog,
} from '../services/preContractDump/readiness.mjs';

const versionRun = (dump = 'pg_dump (PostgreSQL) 18.4 (Debian 18.4-1.pgdg130+1)', restore = 'pg_restore (PostgreSQL) 18.4') =>
  jest.fn(async (command, args, options) => {
    expect(args).toEqual(['--version']);
    expect(options.environment).toEqual({ PATH: '/usr/bin:/bin', LANG: 'C' });
    await options.onChunk(Buffer.from(`${command.endsWith('pg_dump') ? dump : restore}\n`));
    return 1;
  });
const catalogRow = (overrides = {}) => ({ server_version_num: 180004, database_bytes: '52428800', base_tables: 140,
  unreadable_relations: 0, row_secured_tables: 0, unusable_schemas: 0, ...overrides });
const CONNECTION = { host: '/run/postgresql', port: 5432, database: 'classifarr', user: 'cf_runtime', password: undefined };

describe('tool probe', () => {
  test('fixed tool paths in the image', () => {
    expect(PRE_CONTRACT_DUMP_TOOLS).toEqual({ pgDump: '/usr/bin/pg_dump', pgRestore: '/usr/bin/pg_restore' });
  });

  test('versions are parsed from the first line only', () => {
    expect(parseToolVersion('pg_dump (PostgreSQL) 18.4 (Debian 18.4-1)')).toEqual({ tool: 'pg_dump', major: 18, version: '18.4' });
    expect(parseToolVersion('pg_restore (PostgreSQL) 19beta1')).toEqual({ tool: 'pg_restore', major: 19, version: '19' });
    for (const text of ['psql (PostgreSQL) 18.4', 'pg_dump 18.4', '', 'pg_dump (PostgreSQL) 1234.5']) expect(parseToolVersion(text)).toBeNull();
  });

  test('ready on Linux with both tools answering their version', async () => {
    const run = versionRun();
    const canExecute = jest.fn(async () => {});
    expect(await probeDumpTools({ platform: 'linux', run, canExecute })).toEqual({ ok: true,
      pgDump: { tool: 'pg_dump', major: 18, version: '18.4' }, pgRestore: { tool: 'pg_restore', major: 18, version: '18.4' } });
    expect(canExecute.mock.calls).toEqual([['/usr/bin/pg_dump'], ['/usr/bin/pg_restore']]);
  });

  test.each([
    ['another platform', { platform: 'win32' }, 'platform_unsupported'],
    ['a tool that cannot be executed', { canExecute: async () => { throw new Error('ENOENT'); } }, 'pg_dump_missing'],
    ['a tool that fails to answer', { run: jest.fn(async () => { throw new Error('backup_process_failed'); }) }, 'pg_dump_missing'],
    ['a tool that answers something else', { run: versionRun('psql (PostgreSQL) 18.4') }, 'pg_dump_missing'],
  ])('%s is %s', async (_label, overrides, reason) => {
    expect(await probeDumpTools({ platform: 'linux', run: versionRun(), canExecute: async () => {}, ...overrides }))
      .toEqual({ ok: false, reason });
  });
});

describe('connection', () => {
  test('socket or TCP connections with plain parameters are usable; the environment carries only libpq settings', () => {
    expect(assessDumpConnection(CONNECTION)).toEqual({ ok: true, reason: null });
    expect(assessDumpConnection({ ...CONNECTION, host: 'postgres', password: 'secret' }).ok).toBe(true);
    expect(dumpConnectionEnvironment(CONNECTION)).toEqual({ PATH: '/usr/bin:/bin', LANG: 'C', PGCONNECT_TIMEOUT: '5',
      PGHOST: '/run/postgresql', PGPORT: '5432', PGDATABASE: 'classifarr', PGUSER: 'cf_runtime',
      PGAPPNAME: 'classifarr-pre-contract-backup', PGSSLMODE: 'disable' });
    expect(dumpConnectionEnvironment({ ...CONNECTION, password: 'secret' }).PGPASSWORD).toBe('secret');
  });

  test.each([
    [{ ...CONNECTION, ssl: { rejectUnauthorized: true } }],
    [{ ...CONNECTION, connectionString: 'postgres://x' }],
    [{ ...CONNECTION, host: '' }],
    [{ ...CONNECTION, user: 'a\nb' }],
    [{ ...CONNECTION, port: 70_000 }],
    [{ ...CONNECTION, password: () => 'secret' }],
    [null],
  ])('%j is connection_unsupported', options => {
    expect(assessDumpConnection(options)).toEqual({ ok: false, reason: 'connection_unsupported' });
  });
});

describe('catalog read and the combined verdict', () => {
  test('one literal catalog query, no table data', async () => {
    const query = jest.fn(async () => ({ rows: [catalogRow()] }));
    expect(await readDumpCatalog({ query })).toEqual({ serverVersionNum: 180004, serverMajor: 18, databaseBytes: 52_428_800,
      baseTables: 140, unreadableRelations: 0, rowSecuredTables: 0, unusableSchemas: 0 });
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0]).toHaveLength(1);
    expect(query.mock.calls[0][0]).toMatch(/has_table_privilege/);
    await expect(readDumpCatalog({ query: async () => ({ rows: [catalogRow({ database_bytes: 'x' })] }) })).rejects.toThrow('dump_catalog_unreadable');
  });

  const probe = { ok: true, pgDump: { major: 18 }, pgRestore: { major: 18 } };
  const catalog = { serverMajor: 18, unreadableRelations: 0, rowSecuredTables: 0, unusableSchemas: 0 };
  test.each([
    [probe, { ok: true }, catalog, null],
    [{ ok: false, reason: 'pg_dump_missing' }, { ok: true }, catalog, 'pg_dump_missing'],
    [probe, { ok: false, reason: 'connection_unsupported' }, catalog, 'connection_unsupported'],
    [{ ...probe, pgDump: { major: 17 } }, { ok: true }, catalog, 'pg_dump_older_than_server'],
    [probe, { ok: true }, { ...catalog, serverMajor: 19 }, 'pg_dump_older_than_server'],
    [probe, { ok: true }, { ...catalog, unreadableRelations: 1 }, 'role_cannot_read_all_tables'],
    [probe, { ok: true }, { ...catalog, rowSecuredTables: 1 }, 'role_cannot_read_all_tables'],
    [probe, { ok: true }, { ...catalog, unusableSchemas: 1 }, 'role_cannot_read_all_tables'],
  ])('verdict %#: %s', (tools, connection, catalogRead, reason) => {
    expect(assessDumpTools({ tools, connection, catalog: catalogRead }).reason).toBe(reason);
  });

  test('the readiness check runs every cheap check without taking a backup', async () => {
    const database = { query: jest.fn(async () => ({ rows: [catalogRow()] })), pool: { options: CONNECTION } };
    const storage = { inspect: jest.fn(async () => 'missing'), availableBytes: jest.fn(async () => 10 * 1024 ** 3) };
    const result = await checkPreContractDumpReadiness({ database, storage, platform: 'linux', run: versionRun(), canExecute: async () => {} });
    expect(result).toMatchObject({ ok: true, unavailableReason: null, storage: 'missing', space: { admitted: true } });
    storage.inspect.mockRejectedValue(new Error('storage_unavailable'));
    expect(await checkPreContractDumpReadiness({ database, storage, platform: 'linux', run: versionRun(), canExecute: async () => {} }))
      .toMatchObject({ ok: false, unavailableReason: 'storage_unavailable' });
    expect(await checkPreContractDumpReadiness({ database, storage, platform: 'win32' }))
      .toMatchObject({ ok: false, unavailableReason: 'platform_unsupported' });
  });
});
