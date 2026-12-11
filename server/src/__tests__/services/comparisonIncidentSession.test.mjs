/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
// The comparison incident session's "persistence deferred" notice: a persisted,
// deduplicated WARN naming the ledger step and a fixed cause ID, never error
// text. Real async context throughout: the real lock scope, the real ledger,
// the real version-1 fallback and the real LoggerShim persistence. Only the
// database layer is replaced: the lock session's query checks its lease, and the
// pooled error_log double checks the lock scope before and after acquisition,
// as config/database.mjs does. Promise gates order the steps; no fake timers.
import { randomBytes, randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, jest, test } from '@jest/globals';
import { createComparisonIncidentSession } from '../../services/comparisonIncidentSession.mjs';
import { createComparisonIncidentRecovery } from '../../services/comparisonIncidentRecovery.mjs';
import { COMPARISON_WARNING } from '../../services/comparisonIncidentRepository.mjs';
import { createDatabaseLockScope } from '../../utils/databaseLockScope.mjs';
import { LoggerShim, setDb } from '../../utils/logging/loggerShim.mjs';
import { resetDedupeState } from '../../utils/logging/dedupe.mjs';
import { createConsoleSpy } from '../setup/consoleHelpers.mjs';

const MODULE = 'LibraryComparisonContext';
const NOTICE = 'Library comparison incident persistence deferred';
const V1_DEFERRED = 'Library comparison warning resolution deferred until the next verified refresh';
const FINGERPRINT = Object.freeze({ configuration: 'c'.repeat(64), representation: 'd'.repeat(64) });
const READY = Object.freeze({ status: 'ready' });
const UNAVAILABLE = Object.freeze({ status: 'unavailable' });
const DIAGNOSTIC = Object.freeze({ status: 'unavailable', reason: 'retrying', code: 'cached_vectors_incomplete' });
const RESULT = Object.freeze({ status: 'fixture result' });
const SQL = Object.freeze({
  ledger_open: 'SELECT * FROM comparison_incident_ledger',
  prepare: 'INSERT INTO comparison_incident_ledger',
  warn: 'INSERT INTO error_log',
  recover: 'UPDATE error_log',
});
const tick = () => new Promise(resolve => { setImmediate(resolve); });
const dbError = code => Object.assign(new Error(`PRIVATE driver text ${code}`), { code });
let output, pino;

/** A ledger row whose fingerprint matches, with one tracked version-2 warning. */
const trackedLedger = (overrides = {}) => ({ singleton: true, secret: randomBytes(32), ...FINGERPRINT,
  scope_id: randomUUID(), episode_id: randomUUID(), error_ids: [randomUUID()], ...overrides });

/** A lease whose connection can be lost while its scope is still open. */
function createLease() {
  const controller = new AbortController();
  let failure = null;
  return {
    signal: controller.signal,
    lose(error) { failure = error; controller.abort(error); },
    assertHealthy() { if (failure) throw failure; },
  };
}

/** Lock session double: statements go to the lock connection, faults are one-shot by SQL text. */
function createSessionDatabase(scope, stored) {
  const faults = [];
  let lease = null;
  const query = jest.fn(async (text, params) => {
    lease.assertHealthy();
    await tick();
    const sql = String(text);
    const index = faults.findIndex(fault => sql.includes(fault.match));
    if (index >= 0) {
      const [fault] = faults.splice(index, 1);
      fault.before?.(lease);
      throw fault.error;
    }
    lease.assertHealthy();
    if (sql.includes(SQL.ledger_open)) return { rows: stored ? [stored] : [] };
    if (sql.includes(SQL.warn)) return { rows: [{ error_id: randomUUID() }] };
    if (sql.includes(SQL.recover)) return { rows: params[0].map(error_id => ({ error_id })) };
    return { rows: [] };
  });
  const database = {
    async withSessionAdvisoryLock(_key, callback) {
      lease = createLease();
      await scope.run(lease, () => callback({ signal: lease.signal, query }));
      lease.assertHealthy();
      return true;
    },
  };
  /** Fail the next statement of this step with the given error. */
  const fail = (step, error, before) => { faults.push({ match: SQL[step], error, before }); };
  return { database, fail };
}

/** Pooled error_log double; tracks every write, including un-awaited ones. */
function createPoolDatabase(scope, { acquire = tick } = {}) {
  const inserts = [], pending = [];
  const send = async (text, params) => {
    scope.assertHealthy();
    await acquire();
    scope.assertHealthy();
    if (!String(text).includes('INSERT INTO error_log')) throw new Error('unexpected pooled statement');
    inserts.push(params);
    return { rows: [{ error_id: randomUUID() }] };
  };
  const query = jest.fn((...args) => {
    const result = send(...args);
    pending.push(result);
    return result;
  });
  return { query, inserts, settled: () => Promise.allSettled(pending) };
}

function setup({ stored = null, acquire } = {}) {
  const scope = createDatabaseLockScope();
  const pool = createPoolDatabase(scope, { acquire });
  setDb(pool);
  const session = createSessionDatabase(scope, stored);
  const log = new LoggerShim(pino);
  const repository = { resolve: jest.fn(async ({ errorIds }) => errorIds) };
  const fallback = createComparisonIncidentRecovery({ log, repository });
  const state = { current: true };
  const worker = { beginRecoveryObservation: jest.fn(), getRecoveryFingerprint: jest.fn(() => FINGERPRINT) };
  const withIncidentSession = createComparisonIncidentSession(session.database);
  const scopeId = randomUUID();
  // Mirrors the scheduler's execute(): prepare, recover, then warn only for a diagnostic.
  const run = (report = READY, options = {}) => withIncidentSession(async ({ incidents }) => {
    await incidents.prepare(report);
    await incidents.recover(report, scopeId);
    if (report.status !== 'ready') await incidents.warn(DIAGNOSTIC, scopeId);
    return RESULT;
  }, { worker, log, fallback, isCurrent: () => state.current, ...options });
  const rows = async () => { await pool.settled(); return pool.inserts; };
  const notices = async () => (await rows()).filter(params => params[2] === NOTICE);
  return { pool, session, log, repository, fallback, state, run, rows, notices };
}

const deferredMetadata = (step, failureCauseId) => ({ code: 'comparison_resolution_deferred', step, failureCauseId });
const noticeLines = () => pino.warn.mock.calls.filter(([, message]) => message === NOTICE);

beforeEach(() => {
  output = createConsoleSpy('error', { suppress: true });
  output.spy.mockClear();
  pino = { bindings: () => ({ module: MODULE }), error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() };
});

afterEach(() => {
  setDb(null);
  resetDedupeState();
  jest.restoreAllMocks();
  output.restore();
});

test.each([
  ['ledger_open', null, READY, '42P01', 'database_schema'],
  ['prepare', trackedLedger({ configuration: 'e'.repeat(64) }), READY, '57014', 'database_query_cancelled'],
  ['warn', trackedLedger(), UNAVAILABLE, '53100', 'database_capacity'],
  ['recover', trackedLedger(), READY, '55P03', 'database_lock_unavailable'],
])('a %s failure persists one deferred warning with its step and fixed cause, and no error text', async (
  step, stored, report, code, failureCauseId) => {
  const v = setup({ stored });
  v.session.fail(step, dbError(code));

  await expect(v.run(report)).resolves.toBe(RESULT);

  const [notice, ...rest] = await v.rows();
  expect(notice.slice(0, 5)).toEqual(['WARN', MODULE, NOTICE, null, null]);
  expect(notice[6]).toEqual(deferredMetadata(step, failureCauseId));
  expect(JSON.stringify(v.pool.inserts)).not.toContain('PRIVATE');
  expect(JSON.stringify(pino.warn.mock.calls)).not.toContain('PRIVATE');
  if (step === 'warn') {
    // The diagnostic still falls back to a version-1 row, written after the notice.
    expect(rest.map(params => params.slice(0, 3))).toEqual([['WARN', MODULE, COMPARISON_WARNING]]);
    expect(rest[0][6]).toMatchObject({ ...DIAGNOSTIC, comparisonIncident: { version: 1 } });
  } else {
    expect(rest).toEqual([]);
  }
  expect(output.spy).not.toHaveBeenCalled();
});

test('a clean ledger open and prepare re-arm the notice, so a later fault in the same run is reported', async () => {
  const v = setup({ stored: trackedLedger() });
  v.session.fail('ledger_open', dbError('42P01'));
  await v.run();
  // A persistent fault: the latch holds and the logger is not called again.
  v.session.fail('ledger_open', dbError('42P01'));
  await v.run();
  expect(noticeLines()).toHaveLength(1);
  // Open and prepare succeed (no version-2 success), then recovery fails in the same run.
  v.session.fail('recover', dbError('55P03'));
  await v.run();

  expect((await v.notices()).map(params => params[6])).toEqual([
    deferredMetadata('ledger_open', 'database_schema'),
    deferredMetadata('recover', 'database_lock_unavailable'),
  ]);
});

test('the same step and cause repeat at most once an hour; another cause or a later hour persists', async () => {
  const v = setup({ stored: trackedLedger() });
  const warn = jest.spyOn(v.log, 'warn');
  const now = Date.now();
  const clock = jest.spyOn(Date, 'now').mockReturnValue(now);
  v.session.fail('recover', dbError('55P03'));
  await v.run();
  clock.mockReturnValue(now + 3_599_000);
  v.session.fail('recover', dbError('55P03'));
  await v.run();
  // The latch was re-armed by the clean prepare; the dedupe key suppressed the repeat.
  expect(warn.mock.calls.filter(([message]) => message === NOTICE)).toHaveLength(2);
  expect(warn).toHaveBeenLastCalledWith(NOTICE, deferredMetadata('recover', 'database_lock_unavailable'), {
    dedupeKey: 'comparison-incident-deferred:recover:database_lock_unavailable', dedupeWindowMs: 3_600_000, persistStack: false,
  });
  expect(noticeLines()).toHaveLength(1);
  v.session.fail('recover', dbError('57014'));
  await v.run();
  clock.mockReturnValue(now + 3_600_001);
  v.session.fail('recover', dbError('55P03'));
  await v.run();

  expect((await v.notices()).map(params => params[6])).toEqual([
    deferredMetadata('recover', 'database_lock_unavailable'),
    deferredMetadata('recover', 'database_query_cancelled'),
    deferredMetadata('recover', 'database_lock_unavailable'),
  ]);
});

test('a lost lease writes no notice and leaves the latch unset; the version-1 row and the task failure remain', async () => {
  const v = setup({ stored: trackedLedger() });
  const lost = dbError('ECONNRESET');
  v.session.fail('warn', lost, lease => lease.lose(lost));

  await expect(v.run(UNAVAILABLE)).rejects.toBe(lost);
  expect((await v.rows()).map(params => params.slice(0, 3))).toEqual([['WARN', MODULE, COMPARISON_WARNING]]);
  expect(noticeLines()).toEqual([]);

  // The same failure with the lease intact is reported: the latch was not set.
  v.session.fail('warn', dbError('ECONNRESET'));
  await expect(v.run(UNAVAILABLE)).resolves.toBe(RESULT);
  expect((await v.notices()).map(params => params[6])).toEqual([deferredMetadata('warn', 'database_connection')]);
});

test('a stopping scheduler writes no notice and leaves the latch unset', async () => {
  const v = setup({ stored: trackedLedger() });
  v.session.fail('recover', dbError('57P01'), () => { v.state.current = false; });

  await expect(v.run()).resolves.toBe(RESULT);
  expect(await v.notices()).toEqual([]);
  expect(noticeLines()).toEqual([]);

  v.state.current = true;
  v.session.fail('recover', dbError('57P01'));
  await v.run();
  expect((await v.notices()).map(params => params[6])).toEqual([deferredMetadata('recover', 'database_shutdown')]);
});

test('the un-awaited notice still persists when its write lands after the lock scope closed', async () => {
  const acquired = Promise.withResolvers();
  const v = setup({ acquire: () => acquired.promise });
  v.session.fail('ledger_open', dbError('42P01'));

  // The session returns while the notice still waits for a pooled client.
  await expect(v.run()).resolves.toBe(RESULT);
  expect(v.pool.query).toHaveBeenCalledTimes(1);
  expect(v.pool.inserts).toEqual([]);
  acquired.resolve();

  expect((await v.notices()).map(params => params[6])).toEqual([deferredMetadata('ledger_open', 'database_schema')]);
  expect(output.spy).not.toHaveBeenCalled();
});

test('a throwing or rejecting logger leaves the refresh result unchanged', async () => {
  const unhandled = jest.fn();
  process.on('unhandledRejection', unhandled);
  try {
    for (const warn of [() => { throw new Error('PRIVATE sync'); }, () => Promise.reject(new Error('PRIVATE async'))]) {
      const v = setup();
      const log = { warn: jest.fn(warn), info: jest.fn() };
      v.session.fail('ledger_open', dbError('42P01'));
      await expect(v.run(UNAVAILABLE, { log, fallback: { reset() {}, warn: jest.fn(async () => {}), recover: jest.fn(async () => null) } }))
        .resolves.toBe(RESULT);
      expect(log.warn).toHaveBeenCalledTimes(1);
    }
    await tick(); await tick();
    expect(unhandled).not.toHaveBeenCalled();
  } finally {
    process.off('unhandledRejection', unhandled);
  }
});

test('healthy runs write no notice', async () => {
  const v = setup({ stored: trackedLedger() });
  await v.run(UNAVAILABLE); // Version-2 warning committed by the ledger; stdout only from the session.
  await v.run(READY); // Version-2 resolution committed.
  await v.run(READY);

  expect(await v.rows()).toEqual([]);
  expect(noticeLines()).toEqual([]);
  expect(pino.warn).toHaveBeenCalledWith(expect.objectContaining({ comparisonIncident: expect.objectContaining({ version: 2 }) }),
    COMPARISON_WARNING);
});

test('the version-1 fallback and its resolution-deferred INFO are unchanged', async () => {
  const v = setup();
  v.session.fail('ledger_open', dbError('42P01'));
  await v.run(UNAVAILABLE);
  v.repository.resolve.mockRejectedValueOnce(new Error('PRIVATE resolve failure'));
  v.session.fail('ledger_open', dbError('42P01'));
  await v.run(READY);

  const rows = await v.rows();
  expect(rows.map(params => params.slice(0, 3))).toEqual([['WARN', MODULE, NOTICE], ['WARN', MODULE, COMPARISON_WARNING]]);
  const { comparisonIncident } = rows[1][6];
  expect(comparisonIncident).toMatchObject({ version: 1 });
  expect(v.repository.resolve).toHaveBeenCalledWith(expect.objectContaining({ errorIds: [expect.any(String)], status: 'ready' }));
  // The version-1 resolution notice stays a stdout-only INFO.
  expect(pino.info).toHaveBeenCalledWith({ code: 'comparison_resolution_deferred',
    episodeId: comparisonIncident.episodeId, scopeId: comparisonIncident.scopeId }, V1_DEFERRED);
  expect(JSON.stringify([rows, pino.info.mock.calls])).not.toContain('PRIVATE');
});
