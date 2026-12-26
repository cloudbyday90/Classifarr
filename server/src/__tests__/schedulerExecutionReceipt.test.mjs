/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { jest, describe, expect, test } from '@jest/globals';
import { createDatabaseLockScope } from '../utils/databaseLockScope.mjs';
import { createSchedulerCronOptions } from '../services/schedulerCronOptions.mjs';
import {
    buildSchedulerExecutionReceipt,
    elapsedSchedulerMilliseconds,
    SCHEDULER_EXECUTION_OUTCOME_IDS,
    SCHEDULER_EXECUTION_RECEIPT_VERSION,
    recordSchedulerExecutionObservation,
} from '../services/schedulerExecutionReceipt.mjs';
import { incrementSchedulerExecutionReceipt } from '../services/schedulerExecutionReceiptRepository.mjs';
import { createSchedulerExecutionReceiptService } from '../services/schedulerExecutionReceiptService.mjs';
import { createSchedulerTaskExecutionRunner } from '../services/schedulerTaskExecutionRunner.mjs';
import { createSchedulerTaskAdmission } from '../services/schedulerTaskAdmission.mjs';

describe('scheduler execution receipt contract', () => {
    test('representative profile refresh uses the existing maintenance class', () => {
        expect(buildSchedulerExecutionReceipt({ taskName: 'inventory-representative-profile-refresh',
            outcomeId: 'completed', durationMs: 1000 })).toMatchObject({ taskClass: 'maintenance' });
    });
    test('builds fixed task-class, outcome, and duration buckets', () => {
        expect(buildSchedulerExecutionReceipt({
            taskName: 'library-sync',
            outcomeId: SCHEDULER_EXECUTION_OUTCOME_IDS.COMPLETED,
            durationMs: 24,
        })).toEqual({
            version: SCHEDULER_EXECUTION_RECEIPT_VERSION,
            taskClass: 'library_observation',
            outcomeId: 'completed',
            durationBucket: '5_to_24ms',
            observationCount: 1,
        });
    });

    test('does not retain task names and samples no duration for skipped outcomes', () => {
        expect(buildSchedulerExecutionReceipt({
            taskName: 'future-static-task-name',
            outcomeId: SCHEDULER_EXECUTION_OUTCOME_IDS.CRON_OVERLAP,
            durationMs: 5_000,
        })).toMatchObject({
            taskClass: 'other',
            durationBucket: 'not_sampled',
        });
    });

    test('groups the event-loop observation task with other fixed observations', () => {
        expect(buildSchedulerExecutionReceipt({
            taskName: 'event-loop-delay-observation',
            outcomeId: SCHEDULER_EXECUTION_OUTCOME_IDS.COMPLETED,
            durationMs: 5,
        })).toMatchObject({
            taskClass: 'observation',
            durationBucket: '5_to_24ms',
        });
    });

    test('groups source replay history and retention without exposing its task name', () => {
        expect(buildSchedulerExecutionReceipt({
            taskName: 'source-identity-evidence-replay-observation',
            outcomeId: SCHEDULER_EXECUTION_OUTCOME_IDS.COMPLETED,
            durationMs: 100,
        })).toMatchObject({ taskClass: 'observation', durationBucket: '100_to_499ms' });
        expect(buildSchedulerExecutionReceipt({
            taskName: 'source-identity-evidence-replay-observation-retention',
            outcomeId: SCHEDULER_EXECUTION_OUTCOME_IDS.COMPLETED,
            durationMs: 4,
        })).toMatchObject({ taskClass: 'retention', durationBucket: 'under_5ms' });
    });

    test('rejects caller-controlled outcomes and invalid monotonic timings', () => {
        expect(() => buildSchedulerExecutionReceipt({
            taskName: 'library-sync',
            outcomeId: 'route_media',
        })).toThrow(TypeError);
        expect(elapsedSchedulerMilliseconds(8n, 5n)).toBeNull();
        expect(elapsedSchedulerMilliseconds(5n, 5_005_000n)).toBeCloseTo(5.004995, 9);
    });

    test('contains optional recorder faults outside scheduler execution', async () => {
        const observation = {
            taskName: 'library-sync',
            outcomeId: SCHEDULER_EXECUTION_OUTCOME_IDS.COMPLETED,
        };
        expect(recordSchedulerExecutionObservation({ record: () => { throw new Error('offline'); } }, observation))
            .toBeNull();
        await expect(recordSchedulerExecutionObservation({
            record: () => Promise.reject(new Error('offline')),
        }, observation)).resolves.toBeNull();
        expect(recordSchedulerExecutionObservation(null, observation)).toBeNull();
    });
});

describe('scheduler execution receipt persistence', () => {
    test('uses a parameterized fixed-dimension upsert', async () => {
        const query = jest.fn().mockResolvedValue({});
        const receipt = buildSchedulerExecutionReceipt({
            taskName: 'retry-queue',
            outcomeId: SCHEDULER_EXECUTION_OUTCOME_IDS.FAILED,
            durationMs: 101,
        });

        await incrementSchedulerExecutionReceipt({ query }, receipt);

        expect(query).toHaveBeenCalledWith(
            expect.stringContaining('ON CONFLICT'),
            ['queue', 'failed', SCHEDULER_EXECUTION_RECEIPT_VERSION, '100_to_499ms', 1],
        );
    });

    test('coalesces identical observations and absorbs persistence failures', async () => {
        const incrementReceipt = jest.fn().mockResolvedValue(undefined);
        const logger = { warn: jest.fn() };
        const service = createSchedulerExecutionReceiptService({ incrementReceipt, logger });
        const observation = {
            taskName: 'retry-queue',
            outcomeId: SCHEDULER_EXECUTION_OUTCOME_IDS.COMPLETED,
            durationMs: 20,
        };

        service.record(observation);
        service.record(observation);
        expect(service.pendingCount()).toBe(1);
        await service.flush();
        expect(incrementReceipt).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
            observationCount: 2,
        }));

        const failed = createSchedulerExecutionReceiptService({
            incrementReceipt: jest.fn().mockRejectedValue(new Error('offline')),
            logger,
        });
        failed.record(observation);
        await expect(failed.flush()).resolves.toHaveLength(1);
        expect(logger.warn).toHaveBeenCalledWith(
            'Scheduler execution receipt persistence failed',
            { reasonCode: 'scheduler_execution_receipt_persistence_failed' },
            { skipDbPersist: true },
        );
    });

    // Real timers: Jest fake timers do not carry async context.
    test('a delayed flush recorded inside a lock scope persists after it closes; detached work stays refused', async () => {
        const scope = createDatabaseLockScope();
        const written = Promise.withResolvers();
        const incrementReceipt = jest.fn(async () => { scope.assertHealthy(); written.resolve(); });
        const logger = { warn: jest.fn(() => written.reject(new Error('receipt_write_failed'))) };
        const service = createSchedulerExecutionReceiptService({ incrementReceipt, logger, flushDelayMs: 5 });
        const caller = new AsyncLocalStorage();
        const seen = [];
        const realSetTimeout = globalThis.setTimeout;
        const timerSpy = jest.spyOn(globalThis, 'setTimeout').mockImplementation((...args) => {
            seen.push(caller.getStore());
            return realSetTimeout(...args);
        });
        const resume = Promise.withResolvers();
        let late;
        await caller.run('task-private-context', () => scope.run({ assertHealthy() {} }, async () => {
            service.record({ taskName: 'retry-queue', outcomeId: SCHEDULER_EXECUTION_OUTCOME_IDS.COMPLETED, durationMs: 20 });
            late = resume.promise.then(() => scope.assertHealthy());
        }));
        timerSpy.mockRestore();
        const deadline = setTimeout(() => written.reject(new Error('receipt_not_flushed')), 1000);
        try {
            expect(seen).toEqual([undefined]);
            await written.promise;
            expect(incrementReceipt).toHaveBeenCalledTimes(1);
            expect(logger.warn).not.toHaveBeenCalled();
            resume.resolve();
            await expect(late).rejects.toThrow('database_lock_scope_closed');
        } finally {
            clearTimeout(deadline);
            resume.resolve();
            await late.catch(() => {}); // swallow-error: cleanup consumes the expected rejection without masking the primary assertion.
        }
    });
});

describe('scheduler task execution runner', () => {
    function createRunner({ withSessionAdvisoryLock = jest.fn(), receiptRecorder = { record: jest.fn() } } = {}) {
        const logger = {
            debug: jest.fn(),
            error: jest.fn(),
            info: jest.fn(),
        };
        return {
            logger,
            receiptRecorder,
            runner: createSchedulerTaskExecutionRunner({
                withSessionAdvisoryLock,
                logger,
                receiptRecorder,
            }),
        };
    }

    test('prevents a delayed-start invocation from overlapping an active task in-process', async () => {
        const { runner, logger, receiptRecorder } = createRunner();
        let release;
        const handler = jest.fn(() => new Promise(resolve => { release = resolve; }));

        const firstRun = runner.run({ name: 'retry-queue', handler });
        await Promise.resolve();
        await Promise.resolve();

        await expect(runner.run({ name: 'retry-queue', handler })).resolves.toBe(false);
        expect(handler).toHaveBeenCalledTimes(1);
        expect(logger.debug).toHaveBeenCalledWith(
            'Scheduled task retry-queue skipped — already running in this process',
        );
        expect(receiptRecorder.record).toHaveBeenCalledWith(expect.objectContaining({
            taskName: 'retry-queue',
            outcomeId: 'in_process_overlap',
        }));

        release();
        await expect(firstRun).resolves.toBe(true);
    });

    test('records advisory-lock skips and failures without collecting error text', async () => {
        const withSessionAdvisoryLock = jest.fn().mockResolvedValue(false);
        const { runner, receiptRecorder } = createRunner({ withSessionAdvisoryLock });

        await expect(runner.run({ name: 'library-sync', handler: jest.fn(), lockKey: 8 })).resolves.toBe(false);
        await expect(runner.run({
            name: 'library-sync',
            handler: jest.fn().mockRejectedValue(new Error('not persisted')),
        })).resolves.toBe(false);

        expect(receiptRecorder.record).toHaveBeenNthCalledWith(1, expect.objectContaining({
            taskName: 'library-sync',
            outcomeId: 'advisory_lock_held',
            durationMs: null,
        }));
        expect(receiptRecorder.record).toHaveBeenNthCalledWith(2, expect.objectContaining({
            taskName: 'library-sync',
            outcomeId: 'failed',
            durationMs: expect.any(Number),
        }));
    });

    test('records node-cron overlap events when the task exposes its lifecycle API', () => {
        const { runner, logger, receiptRecorder } = createRunner();
        let overlapHandler;
        runner.observeCronOverlap({
            on: jest.fn((eventName, handler) => {
                if (eventName === 'execution:overlap') overlapHandler = handler;
            }),
        }, 'gap-analysis');

        overlapHandler();
        expect(logger.debug).toHaveBeenCalledWith(
            'Scheduled task gap-analysis skipped — previous run still active',
        );
        expect(receiptRecorder.record).toHaveBeenCalledWith({
            taskName: 'gap-analysis',
            outcomeId: 'cron_overlap',
            durationMs: null,
        });
    });
});

describe('scheduler task execution runner admission', () => {
    function manualTimers() {
        const timers = [];
        return {
            timers,
            setTimer: jest.fn((callback, delayMs) => {
                const timer = { callback, delayMs, cleared: false, unref: jest.fn() };
                timers.push(timer);
                return timer;
            }),
            clearTimer: jest.fn(timer => { if (timer) timer.cleared = true; }),
            fire(index = 0) { timers[index].callback(); },
        };
    }

    function createGatedRunner({ slots = 1, withSessionAdvisoryLock = jest.fn(), clock = { now: 0 } } = {}) {
        const timers = manualTimers();
        const admission = createSchedulerTaskAdmission({
            slots,
            maxWaitMs: 15_000,
            monotonicNow: () => clock.now,
            setTimer: timers.setTimer,
            clearTimer: timers.clearTimer,
        });
        const logger = { debug: jest.fn(), error: jest.fn(), info: jest.fn(), warn: jest.fn() };
        const receiptRecorder = { record: jest.fn() };
        return {
            admission,
            clock,
            logger,
            receiptRecorder,
            timers,
            runner: createSchedulerTaskExecutionRunner({ withSessionAdvisoryLock, logger, receiptRecorder, admission }),
        };
    }

    const flush = async () => { for (let i = 0; i < 5; i += 1) await Promise.resolve(); };

    test('a second task starts its lock and handler only after the first releases its slot', async () => {
        const order = [];
        const withSessionAdvisoryLock = jest.fn(async (_key, handler) => { order.push('lock'); await handler(); return true; });
        const { runner, logger, receiptRecorder, clock } = createGatedRunner({ withSessionAdvisoryLock });
        let releaseFirst;
        const first = runner.run({ name: 'retry-queue', lockKey: 2003,
            handler: () => new Promise(resolve => { order.push('first'); releaseFirst = resolve; }) });
        await flush();
        const secondHandler = jest.fn(() => { order.push('second'); });
        const second = runner.run({ name: 'gap-analysis', lockKey: 2001, handler: secondHandler });
        await flush();

        expect(withSessionAdvisoryLock).toHaveBeenCalledTimes(1);
        expect(secondHandler).not.toHaveBeenCalled();
        expect(logger.info).not.toHaveBeenCalledWith('Starting scheduled task: gap-analysis');

        // A real 300 ms wait in the queue.
        await new Promise(resolve => { setTimeout(resolve, 300); });
        clock.now = 300;
        releaseFirst();
        await expect(first).resolves.toBe(true);
        await expect(second).resolves.toBe(true);
        expect(order).toEqual(['lock', 'first', 'lock', 'second']);
        expect(logger.info).toHaveBeenCalledWith('Starting scheduled task: gap-analysis');
        // Duration is measured after admission, so the queue wait is excluded.
        const secondReceipt = receiptRecorder.record.mock.calls.find(([observation]) => observation.taskName === 'gap-analysis')[0];
        expect(secondReceipt).toMatchObject({ outcomeId: 'completed' });
        expect(secondReceipt.durationMs).toBeLessThan(150);
    });

    test('a task waiting for admission keeps its name registered against overlap', async () => {
        const { runner, receiptRecorder } = createGatedRunner();
        let releaseFirst;
        const first = runner.run({ name: 'holder', handler: () => new Promise(resolve => { releaseFirst = resolve; }) });
        await flush();
        const handler = jest.fn();
        const waiting = runner.run({ name: 'retry-queue', handler });
        await flush();

        await expect(runner.run({ name: 'retry-queue', handler })).resolves.toBe(false);
        expect(receiptRecorder.record).toHaveBeenCalledWith(expect.objectContaining({
            taskName: 'retry-queue', outcomeId: 'in_process_overlap',
        }));
        releaseFirst();
        await expect(first).resolves.toBe(true);
        await expect(waiting).resolves.toBe(true);
        expect(handler).toHaveBeenCalledTimes(1);
    });

    test('wait expiry defers the tick with one fixed warning and never takes the lock', async () => {
        const withSessionAdvisoryLock = jest.fn(async (_key, handler) => { await handler(); return true; });
        const { runner, logger, receiptRecorder, timers, clock, admission } = createGatedRunner({ withSessionAdvisoryLock });
        let releaseFirst;
        const first = runner.run({ name: 'library-sync', handler: () => new Promise(resolve => { releaseFirst = resolve; }) });
        await flush();
        const handler = jest.fn();
        const deferred = runner.run({ name: 'retry-queue', handler, lockKey: 2003 });
        await flush();

        clock.now = 15_000;
        timers.fire(0);
        await expect(deferred).resolves.toBe(false);

        expect(handler).not.toHaveBeenCalled();
        expect(withSessionAdvisoryLock).not.toHaveBeenCalled();
        expect(logger.warn).toHaveBeenCalledTimes(1);
        expect(logger.warn).toHaveBeenCalledWith('Scheduled task deferred: scheduler admission wait expired', {
            taskName: 'retry-queue', reasonId: 'scheduler_admission_wait_expired', waitedMs: 15_000, slots: 1,
        }, { dedupeKey: 'scheduler-admission-wait-expired', dedupeWindowMs: 300_000 });
        expect(logger.error).not.toHaveBeenCalled();
        expect(receiptRecorder.record).not.toHaveBeenCalledWith(expect.objectContaining({ taskName: 'retry-queue' }));
        expect(admission.snapshot()).toMatchObject({ slots: 1, active: 1, queued: 0, waitExpiredCount: 1 });

        releaseFirst();
        await expect(first).resolves.toBe(true);
        // The next tick runs normally.
        await expect(runner.run({ name: 'retry-queue', handler, lockKey: 2003 })).resolves.toBe(true);
        expect(handler).toHaveBeenCalledTimes(1);
        expect(admission.snapshot()).toMatchObject({ active: 0, queued: 0 });
    });

    test('reset during a wait returns false without an error log and starts nothing later', async () => {
        const { runner, logger, admission } = createGatedRunner();
        let releaseFirst;
        const first = runner.run({ name: 'holder', handler: () => new Promise(resolve => { releaseFirst = resolve; }) });
        await flush();
        const handler = jest.fn();
        const waiting = runner.run({ name: 'retry-queue', handler });
        await flush();

        runner.reset();
        await expect(waiting).resolves.toBe(false);
        expect(logger.debug).toHaveBeenCalledWith('Scheduled task retry-queue not started — scheduler stopping',
            { reasonId: 'scheduler_admission_stopped' });
        expect(logger.error).not.toHaveBeenCalled();
        expect(logger.warn).not.toHaveBeenCalled();

        releaseFirst();
        await expect(first).resolves.toBe(true);
        await flush();
        expect(handler).not.toHaveBeenCalled();
        expect(admission.snapshot()).toMatchObject({ active: 0, queued: 0 });
    });

    test.each([
        ['handler throws', jest.fn(async (_key, handler) => { await handler(); return true; }), () => { throw new Error('boom'); }],
        ['lock rejects', jest.fn().mockRejectedValue(new Error('timeout exceeded when trying to connect')), jest.fn()],
    ])('releases the permit when the %s', async (_label, withSessionAdvisoryLock, handler) => {
        const { runner, admission } = createGatedRunner({ withSessionAdvisoryLock });
        await expect(runner.run({ name: 'retry-queue', lockKey: 2003, handler })).resolves.toBe(false);
        expect(admission.snapshot()).toMatchObject({ active: 0, queued: 0, admittedCount: 1 });
        await expect(runner.run({ name: 'gap-analysis', handler: jest.fn() })).resolves.toBe(true);
    });

    test('without an admission gate the runner starts every task immediately', async () => {
        const logger = { debug: jest.fn(), error: jest.fn(), info: jest.fn() };
        const runner = createSchedulerTaskExecutionRunner({ withSessionAdvisoryLock: jest.fn(), logger });
        const releases = [];
        const handler = jest.fn(() => new Promise(resolve => { releases.push(resolve); }));
        const runs = Array.from({ length: 6 }, (_, index) => runner.run({ name: `task-${index}`, handler }));
        await flush();
        expect(handler).toHaveBeenCalledTimes(6);
        expect(runner.getAdmissionSnapshot()).toBeNull();
        releases.forEach(release => release());
        await expect(Promise.all(runs)).resolves.toEqual(Array(6).fill(true));
    });

    test('rejects an incomplete gate or a gate without a warn logger', () => {
        const logger = { debug: jest.fn(), error: jest.fn(), info: jest.fn() };
        const admission = createSchedulerTaskAdmission({ slots: 1 });
        expect(() => createSchedulerTaskExecutionRunner({ withSessionAdvisoryLock: jest.fn(), logger, admission }))
            .toThrow(TypeError);
        expect(() => createSchedulerTaskExecutionRunner({ withSessionAdvisoryLock: jest.fn(),
            logger: { ...logger, warn: jest.fn() }, admission: { acquire: jest.fn() } })).toThrow(TypeError);
    });
});

describe('scheduler task execution runner failure log', () => {
    function runFailing(error) {
        const logger = { debug: jest.fn(), error: jest.fn(), info: jest.fn() };
        const runner = createSchedulerTaskExecutionRunner({ withSessionAdvisoryLock: jest.fn(), logger });
        return runner.run({ name: 'reclassification-move-recovery', handler: () => { throw error; } })
            .then(result => ({ result, call: logger.error.mock.calls[0] }));
    }

    test('a codeless pool acquisition timeout logs a fixed cause and no message text or stack', async () => {
        const { result, call } = await runFailing(new Error('timeout exceeded when trying to connect'));
        expect(result).toBe(false);
        expect(call).toEqual([
            'Failed scheduled task: reclassification-move-recovery',
            { failureCauseId: 'database_pool_acquire_timeout' },
            { persistStack: false },
        ]);
        expect(JSON.stringify(call[1])).not.toMatch(/timeout exceeded/);
    });

    test('keeps a fixed task failure code thrown on purpose', async () => {
        const { call } = await runFailing(new Error('automatic_destination_evaluation_unavailable'));
        expect(call[1]).toEqual({
            failureCauseId: 'unclassified',
            taskFailureCode: 'automatic_destination_evaluation_unavailable',
        });
    });

    test('keeps a fixed task failure code with one fixed reason suffix', async () => {
        const { call } = await runFailing(new Error('automatic_source_pair_evaluation_unavailable:deadline'));
        expect(call[1]).toEqual({
            failureCauseId: 'unclassified',
            taskFailureCode: 'automatic_source_pair_evaluation_unavailable:deadline',
        });
    });

    test.each([
        'relation "secret_table" does not exist',
        'Source identity evidence replay observation failed',
        'automatic_source_pair_evaluation_unavailable:deadline:extra',
        'automatic_source_pair_evaluation_unavailable: deadline',
        'automatic_source_pair_evaluation_unavailable:',
        'timeout: exceeded',
        'zq',
        `z${'q'.repeat(80)}`,
        'Upper_case_code',
    ])('omits free text or out-of-pattern messages: %s', async message => {
        const error = new Error(message);
        error.code = '42P01';
        const { call } = await runFailing(error);
        expect(call[1]).toEqual({ failureCauseId: 'database_schema' });
        expect(JSON.stringify(call)).not.toContain(message);
    });

    test('reads the message defensively and tolerates non-error throws', async () => {
        const hostile = Object.defineProperty(new Error('x'), 'message', { get() { throw new Error('hostile'); } });
        await expect(runFailing(hostile)).resolves.toMatchObject({ result: false, call: [expect.any(String),
            { failureCauseId: 'unclassified' }, { persistStack: false }] });
        await expect(runFailing('plain string')).resolves.toMatchObject({ result: false, call: [expect.any(String),
            { failureCauseId: 'unclassified' }, { persistStack: false }] });
        await expect(runFailing(null)).resolves.toMatchObject({ result: false });
    });
});

describe('scheduler task execution runner recovery', () => {
    function setup(recovery = { completed: jest.fn(async () => {}), failed: jest.fn() }) {
        const logger = { debug: jest.fn(), error: jest.fn(), info: jest.fn(), warn: jest.fn() };
        const receiptRecorder = { record: jest.fn() };
        const create = options => createSchedulerTaskExecutionRunner({ withSessionAdvisoryLock: jest.fn(),
            logger, receiptRecorder, recovery, ...options });
        return { create, logger, receiptRecorder, recovery };
    }
    const untouched = recovery => {
        expect(recovery.completed).not.toHaveBeenCalled();
        expect(recovery.failed).not.toHaveBeenCalled();
    };

    test('passes on the report and how long ago the run started, after the receipt', async () => {
        const { create, recovery, receiptRecorder } = setup();
        const report = { status: 'evaluated' };
        const handler = () => new Promise(resolve => { setTimeout(() => resolve(report), 60); });
        await expect(create().run({ name: 'evidence-gap-audit', handler })).resolves.toBe(true);
        expect(recovery.completed.mock.calls).toEqual([['evidence-gap-audit', report, expect.any(Number)]]);
        const [[, passedReport, elapsedMs]] = recovery.completed.mock.calls;
        expect(passedReport).toBe(report);
        expect(elapsedMs).toBeGreaterThan(50);
        expect(receiptRecorder.record.mock.calls).toEqual([[{ taskName: 'evidence-gap-audit', outcomeId: 'completed', durationMs: elapsedMs }]]);
        expect(receiptRecorder.record.mock.invocationCallOrder[0]).toBeLessThan(recovery.completed.mock.invocationCallOrder[0]);
        expect(recovery.failed).not.toHaveBeenCalled();
    });

    test('a failed task is reported as failed only', async () => {
        const { create, recovery } = setup();
        await expect(create().run({ name: 'evidence-gap-audit', handler: () => { throw new Error('boom'); } })).resolves.toBe(false);
        expect(recovery.failed.mock.calls).toEqual([['evidence-gap-audit']]);
        expect(recovery.completed).not.toHaveBeenCalled();
    });

    test('a task under a lock passes no report, because the lock does not return it', async () => {
        const { create, recovery } = setup();
        const runner = create({ withSessionAdvisoryLock: async (_key, handler) => { await handler(); return true; } });
        await runner.run({ name: 'library-sync', lockKey: 8, handler: async () => ({ status: 'up_to_date' }) });
        expect(recovery.completed.mock.calls).toEqual([['library-sync', undefined, expect.any(Number)]]);
    });

    test('a task that did not run is neither', async () => {
        const held = setup();
        await held.create({ withSessionAdvisoryLock: jest.fn().mockResolvedValue(false) })
            .run({ name: 'library-sync', lockKey: 8, handler: jest.fn() });
        untouched(held.recovery);

        const refused = setup();
        await refused.create({ admission: { acquire: async () => ({ admitted: false, reasonId: 'scheduler_admission_stopped' }),
            reset: jest.fn(), snapshot: () => ({ slots: 1 }) } }).run({ name: 'evidence-gap-audit', handler: jest.fn() });
        untouched(refused.recovery);

        const overlapping = setup(); const runner = overlapping.create(); let finish;
        const first = runner.run({ name: 'evidence-gap-audit', handler: () => new Promise(resolve => { finish = resolve; }) });
        await new Promise(resolve => { setImmediate(resolve); });
        await expect(runner.run({ name: 'evidence-gap-audit', handler: jest.fn() })).resolves.toBe(false);
        untouched(overlapping.recovery);
        finish(); await first;
    });

    test.each([
        ['throws', () => { throw new Error('recovery broke'); }],
        ['rejects', () => Promise.reject(new Error('recovery broke'))],
        ['never settles', () => new Promise(() => {})],
    ])('a recovery that %s changes neither result, receipt nor log', async (_label, broken) => {
        const { create, logger, receiptRecorder } = setup({ completed: jest.fn(broken), failed: jest.fn(broken) });
        const runner = create();
        await expect(runner.run({ name: 'evidence-gap-audit', handler: async () => ({ status: 'evaluated' }) })).resolves.toBe(true);
        expect(logger.error).not.toHaveBeenCalled(); expect(logger.warn).not.toHaveBeenCalled();
        await expect(runner.run({ name: 'evidence-gap-audit', handler: () => { throw new Error('boom'); } })).resolves.toBe(false);
        expect(logger.error).toHaveBeenCalledTimes(1);
        expect(receiptRecorder.record.mock.calls.map(([observation]) => observation.outcomeId)).toEqual(['completed', 'failed']);
    });
});
describe('scheduler cron options', () => {
    test('enforces no-overlap while preserving supported node-cron options', () => {
        expect(createSchedulerCronOptions({ name: 'cleanup', unref: true })).toEqual({
            name: 'cleanup',
            unref: true,
            noOverlap: true,
        });
        expect(() => createSchedulerCronOptions({ noOverlap: false })).toThrow(TypeError);
        expect(() => createSchedulerCronOptions(null)).toThrow(TypeError);
    });
});
