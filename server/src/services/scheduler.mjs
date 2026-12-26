/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

import cron from 'node-cron';
import * as db from '../config/database.mjs';
import { createLogger } from '../utils/logger.mjs';
import { createSchedulerCronOptions } from './schedulerCronOptions.mjs';
import { schedulerExecutionReceiptService } from './schedulerExecutionReceiptService.mjs';
import { createSchedulerTaskExecutionRunner } from './schedulerTaskExecutionRunner.mjs';
import {
    createSchedulerTaskAdmission,
    resolveSchedulerTaskAdmissionSlots,
    SCHEDULER_TASK_ADMISSION_MAX_WAIT_MS,
} from './schedulerTaskAdmission.mjs';
import { queueService } from './queueService.mjs';
import { enrichmentRetryService } from './enrichmentRetryService.mjs';
import { queueMaintenanceService } from './queueMaintenanceService.mjs';
import { TASK_QUEUE_CLEANUP_ORIGINS } from './queueMaintenanceRunContract.mjs';
import { schedulerRetentionService } from './schedulerRetentionService.mjs';
import { classificationMaintenanceService } from './classificationMaintenanceService.mjs';
import { ratingNormalizationQueueService } from './ratingNormalizationQueueService.mjs';
import { nativeIntentReconciliationService } from './nativeIntentReconciliationService.mjs';
import {
    NATIVE_INTENT_RECONCILIATION_CRON,
    NATIVE_INTENT_RECONCILIATION_INITIAL_DELAY_MS,
    NATIVE_INTENT_RECONCILIATION_TASK_NAME,
} from './nativeIntentReconciliationSchedule.mjs';
import {
    policyProfileRefreshAutomationService,
} from './policyProfileRefreshAutomationService.mjs';
import { recordProfileRefreshWorkerProgress } from './profileRefreshWorkerProgress.mjs';
import {
    POLICY_PROFILE_REFRESH_OUTBOX_CRON,
    POLICY_PROFILE_REFRESH_OUTBOX_INITIAL_DELAY_MS,
    POLICY_PROFILE_REFRESH_OUTBOX_TASK_NAME,
} from './policyProfileRefreshOutboxSchedule.mjs';
import {
    heldOutSemanticStudyLifecycleReauditService,
} from './heldOutSemanticStudyLifecycleReauditService.mjs';
import {
    HELD_OUT_SEMANTIC_STUDY_LIFECYCLE_REAUDIT_CRON,
    HELD_OUT_SEMANTIC_STUDY_LIFECYCLE_REAUDIT_INITIAL_DELAY_MS,
    HELD_OUT_SEMANTIC_STUDY_LIFECYCLE_REAUDIT_TASK_NAME,
} from './heldOutSemanticStudyLifecycleReauditSchedule.mjs';
import {
    sourceIdentityEvidenceReplayObservationService,
} from './sourceIdentityEvidenceReplayObservationService.mjs';
import {
    SOURCE_IDENTITY_EVIDENCE_REPLAY_OBSERVATION_CRON,
    SOURCE_IDENTITY_EVIDENCE_REPLAY_OBSERVATION_RETENTION_CRON,
    SOURCE_IDENTITY_EVIDENCE_REPLAY_OBSERVATION_RETENTION_TASK_NAME,
    SOURCE_IDENTITY_EVIDENCE_REPLAY_OBSERVATION_TASK_NAME,
} from './sourceIdentityEvidenceReplayObservationSchedule.mjs';
import {
    runGapAnalysis as _runGapAnalysis,
    runPeriodicLibrarySync as _runPeriodicLibrarySync,
    runLibraryWatchdog as _runLibraryWatchdog,
    processRetryQueue as _processRetryQueue,
    processEnrichmentRetryQueue as _processEnrichmentRetryQueue,
} from './schedulerOperationalTasks.mjs';
import { runAutoLearnRules as _runAutoLearnRules } from './schedulerAutoLearnRules.mjs';
import { registerLibraryObservationHistorySchedule } from './libraryObservationHistorySchedule.mjs';
import { registerDatabaseHealthTransitionObservationSchedule } from './databaseHealthTransitionObservationScheduler.mjs';
import { registerQueueVacuumRecoverySchedule } from './queueVacuumRecoveryScheduler.mjs';
import { registerImageIndexReconciliationSchedule } from './imageIndexReconciliationScheduler.mjs';
import {
    registerEventLoopDelayObservationSchedule,
    stopEventLoopDelayObservationSchedule,
} from './eventLoopDelayObservationScheduler.mjs';
import { registerSchedulerStartupTasks } from './schedulerStartupTasks.mjs';
import { registerInventoryDescriptionRefreshSchedule } from './inventoryDescriptionRefreshScheduler.mjs';
import { registerInventoryRepresentativeProfileSchedule } from './inventoryRepresentativeProfileScheduler.mjs';
import { registerLiveMultiScaleSchedule } from './liveMultiScaleScheduler.mjs';
import { createInventoryNeighborhoodRecovery } from './inventoryNeighborhoodRecovery.mjs';
import { getInventoryDescriptionRefreshRevision } from './inventoryDescriptionRefreshSignal.mjs';
import { registerReclassificationMoveSchedule } from './reclassificationMoveScheduler.mjs';
import { registerReclassificationBatchSchedule } from './reclassificationBatchScheduler.mjs';
import { registerAutomaticDestinationEvaluationSchedule } from './automaticDestinationEvaluationScheduler.mjs';
import { registerEvidenceGapAuditSchedule } from './evidenceGapAuditScheduler.mjs';
import { registerPurposeEvaluationSchedule } from './purposeEvaluationScheduler.mjs';
import { registerSelfCheckSchedule } from './libraryContentsSelfCheckScheduler.mjs';
import { registerAutomaticSourcePairSchedule } from './automaticSourcePairScheduler.mjs';
import { registerOllamaReadinessBackfillSchedule } from './ollamaReadinessBackfillScheduler.mjs';
import { registerDiscordDeliveryDispatchSchedule } from './discordDeliveryDispatchScheduler.mjs';
import { registerManualRoutingCheckSchedule } from './manualRoutingCheckScheduler.mjs';
import { registerQueueMetadataRecoverySchedule } from './queueMetadataRecoveryScheduler.mjs';
import { registerUuidReconcileSchedule } from './uuidReconcileScheduler.mjs';
import { registerUpgradeReadinessSchedule } from './upgradeReadinessScheduler.mjs';
import { registerWaitingReminderSchedule } from './waitingQuestionReminder.mjs';

const { withSessionAdvisoryLock, DB_ADVISORY_LOCKS } = db;
const logger = createLogger('SchedulerService');

class SchedulerService {
    constructor() {
        this.tasks = new Map();
        this.initialTaskTimers = new Map();
        this.ratingNormalizationQueueService = ratingNormalizationQueueService;
        // Bounds concurrent task bodies so lock-holding tasks cannot own the pool.
        this.taskExecutionRunner = createSchedulerTaskExecutionRunner({
            withSessionAdvisoryLock,
            logger,
            receiptRecorder: schedulerExecutionReceiptService,
            admission: createSchedulerTaskAdmission({
                slots: resolveSchedulerTaskAdmissionSlots(db.pool?.options?.max),
            }),
        });
        queueService.setScheduler(this);
    }

    resetState() {
        this.manualRoutingCheckWorker?.stop();
        this.queueMetadataRecoveryWorker?.stop();
        this.uuidReconcileWorker?.stop();
        this.upgradeReadinessService?.stop();
        this.ollamaReadinessBackfillWorker?.stop();
        this.discordDeliveryDispatchWorker?.stop();
        this.automaticDestinationEvaluationWorker?.stop();
        this.evidenceGapAuditWorker?.stop();
        this.purposeEvaluationWorker?.stop();
        this.libraryContentsSelfCheckWorker?.stop();
        this.automaticSourcePairWorker?.stop();
        this.inventoryDescriptionRefreshWorker?.stop();
        this.inventoryRepresentativeProfileWorker?.stop();
        this.liveMultiScaleWorker?.stop();
        this.inventoryNeighborhoodRecovery?.clear();
        for (const task of this.tasks.values()) {
            if (typeof task?.stop === 'function') {
                task.stop();
            }
        }
        this.tasks.clear();
        // Cancel only: clearing processingInProgress during an active pass would admit overlap.
        enrichmentRetryService.cancelScheduledProcessing();
        for (const timer of this.initialTaskTimers.values()) {
            clearTimeout(timer);
        }
        this.initialTaskTimers.clear();
        stopEventLoopDelayObservationSchedule();
        this.ratingNormalizationQueueService = ratingNormalizationQueueService;
        this.taskExecutionRunner.reset();
    }

    /**
     * Initialize scheduled tasks
     */
    init() {
        logger.info('Initializing scheduler...');
        logger.info('Scheduler task admission configured', {
            slots: this.taskExecutionRunner.getAdmissionSnapshot().slots,
            maxWaitMs: SCHEDULER_TASK_ADMISSION_MAX_WAIT_MS,
        });
        this.inventoryNeighborhoodRecovery?.clear();
        this.inventoryNeighborhoodRecovery = createInventoryNeighborhoodRecovery({ getRevision: getInventoryDescriptionRefreshRevision });
        const neighborhoodRecovery = this.inventoryNeighborhoodRecovery;
        registerInventoryDescriptionRefreshSchedule(this, { neighborhoodRecovery });
        registerInventoryRepresentativeProfileSchedule(this, { neighborhoodRecovery });
        registerLiveMultiScaleSchedule(this);
        registerReclassificationMoveSchedule(this);
        registerReclassificationBatchSchedule(this);
        registerAutomaticDestinationEvaluationSchedule(this);
        registerEvidenceGapAuditSchedule(this);
        registerPurposeEvaluationSchedule(this);
        registerSelfCheckSchedule(this);
        registerAutomaticSourcePairSchedule(this);
        registerOllamaReadinessBackfillSchedule(this);
        registerDiscordDeliveryDispatchSchedule(this);
        registerManualRoutingCheckSchedule(this);
        registerQueueMetadataRecoverySchedule(this);
        registerUuidReconcileSchedule(this);
        registerUpgradeReadinessSchedule(this);
        registerWaitingReminderSchedule(this);
        registerLibraryObservationHistorySchedule(this);
        registerDatabaseHealthTransitionObservationSchedule(this);
        registerQueueVacuumRecoverySchedule(this);
        registerImageIndexReconciliationSchedule(this);
        registerEventLoopDelayObservationSchedule(this);

        this.schedule('gap-analysis', '*/5 * * * *', () => this.runGapAnalysis(), DB_ADVISORY_LOCKS.GAP_ANALYSIS);

        this.schedule('library-watchdog', '*/5 * * * *', () => this.runLibraryWatchdog());

        // DISABLED: Auto-learn rules - feature removed as it creates duplicates
        // and makes assumptions that don't work for diverse library naming conventions.
        // Users should manage classification behavior via Policies, Presets, and Tuning.
        // this.schedule('auto-learn-rules', '*/30 * * * *', () => this.runAutoLearnRules());
        // setTimeout(() => this.runAutoLearnRules(), 120000);


        // Periodic library sync every 6 hours to keep Plex data fresh
        this.schedule('library-sync', '0 */6 * * *', () => this.runPeriodicLibrarySync(), DB_ADVISORY_LOCKS.LIBRARY_SYNC);

        // Process retry queue every 5 minutes for AI-unavailable retries
        this.schedule('retry-queue', '*/5 * * * *', () => this.processRetryQueue(), DB_ADVISORY_LOCKS.RETRY_QUEUE);

        registerSchedulerStartupTasks(this, {
            advisoryLocks: DB_ADVISORY_LOCKS,
            handlers: {
                runGapAnalysis: () => this.runGapAnalysis(),
                runLibraryWatchdog: () => this.runLibraryWatchdog(),
                runPeriodicLibrarySync: () => this.runPeriodicLibrarySync(),
                processRetryQueue: () => this.processRetryQueue(),
            },
        });

        // Durable due times/cooldowns govern admission; this wake-up survives lost timers.
        this.schedule('enrichment-retry-queue', '* * * * *', () => this.processEnrichmentRetryQueue(), DB_ADVISORY_LOCKS.ENRICHMENT_RETRY_QUEUE);

        // Daily rating normalization check at 3 AM
        this.schedule('rating-normalization-check', '0 3 * * *', () => this.runRatingNormalizationCheck(), DB_ADVISORY_LOCKS.RATING_NORMALIZATION_CHECK);

        // Daily cleanup of expired refresh tokens (3:05 AM)
        this.schedule('refresh-token-cleanup', '5 3 * * *', () => this.runRefreshTokenCleanup());

        // Daily pruning of old api_key_audit rows (3:10 AM)
        this.schedule('api-key-audit-prune', '10 3 * * *', () => this.runApiKeyAuditPrune());

        // Daily pruning of old error_log rows (3:12 AM)
        this.schedule('error-log-cleanup', '12 3 * * *', () => this.runErrorLogCleanup());

        // Daily redaction of expired native-intent rollback payloads (3:13 AM)
        this.schedule('policy-rollback-snapshot-retention-cleanup', '13 3 * * *', () => this.runPolicyRollbackSnapshotRetentionCleanup());

        // Daily cleanup of web-search provider cache and usage rows (3:14 AM)
        this.schedule('web-search-provider-retention-cleanup', '14 3 * * *', () => this.runWebSearchProviderRetentionCleanup());

        // Daily redaction of expired observed evidence provenance payloads (3:15 AM)
        this.schedule('policy-observed-evidence-provenance-retention-cleanup', '15 3 * * *', () => this.runPolicyObservedEvidenceProvenanceRetentionCleanup());

        // Daily pruning of bounded native-intent reconciliation ledger rows (3:16 AM)
        this.schedule('native-intent-reconciliation-ledger-retention-cleanup', '16 3 * * *', () => this.runNativeIntentReconciliationLedgerRetentionCleanup());

        // Daily pruning of expired native-intent change receipts. This is
        // intentionally scheduled only; receipt recovery does not require a
        // startup mutation.
        this.schedule('native-intent-change-receipt-retention-cleanup', '17 3 * * *', () => this.runPolicyNativeIntentChangeReceiptRetentionCleanup());

        // Daily deletion of expired, redacted representative-review projections.
        this.schedule('policy-candidate-correction-review-projection-retention-cleanup', '18 3 * * *', () => this.runPolicyCandidateCorrectionRepresentativeReviewProjectionRetentionCleanup());

        // Daily deletion of expired, redacted future reviewed-corpus captures.
        this.schedule('policy-candidate-correction-review-corpus-capture-retention-cleanup', '19 3 * * *', () => this.runPolicyCandidateCorrectionRepresentativeReviewCorpusCaptureRetentionCleanup());

        // Daily deletion of bounded policy-change observations and review aggregates.
        this.schedule('policy-change-outcome-observation-retention-cleanup', '20 3 * * *', () => this.runPolicyCandidateCorrectionPolicyChangeOutcomeObservationRetentionCleanup());

        // Daily cleanup of stale awaiting_decision rows (4 AM)
        this.schedule('stale-awaiting-cleanup', '0 4 * * *', () => this.cleanupStaleAwaitingDecisions(), DB_ADVISORY_LOCKS.STALE_CLEANUP);

        // Daily cleanup of old completed/failed task_queue rows (3:15 AM).
        // QueueMaintenanceService owns the cross-process lock; noOverlap avoids
        // redundant in-process cron invocations before that service boundary.
        this.schedule(
            'task-queue-cleanup',
            '15 3 * * *',
            () => this.runTaskQueueCleanup({ cleanupOrigin: TASK_QUEUE_CLEANUP_ORIGINS.CRON }),
            null,
            { noOverlap: true },
        );

        // Run initial task_queue cleanup after startup (5 min delay)
        this.scheduleInitial(
            'task-queue-cleanup',
            300000,
            () => this.runTaskQueueCleanup({ cleanupOrigin: TASK_QUEUE_CLEANUP_ORIGINS.STARTUP_DELAYED }),
        );
    }

    /**
     * Sync all active libraries from media server
     */
    async runPeriodicLibrarySync() {
        return _runPeriodicLibrarySync();
    }

    /**
     * Check for items needing rating normalization and queue them
     */
    async runRatingNormalizationCheck() {
        return this.ratingNormalizationQueueService.queueDailyBackfill();
    }

    /**
     * Daily cleanup of expired and long-revoked refresh tokens.
     */
    async runRefreshTokenCleanup() {
        return schedulerRetentionService.runRefreshTokenCleanup();
    }

    /**
     * Daily pruning of old api_key_audit rows older than the configured retention window.
     */
    async runApiKeyAuditPrune() {
        return schedulerRetentionService.runApiKeyAuditPrune();
    }

    /**
     * Daily cleanup of old error_log rows using settings.error_log_retention_days.
     */
    async runErrorLogCleanup() {
        return schedulerRetentionService.runErrorLogCleanup();
    }

    /**
     * Daily cleanup of expired web-search provider cache entries and old usage rows.
     */
    async runWebSearchProviderRetentionCleanup() {
        return schedulerRetentionService.runWebSearchProviderRetentionCleanup();
    }

    /**
     * Daily redaction of expired rollback snapshot payloads while retaining a
     * bounded migration audit record.
     */
    async runPolicyRollbackSnapshotRetentionCleanup() {
        return schedulerRetentionService.runPolicyRollbackSnapshotRetentionCleanup();
    }

    /**
     * Daily redaction of expired observed library evidence retained only for
     * initial native-intent establishment provenance.
     */
    async runPolicyObservedEvidenceProvenanceRetentionCleanup() {
        return schedulerRetentionService.runPolicyObservedEvidenceProvenanceRetentionCleanup();
    }

    /**
     * Daily cleanup of bounded native-intent reconciliation support evidence.
     */
    async runNativeIntentReconciliationLedgerRetentionCleanup() {
        return schedulerRetentionService.runNativeIntentReconciliationLedgerRetentionCleanup();
    }

    /**
     * Daily pruning of expired, append-only native-intent change receipts.
     */
    async runPolicyNativeIntentChangeReceiptRetentionCleanup() {
        return schedulerRetentionService.runPolicyNativeIntentChangeReceiptRetentionCleanup();
    }

    /**
     * Daily deletion of expired redacted representative-review projections.
     */
    async runPolicyCandidateCorrectionRepresentativeReviewProjectionRetentionCleanup() {
        return schedulerRetentionService.runPolicyCandidateCorrectionRepresentativeReviewProjectionRetentionCleanup();
    }

    /**
     * Daily deletion of expired redacted future reviewed-corpus captures.
     */
    async runPolicyCandidateCorrectionRepresentativeReviewCorpusCaptureRetentionCleanup() {
        return schedulerRetentionService.runPolicyCandidateCorrectionRepresentativeReviewCorpusCaptureRetentionCleanup();
    }

    /**
     * Daily deletion of expired aggregate policy-change observations.
     */
    async runPolicyCandidateCorrectionPolicyChangeOutcomeObservationRetentionCleanup() {
        return schedulerRetentionService.runPolicyCandidateCorrectionPolicyChangeOutcomeObservationRetentionCleanup();
    }

    /**
     * Daily cleanup of old completed and failed task_queue rows.
     */
    async runTaskQueueCleanup({ cleanupOrigin = TASK_QUEUE_CLEANUP_ORIGINS.CRON } = {}) {
        return queueMaintenanceService.runScheduledTaskQueueCleanup({ cleanupOrigin });
    }

    /**
     * Daily cleanup of stale awaiting_decision classification rows.
     */
    async cleanupStaleAwaitingDecisions() {
        return classificationMaintenanceService.cleanupStaleAwaitingDecisions();
    }

    /**
     * @param {string} name - Task name
     * @param {string} cronExpression - Cron expression
     * @param {Function} handler - Task handler
     * @param {number|null} [lockKey=null] - Optional DB_ADVISORY_LOCKS key.
     */
    schedule(name, cronExpression, handler, lockKey = null, scheduleOptions = {}) {
        if (this.tasks.has(name)) {
            this.tasks.get(name).stop();
        }

        const { quiet = false, ...cronOptions } = scheduleOptions;
        const scheduledHandler = async () => {
            await this.runScheduledTask(name, handler, lockKey, quiet);
        };
        const task = cron.schedule(
            cronExpression,
            scheduledHandler,
            createSchedulerCronOptions(cronOptions),
        );

        this.tasks.set(name, task);
        this.taskExecutionRunner.observeCronOverlap(task, name);
        logger.info(`Scheduled task registered: ${name} (${cronExpression})`);
    }

    async runScheduledTask(name, handler, lockKey = null, quiet = false) {
        return this.taskExecutionRunner.run({ name, handler, lockKey, quiet });
    }

    scheduleInitial(name, delayMs, handler, lockKey = null) {
        const existingTimer = this.initialTaskTimers.get(name);
        if (existingTimer) {
            clearTimeout(existingTimer);
        }

        const timer = setTimeout(async () => {
            this.initialTaskTimers.delete(name);
            await this.runScheduledTask(name, handler, lockKey);
        }, delayMs);

        this.initialTaskTimers.set(name, timer);
    }

    startNativeIntentReconciliation() {
        if (this.tasks.has(NATIVE_INTENT_RECONCILIATION_TASK_NAME)) {
            return false;
        }

        const handler = () => this.runNativeIntentReconciliation();
        this.schedule(
            NATIVE_INTENT_RECONCILIATION_TASK_NAME,
            NATIVE_INTENT_RECONCILIATION_CRON,
            handler,
            DB_ADVISORY_LOCKS.NATIVE_INTENT_RECONCILIATION,
            { noOverlap: true },
        );
        this.scheduleInitial(
            NATIVE_INTENT_RECONCILIATION_TASK_NAME,
            NATIVE_INTENT_RECONCILIATION_INITIAL_DELAY_MS,
            handler,
            DB_ADVISORY_LOCKS.NATIVE_INTENT_RECONCILIATION,
        );

        logger.info('Native intent reconciliation scheduled after application readiness');
        return true;
    }

    async runNativeIntentReconciliation() {
        return nativeIntentReconciliationService.run();
    }

    startPolicyProfileRefreshOutboxWorker() {
        if (this.tasks.has(POLICY_PROFILE_REFRESH_OUTBOX_TASK_NAME)) {
            return false;
        }

        const handler = () => this.runPolicyProfileRefreshOutboxWorker();
        this.schedule(
            POLICY_PROFILE_REFRESH_OUTBOX_TASK_NAME,
            POLICY_PROFILE_REFRESH_OUTBOX_CRON,
            handler,
            DB_ADVISORY_LOCKS.POLICY_PROFILE_REFRESH_OUTBOX,
            { noOverlap: true },
        );
        this.scheduleInitial(
            POLICY_PROFILE_REFRESH_OUTBOX_TASK_NAME,
            POLICY_PROFILE_REFRESH_OUTBOX_INITIAL_DELAY_MS,
            handler,
            DB_ADVISORY_LOCKS.POLICY_PROFILE_REFRESH_OUTBOX,
        );

        logger.info('Policy profile refresh outbox worker scheduled after application readiness');
        return true;
    }

    async runPolicyProfileRefreshOutboxWorker() {
        let result;
        let outcomeId = 'failed';
        try {
            result = await policyProfileRefreshAutomationService.run();
            outcomeId = result?.planning?.statusId === 'failed' ||
                result?.inventoryPlanning?.statusId === 'failed' ||
                (result?.delivery?.failed ?? 0) > 0 ||
                (result?.delivery?.retried ?? 0) > 0 ||
                (result?.delivery?.lostClaims ?? 0) > 0 ? 'partial_failure' : 'completed';
            return result;
        } finally {
            try {
                await recordProfileRefreshWorkerProgress(db, {
                    outcomeId,
                    claimedCount: result?.delivery?.claimed ?? 0,
                    completedCount: result?.delivery?.completed ?? 0,
                });
            } catch {
                logger.warn('Profile refresh worker progress could not be recorded', {
                    reasonId: 'profile_refresh_worker_progress_write_failed',
                });
            }
        }
    }

    startHeldOutSemanticStudyLifecycleReaudit() {
        if (this.tasks.has(HELD_OUT_SEMANTIC_STUDY_LIFECYCLE_REAUDIT_TASK_NAME)) {
            return false;
        }

        const handler = () => this.runHeldOutSemanticStudyLifecycleReaudit();
        this.schedule(
            HELD_OUT_SEMANTIC_STUDY_LIFECYCLE_REAUDIT_TASK_NAME,
            HELD_OUT_SEMANTIC_STUDY_LIFECYCLE_REAUDIT_CRON,
            handler,
            DB_ADVISORY_LOCKS.HELD_OUT_SEMANTIC_STUDY_LIFECYCLE_REAUDIT,
            { noOverlap: true },
        );
        this.scheduleInitial(
            HELD_OUT_SEMANTIC_STUDY_LIFECYCLE_REAUDIT_TASK_NAME,
            HELD_OUT_SEMANTIC_STUDY_LIFECYCLE_REAUDIT_INITIAL_DELAY_MS,
            handler,
            DB_ADVISORY_LOCKS.HELD_OUT_SEMANTIC_STUDY_LIFECYCLE_REAUDIT,
        );

        logger.info('Held-out semantic-study lifecycle re-audit scheduled after application readiness');
        return true;
    }

    async runHeldOutSemanticStudyLifecycleReaudit() {
        return heldOutSemanticStudyLifecycleReauditService.run();
    }

    startSourceIdentityEvidenceReplayObservation() {
        if (this.tasks.has(SOURCE_IDENTITY_EVIDENCE_REPLAY_OBSERVATION_TASK_NAME) ||
            this.tasks.has(SOURCE_IDENTITY_EVIDENCE_REPLAY_OBSERVATION_RETENTION_TASK_NAME)) {
            return false;
        }

        this.schedule(
            SOURCE_IDENTITY_EVIDENCE_REPLAY_OBSERVATION_TASK_NAME,
            SOURCE_IDENTITY_EVIDENCE_REPLAY_OBSERVATION_CRON,
            () => this.runSourceIdentityEvidenceReplayObservation(),
            DB_ADVISORY_LOCKS.SOURCE_IDENTITY_EVIDENCE_REPLAY_OBSERVATION,
            { noOverlap: true },
        );
        this.schedule(
            SOURCE_IDENTITY_EVIDENCE_REPLAY_OBSERVATION_RETENTION_TASK_NAME,
            SOURCE_IDENTITY_EVIDENCE_REPLAY_OBSERVATION_RETENTION_CRON,
            () => this.runSourceIdentityEvidenceReplayObservationRetention(),
            DB_ADVISORY_LOCKS.SOURCE_IDENTITY_EVIDENCE_REPLAY_OBSERVATION_RETENTION,
            { noOverlap: true },
        );

        logger.info('Source identity evidence replay observation scheduled after application readiness');
        return true;
    }

    async runSourceIdentityEvidenceReplayObservation() {
        const observation = await sourceIdentityEvidenceReplayObservationService.observe();
        if (observation.status.id === 'failed') {
            throw new Error('Source identity evidence replay observation failed');
        }
        return observation;
    }

    async runSourceIdentityEvidenceReplayObservationRetention() {
        return sourceIdentityEvidenceReplayObservationService.prune();
    }

    /**
     * Run Gap Analysis specifically
     */
    async runGapAnalysis() {
        return _runGapAnalysis();
    }

    /**
     * Check for empty libraries and trigger sync
     */
    async runLibraryWatchdog() {
        return _runLibraryWatchdog();
    }

    /**
     * Auto-learn rules for libraries with enough analyzed content
     */
    async runAutoLearnRules() {
        return _runAutoLearnRules();
    }

    /**
     * Process retry queue for classifications that failed due to AI unavailability
     */
    async processRetryQueue() {
        return _processRetryQueue();
    }

    /**
     * Process enrichment retry queue for OMDb/Tavily enrichment failures
     */
    async processEnrichmentRetryQueue() {
        return _processEnrichmentRetryQueue();
    }
}

export const schedulerService = new SchedulerService();
