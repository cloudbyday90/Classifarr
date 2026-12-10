/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import {
    createSchedulerTaskAdmission,
    resolveSchedulerTaskAdmissionSlots,
    SCHEDULER_TASK_ADMISSION_CLIENTS_PER_TASK,
    SCHEDULER_TASK_ADMISSION_MAX_SLOTS,
    SCHEDULER_TASK_ADMISSION_MAX_WAIT_MS,
    SCHEDULER_TASK_ADMISSION_REASON_IDS,
    SCHEDULER_TASK_ADMISSION_RESERVED_CLIENTS,
} from '../../services/schedulerTaskAdmission.mjs';

const flush = async () => { for (let i = 0; i < 5; i += 1) await Promise.resolve(); };

function manual({ slots = 2, maxWaitMs = 1_000 } = {}) {
    const clock = { now: 0 };
    const timers = [];
    const setTimer = jest.fn((callback, delayMs) => {
        const timer = { callback, delayMs, cleared: false, unref: jest.fn() };
        timers.push(timer);
        return timer;
    });
    const clearTimer = jest.fn(timer => { timer.cleared = true; });
    const admission = createSchedulerTaskAdmission({
        slots, maxWaitMs, monotonicNow: () => clock.now, setTimer, clearTimer,
    });
    return { admission, clock, timers, setTimer, clearTimer };
}

function track(promise) {
    const state = { value: undefined, settled: false };
    promise.then(value => { state.value = value; state.settled = true; });
    return state;
}

describe('resolveSchedulerTaskAdmissionSlots', () => {
    test('uses the documented constants', () => {
        expect(SCHEDULER_TASK_ADMISSION_MAX_SLOTS).toBe(4);
        expect(SCHEDULER_TASK_ADMISSION_CLIENTS_PER_TASK).toBe(3);
        expect(SCHEDULER_TASK_ADMISSION_RESERVED_CLIENTS).toBe(3);
        expect(SCHEDULER_TASK_ADMISSION_MAX_WAIT_MS).toBe(15_000);
        expect(Object.isFrozen(SCHEDULER_TASK_ADMISSION_REASON_IDS)).toBe(true);
        expect(SCHEDULER_TASK_ADMISSION_REASON_IDS).toEqual({
            WAIT_EXPIRED: 'scheduler_admission_wait_expired',
            STOPPED: 'scheduler_admission_stopped',
        });
    });

    test.each([
        [15, 4], [14, 3], [12, 3], [11, 2], [9, 2], [8, 1], [6, 1], [3, 1], [0, 1], [-5, 1],
        [100, 4], [18, 4], [15.9, 4],
    ])('pool max %p -> %p slots', (poolMax, slots) => {
        expect(resolveSchedulerTaskAdmissionSlots(poolMax)).toBe(slots);
    });

    test.each([undefined, null, Number.NaN, Number.POSITIVE_INFINITY, '15', {}])(
        'missing or non-finite pool max %p -> the maximum',
        poolMax => {
            expect(resolveSchedulerTaskAdmissionSlots(poolMax)).toBe(4);
        },
    );

    test('keeps scheduler-held lock clients below the pool for every derived size', () => {
        for (let poolMax = 9; poolMax <= 64; poolMax += 1) {
            const slots = resolveSchedulerTaskAdmissionSlots(poolMax);
            expect(slots * SCHEDULER_TASK_ADMISSION_CLIENTS_PER_TASK)
                .toBeLessThanOrEqual(poolMax - SCHEDULER_TASK_ADMISSION_RESERVED_CLIENTS);
        }
    });
});

describe('createSchedulerTaskAdmission', () => {
    afterEach(() => {
        jest.useRealTimers();
    });

    test.each([
        [{ slots: 0 }], [{ slots: 1.5 }], [{}], [{ slots: 1, maxWaitMs: 0 }],
        [{ slots: 1, maxWaitMs: Number.NaN }], [{ slots: 1, setTimer: null }],
    ])('rejects invalid options %p', options => {
        expect(() => createSchedulerTaskAdmission(options)).toThrow(TypeError);
    });

    test('never admits more than the slot count and admits immediately while free', async () => {
        const { admission, setTimer } = manual({ slots: 2 });
        const first = await admission.acquire();
        const second = await admission.acquire();
        const third = track(admission.acquire());
        await flush();

        expect(first).toMatchObject({ admitted: true, waitedMs: 0 });
        expect(second).toMatchObject({ admitted: true, waitedMs: 0 });
        expect(third.settled).toBe(false);
        expect(setTimer).toHaveBeenCalledTimes(1);
        expect(admission.snapshot()).toMatchObject({ slots: 2, active: 2, queued: 1, admittedCount: 2 });
    });

    test('hands freed slots to waiters in strict FIFO order, ahead of late arrivals', async () => {
        const { admission, clock, timers } = manual({ slots: 1 });
        const holder = await admission.acquire();
        const order = [];
        const waiters = ['a', 'b', 'c'].map(label => admission.acquire().then(permit => {
            order.push(label);
            return permit;
        }));
        await flush();

        clock.now = 40;
        holder.release();
        // Synchronous handoff: the slot is already owned by "a".
        expect(admission.snapshot()).toMatchObject({ active: 1, queued: 2 });
        expect(timers[0].cleared).toBe(true);
        const late = admission.acquire().then(permit => { order.push('late'); return permit; });
        const a = await waiters[0];
        expect(a).toMatchObject({ admitted: true, waitedMs: 40 });

        a.release();
        (await waiters[1]).release();
        (await waiters[2]).release();
        (await late).release();
        expect(order).toEqual(['a', 'b', 'c', 'late']);
        expect(admission.snapshot()).toMatchObject({
            active: 0, queued: 0, admittedCount: 5, maxObservedWaitMs: 40,
        });
    });

    test('wait expiry frees the queue position and a later release admits the next waiter', async () => {
        const { admission, clock, timers } = manual({ slots: 1, maxWaitMs: 1_000 });
        const holder = await admission.acquire();
        const expiring = track(admission.acquire());
        clock.now = 10;
        const next = track(admission.acquire());
        await flush();
        expect(timers.map(timer => timer.delayMs)).toEqual([1_000, 1_000]);

        clock.now = 1_000;
        timers[0].callback();
        await flush();
        expect(expiring.value).toEqual({
            admitted: false, reasonId: 'scheduler_admission_wait_expired', waitedMs: 1_000,
        });
        expect(Object.isFrozen(expiring.value)).toBe(true);
        expect(admission.snapshot()).toMatchObject({ active: 1, queued: 1, waitExpiredCount: 1 });

        holder.release();
        await flush();
        expect(next.value).toMatchObject({ admitted: true, waitedMs: 990 });
        // A timer that fires after admission is ignored.
        timers[1].callback();
        expect(admission.snapshot()).toMatchObject({ active: 1, queued: 0, waitExpiredCount: 1 });
        next.value.release();
    });

    test('release is idempotent and cannot double-free a slot', async () => {
        const { admission } = manual({ slots: 1 });
        const holder = await admission.acquire();
        const waiting = track(admission.acquire());
        const blocked = track(admission.acquire());
        holder.release();
        holder.release();
        await flush();

        expect(waiting.value).toMatchObject({ admitted: true });
        expect(blocked.settled).toBe(false);
        expect(admission.snapshot()).toMatchObject({ active: 1, queued: 1 });
        waiting.value.release();
        await flush();
        blocked.value.release();
        expect(admission.snapshot()).toMatchObject({ active: 0, queued: 0 });
    });

    test('reset resolves waiters as stopped, clears their timers and keeps running permits valid', async () => {
        const { admission, timers, clock } = manual({ slots: 1 });
        const holder = await admission.acquire();
        const waiters = [track(admission.acquire()), track(admission.acquire())];
        await flush();
        clock.now = 25;

        admission.reset();
        await flush();
        for (const waiter of waiters) {
            expect(waiter.value).toEqual({ admitted: false, reasonId: 'scheduler_admission_stopped', waitedMs: 25 });
        }
        expect(timers.every(timer => timer.cleared)).toBe(true);
        expect(admission.snapshot()).toMatchObject({ active: 1, queued: 0, waitExpiredCount: 0 });

        // The running task still owns its slot; a new arrival waits for it.
        const after = track(admission.acquire());
        await flush();
        expect(after.settled).toBe(false);
        holder.release();
        await flush();
        expect(after.value).toMatchObject({ admitted: true });
        after.value.release();
        expect(admission.snapshot()).toMatchObject({ active: 0, queued: 0 });
    });

    test('snapshot holds numbers only and is frozen', async () => {
        const { admission } = manual({ slots: 3 });
        const permit = await admission.acquire();
        const snapshot = admission.snapshot();
        expect(Object.isFrozen(snapshot)).toBe(true);
        expect(Object.keys(snapshot).sort()).toEqual([
            'active', 'admittedCount', 'maxObservedWaitMs', 'queued', 'slots', 'waitExpiredCount',
        ]);
        expect(Object.values(snapshot).every(value => typeof value === 'number')).toBe(true);
        expect(Object.isFrozen(permit)).toBe(true);
        permit.release();
    });

    test('unrefs every wait timer so a queued task never keeps the process alive', async () => {
        const { admission, timers } = manual({ slots: 1 });
        const holder = await admission.acquire();
        const waiting = admission.acquire();
        expect(timers[0].unref).toHaveBeenCalledTimes(1);
        holder.release();
        (await waiting).release();
    });

    test('default timers are real, unref\'d and expire after the wait bound', async () => {
        jest.useFakeTimers();
        const admission = createSchedulerTaskAdmission({ slots: 1, maxWaitMs: 500 });
        const holder = await admission.acquire();
        const waiting = track(admission.acquire());
        expect(jest.getTimerCount()).toBe(1);
        await jest.advanceTimersByTimeAsync(499);
        expect(waiting.settled).toBe(false);
        await jest.advanceTimersByTimeAsync(1);
        expect(waiting.value).toMatchObject({ admitted: false, reasonId: 'scheduler_admission_wait_expired' });
        expect(jest.getTimerCount()).toBe(0);
        holder.release();
        expect(admission.snapshot()).toMatchObject({ active: 0, queued: 0, waitExpiredCount: 1 });
    });
});
