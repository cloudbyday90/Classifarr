/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

/**
 * Process-local admission for scheduled task bodies. A scheduled task can hold
 * up to two session advisory-lock clients while its statements take a third
 * client from the same pool. Bounding concurrent task bodies keeps the clients
 * held by scheduler tasks below the pool size, so the pool can never be fully
 * owned by tasks that are each waiting for another client.
 *
 * Pure and dependency-free: no database import, no persistence, no retries.
 */

export const SCHEDULER_TASK_ADMISSION_MAX_SLOTS = 4;
// Two nested session locks plus one working client (see the nesting-depth test).
export const SCHEDULER_TASK_ADMISSION_CLIENTS_PER_TASK = 3;
// HTTP requests, the queue worker and log persistence.
export const SCHEDULER_TASK_ADMISSION_RESERVED_CLIENTS = 3;
// Below the shortest scheduler period (30 s).
export const SCHEDULER_TASK_ADMISSION_MAX_WAIT_MS = 15_000;
export const SCHEDULER_TASK_ADMISSION_REASON_IDS = Object.freeze({
    WAIT_EXPIRED: 'scheduler_admission_wait_expired',
    STOPPED: 'scheduler_admission_stopped',
});

/**
 * floor((poolMax - reserved) / clientsPerTask), clamped to [1, MAX_SLOTS].
 * A missing or non-finite pool size resolves to MAX_SLOTS.
 */
export function resolveSchedulerTaskAdmissionSlots(poolMax) {
    if (typeof poolMax !== 'number' || !Number.isFinite(poolMax)) {
        return SCHEDULER_TASK_ADMISSION_MAX_SLOTS;
    }
    const derived = Math.floor(
        (poolMax - SCHEDULER_TASK_ADMISSION_RESERVED_CLIENTS) / SCHEDULER_TASK_ADMISSION_CLIENTS_PER_TASK,
    );
    return Math.min(SCHEDULER_TASK_ADMISSION_MAX_SLOTS, Math.max(1, derived));
}

function defaultMonotonicNow() {
    return performance.now();
}

function defaultSetTimer(callback, delayMs) {
    return setTimeout(callback, delayMs);
}

function defaultClearTimer(timer) {
    clearTimeout(timer);
}

function elapsedMilliseconds(monotonicNow, startedAt) {
    const elapsed = monotonicNow() - startedAt;
    return Number.isFinite(elapsed) && elapsed > 0 ? Math.round(elapsed) : 0;
}

/**
 * Strict FIFO admission with a bounded wait. `acquire()` never rejects: it
 * resolves to `{ admitted: true, waitedMs, release }` or
 * `{ admitted: false, reasonId, waitedMs }`. A freed slot is handed to the
 * oldest waiter synchronously inside `release()`, so a later arrival cannot
 * overtake it.
 */
export function createSchedulerTaskAdmission({
    slots,
    maxWaitMs = SCHEDULER_TASK_ADMISSION_MAX_WAIT_MS,
    monotonicNow = defaultMonotonicNow,
    setTimer = defaultSetTimer,
    clearTimer = defaultClearTimer,
} = {}) {
    if (!Number.isInteger(slots) || slots < 1) {
        throw new TypeError('Scheduler task admission requires a positive integer slot count.');
    }
    if (typeof maxWaitMs !== 'number' || !Number.isFinite(maxWaitMs) || maxWaitMs <= 0) {
        throw new TypeError('Scheduler task admission requires a positive finite wait bound.');
    }
    if (typeof monotonicNow !== 'function' || typeof setTimer !== 'function' || typeof clearTimer !== 'function') {
        throw new TypeError('Scheduler task admission requires clock and timer functions.');
    }

    const waiters = [];
    let active = 0;
    let admittedCount = 0;
    let waitExpiredCount = 0;
    let maxObservedWaitMs = 0;

    function admit(requestedAt) {
        active += 1;
        admittedCount += 1;
        const waitedMs = elapsedMilliseconds(monotonicNow, requestedAt);
        maxObservedWaitMs = Math.max(maxObservedWaitMs, waitedMs);
        let released = false;
        return Object.freeze({
            admitted: true,
            waitedMs,
            release() {
                if (released) return;
                released = true;
                active -= 1;
                handOff();
            },
        });
    }

    function settle(waiter, result) {
        if (waiter.settled) return false;
        waiter.settled = true;
        clearTimer(waiter.timer);
        waiter.resolve(result);
        return true;
    }

    function handOff() {
        while (active < slots && waiters.length > 0) {
            const waiter = waiters.shift();
            if (waiter.settled) continue;
            settle(waiter, admit(waiter.requestedAt));
        }
    }

    function expire(waiter) {
        const index = waiters.indexOf(waiter);
        if (index === -1 || waiter.settled) return;
        waiters.splice(index, 1);
        waitExpiredCount += 1;
        settle(waiter, Object.freeze({
            admitted: false,
            reasonId: SCHEDULER_TASK_ADMISSION_REASON_IDS.WAIT_EXPIRED,
            waitedMs: elapsedMilliseconds(monotonicNow, waiter.requestedAt),
        }));
    }

    function acquire() {
        const requestedAt = monotonicNow();
        if (active < slots && waiters.length === 0) {
            return Promise.resolve(admit(requestedAt));
        }
        return new Promise(resolve => {
            const waiter = { requestedAt, resolve, settled: false, timer: null };
            waiters.push(waiter);
            waiter.timer = setTimer(() => expire(waiter), maxWaitMs);
            // A queued scheduler task must never keep the process alive.
            waiter.timer?.unref?.();
        });
    }

    /**
     * Resolves every queued waiter as stopped. Running tasks keep their slots
     * until they release; task cancellation belongs to each worker's stop().
     */
    function reset() {
        const drained = waiters.splice(0);
        for (const waiter of drained) {
            settle(waiter, Object.freeze({
                admitted: false,
                reasonId: SCHEDULER_TASK_ADMISSION_REASON_IDS.STOPPED,
                waitedMs: elapsedMilliseconds(monotonicNow, waiter.requestedAt),
            }));
        }
    }

    function snapshot() {
        return Object.freeze({
            slots,
            active,
            queued: waiters.length,
            admittedCount,
            waitExpiredCount,
            maxObservedWaitMs,
        });
    }

    return Object.freeze({ acquire, reset, snapshot });
}
