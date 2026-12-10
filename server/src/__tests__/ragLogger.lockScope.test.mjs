/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
// Characterization of the RAG logger's writes from a closed or failed database
// lock scope. No production caller does this today (see
// docs/architecture/error-log-writers-lock-scope-follow-up.md). The suite pins
// what would happen if one appeared: the RAG row is refused like every other
// scoped statement, and the refusal is reported by exactly one persisted
// RAGLogger WARN row through the main logger instead of being lost. That row
// carries a fixed failureCauseId for the refused write and no error text.
//
// Real async context throughout: Jest fake timers do not carry AsyncLocalStorage.
// Only the database layer is replaced; the lock scope, the main logger and its
// persistence path are real. Promise gates order the steps; nothing sleeps.
import { afterEach, beforeEach, expect, jest, test } from '@jest/globals';
import { createDatabaseLockScope } from '../utils/databaseLockScope.mjs';
import { createConsoleSpy } from './setup/consoleHelpers.mjs';

let currentDb = null;
jest.unstable_mockModule('../config/database.mjs', () => ({
  query: (...args) => currentDb.query(...args),
}));

const { RAGLogger } = await import('../utils/ragLogger.mjs');
const { resetDedupeState, setLoggerDb } = await import('../utils/logger.mjs');

const healthyLease = { assertHealthy() {} };
const tick = () => new Promise(resolve => { setImmediate(resolve); });
const STAGE_EVENT = Object.freeze({
  stage: 'retrieval_pass2',
  outcome: 'error',
  reason_code: 'retrieval_timeout',
  recoverable: true,
  classification_id: 42,
});
const FALLBACK_ROWS = [
  ['WARN', 'RAGLogger', 'Failed to log second-pass stage event'],
  ['WARN', 'RAGLogger', 'Failed to log RAG error'],
  ['WARN', 'RAGLogger', 'Failed to log RAG operation'],
];
const NOT_LOGGED = { logged: false, deduped: false };
let consoleError, consoleWarn, consoleLog, ragLogger;

/** A lease whose connection can be lost while its scope is still open. */
function createLease() {
  let failure = null;
  return { lose(error) { failure = error; }, assertHealthy() { if (failure) throw failure; } };
}

/**
 * Database double that mirrors config/database.mjs: query checks the lock scope,
 * awaits acquisition, checks again, then sends the statement on its own client.
 * Sent statements are sorted by kind: the RAG logger's 14-column error_log row,
 * the main logger's error_log row (RETURNING error_id), rag_metrics rows, other.
 */
function createScopedDb(scope) {
  const ragRows = [], logRows = [], metricsRows = [], statements = [], pending = [];
  const query = jest.fn(async (text, params) => {
    scope.assertHealthy();
    await tick();
    scope.assertHealthy();
    const sql = String(text);
    if (sql.includes('INSERT INTO error_log') && sql.includes('RETURNING error_id')) {
      logRows.push(params);
      return { rows: [{ error_id: `row-${logRows.length}` }] };
    }
    if (sql.includes('INSERT INTO error_log')) ragRows.push(params);
    else if (sql.includes('INSERT INTO rag_metrics')) metricsRows.push(params);
    else statements.push(sql);
    return { rows: [] };
  });
  const tracked = jest.fn((...args) => {
    const result = query(...args);
    pending.push(result);
    return result;
  });
  /** Wait for every statement issued so far, including un-awaited log writes. */
  const settled = () => Promise.allSettled(pending);
  return { query: tracked, ragRows, logRows, metricsRows, statements, settled };
}

/** The three RAG logger write paths, in a fixed order. */
async function writeAll() {
  return {
    stage: await ragLogger.logStageEvent(STAGE_EVENT),
    error: await ragLogger.logError(new Error('hybrid search failed'), 'hybrid_search'),
    operation: await ragLogger.logOperation('hybrid_search', 12, false, { errorType: 'timeout' }),
  };
}

/**
 * Each write leaves one fallback row naming the write's own failure cause as a
 * fixed ID, with no stack and no text from either the write failure or the
 * error being logged.
 */
function expectOneFallbackRowPerWrite(db, failureCauseId) {
  expect(db.ragRows).toEqual([]);
  expect(db.metricsRows).toEqual([]);
  expect(db.logRows.map(params => params.slice(0, 3))).toEqual(FALLBACK_ROWS);
  expect(db.logRows.map(params => params[6])).toEqual([
    { stage: 'retrieval_pass2', reason_code: 'rag_stage_log_failed', failureCauseId },
    { reason_code: 'rag_error_log_failed', failureCauseId },
    { operation: 'hybrid_search', reason_code: 'rag_operation_log_failed', failureCauseId },
  ]);
  expect(db.logRows.map(params => params[3])).toEqual([null, null, null]);
  const persisted = JSON.stringify(db.logRows);
  expect(persisted).not.toContain('simulated lock connection loss');
  expect(persisted).not.toContain('hybrid search failed');
}

beforeEach(() => {
  consoleError = createConsoleSpy('error', { suppress: true });
  consoleWarn = createConsoleSpy('warn', { suppress: true });
  consoleLog = createConsoleSpy('log', { suppress: true });
  ragLogger = new RAGLogger();
});

afterEach(() => {
  setLoggerDb(null);
  currentDb = null;
  resetDedupeState();
  consoleError.restore();
  consoleWarn.restore();
  consoleLog.restore();
});

test('writes resumed after the lock scope closed are refused and each leaves one persisted RAGLogger warning', async () => {
  const scope = createDatabaseLockScope();
  const db = createScopedDb(scope);
  currentDb = db;
  setLoggerDb(db);
  const gate = Promise.withResolvers();
  let detached;
  await scope.run(healthyLease, async () => {
    detached = gate.promise.then(async () => ({
      ...(await writeAll()),
      work: await db.query('UPDATE work SET done = true').then(() => 'allowed', error => error.message),
    }));
  });
  gate.resolve();

  const seen = await detached;
  await db.settled();
  expect(seen).toEqual({ stage: NOT_LOGGED, error: NOT_LOGGED, operation: undefined, work: 'database_lock_scope_closed' });
  expect(db.statements).toEqual([]);
  expectOneFallbackRowPerWrite(db, 'database_lock_scope_closed');
});

test('writes from the catch of lock-holder work after the lease failed are refused and each leaves one persisted RAGLogger warning', async () => {
  const scope = createDatabaseLockScope();
  const db = createScopedDb(scope);
  currentDb = db;
  setLoggerDb(db);
  const lease = createLease();
  const lost = Object.assign(new Error('simulated lock connection loss'), { code: 'ECONNRESET' });
  const seen = {};
  await expect(scope.run(lease, async () => {
    lease.lose(lost);
    try {
      await db.query('UPDATE work SET done = true');
    } catch (error) {
      seen.work = error;
      Object.assign(seen, await writeAll());
      seen.retry = await db.query('UPDATE work SET done = true').then(() => 'allowed', failure => failure);
      throw error;
    }
  })).rejects.toBe(lost);

  await db.settled();
  expect(seen).toEqual({ work: lost, stage: NOT_LOGGED, error: NOT_LOGGED, operation: undefined, retry: lost });
  expect(db.statements).toEqual([]);
  // The ID describes the refused write (ECONNRESET), not the logged error,
  // which is a plain Error and would classify as `unclassified`.
  expectOneFallbackRowPerWrite(db, 'database_connection');
});

test('a normal caller writes the RAG rows and no fallback warning', async () => {
  const db = createScopedDb(createDatabaseLockScope());
  currentDb = db;
  setLoggerDb(db);

  const seen = await writeAll();
  await db.settled();

  expect(seen).toEqual({ stage: { logged: true, deduped: false }, error: { logged: true, deduped: false }, operation: undefined });
  expect(db.ragRows).toHaveLength(2);
  expect(db.ragRows.every(params => params.length === 14)).toBe(true);
  expect(db.ragRows[0].slice(0, 3)).toEqual(['WARN', 'RAG', 'Second-pass stage retrieval_pass2 error (retrieval_timeout)']);
  expect(db.ragRows[0][10]).toBe('retrieval_pass2');
  expect(db.ragRows[0][11]).toBe('retrieval_timeout');
  expect(db.ragRows[1].slice(0, 2)).toEqual(['ERROR', 'RAG']);
  expect(db.ragRows[1][5]).toBe('hybrid_search');
  expect(db.metricsRows).toHaveLength(1);
  expect(db.metricsRows[0].slice(0, 5)).toEqual(['hybrid_search', 12, 1, false, 'timeout']);
  // logError's success line is the only main-logger row; the stage line is stdout only.
  expect(db.logRows.map(params => params.slice(0, 3))).toEqual([['ERROR', 'RAGLogger', 'RAG error logged']]);
  expect(db.statements).toEqual([]);
});
