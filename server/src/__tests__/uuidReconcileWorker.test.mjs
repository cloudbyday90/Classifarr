/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, jest, test } from '@jest/globals';
import { createReconcileRegistry } from '../services/uuidReconcile/registry.mjs';
import {
  classifyReconcileError, createReconcileWorker, createUpgradeReconcileDriver, RECONCILE_TICK_BOUNDS,
} from '../services/uuidReconcile/worker.mjs';
import { registerUuidReconcileSchedule, UUID_RECONCILE_CRON, UUID_RECONCILE_TASK } from '../services/uuidReconcileScheduler.mjs';

const REGISTRY = createReconcileRegistry([
  { referenceId: 'parents.id', domain: 'fixture', mode: 'fill_own_uid', table: 'parents', keyColumns: ['id'], uidColumn: 'uid', createdAt: null },
  { referenceId: 'children.parent_id', domain: 'fixture', mode: 'fill_reference', table: 'children', keyColumns: ['id'],
    uidColumn: 'parent_id_uid', sourceColumn: 'parent_id', target: { table: 'parents', legacyColumn: 'id', uidColumn: 'uid' },
    survivesTargetDeletion: false },
]);
const quiet = () => ({ warn: jest.fn(), info: jest.fn() });

/** Chooser answers: one row per enrolment, in registry order. */
function chooserQuery(statuses, { reverifyDue = [] } = {}) {
  return jest.fn(async text => {
    if (text.includes('to_regclass')) return { rows: [{ present: true }] };
    if (text.includes('WITH ORDINALITY')) {
      return { rows: statuses.map((status, index) => ({ position: index + 1, status, reverify_due: reverifyDue.includes(index) })) };
    }
    return { rows: [] };
  });
}

describe('bounds', () => {
  test('a tick is at most 20 batches of 500 rows within 5 seconds', () => {
    expect(RECONCILE_TICK_BOUNDS).toEqual({ batchSize: 500, maxBatches: 20, maxMs: 5_000 });
  });

  test('stops after the batch limit while there is more to walk', async () => {
    const runBatch = jest.fn().mockResolvedValue({ outcome: 'filled' });
    const worker = createReconcileWorker({ registry: REGISTRY, fence: 'shared', runBatch, logger: quiet() });
    expect(await worker.tick({ query: chooserQuery(['running', null]) })).toEqual({ status: 'ran', referenceId: 'parents.id', batches: 20, outcome: 'filled' });
    expect(runBatch).toHaveBeenCalledTimes(20);
    expect(runBatch.mock.calls[0][0]).toMatchObject({ fence: 'shared', batchSize: 500, reverify: false, enrolment: REGISTRY[0] });
  });

  test('stops at the time limit, measured on a monotonic clock', async () => {
    let now = 0;
    const runBatch = jest.fn(async () => { now += 2_000; return { outcome: 'filled' }; });
    const worker = createReconcileWorker({ registry: REGISTRY, fence: 'shared', runBatch, monotonicNow: () => now, logger: quiet() });
    expect((await worker.tick({ query: chooserQuery(['running', null]) })).batches).toBe(3);
  });

  test('stops when a batch finishes the enrolment or has nothing to do', async () => {
    for (const outcome of ['complete', 'failed', 'paused', 'deferred', 'missing', 'skipped']) {
      const runBatch = jest.fn().mockResolvedValue({ outcome });
      const worker = createReconcileWorker({ registry: REGISTRY, fence: 'shared', runBatch, logger: quiet() });
      expect(await worker.tick({ query: chooserQuery(['running', null]) })).toMatchObject({ batches: 1, outcome });
    }
  });
});

describe('choosing work', () => {
  test.each([
    ['nothing enrolled', [], [], { status: 'idle', reason: 'nothing_enrolled' }],
    ['all complete and recently verified', ['complete', 'complete'], [], { status: 'idle', reason: 'nothing_to_do' }],
  ])('%s: no batch', async (_label, statuses, due, expected) => {
    const runBatch = jest.fn();
    const registry = statuses.length ? REGISTRY : createReconcileRegistry([]);
    const query = chooserQuery(statuses, { reverifyDue: due });
    const worker = createReconcileWorker({ registry, fence: 'shared', runBatch, logger: quiet() });
    expect(await worker.tick({ query })).toEqual(expected);
    expect(runBatch).not.toHaveBeenCalled();
    if (!statuses.length) expect(query).not.toHaveBeenCalled();
  });

  test('a reference waits while its target backfill is not complete, and starts without a saved row once it is', async () => {
    const runBatch = jest.fn().mockResolvedValue({ outcome: 'complete' });
    const worker = createReconcileWorker({ registry: REGISTRY, fence: 'shared', runBatch, logger: quiet() });
    for (const status of ['paused', 'failed']) {
      expect(await worker.tick({ query: chooserQuery([status, null]) })).toEqual({ status: 'idle', reason: 'nothing_to_do' });
    }
    expect(await worker.tick({ query: chooserQuery(['complete', null]) })).toMatchObject({ referenceId: 'children.parent_id' });
  });

  test('a complete enrolment due a re-check runs one verifying batch', async () => {
    const runBatch = jest.fn().mockResolvedValue({ outcome: 'complete' });
    const worker = createReconcileWorker({ registry: REGISTRY, fence: 'shared', runBatch, logger: quiet() });
    await worker.tick({ query: chooserQuery(['complete', 'complete'], { reverifyDue: [1] }) });
    expect(runBatch.mock.calls[0][0]).toMatchObject({ reverify: true, enrolment: REGISTRY[1] });
  });

  test('the choice is read in a bounded read-only transaction', async () => {
    const query = chooserQuery(['pending', null]);
    const worker = createReconcileWorker({ registry: REGISTRY, fence: 'shared', runBatch: jest.fn().mockResolvedValue({ outcome: 'complete' }), logger: quiet() });
    await worker.tick({ query });
    expect(query.mock.calls.slice(0, 3).map(([text]) => text)).toEqual(['BEGIN READ ONLY', "SET LOCAL statement_timeout = '5s'", "SET LOCAL lock_timeout = '1s'"]);
    expect(query.mock.calls.find(([text]) => text.includes('WITH ORDINALITY'))[1]).toEqual([
      ['key_backfill', 'reference_reconcile'], ['parents.id', 'children.parent_id'], '10 minutes']);
  });
});

describe('cancellation', () => {
  test('stop() ends the loop before the next batch and every later tick', async () => {
    let worker;
    const runBatch = jest.fn(async () => { worker.stop(); return { outcome: 'filled' }; });
    worker = createReconcileWorker({ registry: REGISTRY, fence: 'shared', runBatch, logger: quiet() });
    expect(await worker.tick({ query: chooserQuery(['running', null]) })).toMatchObject({ status: 'stopped', batches: 1 });
    expect(await worker.tick({ query: chooserQuery(['running', null]) })).toEqual({ status: 'stopped' });
    expect(worker.stopped).toBe(true);
  });

  test('an aborted lock lease ends the loop; an error after it is rethrown and not recorded', async () => {
    const lease = new AbortController();
    const recordFailure = jest.fn();
    const runBatch = jest.fn(async () => { lease.abort(); return { outcome: 'filled' }; });
    const worker = createReconcileWorker({ registry: REGISTRY, fence: 'shared', runBatch, recordFailure, logger: quiet() });
    expect(await worker.tick({ query: chooserQuery(['running', null]), signal: lease.signal })).toMatchObject({ status: 'stopped', batches: 1 });
    const lost = new AbortController();
    const failing = createReconcileWorker({ registry: REGISTRY, fence: 'shared', recordFailure, logger: quiet(),
      runBatch: jest.fn(async () => { lost.abort(); throw new Error('Connection terminated'); }) });
    await expect(failing.tick({ query: chooserQuery(['running', null]), signal: lost.signal })).rejects.toThrow('Connection terminated');
    expect(recordFailure).not.toHaveBeenCalled();
  });
});

describe('failures', () => {
  test.each([
    ['55P03', 'database_busy'], ['40001', 'database_busy'], ['40P01', 'database_busy'], ['57014', 'batch_timeout'],
    ['25P04', 'batch_timeout'], ['23505', 'uid_conflict'], ['08006', 'database_unavailable'], ['ECONNRESET', 'database_unavailable'],
    ['42P01', 'batch_failed'], [undefined, 'batch_failed'],
  ])('%s is saved as %s', (code, reason) => {
    expect(classifyReconcileError(Object.assign(new Error('private detail'), { code }))).toBe(reason);
  });

  test('a failed batch records a fixed reason and a deduplicated warning, without the error text', async () => {
    const recordFailure = jest.fn();
    const logger = quiet();
    const worker = createReconcileWorker({ registry: REGISTRY, fence: 'shared', recordFailure, logger,
      runBatch: jest.fn().mockRejectedValue(Object.assign(new Error('duplicate key value (uid)=(secret)'), { code: '23505' })) });
    const query = chooserQuery(['running', null]);
    expect(await worker.tick({ query })).toEqual({ status: 'error', referenceId: 'parents.id', reasonId: 'uid_conflict', batches: 0 });
    expect(recordFailure).toHaveBeenCalledWith({ query, enrolment: REGISTRY[0], reasonId: 'uid_conflict' });
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('secret');
    expect(logger.warn.mock.calls[0][2]).toEqual({ dedupeKey: 'uuid-reconcile-failed:parents.id:uid_conflict', dedupeWindowMs: 300_000 });
  });

  test('a failure that cannot be recorded still returns the error outcome', async () => {
    const worker = createReconcileWorker({ registry: REGISTRY, fence: 'shared', logger: quiet(),
      recordFailure: jest.fn().mockRejectedValue(new Error('gone')), runBatch: jest.fn().mockRejectedValue(new Error('boom')) });
    expect(await worker.tick({ query: chooserQuery(['running', null]) })).toMatchObject({ status: 'error', reasonId: 'batch_failed' });
  });

  test('an unknown fence is refused', () => {
    expect(() => createReconcileWorker({ registry: REGISTRY, fence: 'none' })).toThrow('uuid_reconcile_fence_invalid');
  });
});

describe('upgrade maintenance driver', () => {
  const database = (acquired = true) => ({
    DB_ADVISORY_LOCKS: { UUID_RECONCILE: 2030 },
    withSessionAdvisoryLock: jest.fn(async (key, fn) => {
      if (!acquired) return false;
      await fn({ signal: new AbortController().signal, query: jest.fn() });
      return true;
    }),
  });

  test('runs one exclusive tick under the reconciler lock', async () => {
    const db = database();
    const worker = { tick: jest.fn().mockResolvedValue({ status: 'ran', batches: 2 }), stop: jest.fn(), stopped: false };
    const driver = createUpgradeReconcileDriver({ database: db, registry: REGISTRY, worker });
    expect(await driver.runTick()).toEqual({ status: 'ran', batches: 2 });
    expect(db.withSessionAdvisoryLock.mock.calls[0][0]).toBe(2030);
    driver.stop();
    expect(worker.stop).toHaveBeenCalledTimes(1);
  });

  test('defers when another holder has the lock, and does nothing with no enrolments', async () => {
    const worker = { tick: jest.fn(), stop: jest.fn(), stopped: false };
    expect(await createUpgradeReconcileDriver({ database: database(false), registry: REGISTRY, worker }).runTick())
      .toEqual({ status: 'deferred', reason: 'reconciler_busy' });
    const idle = database();
    expect(await createUpgradeReconcileDriver({ database: idle, registry: createReconcileRegistry([]), worker }).runTick())
      .toEqual({ status: 'idle', reason: 'nothing_enrolled' });
    expect(idle.withSessionAdvisoryLock).not.toHaveBeenCalled();
  });
});

describe('normal runtime schedule', () => {
  const scheduler = () => ({ schedule: jest.fn() });

  test('registers a 30 second no-overlap task without a scheduler lock, and stops a previous worker', async () => {
    const target = scheduler();
    const previous = { stop: jest.fn() };
    target.uuidReconcileWorker = previous;
    registerUuidReconcileSchedule(target, { db: { withSessionAdvisoryLock: jest.fn() }, registry: createReconcileRegistry([]) });
    expect(previous.stop).toHaveBeenCalledTimes(1);
    const [name, cron, , lockKey, options] = target.schedule.mock.calls[0];
    expect([name, cron, lockKey, options]).toEqual([UUID_RECONCILE_TASK, UUID_RECONCILE_CRON, null, { noOverlap: true, quiet: true }]);
    expect(UUID_RECONCILE_CRON).toBe('*/30 * * * * *');
  });

  test('with nothing enrolled a run touches no database', async () => {
    const target = scheduler();
    const db = { withSessionAdvisoryLock: jest.fn() };
    registerUuidReconcileSchedule(target, { db, registry: createReconcileRegistry([]) });
    expect(await target.schedule.mock.calls[0][2]()).toEqual({ status: 'idle', reason: 'nothing_enrolled' });
    expect(db.withSessionAdvisoryLock).not.toHaveBeenCalled();
  });

  test('a run takes the reconciler session lock and runs a shared-fence tick on its connection', async () => {
    const target = scheduler();
    const query = jest.fn();
    const db = { DB_ADVISORY_LOCKS: { UUID_RECONCILE: 2030 },
      withSessionAdvisoryLock: jest.fn(async (_key, fn) => { await fn({ signal: null, query }); return true; }) };
    const worker = { tick: jest.fn().mockResolvedValue({ status: 'ran' }), stop: jest.fn(), stopped: false };
    registerUuidReconcileSchedule(target, { db, registry: REGISTRY, worker });
    expect(await target.schedule.mock.calls[0][2]()).toEqual({ status: 'ran' });
    expect(db.withSessionAdvisoryLock.mock.calls[0][0]).toBe(2030);
    expect(worker.tick).toHaveBeenCalledWith({ signal: null, query });
    db.withSessionAdvisoryLock.mockResolvedValueOnce(false);
    expect(await target.schedule.mock.calls[0][2]()).toEqual({ status: 'deferred', reason: 'reconciler_busy' });
    expect(target.uuidReconcileWorker).toBe(worker);
  });
});
