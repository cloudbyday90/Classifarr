/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 */

import * as defaultDb from '../config/database.mjs';
import { createLogger } from '../utils/logger.mjs';
import {
    getTaskQueueRetentionPolicy as _getTaskQueueRetentionPolicy,
    getTerminalRowCounts as _getTerminalRowCounts,
    deleteStaleRowsByStatus as _deleteStaleRowsByStatus,
    trimCountCapByStatus as _trimCountCapByStatus,
    getRecentCapTrimSummary as _getRecentCapTrimSummary,
    recordCleanupHistory as _recordCleanupHistory,
    createStatusMap,
    summarizeOldestByStatus
} from './queueMaintenanceQueries.mjs';
import {
    assertTaskQueueCleanupOrigin,
    createCleanupSkipResult,
    getBackgroundDrainLogDescriptor,
    TASK_QUEUE_CLEANUP_ORIGINS,
} from './queueMaintenanceRunContract.mjs';
import { ClassificationIntakeReceiptService } from './classificationIntakeReceiptService.mjs';
import { ClassificationRetryResultCheck } from './classificationRetryResultCheck.mjs';
import { pruneClassificationCorrectionOutcomes } from './classificationCorrectionWriter.mjs';
import { pruneFeedbackOutcomeSnapshots } from './feedbackOutcomeSnapshot.mjs';
import { pruneAuthorizedOutcomeEvaluation } from './authorizedOutcomeEvaluationCapture.mjs';
import { prunePolicyEvaluationCaptures } from './policyEvaluationCaptureRepository.mjs';
import { prunePurposeOutcomeSupplements } from './purposeOutcomePersistence.mjs';
import { closeUnfinishedContentsScores, pruneContentsScores } from './libraryContentsScoreRepository.mjs';
import { pruneFeedbackReviewReferences } from './feedbackReviewMaintenance.mjs';
import { inspectQueueVacuum } from './queueVacuumObservation.mjs';

const BLOAT_THRESHOLD = 1000;
const TERMINAL_QUEUE_STATUSES = Object.freeze(['cancelled', 'completed', 'failed']);
const DEFAULT_TASK_QUEUE_MAX_TOTAL_ROWS = 200000;

function parsePositiveInt(value) {
    const parsed = Number.parseInt(value, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function getCleanupTrigger(ageBloated, countBloated) {
    if (ageBloated && countBloated) return 'age+count';
    return ageBloated ? 'age' : 'count';
}

export class QueueMaintenanceService {
    constructor(deps = {}) {
        this.db = deps.db || defaultDb;
        this.logger = deps.logger || createLogger('QueueMaintenance');
        this.withSessionAdvisoryLock = deps.withSessionAdvisoryLock
            ?? this.db.withSessionAdvisoryLock
            ?? defaultDb.withSessionAdvisoryLock;
        this.taskQueueMaintenanceLockKey = deps.taskQueueMaintenanceLockKey
            ?? this.db.DB_ADVISORY_LOCKS?.TASK_QUEUE_MAINTENANCE
            ?? defaultDb.DB_ADVISORY_LOCKS?.TASK_QUEUE_MAINTENANCE;
        this.intakeReceiptService = deps.intakeReceiptService ||
            new ClassificationIntakeReceiptService({ db: this.db, logger: this.logger });
        this.retryResultCheck = deps.retryResultCheck ?? new ClassificationRetryResultCheck({ db: this.db });
        this.activeCleanupRun = null;
        this.inspectQueueVacuum = deps.inspectQueueVacuum ?? (() => inspectQueueVacuum({ database: this.db }));
    }

    async observeQueueVacuum(cleanupOrigin) {
        try {
            const observation = await this.inspectQueueVacuum();
            if (observation.status === 'attention') {
                this.logger.warn('Queue autovacuum needs review; retention cleanup is unchanged', {
                    cleanupOrigin, reason: observation.reason,
                });
            } else {
                this.logger.debug('Queue physical maintenance is delegated to PostgreSQL autovacuum', {
                    cleanupOrigin, ...observation,
                });
            }
        } catch {
            this.logger.warn('Queue autovacuum observation unavailable; retention cleanup is unchanged', { cleanupOrigin });
        }
    }

    async pruneCorrectionOutcomes() {
        try { await pruneClassificationCorrectionOutcomes(this.db); }
        catch { this.logger.warn('Correction outcome expiry failed; the next maintenance run will retry'); }
        try { await pruneFeedbackOutcomeSnapshots(this.db); }
        catch { this.logger.warn('Feedback outcome expiry failed; the next maintenance run will retry'); }
        try { await pruneAuthorizedOutcomeEvaluation(this.db); }
        catch { this.logger.warn('Authorized outcome evidence expiry failed; the next maintenance run will retry'); }
        try { await prunePolicyEvaluationCaptures(this.db); }
        catch { this.logger.warn('Policy evaluation evidence expiry failed; the next maintenance run will retry'); }
        try { await prunePurposeOutcomeSupplements(this.db); }
        catch { this.logger.warn('Purpose outcome evidence expiry failed; the next maintenance run will retry'); }
        try { await pruneContentsScores(this.db); await closeUnfinishedContentsScores(this.db); }
        catch { this.logger.warn('Library contents score expiry failed; the next maintenance run will retry'); }
        try { await pruneFeedbackReviewReferences(this.db); }
        catch { this.logger.warn('Prepared feedback review expiry failed; the next maintenance run will retry'); }
    }

    async getTaskQueueRetentionPolicy() {
        return _getTaskQueueRetentionPolicy(this.db, this.logger);
    }

    getTaskQueueMaxTotalRows() {
        return parsePositiveInt(process.env.TASK_QUEUE_MAX_TOTAL_ROWS) ?? DEFAULT_TASK_QUEUE_MAX_TOTAL_ROWS;
    }

    async getTerminalRowCounts(retentionPolicy) {
        return _getTerminalRowCounts(this.db, retentionPolicy);
    }

    async deleteStaleRowsByStatus(retentionPolicy, opts) {
        return _deleteStaleRowsByStatus(this.db, retentionPolicy, opts);
    }

    async trimCountCapByStatus(excessRows, opts) {
        return _trimCountCapByStatus(this.db, excessRows, opts);
    }

    async getRecentCapTrimSummary() {
        return _getRecentCapTrimSummary(this.db, this.logger);
    }

    async recordCleanupHistory(params) {
        return _recordCleanupHistory(this.db, this.logger, params);
    }

    async backgroundDrainIfBloated() {
        const cleanupOrigin = TASK_QUEUE_CLEANUP_ORIGINS.WORKER_STARTUP;
        return this.runSerializedCleanup(cleanupOrigin, () => this.runBackgroundDrain(cleanupOrigin));
    }

    async runScheduledTaskQueueCleanup({ cleanupOrigin = TASK_QUEUE_CLEANUP_ORIGINS.CRON } = {}) {
        return this.runSerializedCleanup(
            cleanupOrigin,
            () => this.runScheduledCleanup(cleanupOrigin),
        );
    }

    async runSerializedCleanup(cleanupOrigin, executeCleanup) {
        assertTaskQueueCleanupOrigin(cleanupOrigin);

        if (this.activeCleanupRun) {
            this.logger.debug('task_queue cleanup skipped because another local cleanup is in flight', {
                cleanupOrigin,
            });
            return createCleanupSkipResult(cleanupOrigin, 'local_in_flight');
        }

        if (typeof this.withSessionAdvisoryLock !== 'function') {
            throw new Error('task_queue cleanup requires withSessionAdvisoryLock');
        }
        if (!Number.isInteger(this.taskQueueMaintenanceLockKey)) {
            throw new Error('task_queue cleanup requires an advisory lock key');
        }

        let cleanupResult;
        const activeRun = this.withSessionAdvisoryLock(
            this.taskQueueMaintenanceLockKey,
            async () => {
                cleanupResult = await executeCleanup();
            },
        );
        this.activeCleanupRun = activeRun;

        try {
            const acquired = await activeRun;
            if (!acquired) {
                this.logger.debug('task_queue cleanup skipped because another process holds the advisory lock', {
                    cleanupOrigin,
                    lockKey: this.taskQueueMaintenanceLockKey,
                });
                return createCleanupSkipResult(cleanupOrigin, 'advisory_lock_held');
            }
            return cleanupResult;
        } finally {
            if (this.activeCleanupRun === activeRun) {
                this.activeCleanupRun = null;
            }
        }
    }

    async runBackgroundDrain(cleanupOrigin) {
        const cleanupType = 'startup';
        await this.intakeReceiptService.reconcileAndPrune();
        await this.pruneCorrectionOutcomes();
        const MAX_TOTAL_ROWS = this.getTaskQueueMaxTotalRows();
        const retentionPolicy = await this.getTaskQueueRetentionPolicy();
        const counts = await this.getTerminalRowCounts(retentionPolicy);
        const staleCount = counts.staleCount;
        const totalCount = counts.totalCount;

        const ageBloated = staleCount > BLOAT_THRESHOLD;
        const countBloated = totalCount > MAX_TOTAL_ROWS;

        if (!ageBloated && !countBloated) {
            await this.observeQueueVacuum(cleanupOrigin);
            return;
        }

        const trigger = getCleanupTrigger(ageBloated, countBloated);
        const logDescriptor = getBackgroundDrainLogDescriptor(trigger);
        this.logger[logDescriptor.level](logDescriptor.message, {
            cleanupOrigin,
            staleRows: staleCount,
            totalRows: totalCount,
            retentionDays: retentionPolicy,
            maxTotalRows: MAX_TOTAL_ROWS,
            terminalRowsByStatus: counts.perStatus,
            oldestRowsByStatus: summarizeOldestByStatus(counts.perStatus),
            trigger,
        });

        let totalDeleted = 0;
        let ageDeleted = 0;
        let countCapDeleted = 0;
        const deletedByStatus = createStatusMap(0);
        const ageDeletedByStatus = createStatusMap(0);
        const countCapDeletedByStatus = createStatusMap(0);

        if (ageBloated) {
            const staleDeleteResult = await this.deleteStaleRowsByStatus(retentionPolicy, { pauseBetweenBatches: true });
            ageDeleted += staleDeleteResult.totalDeleted;
            totalDeleted += staleDeleteResult.totalDeleted;
            for (const status of TERMINAL_QUEUE_STATUSES) {
                ageDeletedByStatus[status] += staleDeleteResult.deletedByStatus[status];
                deletedByStatus[status] += staleDeleteResult.deletedByStatus[status];
            }
        }

        const postAgeCounts = ageBloated
            ? await this.getTerminalRowCounts(retentionPolicy)
            : counts;
        const remainingAfterAge = postAgeCounts.totalCount;
        let finalCounts = postAgeCounts;
        if (countBloated && remainingAfterAge > MAX_TOTAL_ROWS) {
            const excess = remainingAfterAge - MAX_TOTAL_ROWS;
            const recentCapTrimSummary = await this.getRecentCapTrimSummary();
            this.logger.warn('task_queue count cap exceeded; trimming oldest rows', {
                cleanupOrigin,
                remaining: remainingAfterAge,
                maxTotalRows: MAX_TOTAL_ROWS,
                toDelete: excess,
                terminalRowsByStatus: postAgeCounts.perStatus,
                oldestRowsByStatus: summarizeOldestByStatus(postAgeCounts.perStatus),
                ...recentCapTrimSummary,
            });
            const countTrimResult = await this.trimCountCapByStatus(excess, { pauseBetweenBatches: true });
            countCapDeleted += countTrimResult.totalDeleted;
            totalDeleted += countTrimResult.totalDeleted;
            for (const status of TERMINAL_QUEUE_STATUSES) {
                countCapDeletedByStatus[status] += countTrimResult.deletedByStatus[status];
                deletedByStatus[status] += countTrimResult.deletedByStatus[status];
            }
            finalCounts = await this.getTerminalRowCounts(retentionPolicy);
        }

        this.logger.info('Background task_queue drain complete', {
            cleanupOrigin,
            trigger,
            deleted: totalDeleted,
            ageDeleted,
            countCapDeleted,
            deletedByStatus,
            ageDeletedByStatus,
            countCapDeletedByStatus,
            retentionDays: retentionPolicy,
            rowsBefore: {
                stale: counts.staleCount,
                total: counts.totalCount,
            },
            rowsAfter: {
                total: finalCounts.totalCount,
                terminalRowsByStatus: finalCounts.perStatus,
                oldestRowsByStatus: summarizeOldestByStatus(finalCounts.perStatus),
            },
        });

        if (totalDeleted > 0) {
            await this.recordCleanupHistory({
                cleanupType,
                cleanupOrigin,
                trigger,
                retentionPolicy,
                maxTotalRows: MAX_TOTAL_ROWS,
                countsBefore: counts,
                countsAfter: finalCounts,
                totalDeleted,
                ageDeleted,
                countCapDeleted,
                deletedByStatus,
                ageDeletedByStatus,
                countCapDeletedByStatus,
                capExcessBefore: Math.max(remainingAfterAge - MAX_TOTAL_ROWS, 0),
            });
        }

        await this.observeQueueVacuum(cleanupOrigin);
    }

    async runScheduledCleanup(cleanupOrigin) {
        const cleanupType = 'scheduled';
        // Reconcile retained tasks before queue deletion; receipt expiry is independently bounded.
        // Settle finished re-runs after receipts are linked and before receipts or tasks are deleted.
        await this.intakeReceiptService.reconcileAndPrune({ beforePrune: () => this.retryResultCheck.run() });
        await this.pruneCorrectionOutcomes();
        const retentionPolicy = await this.getTaskQueueRetentionPolicy();
        const MAX_TOTAL_ROWS = this.getTaskQueueMaxTotalRows();
        const initialCounts = await this.getTerminalRowCounts(retentionPolicy);
        let totalDeleted = 0;
        let ageDeleted = 0;
        let countCapDeleted = 0;
        const deletedByStatus = createStatusMap(0);
        const ageDeletedByStatus = createStatusMap(0);
        const countCapDeletedByStatus = createStatusMap(0);
        try {
            const staleDeleteResult = await this.deleteStaleRowsByStatus(retentionPolicy);
            ageDeleted += staleDeleteResult.totalDeleted;
            totalDeleted += staleDeleteResult.totalDeleted;
            for (const status of TERMINAL_QUEUE_STATUSES) {
                ageDeletedByStatus[status] += staleDeleteResult.deletedByStatus[status];
                deletedByStatus[status] += staleDeleteResult.deletedByStatus[status];
            }

            const postAgeCounts = await this.getTerminalRowCounts(retentionPolicy);
            const remaining = postAgeCounts.totalCount;
            let finalCounts = postAgeCounts;
            if (remaining > MAX_TOTAL_ROWS) {
                const excess = remaining - MAX_TOTAL_ROWS;
                const recentCapTrimSummary = await this.getRecentCapTrimSummary();
                this.logger.warn('task_queue count cap exceeded during scheduled cleanup; trimming oldest rows', {
                    cleanupOrigin,
                    remaining,
                    maxTotalRows: MAX_TOTAL_ROWS,
                    toDelete: excess,
                    terminalRowsByStatus: postAgeCounts.perStatus,
                    oldestRowsByStatus: summarizeOldestByStatus(postAgeCounts.perStatus),
                    ...recentCapTrimSummary,
                });
                const countTrimResult = await this.trimCountCapByStatus(excess);
                countCapDeleted += countTrimResult.totalDeleted;
                totalDeleted += countTrimResult.totalDeleted;
                for (const status of TERMINAL_QUEUE_STATUSES) {
                    countCapDeletedByStatus[status] += countTrimResult.deletedByStatus[status];
                    deletedByStatus[status] += countTrimResult.deletedByStatus[status];
                }
                finalCounts = await this.getTerminalRowCounts(retentionPolicy);
            }

            if (totalDeleted > 0) {
                this.logger.info('Task queue cleanup complete', {
                    cleanupOrigin,
                    deleted: totalDeleted,
                    ageDeleted,
                    countCapDeleted,
                    deletedByStatus,
                    ageDeletedByStatus,
                    countCapDeletedByStatus,
                    retentionDays: retentionPolicy,
                    rowsBefore: {
                        stale: initialCounts.staleCount,
                        total: initialCounts.totalCount,
                    },
                    rowsAfter: {
                        total: finalCounts.totalCount,
                        terminalRowsByStatus: finalCounts.perStatus,
                        oldestRowsByStatus: summarizeOldestByStatus(finalCounts.perStatus),
                    },
                });
                await this.recordCleanupHistory({
                    cleanupType,
                    cleanupOrigin,
                    trigger: ageDeleted > 0 && countCapDeleted > 0 ? 'age+count' : ageDeleted > 0 ? 'age' : 'count',
                    retentionPolicy,
                    maxTotalRows: MAX_TOTAL_ROWS,
                    countsBefore: initialCounts,
                    countsAfter: finalCounts,
                    totalDeleted,
                    ageDeleted,
                    countCapDeleted,
                    deletedByStatus,
                    ageDeletedByStatus,
                    countCapDeletedByStatus,
                    capExcessBefore: Math.max(remaining - MAX_TOTAL_ROWS, 0),
                });
            } else {
                this.logger.debug('Task queue cleanup: no rows to delete', {
                    cleanupOrigin,
                    retentionDays: retentionPolicy,
                    maxTotalRows: MAX_TOTAL_ROWS,
                    terminalRowsByStatus: postAgeCounts.perStatus,
                    oldestRowsByStatus: summarizeOldestByStatus(postAgeCounts.perStatus),
                });
            }
            await this.observeQueueVacuum(cleanupOrigin);
        } catch (error) {
            this.logger.error('Task queue cleanup failed', { cleanupOrigin, error: error.message });
        }
    }
}

export const queueMaintenanceService = new QueueMaintenanceService();
