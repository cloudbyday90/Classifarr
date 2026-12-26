/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, jest, test } from '@jest/globals';
import { createPreContractDumpDriver } from '../../services/preContractDump/driver.mjs';
import { createPreContractStorage } from '../../services/preContractDump/storage.mjs';
import { computeLedgerDigest, isDumpValidForContract, readPreContractEvidence } from '../../services/preContractDump/manifest.mjs';
import { checkPreContractDumpReadiness } from '../../services/preContractDump/readiness.mjs';
import { ReconnectingPool } from './helpers/reconnectingPool.mjs';

/**
 * Real pg_dump and pg_restore against the full current schema, inside a throwaway PostgreSQL 18
 * container. The backup directory is bind-mounted at the same path inside the container and the
 * tools run there as this process's user, so the files are written exactly as the application
 * writes them. Linux only: a bind mount at the same path and a numeric user need a Linux host.
 */
const linux = process.platform === 'linux';
const describeLinux = linux ? describe : describe.skip;
const SNAPSHOT = fileURLToPath(new URL('../../../../database/schema/current.sql', import.meta.url));
const HELD = '20990101_000000_fixture_contract.sql';
const ROLE = 'cf_backup_fixture';
const ROLE_PASSWORD = 'fixture-password';

let container;
let hostDir;
let pools = [];

/** Runs the tools inside the container, with the libpq settings rewritten to its own server. */
function containerRun() {
  const user = `${process.getuid()}:${process.getgid()}`;
  return jest.fn(async (command, args, { environment = {}, onChunk = async () => {}, requireOutput = true, signal } = {}) => {
    if (signal?.aborted) throw Object.assign(new Error('backup_cancelled'), { failure: 'cancelled' });
    const env = { LANG: 'C', HOME: '/tmp' };
    for (const key of ['PGDATABASE', 'PGUSER', 'PGPASSWORD', 'PGAPPNAME', 'PGSSLMODE', 'PGCONNECT_TIMEOUT']) {
      if (environment[key] !== undefined) env[key] = environment[key];
    }
    if (environment.PGHOST !== undefined) Object.assign(env, { PGHOST: '127.0.0.1', PGPORT: '5432' });
    const result = await container.exec([path.basename(command), ...args], { user, env });
    if (result.exitCode !== 0 || result.stderr) {
      throw Object.assign(new Error('backup_process_failed'), { failure: result.stderr ? 'stderr' : 'exit', detail: result.stderr });
    }
    const stdout = Buffer.from(result.stdout ?? '');
    if (stdout.length) await onChunk(stdout);
    if (requireOutput && !stdout.length) throw Object.assign(new Error('backup_process_failed'), { failure: 'empty' });
    return stdout.length;
  });
}

function databaseAs(user, password) {
  const options = { host: container.getHost(), port: container.getPort(), database: 'classifarr', user, password };
  const pool = new ReconnectingPool(options);
  pools.push(pool);
  return {
    query: (text, params) => pool.query(text, params),
    async withTransaction(work) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await work(client);
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {}); // swallow-error: the original failure is rethrown.
        throw error;
      } finally {
        client.release();
      }
    },
    pool: { options },
  };
}

async function psql(sql, database = 'classifarr') {
  const result = await container.exec(['psql', '-X', '-v', 'ON_ERROR_STOP=1', '-U', 'test', '-d', database, '-c', sql]);
  if (result.exitCode !== 0) throw new Error(`psql failed: ${result.output}`);
  return result.stdout;
}

describeLinux('pre-contract backup with the real PostgreSQL tools', () => {
  beforeAll(async () => {
    hostDir = await fs.mkdtemp(path.join(os.tmpdir(), 'classifarr-pre-contract-'));
    container = await new PostgreSqlContainer('pgvector/pgvector:0.8.7-pg18')
      .withDatabase('classifarr').withUsername('test').withPassword('test')
      .withBindMounts([{ source: hostDir, target: hostDir, mode: 'rw' }])
      .start();
    await container.copyFilesToContainer([{ source: SNAPSHOT, target: '/tmp/current.sql' }]);
    const loaded = await container.exec(['psql', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-U', 'test', '-d', 'classifarr', '-f', '/tmp/current.sql']);
    if (loaded.exitCode !== 0) throw new Error(`schema load failed: ${loaded.output}`);
    // The application's runtime grants (the selected deployment's cf_runtime), on a fixture role.
    await psql(`CREATE ROLE ${ROLE} LOGIN PASSWORD '${ROLE_PASSWORD}';
      GRANT CONNECT ON DATABASE classifarr TO ${ROLE};
      GRANT USAGE ON SCHEMA public TO ${ROLE};
      GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${ROLE};
      GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${ROLE};`);
  }, 300_000);

  afterAll(async () => {
    await Promise.all(pools.map(pool => pool.end()));
    pools = [];
    await container?.stop();
    if (hostDir) await fs.rm(hostDir, { recursive: true, force: true });
  });

  async function identity(database) {
    const { rows } = await database.query('SELECT filename FROM public.schema_migrations');
    const ledger = rows.map(row => row.filename);
    return { heldBefore: HELD, domain: 'fixture', ledgerDigest: computeLedgerDigest(ledger), ledgerCount: ledger.length };
  }

  test('the runtime role takes a backup whose table of contents lists every base table, verified and restorable', async () => {
    const database = databaseAs(ROLE, ROLE_PASSWORD);
    const storage = createPreContractStorage({ root: path.join(hostDir, 'schema-upgrade-backups') });
    const run = containerRun();
    const readiness = await checkPreContractDumpReadiness({ database, storage, platform: 'linux', run, canExecute: async () => {} });
    expect(readiness).toMatchObject({ ok: true, unavailableReason: null, tools: { ok: true, pgDump: { major: 18 } } });
    expect(readiness.catalog.baseTables).toBeGreaterThan(100);

    const target = await identity(database);
    const driver = createPreContractDumpDriver({ database, storage, platform: 'linux', run, canExecute: async () => {},
      logger: { warn: jest.fn(), info: jest.fn() } });
    const outcome = await driver.runIfDue({ ...target, evidence: { status: 'none', evidence: null } });
    expect(outcome).toMatchObject({ ran: true, outcome: 'complete' });

    const manifest = await storage.readJson(`${outcome.dumpId}.manifest.json`);
    expect(manifest).toMatchObject({ heldBefore: HELD, ledgerDigest: target.ledgerDigest, tableDataEntries: readiness.catalog.baseTables,
      serverVersionNum: expect.any(Number), verification: { list: 'ok', readThrough: 'ok' } });
    const file = await storage.stat(`${outcome.dumpId}.dump`);
    expect(isDumpValidForContract({ manifest, file, identity: target, now: new Date() })).toEqual({ valid: true, reason: null });
    expect((await readPreContractEvidence({ storage, identity: target })).status).toBe('valid');
    expect((await fs.stat(storage.root)).mode & 0o777).toBe(0o700);
    expect((await fs.stat(storage.path(`${outcome.dumpId}.dump`))).mode & 0o777).toBe(0o600);
    expect((await fs.readdir(storage.root)).sort()).toEqual([`${outcome.dumpId}.dump`, `${outcome.dumpId}.manifest.json`]);
    const { rows } = await database.query("SELECT status, resume_after FROM public.schema_upgrade_work WHERE work_kind = 'pre_contract_dump'");
    expect(rows).toEqual([expect.objectContaining({ status: 'complete', resume_after: expect.objectContaining({ evidence: 'dump' }) })]);
    expect(run.mock.calls.map(call => call[1][0])).toEqual(expect.arrayContaining(['--format=custom', '--list', '--file=/dev/null']));

    // The archive restores into an empty database with every base table.
    await psql('CREATE DATABASE restore_check', 'postgres');
    await container.exec(['pg_restore', '-U', 'test', '-d', 'restore_check', '--no-owner', storage.path(`${outcome.dumpId}.dump`)]);
    const restoredTables = await psql("SELECT 'tables=' || count(*) FROM pg_catalog.pg_tables WHERE schemaname = 'public'", 'restore_check');
    expect(restoredTables).toContain(`tables=${readiness.catalog.baseTables}`);
  });

  test('a runtime role that cannot read every table holds the update as unavailable and takes no backup', async () => {
    await psql(`REVOKE SELECT ON public.settings FROM ${ROLE};`);
    const database = databaseAs(ROLE, ROLE_PASSWORD);
    const storage = createPreContractStorage({ root: path.join(hostDir, 'schema-upgrade-backups') });
    const run = containerRun();
    const before = await fs.readdir(storage.root);
    const target = { ...(await identity(database)), heldBefore: '20990102_000000_fixture_next.sql' };
    const driver = createPreContractDumpDriver({ database, storage, platform: 'linux', run, canExecute: async () => {},
      logger: { warn: jest.fn(), info: jest.fn() } });
    expect(await driver.runIfDue({ ...target, evidence: { status: 'none', evidence: null } }))
      .toEqual({ ran: false, reason: 'role_cannot_read_all_tables' });
    expect(driver.status()).toMatchObject({ status: 'failed', reasonId: 'role_cannot_read_all_tables' });
    expect(driver.actions().find(action => action.id === 'attest').available).toBe(true);
    expect(run.mock.calls.some(call => call[0].endsWith('pg_dump') && call[1][0] !== '--version')).toBe(false);
    expect(await fs.readdir(storage.root)).toEqual(before);
    await psql(`GRANT SELECT ON public.settings TO ${ROLE};`);
  });
});

test('the real-tool backup tests run on Linux only', () => {
  expect(typeof describeLinux).toBe('function');
});
