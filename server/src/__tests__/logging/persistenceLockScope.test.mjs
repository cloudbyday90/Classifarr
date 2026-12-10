/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
// Real async context throughout: Jest fake timers do not carry AsyncLocalStorage
// and would pass with or without the neutral persistence context. Promise gates
// order the steps; nothing sleeps.
import { AsyncLocalStorage } from 'node:async_hooks';
import { afterEach, beforeEach, expect, jest, test } from '@jest/globals';
import { createDatabaseModule } from '../../config/database.mjs';
import { createDatabaseLockScope } from '../../utils/databaseLockScope.mjs';
import { runDatabaseTransaction } from '../../utils/databaseTransaction.mjs';
import { LoggerShim, persistToDb, setDb } from '../../utils/logging/loggerShim.mjs';
import { resetDedupeState } from '../../utils/logging/dedupe.mjs';
import { getRequestContext, getSystemContext } from '../../utils/logging/requestContext.mjs';
import { createConsoleSpy } from '../setup/consoleHelpers.mjs';

const FALLBACK = 'Classifarr log persistence unavailable; check logging and database health.';
const healthyLease = { assertHealthy() {} };
const tick = () => new Promise(resolve => { setImmediate(resolve); });
let output, pino, logger;

/** A lease whose connection can be lost while its scope is still open. */
function createLease() {
  let failure = null;
  return { lose(error) { failure = error; }, assertHealthy() { if (failure) throw failure; } };
}

/**
 * Database double that mirrors config/database.mjs: query checks the lock scope,
 * awaits acquisition, checks again, then sends the statement on its own client;
 * withTransaction checks the scope and runs the real transaction helper.
 */
function createScopedDb(scope, { acquire = tick } = {}) {
  const inserts = [], statements = [], transactionStatements = [];
  const query = jest.fn(async (text, params) => {
    scope.assertHealthy();
    await acquire();
    scope.assertHealthy();
    if (String(text).includes('INSERT INTO error_log')) {
      inserts.push(params);
      return { rows: [{ error_id: `row-${inserts.length}` }] };
    }
    statements.push(String(text));
    return { rows: [] };
  });
  const withTransaction = async fn => {
    scope.assertHealthy();
    const client = {
      query: jest.fn(async text => { transactionStatements.push(String(text)); return { rows: [] }; }),
      release: jest.fn(),
    };
    return runDatabaseTransaction(client, fn, { assertActive: scope.assertHealthy });
  };
  return { query, withTransaction, inserts, statements, transactionStatements };
}

beforeEach(() => {
  output = createConsoleSpy('error', { suppress: true });
  output.spy.mockClear();
  pino = { bindings: () => ({ module: 'LockScopeFixture' }), error: jest.fn(), warn: jest.fn() };
  logger = new LoggerShim(pino);
});

afterEach(() => {
  setDb(null);
  resetDedupeState();
  output.restore();
});

test('rows logged after the lock scope closed persist; detached lock work is still refused', async () => {
  const scope = createDatabaseLockScope();
  const db = createScopedDb(scope);
  setDb(db);
  const gate = Promise.withResolvers();
  let detached;
  await scope.run(healthyLease, async () => {
    detached = gate.promise.then(async () => ({
      work: await db.query('UPDATE work SET done = true').then(() => 'allowed', error => error.message),
      error: await logger.error('closed scope error', { password: 'PRIVATE credential', safe: 'kept' }),
      warn: await logger.warn('closed scope warn', { n: 2 }),
      direct: await persistToDb('ERROR', 'Direct', 'closed scope direct', {}),
    }));
  });
  gate.resolve();

  expect(await detached).toEqual({ work: 'database_lock_scope_closed', error: 'row-1', warn: 'row-2', direct: 'row-3' });
  expect(db.statements).toEqual([]);
  expect(db.inserts.map(params => params.slice(0, 3))).toEqual([
    ['ERROR', 'LockScopeFixture', 'closed scope error'],
    ['WARN', 'LockScopeFixture', 'closed scope warn'],
    ['ERROR', 'Direct', 'closed scope direct'],
  ]);
  expect(db.inserts[0][6]).toEqual({ password: '[REDACTED]', safe: 'kept' });
  expect(output.spy).not.toHaveBeenCalled();
});

test('the catch of lock-holder work persists its row after the lease failed; the work stays refused', async () => {
  const scope = createDatabaseLockScope();
  const db = createScopedDb(scope);
  setDb(db);
  const lease = createLease();
  const lost = Object.assign(new Error('simulated lock connection loss'), { code: 'ECONNRESET' });
  const seen = {};
  await expect(scope.run(lease, async () => {
    lease.lose(lost);
    seen.transaction = await db.withTransaction(async client => client.query('UPDATE work SET done = true'))
      .then(() => 'allowed', error => error);
    try {
      await db.query('UPDATE work SET done = true');
    } catch (error) {
      seen.work = error;
      seen.error = await logger.error('task failed after lock loss', { error: error.message });
      seen.warn = await logger.warn('task warning after lock loss', {});
      throw error;
    }
  })).rejects.toBe(lost);

  expect(seen).toEqual({ transaction: lost, work: lost, error: 'row-1', warn: 'row-2' });
  expect(db.statements).toEqual([]);
  expect(db.transactionStatements).toEqual([]);
  expect(output.spy).not.toHaveBeenCalled();
});

test('a scope that closes while the row waits for its client no longer refuses it', async () => {
  const scope = createDatabaseLockScope();
  const acquired = Promise.withResolvers();
  const db = createScopedDb(scope, { acquire: () => acquired.promise });
  setDb(db);
  let pending;
  await scope.run(healthyLease, async () => { pending = logger.error('closing during write', {}); });
  // The first scope check ran synchronously inside error(), while the scope was open.
  expect(db.query).toHaveBeenCalledTimes(1);
  acquired.resolve();

  await expect(pending).resolves.toBe('row-1');
  expect(output.spy).not.toHaveBeenCalled();
});

test('a deduplicated warning whose first attempt comes from a closed scope persists once', async () => {
  const scope = createDatabaseLockScope();
  const db = createScopedDb(scope);
  setDb(db);
  const gate = Promise.withResolvers();
  let detached;
  await scope.run(healthyLease, async () => {
    detached = gate.promise.then(() => logger.warn('deduped warning', {}, { dedupeKey: 'lock-scope' }));
  });
  gate.resolve();

  await expect(detached).resolves.toBe('row-1');
  // Repeat from a clean context inside the window: suppressed, as before.
  await expect(logger.warn('deduped warning', {}, { dedupeKey: 'lock-scope' })).resolves.toBeNull();
  expect(db.query).toHaveBeenCalledTimes(1);
  expect(pino.warn).toHaveBeenCalledTimes(1);
  expect(output.spy).not.toHaveBeenCalled();
});

test('a row logged inside a transaction that rolls back is written on another client and kept', async () => {
  const scope = createDatabaseLockScope();
  const db = createScopedDb(scope);
  setDb(db);
  const ids = [];
  const boom = new Error('boom');
  await expect(db.withTransaction(async client => {
    await client.query('UPDATE work SET done = true');
    ids.push(await logger.error('inside transaction', {}));
    throw boom;
  })).rejects.toBe(boom);
  // Same inside a healthy open lock scope.
  await expect(scope.run(healthyLease, () => db.withTransaction(async () => {
    ids.push(await logger.error('inside scoped transaction', {}));
    throw boom;
  }))).rejects.toBe(boom);

  expect(ids).toEqual(['row-1', 'row-2']);
  expect(db.transactionStatements).toEqual(['BEGIN', 'UPDATE work SET done = true', 'ROLLBACK', 'BEGIN', 'ROLLBACK']);
  expect(db.transactionStatements.some(text => text.includes('error_log'))).toBe(false);
  expect(output.spy).not.toHaveBeenCalled();
});

test('a normal caller keeps synchronous invocation, row values and its own context', async () => {
  const caller = new AsyncLocalStorage();
  const storesSeenByQuery = [];
  const db = {
    query: jest.fn(async () => {
      storesSeenByQuery.push(caller.getStore());
      await tick();
      storesSeenByQuery.push(caller.getStore());
      return { rows: [{ error_id: 'normal-id' }] };
    }),
  };
  setDb(db);
  const req = {
    method: 'GET', url: '/api/fixture?token=PRIVATE', path: '/api/fixture', params: {}, query: { token: 'PRIVATE' },
    get: () => 'fixture-agent', ip: '127.0.0.1', user: { id: 7 },
  };

  const seen = await caller.run('request-1', async () => {
    const pending = logger.error('normal caller', { password: 'PRIVATE', safe: 'kept' }, { req });
    const calledSynchronously = db.query.mock.calls.length === 1;
    const id = await pending;
    return { id, calledSynchronously, storeAfterAwait: caller.getStore() };
  });

  expect(seen).toEqual({ id: 'normal-id', calledSynchronously: true, storeAfterAwait: 'request-1' });
  const [text, params] = db.query.mock.calls[0];
  expect(text).toMatch(/^INSERT INTO error_log \(level, module, message, stack_trace, request_context, system_context, metadata\)/);
  expect(params).toHaveLength(7);
  expect(params.slice(0, 3)).toEqual(['ERROR', 'LockScopeFixture', 'normal caller']);
  expect(params[3]).toContain('persistenceLockScope.test.mjs');
  expect(params[4]).toEqual(getRequestContext(req));
  expect(JSON.stringify(params[4])).not.toContain('PRIVATE');
  expect(Object.keys(params[5])).toEqual(Object.keys(getSystemContext()));
  expect(params[6]).toEqual({ password: '[REDACTED]', safe: 'kept' });
  // The INSERT runs in the module's neutral context, not the caller's.
  expect(storesSeenByQuery).toEqual([undefined, undefined]);
  expect(output.spy).not.toHaveBeenCalled();
});

test('a database registered inside a scope keeps persisting for clean callers after it closes (capture point)', async () => {
  const scope = createDatabaseLockScope();
  const db = createScopedDb(scope);
  await scope.run(healthyLease, async () => { setDb(db); });

  await expect(logger.error('clean caller after registration in a scope', {})).resolves.toBe('row-1');
  expect(output.spy).not.toHaveBeenCalled();
});

// Keep this test last: it is the only one that reaches the shared fallback, whose
// 60 s interval is per module instance and therefore per test file.
test('an unreachable database still ends in null and one fixed fallback line after bounded attempts', async () => {
  const lockClient = { query: jest.fn(async () => ({ rows: [{ acquired: true }] })), release: jest.fn() };
  let down = false;
  const refused = () => Object.assign(new Error('connect ECONNREFUSED PRIVATE-host:5432'), { code: 'ECONNREFUSED' });
  const pool = { connect: jest.fn(async () => { if (down) throw refused(); return lockClient; }), on: jest.fn() };
  const db = createDatabaseModule({
    pgModule: { Pool: class { constructor() { return pool; } } },
    loggerFactory: () => ({ info() {}, debug() {}, warn() {}, error() {} }),
    environment: { POSTGRES_CONNECT_RETRIES: '2', POSTGRES_CONNECT_RETRY_DELAY_MS: '0' },
  });
  setDb(db);
  const gate = Promise.withResolvers();
  let detached, late;
  await expect(db.withSessionAdvisoryLock(42, async () => {
    detached = gate.promise.then(() => logger.error('closed scope during outage', {}));
    late = gate.promise.then(() => db.query('UPDATE work SET done = true'));
  })).resolves.toBe(true);
  const connectsBeforeOutage = pool.connect.mock.calls.length;
  down = true;
  gate.resolve();

  await expect(late).rejects.toThrow('database_lock_scope_closed');
  await expect(detached).resolves.toBeNull();
  await expect(logger.error('normal context during outage', {})).resolves.toBeNull();
  // Three bounded acquisition attempts per row (one try plus two retries), no INSERT.
  expect(pool.connect.mock.calls.length - connectsBeforeOutage).toBe(6);
  expect(lockClient.query.mock.calls.some(([text]) => String(text).includes('error_log'))).toBe(false);
  expect(output.spy.mock.calls).toEqual([[FALLBACK]]);
  expect(JSON.stringify(output.spy.mock.calls)).not.toMatch(/PRIVATE|ECONNREFUSED/);
});
