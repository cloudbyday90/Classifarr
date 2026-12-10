/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
// Pins the session advisory-lock nesting depth of the known nested scheduled
// paths. Scheduler admission assumes at most two session-lock clients per task
// (SCHEDULER_TASK_ADMISSION_CLIENTS_PER_TASK = two locks + one working client).
// If this fails because a path gained a third level, revisit that constant and
// docs/architecture/scheduler-task-admission-design.md before changing the test.
import { describe, expect, jest, test } from '@jest/globals';
import { DB_ADVISORY_LOCKS } from '../../config/database.mjs';
import { createSchedulerTaskExecutionRunner } from '../../services/schedulerTaskExecutionRunner.mjs';
import { SCHEDULER_TASK_ADMISSION_CLIENTS_PER_TASK } from '../../services/schedulerTaskAdmission.mjs';
import { QueueService } from '../../services/queueService.mjs';
import { METADATA_REFILL_OWNER_LOCK } from '../../services/queueRefillCoordination.mjs';
import { createAutomaticEvidenceGapAudit, EVIDENCE_GAP_AUDIT_LOCK } from '../../services/automaticEvidenceGapAudit.mjs';
import { createInventoryDiscoveryAdmission, INVENTORY_DISCOVERY_LOCK } from '../../services/inventoryDiscoveryAdmission.mjs';
import { createBatchCoordinator } from '../../services/reclassificationBatchCoordinator.mjs';
import { ReclassificationService } from '../../services/reclassificationService.mjs';

const MAX_SESSION_LOCK_DEPTH = SCHEDULER_TASK_ADMISSION_CLIENTS_PER_TASK - 1;

function createLockDepthProbe() {
    let depth = 0;
    const acquisitions = [];
    const withSessionAdvisoryLock = jest.fn(async (lockKey, callback) => {
        depth += 1;
        acquisitions.push({ lockKey, depth });
        try {
            await callback({ signal: new AbortController().signal, query: jest.fn() });
            return true;
        } finally {
            depth -= 1;
        }
    });
    return {
        withSessionAdvisoryLock,
        acquisitions,
        maxDepth: () => Math.max(0, ...acquisitions.map(entry => entry.depth)),
    };
}

const silentLogger = () => ({ info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() });

describe('scheduled task session-lock nesting depth', () => {
    test('gap-analysis: scheduler lock 2001 then the metadata refill owner lock', async () => {
        const probe = createLockDepthProbe();
        const refill = jest.fn().mockResolvedValue({ queued: 0 });
        const queue = new QueueService({
            db: { withSessionAdvisoryLock: probe.withSessionAdvisoryLock, query: jest.fn().mockResolvedValue({ rows: [] }) },
            logger: silentLogger(),
            queueRefillService: { refillQueue: refill },
        });
        const runner = createSchedulerTaskExecutionRunner({
            withSessionAdvisoryLock: probe.withSessionAdvisoryLock, logger: silentLogger(),
        });

        await expect(runner.run({
            name: 'gap-analysis', lockKey: DB_ADVISORY_LOCKS.GAP_ANALYSIS, handler: () => queue.refillQueue(),
        })).resolves.toBe(true);

        expect(refill).toHaveBeenCalledTimes(1);
        expect(probe.acquisitions).toEqual([
            { lockKey: DB_ADVISORY_LOCKS.GAP_ANALYSIS, depth: 1 },
            { lockKey: METADATA_REFILL_OWNER_LOCK, depth: 2 },
        ]);
        expect(probe.maxDepth()).toBeLessThanOrEqual(MAX_SESSION_LOCK_DEPTH);
    });

    test('automatic evaluation with discovery admission: evaluation lock then the discovery lock', async () => {
        const probe = createLockDepthProbe();
        const withAdmission = createInventoryDiscoveryAdmission({
            withSessionAdvisoryLock: probe.withSessionAdvisoryLock,
            readMemory: () => ({ available: 4e9, constrained: 8e9, total: 8e9 }),
            resourceAdmission: { tryAcquire: () => ({ allowed: true, release() {} }) },
        });
        const repository = {
            readState: jest.fn().mockResolvedValue({ cooling_down: false }),
            assertIdle: jest.fn().mockResolvedValue(undefined),
            readSnapshot: jest.fn().mockResolvedValue({ observedAt: new Date(0) }),
            save: jest.fn().mockResolvedValue(true),
            fail: jest.fn().mockResolvedValue(undefined),
        };
        const worker = createAutomaticEvidenceGapAudit({ withSessionAdvisoryLock: probe.withSessionAdvisoryLock }, {
            repository, withAdmission,
            runThread: jest.fn().mockResolvedValue({ fingerprint: 'f', report: {}, unchanged: false }),
        });

        await expect(worker.run()).resolves.toEqual({ status: 'evaluated' });
        worker.stop();

        expect(probe.acquisitions).toEqual([
            { lockKey: EVIDENCE_GAP_AUDIT_LOCK, depth: 1 },
            { lockKey: INVENTORY_DISCOVERY_LOCK, depth: 2 },
        ]);
        expect(probe.maxDepth()).toBeLessThanOrEqual(MAX_SESSION_LOCK_DEPTH);
    });

    test('reclassification batch coordinator: batch lock then the move lock for a claimed item', async () => {
        const probe = createLockDepthProbe();
        const database = { withSessionAdvisoryLock: probe.withSessionAdvisoryLock };
        const service = new ReclassificationService({
            database,
            repository: {
                byId: jest.fn().mockResolvedValue({
                    classification_id: 5, target_library_id: 3, state: 'pending',
                    next_attempt_at: new Date(Date.now() + 3_600_000).toISOString(),
                }),
                bind: jest.fn().mockResolvedValue(undefined),
            },
            adapter: {},
            logger: silentLogger(),
            scan: jest.fn(),
        });
        const repository = {
            claim: jest.fn().mockResolvedValue({
                batch: { id: 1, created_by: 'admin' },
                item: { id: 2, classification_id: 5, target_library_id: 3,
                    execution_result: { moveOperationId: '0f8fad5b-d9cb-469f-a165-70867728950e' } },
                interrupted: true,
            }),
            defer: jest.fn().mockResolvedValue(undefined),
        };
        const coordinator = createBatchCoordinator({ database, repository, service });

        await expect(coordinator.runOnce()).resolves.toEqual({ status: 'waiting' });

        expect(probe.acquisitions).toEqual([
            { lockKey: DB_ADVISORY_LOCKS.RECLASSIFICATION_BATCH, depth: 1 },
            { lockKey: DB_ADVISORY_LOCKS.RECLASSIFICATION_MOVE, depth: 2 },
        ]);
        expect(probe.maxDepth()).toBeLessThanOrEqual(MAX_SESSION_LOCK_DEPTH);
    });
});
