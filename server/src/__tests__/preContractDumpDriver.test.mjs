/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { createPreContractDumpDriver } from '../services/preContractDump/driver.mjs';
import { createPreContractStorage, newEntryId } from '../services/preContractDump/storage.mjs';
import { buildDumpManifest, computeLedgerDigest, readPreContractEvidence } from '../services/preContractDump/manifest.mjs';
import { PreContractDumpError } from '../services/preContractDump/reasons.mjs';
import { attestationFromWorkRow } from '../services/preContractDump/attestation.mjs';
import { parseMigrationClassHeader } from '../config/migrationClass.mjs';

const HELD = '20990101_000000_contract.sql';
const LEDGER = ['20240101_000000_a.sql', '20240102_000000_b.sql'];
const DIGEST = computeLedgerDigest(LEDGER);
const GIB = 1024 ** 3;
const START = new Date('2026-12-11T12:00:00.000Z');
const target = (evidence = { status: 'none', evidence: null }) => ({ heldBefore: HELD, domain: 'media', ledgerDigest: DIGEST,
  ledgerCount: 2, evidence });
const versionRun = jest.fn(async (command, _args, options) => {
  await options.onChunk(Buffer.from(`${command.endsWith('pg_dump') ? 'pg_dump' : 'pg_restore'} (PostgreSQL) 18.4\n`));
  return 1;
});

/** An in-memory `schema_upgrade_work` row and catalog that answers the driver's literal SQL. */
function fakeDatabase({ databaseBytes = 50 * 1024 * 1024, baseTables = 10, soaked = [], clock }) {
  let row = null;
  const statements = [];
  const raw = () => (row ? { ...row, resume_after: { ...row.resume_after } } : null);
  const query = jest.fn(async (text, params = []) => {
    statements.push(text);
    if (text.startsWith('SET ')) return { rows: [] };
    if (text.includes("to_regclass('public.schema_upgrade_work')")) return { rows: [{ present: true }] };
    if (text.startsWith('INSERT INTO public.schema_upgrade_work')) {
      row ??= { work_key: params[0], domain: params[1], status: 'pending', reason_id: null, attempts: 0, revision: 0,
        resume_after: JSON.parse(params[2]), started_at: null, updated_at: clock(), completed_at: null };
      return { rows: [] };
    }
    if (text.includes("SET status = 'pending', reason_id = NULL, attempts = 0")) {
      Object.assign(row, { status: 'pending', reason_id: null, attempts: 0, resume_after: JSON.parse(params[1]), domain: params[2],
        revision: row.revision + 1, updated_at: clock(), started_at: null, completed_at: null });
      return { rows: [raw()] };
    }
    if (text.includes('SET status = $2, reason_id = $3')) {
      const [, status, reasonId, attempts, resumeAfter, started] = params;
      Object.assign(row, { status, reason_id: reasonId, attempts, resume_after: JSON.parse(resumeAfter), revision: row.revision + 1,
        updated_at: clock(), started_at: started ? clock() : row.started_at, completed_at: status === 'complete' ? clock() : null });
      return { rows: [raw()] };
    }
    if (text.includes('SET resume_after = $3::jsonb')) {
      if (!row || row.revision !== params[1]) return { rows: [] };
      Object.assign(row, { resume_after: JSON.parse(params[2]), updated_at: clock() });
      return { rows: [raw()] };
    }
    if (text.includes('FROM public.schema_upgrade_work WHERE')) return { rows: row && row.work_key === params[0] ? [raw()] : [] };
    if (text.includes('FROM public.schema_migrations')) return { rows: soaked.filter(name => params[0].includes(name)).map(filename => ({ filename })) };
    if (text.includes('pg_database_size')) {
      return { rows: [{ server_version_num: 180004, database_bytes: String(databaseBytes), base_tables: baseTables,
        unreadable_relations: 0, row_secured_tables: 0, unusable_schemas: 0 }] };
    }
    throw new Error(`unexpected statement: ${text}`);
  });
  return {
    query,
    withTransaction: jest.fn(async work => work({ query })),
    pool: { options: { host: '/run/postgresql', port: 5432, database: 'classifarr', user: 'cf_runtime' } },
    statements,
    get row() { return row; },
    setRow(next) { row = next; },
  };
}

let root;
let storage;
let clock;
let logger;

beforeEach(async () => {
  root = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'classifarr-pcd-driver-')), 'schema-upgrade-backups');
  storage = createPreContractStorage({ root });
  let now = START.getTime();
  clock = Object.assign(() => new Date(now), { advance: ms => { now += ms; } });
  logger = { warn: jest.fn(), info: jest.fn() };
});
afterEach(async () => { await fs.rm(path.dirname(root), { recursive: true, force: true }); });

/** A fake verified backup: the files a real one leaves, with a valid manifest. */
const writeBackup = async ({ dumpId, heldBefore = HELD, ledgerDigest = DIGEST, createdAt = clock().toISOString(), completedAt = createdAt, bytes = 64 }) => {
  await storage.prepare();
  // 0600 like a real backup: on POSIX the storage refuses files others can read.
  await fs.writeFile(path.join(root, `${dumpId}.dump`), Buffer.alloc(bytes, 1), { mode: 0o600 });
  const manifest = buildDumpManifest({ dumpId, createdAt, completedAt, bytes, sha256: 'e'.repeat(64), serverVersionNum: 180004,
    pgDumpVersion: '18.4', databaseBytes: 1000, ledgerCount: 2, ledgerDigest, heldBefore, buildRevision: 'unknown',
    tableDataEntries: 10, verification: { list: 'ok', readThrough: 'ok' } });
  await storage.writeJsonAtomic(`${dumpId}.manifest.json`, manifest);
  return manifest;
};

function setup({ databaseOptions = {}, platform = 'linux', free = 100 * GIB, takeDump, ...overrides } = {}) {
  const database = fakeDatabase({ clock, ...databaseOptions });
  const take = takeDump ?? jest.fn(async ({ identity, onPhase, onProgress }) => {
    const dumpId = newEntryId('pcd', clock());
    onPhase('dump', { dumpId });
    onProgress(32);
    onPhase('verify', { dumpId, bytes: 64 });
    return writeBackup({ dumpId, heldBefore: identity.heldBefore, ledgerDigest: identity.ledgerDigest });
  });
  const driver = createPreContractDumpDriver({ database, storage, platform, run: versionRun, canExecute: async () => {},
    statfs: async () => ({ bavail: free / 4096, bsize: 4096 }), now: clock, monotonicNow: () => clock().getTime(), logger,
    takeDump: take, ...overrides });
  const evidence = () => readPreContractEvidence({ storage, identity: { heldBefore: HELD, ledgerDigest: DIGEST }, now: clock() });
  return { database, driver, take, evidence };
}

const action = (driver, extra = {}) => ({ workKind: 'pre_contract_dump', workKey: HELD, revision: driver.status().revision, ...extra });
async function until(check) {
  for (let tries = 0; tries < 200 && !check(); tries += 1) await new Promise(resolve => { setTimeout(resolve, 5); });
  if (!check()) throw new Error('condition_not_reached');
}

describe('the automatic backup', () => {
  test('this release packages no migration that requires a backup, so the assessment names no target', async () => {
    const directory = fileURLToPath(new URL('../../../database/migrations/', import.meta.url));
    const files = (await fs.readdir(directory)).filter(name => name.endsWith('.sql'));
    expect(files.length).toBeGreaterThan(100);
    const requiring = [];
    for (const name of files) {
      const parsed = parseMigrationClassHeader(await fs.readFile(path.join(directory, name), 'utf8'));
      if (parsed.ok && parsed.header.requires.includes('dump')) requiring.push(name);
    }
    expect(requiring).toEqual([]);
  });

  test('never runs without a target, so a build with no gated file needing a backup never takes one', async () => {
    const s = setup();
    await s.driver.refresh(null);
    expect(await s.driver.runIfDue(null)).toEqual({ ran: false, reason: 'not_due' });
    expect(s.database.query).not.toHaveBeenCalled();
    expect(s.take).not.toHaveBeenCalled();
    expect(s.driver.status()).toBeNull();
  });

  test('takes, verifies and records one backup; the row mirrors it and logs stay off the database', async () => {
    const s = setup();
    await s.driver.refresh(target());
    expect(s.driver.status()).toMatchObject({ status: 'pending', revision: null, location: root, confirmationPhrase: 'I HAVE A BACKUP',
      freshnessMinutes: 60, maxAttempts: 4 });
    const outcome = await s.driver.runIfDue(target());
    expect(outcome).toMatchObject({ ran: true, outcome: 'complete', dumpId: expect.stringMatching(/^pcd-/) });
    expect(s.take).toHaveBeenCalledWith(expect.objectContaining({ toolVersion: '18.4', timeLimitMs: 600_000,
      identity: { heldBefore: HELD, ledgerDigest: DIGEST, ledgerCount: 2 }, catalog: expect.objectContaining({ baseTables: 10 }) }));
    expect(s.database.row).toMatchObject({ status: 'complete', reason_id: null, attempts: 0 });
    expect(s.database.row.resume_after).toMatchObject({ evidence: 'dump', dumpId: outcome.dumpId, ledgerDigest: DIGEST });
    expect((await s.evidence()).status).toBe('valid');
    expect(s.database.statements).toContain('SET TRANSACTION READ ONLY');
    expect(logger.info).toHaveBeenCalledWith('The pre-contract backup is verified', expect.objectContaining({ dumpId: outcome.dumpId }));
    for (const call of logger.warn.mock.calls) expect(call[2]).toMatchObject({ skipDbPersist: true });
    // With valid evidence the steps are complete and nothing runs again.
    await s.driver.refresh(target({ status: 'valid', evidence: { kind: 'dump', id: outcome.dumpId, createdAt: START.toISOString() } }));
    expect(s.driver.steps().map(step => step.status)).toEqual(['complete', 'complete']);
    expect(await s.driver.runIfDue()).toEqual({ ran: false, reason: 'evidence_valid' });
    expect(s.take).toHaveBeenCalledTimes(1);
  });

  test('progress is live while the backup runs: phase, bytes, elapsed time and the time limit', async () => {
    let release;
    let report;
    const takeDump = jest.fn(({ onPhase, onProgress }) => new Promise(resolve => {
      report = { onPhase, onProgress };
      release = resolve;
    }));
    const s = setup({ takeDump });
    const running = s.driver.runIfDue(target());
    await until(() => report);
    report.onPhase('dump', { dumpId: 'pcd-20261211T120000Z-00000001' });
    report.onProgress(4096);
    clock.advance(5000);
    expect(s.driver.status()).toMatchObject({ status: 'running', phase: 'dump', bytesWritten: 4096, elapsedMs: 5000,
      timeLimitMs: 600_000, databaseBytes: 50 * 1024 * 1024 });
    expect(s.driver.steps().map(step => step.status)).toEqual(['running', 'pending']);
    expect(s.driver.actions().find(entry => entry.id === 'cancel')).toEqual({ id: 'cancel', available: true, unavailableReason: null });
    report.onPhase('verify', { dumpId: 'pcd-20261211T120000Z-00000001', bytes: 8192 });
    expect(s.driver.steps().map(step => step.status)).toEqual(['complete', 'running']);
    release(await writeBackup({ dumpId: 'pcd-20261211T120000Z-00000001' }));
    expect((await running).outcome).toBe('complete');
  });

  test('stray partial files and dumps without a manifest are removed before a backup starts', async () => {
    const s = setup();
    await storage.prepare();
    for (const name of ['pcd-20261211T100000Z-00000001.dump.partial', 'pcd-20261211T100000Z-00000002.dump',
      'pcd-20261211T100000Z-00000003.manifest.json.partial']) await fs.writeFile(path.join(root, name), 'x');
    await s.driver.runIfDue(target());
    const left = await fs.readdir(root);
    expect(left.some(name => name.startsWith('pcd-20261211T100000Z'))).toBe(false);
  });
});

describe('conditions that block the backup', () => {
  test.each([
    ['another platform', { platform: 'win32' }, 'platform_unsupported'],
    ['missing tools', { canExecute: async () => { throw new Error('ENOENT'); } }, 'pg_dump_missing'],
    ['an encrypted connection', { databaseOptions: {} , tlsConnection: true }, 'connection_unsupported'],
  ])('%s fails the backup as unavailable and offers the attestation, not a retry loop', async (_label, options, reasonId) => {
    const { tlsConnection, ...rest } = options;
    const s = setup(rest);
    if (tlsConnection) s.database.pool.options = { ...s.database.pool.options, ssl: true };
    expect(await s.driver.runIfDue(target())).toEqual({ ran: false, reason: reasonId });
    expect(s.database.row).toMatchObject({ status: 'failed', reason_id: reasonId, attempts: 0 });
    const revision = s.database.row.revision;
    await s.driver.runIfDue(target());
    expect(s.database.row.revision).toBe(revision);
    expect(s.take).not.toHaveBeenCalled();
    expect(s.driver.actions().find(entry => entry.id === 'attest')).toEqual({ id: 'attest', available: true, unavailableReason: null });
  });

  test('not enough disk space waits with the needed and available bytes, refreshes them without a new revision, and starts once space is free', async () => {
    let free = 1 * GIB;
    const s = setup({ statfs: async () => ({ bavail: free / 4096, bsize: 4096 }) });
    expect(await s.driver.runIfDue(target())).toEqual({ ran: false, reason: 'space_insufficient' });
    const needed = Math.ceil(50 * 1024 * 1024 * 1.2) + GIB;
    expect(s.driver.status()).toMatchObject({ status: 'failed', reasonId: 'space_insufficient', neededBytes: needed, availableBytes: GIB });
    const revision = s.database.row.revision;
    free = GIB + 4096;
    await s.driver.runIfDue(target());
    expect(s.database.row.revision).toBe(revision);
    expect(s.driver.status().availableBytes).toBe(GIB + 4096);
    free = 2 * GIB;
    expect((await s.driver.runIfDue(target())).outcome).toBe('complete');
  });

  test('two kept backups for other updates: a soaked oldest is removed automatically', async () => {
    const s = setup({ databaseOptions: { soaked: ['20980101_000000_first.sql'] } });
    const first = await writeBackup({ dumpId: 'pcd-20261001T000000Z-00000001', heldBefore: '20980101_000000_first.sql',
      ledgerDigest: 'a'.repeat(64), createdAt: '2026-10-01T00:00:00.000Z' });
    await writeBackup({ dumpId: 'pcd-20261101T000000Z-00000002', heldBefore: '20980201_000000_second.sql',
      ledgerDigest: 'b'.repeat(64), createdAt: '2026-11-01T00:00:00.000Z' });
    expect((await s.driver.runIfDue(target())).outcome).toBe('complete');
    const left = await fs.readdir(root);
    expect(left.some(name => name.startsWith(first.dumpId))).toBe(false);
    expect(left.filter(name => name.endsWith('.manifest.json'))).toHaveLength(2);
    expect(logger.warn).toHaveBeenCalledWith('An upgrade backup was deleted', expect.objectContaining({ why: 'retention_after_soak' }),
      { skipDbPersist: true });
  });

  test('an unsoaked oldest holds with storage_full; only the named oldest can be deleted, and then the backup starts', async () => {
    const s = setup();
    const first = await writeBackup({ dumpId: 'pcd-20261001T000000Z-00000001', heldBefore: '20980101_000000_first.sql',
      ledgerDigest: 'a'.repeat(64), createdAt: '2026-10-01T00:00:00.000Z' });
    const second = await writeBackup({ dumpId: 'pcd-20261101T000000Z-00000002', heldBefore: '20980201_000000_second.sql',
      ledgerDigest: 'b'.repeat(64), createdAt: '2026-11-01T00:00:00.000Z' });
    expect(await s.driver.runIfDue(target())).toEqual({ ran: false, reason: 'storage_full' });
    expect(s.driver.status()).toMatchObject({ reasonId: 'storage_full', oldest: { dumpId: first.dumpId, heldBefore: first.heldBefore } });
    expect(s.driver.actions().find(entry => entry.id === 'delete_oldest').available).toBe(true);
    const user = { userId: '1', username: 'admin' };
    expect((await s.driver.deleteOldest(action(s.driver, { dumpId: second.dumpId }), user)).outcome).toBe('conflict');
    expect((await fs.readdir(root)).filter(name => name.endsWith('.manifest.json'))).toHaveLength(2);
    const deleted = await s.driver.deleteOldest(action(s.driver, { dumpId: first.dumpId }), user);
    expect(deleted.outcome).toBe('changed');
    expect(deleted.work.status).toBe('pending');
    expect((await fs.readdir(root)).some(name => name.startsWith(first.dumpId))).toBe(false);
    expect(logger.warn).toHaveBeenCalledWith('An administrator deleted the oldest upgrade backup',
      expect.objectContaining({ dumpId: first.dumpId, username: 'admin' }), { skipDbPersist: true });
    expect((await s.driver.runIfDue(target())).outcome).toBe('complete');
  });
});

describe('failures and retries', () => {
  test('a transient failure retries automatically with backoff, at most four attempts, then waits for Retry', async () => {
    const takeDump = jest.fn(async () => { throw new PreContractDumpError('verify_read_failed'); });
    const s = setup({ takeDump });
    expect(await s.driver.runIfDue(target())).toEqual({ ran: true, outcome: 'failed', reasonId: 'verify_read_failed' });
    expect(s.driver.status()).toMatchObject({ status: 'pending', attempts: 1, reasonId: 'verify_read_failed',
      nextAttemptAt: '2026-12-11T12:01:00.000Z' });
    expect(await s.driver.runIfDue(target())).toEqual({ ran: false, reason: 'backoff' });
    for (const wait of [60_000, 120_000, 240_000]) {
      clock.advance(wait);
      await s.driver.runIfDue(target());
    }
    expect(takeDump).toHaveBeenCalledTimes(4);
    expect(s.driver.status()).toMatchObject({ status: 'failed', attempts: 4, reasonId: 'verify_read_failed' });
    clock.advance(3_600_000);
    expect(await s.driver.runIfDue(target())).toEqual({ ran: false, reason: 'waiting_for_administrator' });
    const retried = await s.driver.retry(action(s.driver), { userId: '1', username: 'admin' });
    expect(retried.work).toMatchObject({ status: 'pending', attempts: 0, reasonId: null });
    await s.driver.runIfDue(target());
    expect(takeDump).toHaveBeenCalledTimes(5);
  });

  test.each(['dump_timeout', 'no_space_left'])('%s is never retried automatically', async reasonId => {
    const takeDump = jest.fn(async () => { throw new PreContractDumpError(reasonId); });
    const s = setup({ takeDump });
    await s.driver.runIfDue(target());
    expect(s.driver.status()).toMatchObject({ status: 'failed', reasonId, attempts: 0 });
    clock.advance(3_600_000);
    expect(await s.driver.runIfDue(target())).toEqual({ ran: false, reason: 'waiting_for_administrator' });
    expect(s.driver.actions().find(entry => entry.id === 'retry').available).toBe(true);
  });

  test('a verify failure shows on the verify step; a backup left running by a stopped process is interrupted', async () => {
    const s = setup({ takeDump: jest.fn(async ({ onPhase }) => { onPhase('verify', { dumpId: 'pcd-20261211T120000Z-00000001', bytes: 1 });
      throw new PreContractDumpError('verify_table_count_mismatch'); }) });
    await s.driver.runIfDue(target());
    expect(s.driver.steps().map(step => [step.status, step.lastError?.reasonId ?? null]))
      .toEqual([['pending', null], ['pending', 'verify_table_count_mismatch']]);
    s.database.setRow({ ...s.database.row, status: 'running', revision: s.database.row.revision + 1 });
    clock.advance(600_000);
    const fresh = setup();
    fresh.database.setRow(s.database.row);
    expect(await fresh.driver.runIfDue(target())).toEqual({ ran: false, reason: 'interrupted' });
    expect(fresh.database.row).toMatchObject({ status: 'pending', reason_id: 'dump_interrupted', attempts: 2 });
  });

  test('a verified manifest whose row was never marked complete is mirrored', async () => {
    const s = setup();
    await s.driver.runIfDue(target());
    s.database.setRow({ ...s.database.row, status: 'running' });
    const dumpId = s.database.row.resume_after.dumpId;
    await s.driver.runIfDue(target({ status: 'valid', evidence: { kind: 'dump', id: dumpId, createdAt: START.toISOString() } }));
    expect(s.database.row).toMatchObject({ status: 'complete' });
    expect(s.database.row.resume_after).toMatchObject({ evidence: 'dump', dumpId });
  });
});

describe('administrator cancel and replay', () => {
  const blockingDump = () => jest.fn(({ signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => setImmediate(() => reject(new PreContractDumpError('cancelled_by_administrator', { cancelled: true }))));
  }));

  test('cancel aborts the running backup, waits for it to stop, and is never retried automatically', async () => {
    const s = setup({ takeDump: blockingDump() });
    const running = s.driver.runIfDue(target());
    await until(() => s.driver.isRunning() && s.take.mock.calls.length === 1);
    const seen = action(s.driver);
    const cancelled = await s.driver.cancel(seen, { userId: '1', username: 'admin' });
    expect(cancelled.outcome).toBe('changed');
    expect(s.driver.isRunning()).toBe(false);
    expect(await running).toEqual({ ran: true, outcome: 'cancelled' });
    expect(s.database.row).toMatchObject({ status: 'cancelled', reason_id: 'cancelled_by_administrator' });
    expect(s.driver.steps()[0]).toMatchObject({ status: 'cancelled', lastError: { reasonId: 'cancelled_by_administrator' } });
    expect(await s.driver.runIfDue(target())).toEqual({ ran: false, reason: 'waiting_for_administrator' });
    // A repeated cancel naming the revision first seen is answered without acting; a retry naming it conflicts.
    expect((await s.driver.cancel(seen)).outcome).toBe('unchanged');
    expect((await s.driver.retry(seen)).outcome).toBe('conflict');
    expect((await s.driver.retry(action(s.driver))).outcome).toBe('changed');
    expect((await s.driver.retry(seen)).outcome).toBe('unchanged');
  });

  test('a backup that finishes after it was cancelled never becomes evidence', async () => {
    let finish;
    const s = setup({ takeDump: jest.fn(() => new Promise(resolve => { finish = resolve; })) });
    const running = s.driver.runIfDue(target());
    await until(() => s.driver.isRunning() && s.take.mock.calls.length === 1);
    const manifest = await writeBackup({ dumpId: 'pcd-20261211T120000Z-0000000a' });
    // Simulate the cancel landing in the row between the end of verification and the completion write.
    s.database.setRow({ ...s.database.row, status: 'cancelled', revision: s.database.row.revision + 1 });
    finish(manifest);
    expect(await running).toEqual({ ran: true, outcome: 'superseded' });
    expect((await fs.readdir(root)).some(name => name.startsWith(manifest.dumpId))).toBe(false);
  });

  test('stopping the process while a backup runs saves it as pending without counting an attempt', async () => {
    const s = setup({ takeDump: blockingDump() });
    const running = s.driver.runIfDue(target());
    await until(() => s.driver.isRunning() && s.take.mock.calls.length === 1);
    await s.driver.stop();
    expect(await running).toEqual({ ran: true, outcome: 'stopped' });
    expect(s.database.row).toMatchObject({ status: 'pending', reason_id: 'dump_interrupted', attempts: 0 });
    expect(await s.driver.runIfDue(target())).toEqual({ ran: false, reason: 'not_due' });
  });

  /** A backup held inside its first check (the tools' versions) until `go` is called. */
  function heldInPreconditions(options = {}) {
    let go;
    const gate = new Promise(resolve => { go = resolve; });
    const run = jest.fn(async (...args) => { await gate; return versionRun(...args); });
    return { ...setup({ run, ...options }), run, go };
  }

  test('a restore stops a backup that is still getting ready: nothing is taken or counted, and it runs after the restore', async () => {
    const s = heldInPreconditions();
    const running = s.driver.runIfDue(target());
    await until(() => s.run.mock.calls.length === 1);
    expect(s.driver.isRunning()).toBe(false);
    const stopped = s.driver.interrupt();
    // The version check itself is told to stop, so the restore does not wait for it.
    expect(s.run.mock.calls[0][2].signal.aborted).toBe(true);
    s.go();
    await stopped;
    expect(await running).toEqual({ ran: false, reason: 'interrupted' });
    expect(s.take).not.toHaveBeenCalled();
    expect(s.database.row).toMatchObject({ status: 'pending', reason_id: null, attempts: 0 });
    expect((await s.driver.runIfDue(target())).outcome).toBe('complete');
  });

  test('a restore that arrives while the backup is being marked as running stops it before pg_dump starts', async () => {
    const s = setup({ takeDump: jest.fn() });
    const { query } = s.database;
    let stopped;
    s.database.withTransaction.mockImplementation(async work => {
      const result = await work({ query });
      if (s.database.row?.status === 'running' && !stopped) stopped = s.driver.interrupt();
      return result;
    });
    expect(await s.driver.runIfDue(target())).toEqual({ ran: true, outcome: 'stopped' });
    await stopped;
    expect(s.take).not.toHaveBeenCalled();
    expect(s.database.row).toMatchObject({ status: 'pending', reason_id: 'dump_interrupted', attempts: 0 });
  });

  test('stopping the process also ends a backup that is getting ready', async () => {
    const s = heldInPreconditions();
    const running = s.driver.runIfDue(target());
    await until(() => s.run.mock.calls.length === 1);
    const stopped = s.driver.stop();
    s.go();
    await stopped;
    expect(await running).toEqual({ ran: false, reason: 'interrupted' });
    expect(s.take).not.toHaveBeenCalled();
  });

  test('actions for another file, or an unknown row, are not found', async () => {
    const s = setup();
    for (const name of ['cancel', 'retry', 'deleteOldest', 'attest']) {
      expect((await s.driver[name]({ workKind: 'pre_contract_dump', workKey: 'other.sql', revision: 0 })).outcome).toBe('not_found');
    }
    await s.driver.refresh(target());
    expect((await s.driver.cancel({ workKind: 'pre_contract_dump', workKey: HELD, revision: 0 })).outcome).toBe('not_found');
  });
});

describe('administrator attestation', () => {
  test('only while the backup cannot run here, with the exact phrase; saved in the row, bound to this contract, and logged', async () => {
    const s = setup({ platform: 'win32' });
    await s.driver.runIfDue(target());
    const user = { userId: '7', username: 'admin' };
    expect((await s.driver.attest(action(s.driver, { confirmation: 'i have a backup' }), user)).outcome).toBe('confirmation_mismatch');
    const seen = action(s.driver, { confirmation: 'I HAVE A BACKUP' });
    const attested = await s.driver.attest(seen, user);
    expect(attested.outcome).toBe('changed');
    expect(attested.work).toMatchObject({ status: 'complete', evidence: 'attestation', attestedBy: user, ledgerDigest: DIGEST,
      unavailableReason: 'platform_unsupported' });
    const attestation = attestationFromWorkRow(attested.work);
    expect(attestation).toMatchObject({ heldBefore: HELD, ledgerDigest: DIGEST, statement: 'I have a current backup of this database taken by other means.' });
    const evidence = await readPreContractEvidence({ storage, identity: { heldBefore: HELD, ledgerDigest: DIGEST }, attestation, now: clock() });
    expect(evidence).toMatchObject({ status: 'valid', evidence: { kind: 'attestation', id: attestation.attestationId } });
    expect((await readPreContractEvidence({ storage, identity: { heldBefore: '20990102_000000_next.sql', ledgerDigest: DIGEST },
      attestation, now: clock() })).status).toBe('none');
    expect(logger.warn).toHaveBeenCalledWith('An administrator confirmed a current backup taken outside Classifarr',
      expect.objectContaining({ attestationId: attestation.attestationId, username: 'admin', userId: '7' }), { skipDbPersist: true });
    expect((await s.driver.attest(seen, user)).outcome).toBe('unchanged');
    await s.driver.refresh(target(evidence));
    expect(s.driver.status().attestation).toEqual({ attestedAt: attestation.createdAt, username: 'admin' });
  });

  test.each(['dump_timeout', 'dump_failed', 'verify_read_failed'])('after %s the administrator may confirm their own backup once automatic retries are used up', async reasonId => {
    const s = setup({ takeDump: jest.fn(async () => { throw new PreContractDumpError(reasonId); }) });
    const user = { userId: '7', username: 'admin' };
    const attestable = () => s.driver.actions().find(entry => entry.id === 'attest').available;
    await s.driver.runIfDue(target());
    if (reasonId !== 'dump_timeout') {
      expect(attestable()).toBe(false);
      expect((await s.driver.attest(action(s.driver, { confirmation: 'I HAVE A BACKUP' }), user)).outcome).toBe('conflict');
      for (const wait of [60_000, 120_000, 240_000]) { clock.advance(wait); await s.driver.runIfDue(target()); }
    }
    expect(s.driver.status()).toMatchObject({ status: 'failed', reasonId });
    expect(attestable()).toBe(true);
    const attested = await s.driver.attest(action(s.driver, { confirmation: 'I HAVE A BACKUP' }), user);
    expect(attested).toMatchObject({ outcome: 'changed', work: { status: 'complete', evidence: 'attestation', unavailableReason: reasonId } });
    expect((await readPreContractEvidence({ storage, identity: { heldBefore: HELD, ledgerDigest: DIGEST },
      attestation: attestationFromWorkRow(attested.work), now: clock() })).status).toBe('valid');
  });

  test('refused while Classifarr can take its own backup', async () => {
    const s = setup({ takeDump: jest.fn(async () => { throw new PreContractDumpError('no_space_left'); }) });
    await s.driver.runIfDue(target());
    expect(s.driver.actions().find(entry => entry.id === 'attest')).toEqual({ id: 'attest', available: false, unavailableReason: 'backup_possible' });
    expect((await s.driver.attest(action(s.driver, { confirmation: 'I HAVE A BACKUP' }), { userId: '1', username: 'a' })).outcome)
      .toBe('unchanged');
    expect(s.database.row.status).toBe('failed');
  });
});
