/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { jest } from '@jest/globals';
import { computeLedgerDigest } from '../services/preContractDump/manifest.mjs';
import { createRestoreWorkDatabase } from './helpers/restoreWorkDatabase.mjs';

const DUMP_ID = 'pcd-20261213T100000Z-0a1b2c3d';
const HELD = '20991213_000000_contract_fixture.sql';
const DUMP_LEDGER = ['001_init.sql', '20261201_000000_previous.sql'];
const AFTER_LEDGER = [...DUMP_LEDGER, HELD, '20991213_000100_after.sql'];

const verifyRestoreSource = jest.fn();
const checkRestoreAvailability = jest.fn();
const listRestoreCandidates = jest.fn();
const rewriteRecordsAfterRestore = jest.fn();
const snapshotRecordRows = jest.fn();
const writeRestoreMarker = jest.fn();
const removeRestoreMarker = jest.fn();
const readRestoreMarkers = jest.fn();

const availability = await import('../services/preContractRestore/availability.mjs');
jest.unstable_mockModule('../services/preContractRestore/availability.mjs', () => ({ ...availability,
  checkRestoreAvailability, listRestoreCandidates }));
jest.unstable_mockModule('../services/preContractRestore/verifySource.mjs', () => ({ verifyRestoreSource,
  readRestoreManifest: jest.fn() }));
const records = await import('../services/preContractRestore/records.mjs');
jest.unstable_mockModule('../services/preContractRestore/records.mjs', () => ({ ...records, rewriteRecordsAfterRestore,
  snapshotRecordRows, writeRestoreMarker, removeRestoreMarker, readRestoreMarkers }));
const { createPreContractRestoreDriver } = await import('../services/preContractRestore/driver.mjs');

const manifest = Object.freeze({ dumpId: DUMP_ID, createdAt: '2026-12-13T10:00:00.000Z', bytes: 2048, databaseBytes: 4096,
  heldBefore: HELD, ledgerDigest: computeLedgerDigest(DUMP_LEDGER), ledgerCount: DUMP_LEDGER.length, buildRevision: 'unknown',
  tableDataEntries: 2 });
const candidate = Object.freeze({ dumpId: DUMP_ID, shortId: '0a1b2c3d', createdAt: manifest.createdAt, bytes: 2048, databaseBytes: 4096,
  heldBefore: HELD, ledgerDigest: manifest.ledgerDigest, ledgerCount: 2, buildRevision: 'unknown' });
const requestDetails = { heldBefore: HELD, ledgerDigest: manifest.ledgerDigest, ledgerCount: 2, bytes: 2048, databaseBytes: 4096,
  dumpCreatedAt: manifest.createdAt, buildRevision: 'unknown', requestedBy: { userId: '7', username: 'admin' },
  requestedAt: '2026-12-13T11:00:00.000Z', origin: 'normal' };
const pendingRow = (extra = {}) => ({ work_kind: 'pre_contract_restore', work_key: DUMP_ID, domain: 'upgrade_restore', status: 'pending',
  reason_id: null, attempts: 0, revision: 1, resume_after: requestDetails, updated_at: '2026-12-13T11:00:00.000Z', ...extra });
const admin = { userId: '7', username: 'admin' };

/** A database whose restore pipeline replaces the ledger and the work table with the backup's. */
function setup({ rows = [pendingRow()], restore = 'commit', lock = true, freeBytes = 1e12 } = {}) {
  const database = createRestoreWorkDatabase({ ledger: AFTER_LEDGER, rows });
  const session = { query: jest.fn(async sql => {
    if (/pg_try_advisory_lock/.test(sql)) return { rows: [{ acquired: lock }] };
    if (/FROM pg_catalog.pg_namespace n WHERE n.nspname = 'public'/.test(sql)) {
      return { rows: [{ owner: 'pg_database_owner', comment: 'standard public schema', default_acl: false,
        grants: [{ grantee: null, privilege: 'USAGE', grantable: false }], default_privileges: [] }] };
    }
    return { rows: [] };
  }),
    release: jest.fn() };
  database.pool = { options: { host: '127.0.0.1', port: 5432, user: 'classifarr', database: 'classifarr' }, connect: jest.fn(async () => session) };
  const commit = () => {
    database.state.ledger = [...DUMP_LEDGER];
    for (const key of [...database.work.keys()]) if (key.startsWith('pre_contract_restore|')) database.work.delete(key);
  };
  const run = jest.fn(async options => {
    if (restore === 'commit') { commit(); return {}; }
    if (restore === 'commit_then_lost') { commit(); throw Object.assign(new Error('x'), { failure: 'exit' }); }
    if (restore === 'unclear') { commit(); database.state.ledger = ['unrelated.sql']; throw Object.assign(new Error('x'), { failure: 'exit' }); }
    if (restore === 'fail') throw Object.assign(new Error('ERROR: relation "users" does not exist'), { failure: 'stderr' });
    if (restore === 'wait') {
      await new Promise(resolve => { options.signal.addEventListener('abort', resolve, { once: true }); });
      throw Object.assign(new Error('x'), { failure: 'cancelled' });
    }
    throw new Error(`unexpected ${options.source.args}`);
  });
  const hooks = { prepare: jest.fn(async () => {}), resume: jest.fn(), onWriteStart: jest.fn(async () => {}), onWriteEnd: jest.fn() };
  const logger = { warn: jest.fn(), info: jest.fn() };
  const space = { freeBytes };
  const driver = createPreContractRestoreDriver({ database, storage: { root: '/app/data/schema-upgrade-backups', path: name => `/backups/${name}` },
    runPipeline: run, logger, releaseMap: () => null, runnerFactory: () => ({ getMigrationFiles: () => [...AFTER_LEDGER],
      fs: { readFileSync: () => '-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0\n'
        + '-- classifarr-migration: class=contract domain=users\n' }, path: { join: (...parts) => parts.join('/') },
      migrationsDir: '/migrations' }),
    sleep: async () => {}, cancelSettleMs: 1000, readFreeBytes: async () => space.freeBytes, ...hooks });
  return { database, session, run, hooks, logger, driver, space };
}

beforeEach(() => {
  jest.resetAllMocks();
  checkRestoreAvailability.mockResolvedValue({ ok: true, reasonId: null, serverMajor: 18 });
  listRestoreCandidates.mockResolvedValue([candidate]);
  verifyRestoreSource.mockResolvedValue(manifest);
  snapshotRecordRows.mockResolvedValue([{ work_kind: 'pre_contract_dump', work_key: HELD, status: 'complete' }]);
  writeRestoreMarker.mockResolvedValue(undefined);
  removeRestoreMarker.mockResolvedValue(undefined);
  readRestoreMarkers.mockResolvedValue([]);
  rewriteRecordsAfterRestore.mockImplementation(async (_database, plan) => ({
    restore: { workKind: 'pre_contract_restore', workKey: plan.restore.workKey, status: 'complete', reasonId: null,
      revision: plan.restore.revision, attempts: plan.restore.attempts, ...plan.restore.details },
    gate: { workKey: plan.gate.workKey, status: 'cancelled' } }));
});

test('a request saved in normal mode runs on start: verified, restored in one step, records written, checks resumed', async () => {
  const { driver, database, run, hooks, session } = setup();
  await driver.refresh({ heldBefore: null });
  await driver.recover();
  const outcome = await driver.runPending();
  expect(outcome).toEqual({ ran: true, outcome: 'restored' });
  expect(hooks.prepare).toHaveBeenCalledTimes(1);
  expect(session.query.mock.calls[0]).toEqual(['SELECT pg_try_advisory_lock($1) AS acquired', [2023]]);
  expect(verifyRestoreSource.mock.calls[0][0]).toMatchObject({ dumpId: DUMP_ID, packaged: AFTER_LEDGER, timeLimitMs: 600_000 });
  expect(run).toHaveBeenCalledTimes(1);
  const [pipeline] = run.mock.calls[0];
  expect(pipeline.source.args).toEqual(['--file=-', '--no-owner', '--no-privileges', `/backups/${DUMP_ID}.dump`]);
  expect(pipeline.apply.args).toEqual(expect.arrayContaining(['ON_ERROR_STOP=1', '--dbname=classifarr', '--file=-']));
  expect(pipeline.preamble).toMatch(/^DROP SCHEMA public CASCADE;\nCREATE SCHEMA public;\nALTER SCHEMA public OWNER TO "pg_database_owner";/);
  expect(pipeline.timeoutMs).toBe(600_000);
  expect(writeRestoreMarker.mock.invocationCallOrder[0]).toBeLessThan(run.mock.invocationCallOrder[0]);
  expect(hooks.onWriteStart.mock.invocationCallOrder[0]).toBeLessThan(run.mock.invocationCallOrder[0]);
  expect(hooks.onWriteEnd).toHaveBeenCalledTimes(1);
  const plan = rewriteRecordsAfterRestore.mock.calls[0][1];
  expect(plan.gate).toEqual({ workKey: HELD, domain: 'users' });
  expect(plan.rows).toEqual([{ work_kind: 'pre_contract_dump', work_key: HELD, status: 'complete' }]);
  // The request was revision 1, running 2, restoring 3; the rewritten row is the next one.
  expect(plan.restore).toMatchObject({ workKey: DUMP_ID, revision: 4, status: 'complete', attempts: 1 });
  expect(plan.restore.details).toMatchObject({ heldBefore: HELD, recordsSaved: true, phase: null });
  expect(removeRestoreMarker).toHaveBeenCalledWith(expect.anything(), DUMP_ID);
  expect(session.release).toHaveBeenCalledWith(true);
  expect(hooks.resume).toHaveBeenCalledTimes(1);
  expect(driver.blocking()).toBe(false);
  const status = driver.status();
  expect(status.result).toMatchObject({ dumpId: DUMP_ID, heldBefore: HELD, recordsSaved: true, outcome: 'restored',
    target: { mapAvailable: false, release: null, heldBefore: HELD, buildRevision: 'unknown' } });
  expect(database.state.ledger).toEqual(DUMP_LEDGER);
});

test('a backup that fails verification is not restored and is marked unusable', async () => {
  const { PreContractRestoreError } = await import('../services/preContractRestore/reasons.mjs');
  verifyRestoreSource.mockRejectedValue(new PreContractRestoreError('hash_mismatch'));
  const { driver, database, run, hooks } = setup();
  await driver.refresh({ heldBefore: null });
  expect(await driver.runPending()).toEqual({ ran: true, outcome: 'failed', reasonId: 'hash_mismatch' });
  expect(run).not.toHaveBeenCalled();
  expect(writeRestoreMarker).not.toHaveBeenCalled();
  expect(hooks.onWriteStart).not.toHaveBeenCalled();
  expect(database.row(DUMP_ID)).toMatchObject({ status: 'failed', reason_id: 'hash_mismatch' });
  expect(database.row(DUMP_ID).resume_after.failedPhase).toBe('verify');
  const status = driver.status();
  expect(status.request).toMatchObject({ status: 'failed', reasonId: 'hash_mismatch', unusable: true });
  const retry = await driver.start({ workKey: DUMP_ID, revision: database.row(DUMP_ID).revision, confirmation: '0a1b2c3d' }, admin);
  expect(retry.outcome).toBe('unavailable');
  expect(hooks.resume).toHaveBeenCalledTimes(1);
});

test('without enough free space a requested restore stops before it writes, shows both numbers and runs once there is room', async () => {
  const needed = Math.ceil(manifest.databaseBytes * 1.2) + 1024 ** 3;
  const { driver, database, run, hooks, logger, space } = setup({ freeBytes: needed - 1 });
  await driver.refresh({ heldBefore: null });
  expect(driver.status().candidates[0].space).toEqual({ neededBytes: needed, availableBytes: needed - 1 });
  expect(await driver.runPending()).toEqual({ ran: true, outcome: 'failed', reasonId: 'space_insufficient' });
  expect(run).not.toHaveBeenCalled();
  expect(writeRestoreMarker).not.toHaveBeenCalled();
  expect(hooks.onWriteStart).not.toHaveBeenCalled();
  expect(database.row(DUMP_ID)).toMatchObject({ status: 'failed', reason_id: 'space_insufficient' });
  expect(driver.status().request).toMatchObject({ reasonId: 'space_insufficient', unusable: false });
  expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('free disk space'),
    { dumpId: DUMP_ID, neededBytes: needed, availableBytes: needed - 1 }, { skipDbPersist: true });

  // The page's own start is refused the same way, and saves nothing.
  const again = { workKey: DUMP_ID, revision: database.row(DUMP_ID).revision, confirmation: '0a1b2c3d' };
  expect((await driver.start(again, admin)).outcome).toBe('space_insufficient');
  expect(database.row(DUMP_ID).status).toBe('failed');
  space.freeBytes = needed;
  expect((await driver.start(again, admin)).outcome).toBe('changed');
  for (let index = 0; index < 50 && driver.isRunning(); index += 1) await new Promise(resolve => { setImmediate(resolve); });
  expect(run).toHaveBeenCalledTimes(1);
  expect(driver.status().result).toMatchObject({ outcome: 'restored' });
});

test('a database whose disk Classifarr cannot see is restored; the page is told that the space is unknown', async () => {
  const { driver } = setup({ freeBytes: null });
  await driver.refresh({ heldBefore: null });
  expect(driver.status().candidates[0].space).toMatchObject({ availableBytes: null, neededBytes: expect.any(Number) });
  expect(await driver.runPending()).toEqual({ ran: true, outcome: 'restored' });
});

test('cancel during verification stops it before anything is written', async () => {
  verifyRestoreSource.mockImplementation(({ signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', async () => {
      const { PreContractRestoreError } = await import('../services/preContractRestore/reasons.mjs');
      reject(new PreContractRestoreError('cancelled_by_administrator'));
    }, { once: true });
  }));
  const { driver, database, run } = setup();
  await driver.refresh({ heldBefore: null });
  const running = driver.runPending();
  await new Promise(resolve => { setImmediate(resolve); });
  await new Promise(resolve => { setImmediate(resolve); });
  expect(driver.status().running).toMatchObject({ phase: 'verify', cancel: 'cancel' });
  expect(await driver.cancel({ workKey: DUMP_ID, revision: 1 }, admin)).toMatchObject({ outcome: 'changed' });
  await running;
  expect(run).not.toHaveBeenCalled();
  expect(database.row(DUMP_ID)).toMatchObject({ status: 'cancelled', reason_id: 'cancelled_by_administrator' });
});

test('Stop and roll back during the restore kills the tool; the database is unchanged', async () => {
  const { driver, database, run, hooks, session } = setup({ restore: 'wait' });
  await driver.refresh({ heldBefore: null });
  const running = driver.runPending();
  for (let index = 0; index < 20 && run.mock.calls.length === 0; index += 1) await new Promise(resolve => { setImmediate(resolve); });
  expect(driver.status().running).toMatchObject({ phase: 'restore', cancel: 'stop_and_roll_back', timeLimitMs: 600_000 });
  expect(driver.actions().find(action => action.id === 'start_restore')).toMatchObject({ available: false, unavailableReason: 'restore_running' });
  await driver.cancel({ workKey: DUMP_ID, revision: 1 }, admin);
  expect(await running).toEqual({ ran: true, outcome: 'cancelled', reasonId: 'cancelled_by_administrator' });
  expect(database.state.ledger).toEqual(AFTER_LEDGER);
  expect(database.row(DUMP_ID)).toMatchObject({ status: 'cancelled', reason_id: 'cancelled_by_administrator' });
  expect(database.row(DUMP_ID).resume_after.failedPhase).toBe('restore');
  expect(session.query.mock.calls.some(([sql]) => /pg_terminate_backend/.test(sql))).toBe(true);
  expect(removeRestoreMarker).toHaveBeenCalledWith(expect.anything(), DUMP_ID);
  expect(rewriteRecordsAfterRestore).not.toHaveBeenCalled();
  expect(hooks.onWriteEnd).toHaveBeenCalledTimes(1);
});

test('a tool error leaves the database unchanged and the request open for Retry, with a fixed reason only', async () => {
  const { driver, database, logger } = setup({ restore: 'fail' });
  await driver.refresh({ heldBefore: null });
  expect(await driver.runPending()).toEqual({ ran: true, outcome: 'failed', reasonId: 'restore_failed' });
  expect(database.row(DUMP_ID)).toMatchObject({ status: 'failed', reason_id: 'restore_failed' });
  expect(JSON.stringify(logger.warn.mock.calls)).not.toMatch(/relation|users" does/);
  const retry = await driver.start({ workKey: DUMP_ID, revision: database.row(DUMP_ID).revision, confirmation: '0A1B2C3D' }, admin);
  expect(retry.outcome).toBe('changed');
});

test('a lost connection after the commit: the ledger decides, and the restore stands', async () => {
  const { driver } = setup({ restore: 'commit_then_lost' });
  await driver.refresh({ heldBefore: null });
  expect(await driver.runPending()).toEqual({ ran: true, outcome: 'restored' });
  expect(rewriteRecordsAfterRestore).toHaveBeenCalledTimes(1);
});

test('records that cannot be saved are shown and retried; the restore is not undone', async () => {
  rewriteRecordsAfterRestore.mockRejectedValueOnce(new Error('lock timeout'));
  const { driver, hooks } = setup();
  await driver.refresh({ heldBefore: null });
  expect(await driver.runPending()).toEqual({ ran: true, outcome: 'restored' });
  expect(driver.blocking()).toBe(true);
  expect(driver.status().result).toMatchObject({ recordsSaved: false, outcome: 'restored' });
  expect(driver.actions().find(action => action.id === 'retry_restore_records').available).toBe(true);
  expect(removeRestoreMarker).not.toHaveBeenCalled();
  const retried = await driver.retryRecords({ workKey: DUMP_ID, revision: 0 }, admin);
  expect(retried.outcome).toBe('changed');
  expect(driver.blocking()).toBe(false);
  expect(driver.status().result.recordsSaved).toBe(true);
  expect(hooks.resume).toHaveBeenCalledTimes(2);
});

test('an unclear end is never reported as unchanged until the database is read again', async () => {
  const { driver, database, hooks } = setup({ restore: 'unclear' });
  await driver.refresh({ heldBefore: null });
  expect(await driver.runPending()).toEqual({ ran: true, outcome: 'unknown' });
  expect(driver.blocking()).toBe(true);
  expect(driver.status().result).toMatchObject({ outcome: 'unknown', recordsSaved: false });
  expect(rewriteRecordsAfterRestore).not.toHaveBeenCalled();
  expect(hooks.resume).toHaveBeenCalledTimes(1);
  // Still unclear: nothing is written and the page keeps asking.
  expect((await driver.retryRecords({ workKey: DUMP_ID, revision: 0 }, admin)).outcome).toBe('unavailable');
  // Read again once the database answers with the backup's ledger: the restore stands.
  database.state.ledger = [...DUMP_LEDGER];
  expect((await driver.retryRecords({ workKey: DUMP_ID, revision: 0 }, admin)).outcome).toBe('changed');
  expect(rewriteRecordsAfterRestore).toHaveBeenCalledTimes(1);
  expect(driver.blocking()).toBe(false);
  expect(driver.status().result).toMatchObject({ outcome: 'restored', recordsSaved: true });
});
test('the upgrade page restore needs the typed short id and the revision shown', async () => {
  const { driver, database } = setup({ rows: [] });
  database.state.ledger = [...DUMP_LEDGER, '20991212_000000_other.sql'];
  await driver.refresh({ heldBefore: HELD });
  expect(driver.status().candidates.map(item => item.dumpId)).toEqual([]);
  database.state.ledger = [...DUMP_LEDGER];
  await driver.refresh({ heldBefore: HELD });
  expect(driver.status().candidates.map(item => item.dumpId)).toEqual([DUMP_ID]);
  expect((await driver.start({ workKey: DUMP_ID, revision: 0, confirmation: 'pcd-2026' }, admin)).outcome).toBe('confirmation_mismatch');
  expect((await driver.start({ workKey: 'pcd-20261213T100000Z-ffffffff', revision: 0, confirmation: 'ffffffff' }, admin)).outcome).toBe('not_found');
  expect((await driver.start({ workKey: DUMP_ID, revision: 3, confirmation: '0a1b2c3d' }, admin)).outcome).toBe('not_found');
  const started = await driver.start({ workKey: DUMP_ID, revision: 0, confirmation: '0a1b2c3d' }, admin);
  expect(started.outcome).toBe('changed');
  expect(started.work).toMatchObject({ status: 'pending', origin: 'upgrade', requestedBy: { userId: '7', username: 'admin' } });
});

test('a cancelled restore is not opened again from the upgrade page while another backup\'s request is open', async () => {
  const other = 'pcd-20261212T100000Z-99aa88bb';
  const { driver, database, run } = setup({ rows: [pendingRow({ status: 'cancelled', revision: 2 }), pendingRow({ work_key: other, status: 'failed', revision: 4 })] });
  await driver.refresh({ heldBefore: null });
  expect(await driver.start({ workKey: DUMP_ID, revision: 2, confirmation: '0a1b2c3d' }, admin))
    .toMatchObject({ outcome: 'conflict', work: { workKey: other, status: 'failed' } });
  expect(database.row(DUMP_ID)).toMatchObject({ status: 'cancelled', revision: 2 });
  expect(run).not.toHaveBeenCalled();
});

test('an update already applied offers its kept backup on the upgrade page too', async () => {
  const { driver } = setup({ rows: [] });
  await driver.refresh({ heldBefore: '20991214_000000_later_contract.sql' });
  expect(driver.status().candidates.map(item => item.dumpId)).toEqual([DUMP_ID]);
});

test('the restore admission lock is required', async () => {
  const { driver, database, run } = setup({ lock: false });
  await driver.refresh({ heldBefore: null });
  expect(await driver.runPending()).toEqual({ ran: true, outcome: 'failed', reasonId: 'restore_busy' });
  expect(run).not.toHaveBeenCalled();
  expect(database.row(DUMP_ID).reason_id).toBe('restore_busy');
});

test('a restore left running by a stopped process was rolled back with it and is saved as interrupted', async () => {
  const { driver, database, run } = setup({ rows: [pendingRow({ status: 'running', revision: 3 })] });
  await driver.refresh({ heldBefore: null });
  expect(await driver.runPending()).toEqual({ ran: false, reason: 'interrupted' });
  expect(run).not.toHaveBeenCalled();
  expect(database.row(DUMP_ID)).toMatchObject({ status: 'failed', reason_id: 'restore_interrupted' });
});

test('a marker left after a commit finishes the records on the next start; one left by a rollback is removed', async () => {
  const marker = records.parseRestoreMarker(records.buildRestoreMarker({ dumpId: DUMP_ID, heldBefore: HELD, domain: 'users',
    ledgerDigest: manifest.ledgerDigest, ledgerCount: 2, revision: 3, attempts: 1, details: requestDetails,
    rows: [{ work_kind: 'pre_contract_dump', work_key: HELD, status: 'complete' }] }));
  readRestoreMarkers.mockResolvedValue([marker]);
  const rolledBack = setup({ rows: [pendingRow({ status: 'running', revision: 3 })] });
  await rolledBack.driver.recover();
  expect(removeRestoreMarker).toHaveBeenCalledWith(expect.anything(), DUMP_ID);
  expect(rewriteRecordsAfterRestore).not.toHaveBeenCalled();

  jest.clearAllMocks();
  readRestoreMarkers.mockResolvedValue([marker]);
  const committed = setup({ rows: [] });
  committed.database.state.ledger = [...DUMP_LEDGER];
  await committed.driver.recover();
  expect(rewriteRecordsAfterRestore).toHaveBeenCalledTimes(1);
  expect(rewriteRecordsAfterRestore.mock.calls[0][1]).toMatchObject({ gate: { workKey: HELD, domain: 'users' },
    restore: { workKey: DUMP_ID, revision: 4 }, rows: [{ work_kind: 'pre_contract_dump', work_key: HELD, status: 'complete' }] });
  expect(committed.driver.status().result).toMatchObject({ outcome: 'restored', recordsSaved: true });
});

test('stop() rolls a running restore back and saves it as interrupted', async () => {
  const { driver, database, run, hooks } = setup({ restore: 'wait' });
  await driver.refresh({ heldBefore: null });
  const running = driver.runPending();
  for (let index = 0; index < 20 && run.mock.calls.length === 0; index += 1) await new Promise(resolve => { setImmediate(resolve); });
  await driver.stop();
  expect(await running).toEqual({ ran: true, outcome: 'failed', reasonId: 'restore_interrupted' });
  expect(database.row(DUMP_ID).status).toBe('failed');
  expect(hooks.resume).not.toHaveBeenCalled();
});

test('the restore is never offered where the role cannot replace the database', async () => {
  checkRestoreAvailability.mockResolvedValue({ ok: false, reasonId: 'role_cannot_replace_database', serverMajor: null });
  const { driver, run } = setup({ rows: [] });
  await driver.refresh({ heldBefore: HELD });
  expect(driver.status()).toMatchObject({ available: false, unavailableReason: 'role_cannot_replace_database',
    location: '/app/data/schema-upgrade-backups' });
  expect((await driver.start({ workKey: DUMP_ID, revision: 0, confirmation: '0a1b2c3d' }, admin)).outcome).toBe('unavailable');
  expect(run).not.toHaveBeenCalled();
});
