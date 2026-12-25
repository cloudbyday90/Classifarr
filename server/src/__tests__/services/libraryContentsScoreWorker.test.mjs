/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { afterEach, beforeEach, expect, jest, test } from '@jest/globals';
import { INVENTORY_DESCRIPTION_REFRESH_STATE_SQL } from '../../services/inventoryDescriptionRefreshRepository.mjs';
import { createContentsScoreWorker } from '../../services/libraryContentsScoreWorker.mjs';
import { createMockLogger } from '../helpers/mockFactory.mjs';

let waiting, saved, busy, permit, admission, logger, scoreRequests, worker, failing, afterCheck;
const database = { query: jest.fn(async (sql, values) => {
  if (failing) throw new Error('connection lost');
  if (sql === INVENTORY_DESCRIPTION_REFRESH_STATE_SQL) return { rows: [{ busy, rag_enabled: true }] };
  if (sql.includes('SELECT EXISTS')) {
    const rows = [{ pending: waiting.length > 0 }];
    afterCheck?.();
    afterCheck = null;
    return { rows };
  }
  if (sql.includes('WITH claimed')) return { rows: waiting.splice(0, values[0]).map(([id, mediaType]) => ({ classification_id: id, media_type: mediaType,
    tmdb_id: 1, metadata: {}, request: { candidates: [], failed: [] } })) };
  if (sql.includes('SET status = $2')) saved.push(values.slice(0, 2));
  return { rowCount: 1, rows: [] };
}) };

beforeEach(() => {
  jest.useFakeTimers();
  waiting = []; saved = []; busy = false; failing = false; afterCheck = null;
  permit = { allowed: true, release: jest.fn() };
  admission = { tryAcquire: jest.fn(() => permit) };
  logger = createMockLogger();
  scoreRequests = jest.fn(async function* score({ requests }) {
    for (const { classificationId } of requests) yield { classificationId, inventoryRevision: 'a'.repeat(64), result: { status: 'scored', version: 'v' } };
  });
  worker = createContentsScoreWorker({ database, logger, admission, scoreRequests });
});
afterEach(async () => { await worker.stop(); jest.useRealTimers(); });

test('looks for requests that an earlier process left, a minute after the start', async () => {
  waiting = [['7', 'movie'], ['8', 'tv'], ['9', 'movie']];
  worker.start();
  await jest.advanceTimersByTimeAsync(59_000);
  expect(database.query).not.toHaveBeenCalled();
  await jest.advanceTimersByTimeAsync(2_000);
  expect(saved).toEqual([['7', 'scored'], ['9', 'scored'], ['8', 'scored']]);
  expect(scoreRequests.mock.calls.map(([{ mediaType }]) => mediaType)).toEqual(['movie', 'tv']);
  expect(permit.release).toHaveBeenCalledTimes(1);
  await jest.advanceTimersByTimeAsync(60_000);
  expect(jest.getTimerCount()).toBe(0);
});

test('takes a bounded number at a time until nothing is waiting', async () => {
  waiting = Array.from({ length: 45 }, (_, index) => [String(index + 1), 'movie']);
  worker.wake();
  await jest.advanceTimersByTimeAsync(10_000);
  expect(scoreRequests.mock.calls.map(([{ requests }]) => requests.length)).toEqual([10, 10, 10, 10, 5]);
  expect(saved).toHaveLength(45);
});

test('several requests at once lead to one run, a few seconds later', async () => {
  waiting = [['1', 'movie']];
  worker.wake(); worker.wake(); worker.wake();
  expect(jest.getTimerCount()).toBe(1);
  await jest.advanceTimersByTimeAsync(4_000);
  expect(scoreRequests).not.toHaveBeenCalled();
  await jest.advanceTimersByTimeAsync(2_000);
  expect(scoreRequests).toHaveBeenCalledTimes(1);
});

test.each([
  ['requests are being classified', () => { busy = true; }, () => { busy = false; }],
  ['other background work has the place', () => { permit.allowed = false; }, () => { permit.allowed = true; }],
])('waits while %s', async (_name, block, unblock) => {
  waiting = [['1', 'movie']];
  block();
  worker.wake();
  await jest.advanceTimersByTimeAsync(60_000);
  expect(scoreRequests).not.toHaveBeenCalled();
  expect(waiting).toHaveLength(1);
  unblock();
  await jest.advanceTimersByTimeAsync(31_000);
  expect(saved).toEqual([['1', 'scored']]);
});

test('a failure is logged and tried again later', async () => {
  waiting = [['1', 'movie']];
  failing = true;
  worker.wake();
  await jest.advanceTimersByTimeAsync(6_000);
  expect(logger.warn).toHaveBeenCalledWith('Scoring from library contents will be tried again', { error: 'connection lost' });
  failing = false;
  await jest.advanceTimersByTimeAsync(4 * 60_000);
  expect(saved).toEqual([]);
  await jest.advanceTimersByTimeAsync(2 * 60_000);
  expect(saved).toEqual([['1', 'scored']]);
});

test('one request that fails does not keep the others from their score', async () => {
  waiting = [['1', 'movie'], ['2', 'movie'], ['3', 'tv']];
  scoreRequests.mockImplementation(async function* score({ requests }) {
    for (const { classificationId } of requests) {
      yield classificationId === '1' ? { classificationId, error: new Error('invented') }
        : { classificationId, inventoryRevision: 'a'.repeat(64), result: { status: 'scored', version: 'v' } };
    }
  });
  await expect(worker.run()).rejects.toThrow('invented');
  expect(saved).toEqual([['2', 'scored'], ['3', 'scored']]);
  expect(permit.release).toHaveBeenCalledTimes(1);
});

test('gives its place back when scoring fails', async () => {
  waiting = [['1', 'movie']];
  scoreRequests.mockImplementation(async function* fail() { yield* []; throw new Error('thread ended'); });
  await expect(worker.run()).rejects.toThrow('thread ended');
  expect(permit.release).toHaveBeenCalledTimes(1);
});

test.each([
  ['while others are being scored', 'scoring'],
  ['just after the run found nothing waiting', 'checking'],
])('a request that is noted %s is not forgotten', async (_name, moment) => {
  const arrive = () => { waiting = [['2', 'movie']]; worker.wake(); };
  if (moment === 'scoring') {
    waiting = [['1', 'movie']];
    scoreRequests.mockImplementationOnce(async function* score() { arrive(); yield* []; });
  } else afterCheck = arrive;
  worker.wake();
  await jest.advanceTimersByTimeAsync(12_000);
  expect(saved).toEqual([['2', 'scored']]);
});
test('stopping ends the run that is under way, and nothing starts after it', async () => {
  waiting = [['1', 'movie']];
  scoreRequests.mockImplementation(async function* wait({ signal }) {
    yield* [];
    await new Promise((_resolve, reject) => { signal.addEventListener('abort', () => reject(signal.reason)); });
  });
  worker.wake();
  await jest.advanceTimersByTimeAsync(6_000);
  await worker.stop();
  worker.wake();
  await jest.advanceTimersByTimeAsync(10 * 60_000);
  expect(scoreRequests).toHaveBeenCalledTimes(1);
  expect(logger.warn).not.toHaveBeenCalled();
  expect(jest.getTimerCount()).toBe(0);
});
