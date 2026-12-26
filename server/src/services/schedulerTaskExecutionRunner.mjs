/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { readDescriptionRefreshTaskFailure } from './inventoryDescriptionRefreshFailure.mjs';
import { readRepresentativeRefreshTaskFailure } from './inventoryRepresentativeRefreshFailure.mjs';
import { readSourcePairTaskFailure } from './automaticSourcePairTaskFailure.mjs';
import { classifyDatabaseFailureCause } from './databaseFailureCause.mjs';
import { SCHEDULER_TASK_ADMISSION_REASON_IDS } from './schedulerTaskAdmission.mjs';
import { scheduledTaskFailureMessage } from './schedulerTaskRecovery.mjs';
import { runDatabaseOperation } from '../utils/databaseOperationContext.mjs';

import {
    elapsedSchedulerMilliseconds,
    recordSchedulerExecutionObservation,
    SCHEDULER_EXECUTION_OUTCOME_IDS,
} from './schedulerExecutionReceipt.mjs';

// Fixed codes that tasks throw on purpose, optionally with one fixed reason
// suffix (`code:reason`, as the source-pair task throws). Free text never matches.
const TASK_FAILURE_CODE_PATTERN = /^[a-z][a-z0-9_]{2,79}$/;
const TASK_FAILURE_REASON_PATTERN = /^[a-z][a-z0-9_]{1,39}$/;
const ADMISSION_WAIT_EXPIRED_DEDUPE_WINDOW_MS = 300_000;

function isTaskFailureCode(message) {
    const separator = message.indexOf(':');
    if (separator === -1) return TASK_FAILURE_CODE_PATTERN.test(message);
    // A second colon lands in the reason and fails its pattern.
    return TASK_FAILURE_CODE_PATTERN.test(message.slice(0, separator))
        && TASK_FAILURE_REASON_PATTERN.test(message.slice(separator + 1));
}

function readTaskFailureCode(error) {
    try {
        const message = error?.message;
        return typeof message === 'string' && isTaskFailureCode(message)
            ? { taskFailureCode: message }
            : {};
    } catch {
        return {};
    }
}

function assertAdmission(admission) {
    if (admission === null) return;
    if (typeof admission?.acquire !== 'function' || typeof admission.reset !== 'function'
        || typeof admission.snapshot !== 'function') {
        throw new TypeError('Scheduler task admission requires acquire, reset, and snapshot.');
    }
}

/**
 * Coordinates in-process task execution and records only optional fixed
 * aggregates. Database advisory locks remain the cross-process boundary for
 * tasks that require ownership across replicas. An optional admission gate
 * bounds how many task bodies run at once in this process. An optional
 * recovery observer closes old log entries of a task that works again.
 */
export function createSchedulerTaskExecutionRunner({
    withSessionAdvisoryLock,
    logger,
    receiptRecorder = null,
    admission = null,
    recovery = null,
} = {}) {
    if (typeof withSessionAdvisoryLock !== 'function') {
        throw new TypeError('Scheduler task execution requires an advisory-lock runner.');
    }
    if (!logger || typeof logger.info !== 'function' || typeof logger.error !== 'function'
        || typeof logger.debug !== 'function') {
        throw new TypeError('Scheduler task execution requires an info, debug, and error logger.');
    }
    assertAdmission(admission);
    if (admission !== null && typeof logger.warn !== 'function') {
        throw new TypeError('Scheduler task admission requires a warn logger.');
    }

    const runningTaskNames = new Set();

    function record(taskName, outcomeId, durationMs = null) {
        return recordSchedulerExecutionObservation(receiptRecorder, {
            taskName,
            outcomeId,
            durationMs,
        });
    }

    // Closing old log entries is optional: a task neither waits for it nor fails with it.
    function observeRecovery(method, ...observation) {
        try {
            const pending = recovery?.[method]?.(...observation);
            Promise.resolve(pending).catch(() => {}); // swallow-error: The log must not alter a task result.
        } catch (_) {
            // The log must not alter a task result.
        }
    }

    function reportNotAdmitted(name, permit) {
        if (permit.reasonId === SCHEDULER_TASK_ADMISSION_REASON_IDS.WAIT_EXPIRED) {
            logger.warn('Scheduled task deferred: scheduler admission wait expired', {
                taskName: name,
                reasonId: permit.reasonId,
                waitedMs: permit.waitedMs,
                slots: admission.snapshot().slots,
            }, {
                dedupeKey: 'scheduler-admission-wait-expired',
                dedupeWindowMs: ADMISSION_WAIT_EXPIRED_DEDUPE_WINDOW_MS,
            });
            return;
        }
        logger.debug(`Scheduled task ${name} not started — scheduler stopping`, {
            reasonId: SCHEDULER_TASK_ADMISSION_REASON_IDS.STOPPED,
        });
    }

    async function execute({ name, handler, lockKey, quiet }) {
        const startedAt = process.hrtime.bigint();
        if (!quiet) logger.info(`Starting scheduled task: ${name}`);

        let report;
        try {
            if (lockKey !== null) {
                const acquired = await withSessionAdvisoryLock(lockKey, handler);
                if (!acquired) {
                    logger.debug(`Scheduled task ${name} skipped — advisory lock held by another process`, { lockKey });
                    record(name, SCHEDULER_EXECUTION_OUTCOME_IDS.ADVISORY_LOCK_HELD);
                    return false;
                }
            } else {
                report = await handler();
            }
            if (!quiet) logger.info(`Completed scheduled task: ${name}`);
            const elapsedMs = elapsedSchedulerMilliseconds(startedAt);
            record(name, SCHEDULER_EXECUTION_OUTCOME_IDS.COMPLETED, elapsedMs);
            observeRecovery('completed', name, report, elapsedMs);
            return true;
        } catch (error) {
            // Fixed IDs only: no raw error text, and no logger call-site stack.
            logger.error(scheduledTaskFailureMessage(name), {
                failureCauseId: classifyDatabaseFailureCause(error),
                ...readTaskFailureCode(error),
                ...readDescriptionRefreshTaskFailure(error), ...readRepresentativeRefreshTaskFailure(error),
                ...readSourcePairTaskFailure(error),
            }, { persistStack: false });
            record(name, SCHEDULER_EXECUTION_OUTCOME_IDS.FAILED,
                elapsedSchedulerMilliseconds(startedAt));
            observeRecovery('failed', name);
            return false;
        }
    }

    async function run({ name, handler, lockKey = null, quiet = false } = {}) {
        if (typeof name !== 'string' || name.length === 0 || typeof handler !== 'function') {
            throw new TypeError('A scheduler task name and handler are required.');
        }

        if (runningTaskNames.has(name)) {
            logger.debug(`Scheduled task ${name} skipped — already running in this process`);
            record(name, SCHEDULER_EXECUTION_OUTCOME_IDS.IN_PROCESS_OVERLAP);
            return false;
        }

        // A task waiting for admission still counts as running for this name.
        runningTaskNames.add(name);
        let permit = null;
        try {
            if (admission !== null) {
                permit = await admission.acquire();
                if (!permit?.admitted) {
                    reportNotAdmitted(name, permit ?? {});
                    return false;
                }
            }
            return await runDatabaseOperation(`scheduler:${name}`, () => execute({ name, handler, lockKey, quiet }));
        } finally {
            if (permit?.admitted) permit.release();
            runningTaskNames.delete(name);
        }
    }

    function observeCronOverlap(task, taskName) {
        if (typeof task?.on !== 'function') return;
        try {
            task.on('execution:overlap', () => {
                logger.debug(`Scheduled task ${taskName} skipped — previous run still active`);
                record(taskName, SCHEDULER_EXECUTION_OUTCOME_IDS.CRON_OVERLAP);
            });
        } catch (_) {
            // Cron-event observation is optional and must not prevent scheduling.
        }
    }

    function getAdmissionSnapshot() {
        return admission === null ? null : admission.snapshot();
    }

    function reset() {
        // Queued tasks resolve as stopped; none starts after shutdown began.
        admission?.reset();
        runningTaskNames.clear();
    }

    return Object.freeze({
        getAdmissionSnapshot,
        observeCronOverlap,
        reset,
        run,
    });
}
