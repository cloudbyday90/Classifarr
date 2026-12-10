/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
// Behavioural contract for scheduler task admission. Uses the real database
// wrapper (pg-pool, acquisition retries, session advisory locks) against the
// disposable fixture database. Mocks cannot prove pool or lock behaviour.
import { jest } from '@jest/globals';
import { setTimeout as sleep } from 'node:timers/promises';
import { createIntegrationDatabaseModuleMock, getPool } from './setup.mjs';

// Load the real wrapper once, then restore the suite substitute for every
// other database import in this file.
jest.unstable_unmockModule('../../config/database.mjs');
const { createDatabaseModule } = await import('../../config/database.mjs');
jest.unstable_mockModule('../../config/database.mjs', () => createIntegrationDatabaseModuleMock());

const { createSchedulerTaskExecutionRunner } = await import('../../services/schedulerTaskExecutionRunner.mjs');
const { createSchedulerTaskAdmission, resolveSchedulerTaskAdmissionSlots } =
    await import('../../services/schedulerTaskAdmission.mjs');
const { ReclassificationService } = await import('../../services/reclassificationService.mjs');

// Fixed keys used only by this suite.
const TEST_LOCK_BASE = 0x53504100;
const NESTED_LOCK_BASE = 0x53504200;
const RECLASSIFICATION_MOVE_LOCK = 2021;
const CONNECTION_TIMEOUT_MS = 300;

function createRealDatabase(poolMax) {
    const config = getPool().options;
    const retryWarnings = [];
    const db = createDatabaseModule({
        loggerFactory: () => ({
            info() {}, debug() {}, error() {},
            warn: (message, data) => { if (/retrying acquisition/u.test(message)) retryWarnings.push(data); },
        }),
        environment: {
            POSTGRES_HOST: config.host,
            POSTGRES_PORT: String(config.port),
            POSTGRES_DB: config.database,
            POSTGRES_USER: config.user,
            POSTGRES_PASSWORD: config.password,
            POSTGRES_POOL_MAX: String(poolMax),
            POSTGRES_CONN_TIMEOUT_MS: String(CONNECTION_TIMEOUT_MS),
            POSTGRES_CONNECT_RETRY_DELAY_MS: '10',
            POSTGRES_SLOW_QUERY_THRESHOLD_MS: '600000',
        },
    });
    return { db, retryWarnings };
}

function createSchedulerLogger() {
    return { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() };
}

function samplePool(pool) {
    const peaks = { waiting: 0, checkedOut: 0 };
    const timer = setInterval(() => {
        peaks.waiting = Math.max(peaks.waiting, pool.waitingCount);
        peaks.checkedOut = Math.max(peaks.checkedOut, pool.totalCount - pool.idleCount);
    }, 2);
    return { peaks, stop: () => clearInterval(timer) };
}

async function waitForSaturation(pool, max, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (pool.totalCount >= max && pool.idleCount === 0) return true;
        await sleep(2);
    }
    return false;
}

async function heldAdvisoryKeys(keys) {
    const { rows } = await getPool().query(
        `SELECT objid::bigint AS key FROM pg_locks
         WHERE locktype = 'advisory' AND classid = 0 AND objsubid = 1
           AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
           AND objid::bigint = ANY($1::bigint[])`,
        [keys],
    );
    return rows.map(row => Number(row.key));
}

/**
 * Hold-and-wait task shape: the scheduler takes a session lock (one pooled
 * client), the body waits until the pool is saturated or 100 ms passed, then
 * runs statements through db.query (a second client each time).
 */
function createBurst({ db, poolMax, taskCount, nestedIndexes = [], started }) {
    return Array.from({ length: taskCount }, (_, index) => {
        const body = async () => {
            started?.push(index);
            await waitForSaturation(db.pool, poolMax, 100);
            for (let statement = 0; statement < 3; statement += 1) {
                await db.query('SELECT pg_sleep(0.02)');
            }
        };
        return {
            name: `pool-admission-task-${index}`,
            lockKey: TEST_LOCK_BASE + index,
            handler: nestedIndexes.includes(index)
                ? () => db.withSessionAdvisoryLock(NESTED_LOCK_BASE + index, body).then(acquired => {
                    if (!acquired) throw new Error('nested_lock_not_acquired');
                })
                : body,
        };
    });
}

async function timedPlainQuery(db) {
    const startedAt = performance.now();
    try {
        await db.query('SELECT 1 AS dequeue_shaped');
        return { ok: true, ms: performance.now() - startedAt };
    } catch (error) {
        return { ok: false, ms: performance.now() - startedAt, message: error.message };
    }
}

const allTestKeys = Array.from({ length: 32 }, (_, index) => [TEST_LOCK_BASE + index, NESTED_LOCK_BASE + index]).flat();

describe('scheduler pool admission (real pg-pool and advisory locks)', () => {
    it('reproduces the burst exhaustion without the gate', async () => {
        const poolMax = 6;
        const { db, retryWarnings } = createRealDatabase(poolMax);
        const logger = createSchedulerLogger();
        const runner = createSchedulerTaskExecutionRunner({ withSessionAdvisoryLock: db.withSessionAdvisoryLock, logger });
        const sampler = samplePool(db.pool);
        try {
            const tasks = createBurst({ db, poolMax, taskCount: 8, nestedIndexes: [7] });
            const runs = tasks.map(task => runner.run(task));
            await waitForSaturation(db.pool, poolMax, 500);
            const plain = [timedPlainQuery(db), timedPlainQuery(db)];
            const [results, plainResults] = await Promise.all([Promise.all(runs), Promise.all(plain)]);
            sampler.stop();

            expect(results.filter(result => result === false).length).toBeGreaterThanOrEqual(1);
            const failureCauses = logger.error.mock.calls.map(([, metadata]) => metadata.failureCauseId);
            expect(failureCauses).toContain('database_pool_acquire_timeout');
            expect(retryWarnings.length).toBeGreaterThan(0);
            for (const plainResult of plainResults) {
                // Starved callers that hold nothing either fail or wait at least one acquisition timeout.
                expect(!plainResult.ok || plainResult.ms >= CONNECTION_TIMEOUT_MS).toBe(true);
                if (!plainResult.ok) expect(plainResult.message).toBe('timeout exceeded when trying to connect');
            }
            expect(await heldAdvisoryKeys(allTestKeys)).toEqual([]);
            expect(db.pool.idleCount).toBe(db.pool.totalCount);
        } finally {
            sampler.stop();
            await db.pool.end();
        }
    });

    it('completes the same burst plus a real recovery task with no acquisition timeouts through the gate', async () => {
        const poolMax = 6;
        const { db, retryWarnings } = createRealDatabase(poolMax);
        const logger = createSchedulerLogger();
        const admission = createSchedulerTaskAdmission({ slots: resolveSchedulerTaskAdmissionSlots(poolMax) });
        const runner = createSchedulerTaskExecutionRunner({
            withSessionAdvisoryLock: db.withSessionAdvisoryLock, logger, admission,
        });
        const reclassification = new ReclassificationService({ database: db, adapter: {}, logger: createSchedulerLogger() });
        const sampler = samplePool(db.pool);
        try {
            expect(admission.snapshot().slots).toBe(1);
            const started = [];
            const tasks = createBurst({ db, poolMax, taskCount: 8, nestedIndexes: [7], started });
            let recovery = null;
            const runs = tasks.map(task => runner.run(task));
            runs.push(runner.run({
                name: 'reclassification-move-recovery',
                handler: async () => { recovery = await reclassification.recoverDue(); },
            }));
            await sleep(20);
            const plainResults = await Promise.all([timedPlainQuery(db), timedPlainQuery(db)]);
            const results = await Promise.all(runs);
            sampler.stop();

            expect(results).toEqual(Array(9).fill(true));
            expect(recovery).toEqual({ status: 'idle' });
            expect(started).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
            expect(retryWarnings).toEqual([]);
            expect(logger.error).not.toHaveBeenCalled();
            expect(logger.warn).not.toHaveBeenCalled();
            for (const plainResult of plainResults) {
                expect(plainResult.ok).toBe(true);
                expect(plainResult.ms).toBeLessThan(CONNECTION_TIMEOUT_MS);
            }
            expect(sampler.peaks.waiting).toBeLessThanOrEqual(2);
            expect(await heldAdvisoryKeys([...allTestKeys, RECLASSIFICATION_MOVE_LOCK])).toEqual([]);
            expect(admission.snapshot()).toMatchObject({ active: 0, queued: 0, admittedCount: 9, waitExpiredCount: 0 });
        } finally {
            sampler.stop();
            await db.pool.end();
        }
    });

    it('keeps a production-sized burst within the scheduler client bound', async () => {
        const poolMax = 15;
        const { db, retryWarnings } = createRealDatabase(poolMax);
        const logger = createSchedulerLogger();
        const admission = createSchedulerTaskAdmission({ slots: resolveSchedulerTaskAdmissionSlots(poolMax) });
        const runner = createSchedulerTaskExecutionRunner({
            withSessionAdvisoryLock: db.withSessionAdvisoryLock, logger, admission,
        });
        const sampler = samplePool(db.pool);
        try {
            expect(admission.snapshot().slots).toBe(4);
            const tasks = createBurst({ db, poolMax, taskCount: 20, nestedIndexes: [3, 11] });
            const results = await Promise.all(tasks.map(task => runner.run(task)));
            sampler.stop();

            expect(results).toEqual(Array(20).fill(true));
            expect(retryWarnings).toEqual([]);
            expect(logger.error).not.toHaveBeenCalled();
            expect(sampler.peaks.checkedOut).toBeLessThanOrEqual(12);
            expect(await heldAdvisoryKeys(allTestKeys)).toEqual([]);
        } finally {
            sampler.stop();
            await db.pool.end();
        }
    });

    it('defers a task whose wait expires without taking its lock or running a statement', async () => {
        const poolMax = 6;
        const { db } = createRealDatabase(poolMax);
        const logger = createSchedulerLogger();
        const admission = createSchedulerTaskAdmission({ slots: 1, maxWaitMs: 200 });
        const runner = createSchedulerTaskExecutionRunner({
            withSessionAdvisoryLock: db.withSessionAdvisoryLock, logger, admission,
        });
        const waitingKey = TEST_LOCK_BASE + 1;
        try {
            const holder = runner.run({
                name: 'pool-admission-holder', lockKey: TEST_LOCK_BASE,
                handler: () => db.query('SELECT pg_sleep(0.6)'),
            });
            await sleep(20);
            const statements = jest.fn(() => db.query('SELECT 1'));
            await expect(runner.run({ name: 'pool-admission-waiter', lockKey: waitingKey, handler: statements }))
                .resolves.toBe(false);

            expect(statements).not.toHaveBeenCalled();
            expect(await heldAdvisoryKeys([waitingKey])).toEqual([]);
            expect(await heldAdvisoryKeys([TEST_LOCK_BASE])).toEqual([TEST_LOCK_BASE]);
            expect(logger.warn).toHaveBeenCalledWith('Scheduled task deferred: scheduler admission wait expired',
                expect.objectContaining({ taskName: 'pool-admission-waiter', reasonId: 'scheduler_admission_wait_expired', slots: 1 }),
                expect.objectContaining({ dedupeKey: 'scheduler-admission-wait-expired' }));
            expect(logger.error).not.toHaveBeenCalled();

            await expect(holder).resolves.toBe(true);
            // The next invocation runs normally.
            await expect(runner.run({ name: 'pool-admission-waiter', lockKey: waitingKey, handler: statements }))
                .resolves.toBe(true);
            expect(statements).toHaveBeenCalledTimes(1);
            expect(await heldAdvisoryKeys(allTestKeys)).toEqual([]);
        } finally {
            await db.pool.end();
        }
    });
});
