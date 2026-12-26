/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import { setTimeout as sleep } from 'node:timers/promises';
import { createMockDb, createNamedMockModule } from '../helpers/mockFactory.mjs';
import { createDatabaseLockScope } from '../../utils/databaseLockScope.mjs';

const loadDatabase = jest.fn();
const applicationDb = createMockDb({ withTransaction: jest.fn() });
jest.unstable_mockModule('../../config/database.mjs', () => {
  loadDatabase();
  return createNamedMockModule('pool', applicationDb);
});
const { createErrorLogCloser, createErrorLogRecovery, errorLogCloser } = await import('../../services/errorLogAutoClose.mjs');

const HOUR = 3_600_000;
const request = { level: 'WARN', module: 'Fixture', message: 'Fixture failed', elapsedMs: 2000,
  hold: 'never', note: 'Closed.', kind: 'fixture_recovered', proof: 'ready' };

test('importing the module loads no connection pool; the first close does', async () => {
  expect(loadDatabase).not.toHaveBeenCalled();
  applicationDb.withTransaction.mockResolvedValue({ rows: [] });
  await expect(errorLogCloser.close(request)).resolves.toBe(0);
  expect(loadDatabase).toHaveBeenCalledTimes(1);
  expect(applicationDb.withTransaction).toHaveBeenCalledTimes(1);
});

describe('when to look', () => {
  let time, closer, log, recovery;
  beforeEach(() => {
    time = 5;
    closer = { close: jest.fn(async () => 1) };
    log = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
    recovery = createErrorLogRecovery({ closer, now: () => time, log });
  });

  test('an unknown key looks once with every request, then not again within the hour', async () => {
    const other = { ...request, kind: 'other' };
    await recovery.recovered('task:a', [request, other]);
    expect(closer.close.mock.calls).toEqual([[request], [other]]);
    for (const later of [1, HOUR / 2, HOUR - 1]) { time = 5 + later; await recovery.recovered('task:a', [request]); }
    expect(closer.close).toHaveBeenCalledTimes(2);
    time = 5 + HOUR; await recovery.recovered('task:a', [request]);
    expect(closer.close).toHaveBeenCalledTimes(3);
  });

  test('keys do not share their time', async () => {
    await recovery.recovered('task:a', [request]);
    await recovery.recovered('task:b', [request]);
    expect(closer.close).toHaveBeenCalledTimes(2);
  });

  test('a new failure makes the next proof look at once, also while a close is still running', async () => {
    await recovery.recovered('task:a', [request]);
    recovery.failed('task:b'); await recovery.recovered('task:a', [request]);
    expect(closer.close).toHaveBeenCalledTimes(1);

    recovery.failed('task:a');
    let finish;
    closer.close.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const running = recovery.recovered('task:a', [request]);
    recovery.failed('task:a');
    finish(1); await running;
    await recovery.recovered('task:a', [request]);
    expect(closer.close).toHaveBeenCalledTimes(3);
  });

  test('a failed close never rejects, writes one debug line, keeps the other request and waits for the next hour', async () => {
    closer.close.mockRejectedValueOnce(Object.assign(new Error('private detail'), { code: '55P03' }));
    await expect(recovery.recovered('task:a', [request, { ...request, kind: 'other' }])).resolves.toBeUndefined();
    expect(closer.close).toHaveBeenCalledTimes(2);
    expect(log.debug.mock.calls).toEqual([['Recovered log entries stay open until the next look',
      { kind: 'fixture_recovered', failureCauseId: 'database_lock_unavailable' }]]);
    expect(log.warn).not.toHaveBeenCalled(); expect(log.error).not.toHaveBeenCalled();
    time += HOUR - 1; await recovery.recovered('task:a', [request]);
    expect(closer.close).toHaveBeenCalledTimes(2);
    time += 1; await recovery.recovered('task:a', [request]);
    expect(closer.close).toHaveBeenCalledTimes(3);
  });

  test('the default clock is steady: setting the wall clock forward does not bring the next look closer', async () => {
    const steady = createErrorLogRecovery({ closer, log });
    const wallClock = jest.spyOn(Date, 'now').mockReturnValue(0);
    try {
      await steady.recovered('task:a', [request]);
      wallClock.mockReturnValue(10 * HOUR);
      await steady.recovered('task:a', [request]);
    } finally { wallClock.mockRestore(); }
    expect(closer.close).toHaveBeenCalledTimes(1);
  });
});

describe('closing', () => {
  /** @param {number[]} counts how many rows each round closes */
  function database(...counts) {
    const query = jest.fn(async sql => sql.includes('SET LOCAL') ? { rows: [] }
      : { rows: Array.from({ length: counts.shift() ?? 0 }, () => ({})) });
    return { query, withTransaction: jest.fn(work => work({ query })) };
  }
  const statements = db => db.query.mock.calls.filter(([sql]) => sql.includes('UPDATE error_log'));

  test('limits each transaction and passes the filter in the form that the log writer stored', async () => {
    const db = database(2);
    const metadataFilter = { host: 'ollama.example', port: 11434, model: undefined };
    await expect(createErrorLogCloser(db).close({ ...request, metadataFilter })).resolves.toBe(2);
    expect(db.query.mock.calls[0]).toEqual(["SET LOCAL statement_timeout = '3s'; SET LOCAL lock_timeout = '1s'; SET LOCAL transaction_timeout = '5s'"]);
    const [[, params]] = statements(db);
    expect(params.slice(0, 3)).toEqual(['WARN', 'Fixture', 'Fixture failed']);
    expect(JSON.parse(params[3])).toEqual({ host: 'ollama.example', port: 11434, model: '[LogData:unsupported]' });
    expect(params.slice(5, 7)).toEqual(['never', 'Closed.']);
    expect(JSON.parse(params[7])).toEqual({ version: 1, kind: 'fixture_recovered', proof: 'ready' });
  });

  test('without a filter every entry of the message is meant', async () => {
    const db = database();
    await createErrorLogCloser(db).close(request);
    expect(statements(db)[0][1][3]).toBeNull();
  });

  test('works through a backlog in rounds, at most eight in one call', async () => {
    const some = database(500, 500, 3);
    await expect(createErrorLogCloser(some).close(request)).resolves.toBe(1003);
    expect(some.withTransaction).toHaveBeenCalledTimes(3);
    const many = database(...Array(20).fill(500));
    await expect(createErrorLogCloser(many).close(request)).resolves.toBe(4000);
    expect(many.withTransaction).toHaveBeenCalledTimes(8);
  });

  test('waiting for a connection does not move the cut-off past the start of the proving run', async () => {
    const db = database();
    const { withTransaction } = db;
    db.withTransaction = async work => { await sleep(120); return withTransaction(work); };
    await createErrorLogCloser(db).close(request);
    expect(statements(db)[0][1][4]).toBeGreaterThanOrEqual(2.1);
  });

  test('finishes after the lock scope of its caller has ended', async () => {
    const scope = createDatabaseLockScope(), db = database(1);
    const { withTransaction } = db;
    const release = Promise.withResolvers();
    db.withTransaction = async work => { await release.promise; scope.assertHealthy(); return withTransaction(work); };
    let closing;
    await scope.run({ assertHealthy() {} }, async () => { closing = createErrorLogCloser(db).close(request); });
    release.resolve();
    await expect(closing).resolves.toBe(1);
  });
});
