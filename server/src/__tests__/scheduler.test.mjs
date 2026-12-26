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

import { jest } from '@jest/globals';
import { createMockModule, createNamedMockModule } from './helpers/mockFactory.mjs';

const mockDb = {
    // Exported as `pool`; 12 clients derive three scheduler admission slots.
    options: { max: 12 },
    query: jest.fn(),
    withSessionAdvisoryLock: jest.fn(),
    DB_ADVISORY_LOCKS: {
        IDLE_BACKFILL: 1001, SCHEDULED_BACKFILL: 1002, MANUAL_BACKFILL: 1003,
        STARTUP_RESET: 1234567890,
        GAP_ANALYSIS: 2001, LIBRARY_SYNC: 2002, RETRY_QUEUE: 2003,
        ENRICHMENT_RETRY_QUEUE: 2004, RATING_NORMALIZATION_CHECK: 2005, STALE_CLEANUP: 2006,
        POLICY_ROLLBACK_SNAPSHOT_RETENTION: 2007, NATIVE_INTENT_RECONCILIATION: 2008,
        NATIVE_INTENT_RECONCILIATION_LEDGER_RETENTION: 2009,
        POLICY_PROFILE_REFRESH_OUTBOX: 2011,
        HELD_OUT_SEMANTIC_STUDY_LIFECYCLE_REAUDIT: 2016,
        SOURCE_IDENTITY_EVIDENCE_REPLAY_OBSERVATION: 2018,
        SOURCE_IDENTITY_EVIDENCE_REPLAY_OBSERVATION_RETENTION: 2019,
    }
};

const mockNodeCron = {
    schedule: jest.fn().mockReturnValue({ stop: jest.fn() })
};

const mockQueueService = {
    refillQueue: jest.fn(),
    setScheduler: jest.fn()
};

const mockQueueMaintenanceService = {
    runScheduledTaskQueueCleanup: jest.fn()
};

const mockSchedulerRetentionService = {
    runRefreshTokenCleanup: jest.fn(),
    runApiKeyAuditPrune: jest.fn(),
    runErrorLogCleanup: jest.fn(),
    runWebSearchProviderRetentionCleanup: jest.fn(),
    runPolicyRollbackSnapshotRetentionCleanup: jest.fn(),
    runPolicyObservedEvidenceProvenanceRetentionCleanup: jest.fn(),
    runNativeIntentReconciliationLedgerRetentionCleanup: jest.fn(),
    runPolicyNativeIntentChangeReceiptRetentionCleanup: jest.fn(),
    runPolicyCandidateCorrectionRepresentativeReviewCorpusCaptureRetentionCleanup: jest.fn(),
    runPolicyCandidateCorrectionPolicyChangeOutcomeObservationRetentionCleanup: jest.fn(),
};

const mockClassificationMaintenanceService = {
    cleanupStaleAwaitingDecisions: jest.fn()
};

const mockRatingNormalizationQueueService = {
    queueDailyBackfill: jest.fn()
};

const mockNativeIntentReconciliationService = {
    run: jest.fn(),
};

const mockPolicyProfileRefreshAutomationService = {
    run: jest.fn(),
};

const mockHeldOutSemanticStudyLifecycleReauditService = {
    run: jest.fn(),
};

const mockSourceIdentityEvidenceReplayObservationService = {
    observe: jest.fn(),
    prune: jest.fn(),
};

const mockMediaSync = {
    syncLibrary: jest.fn()
};

const mockDiscordBot = {};

const mockOllama = {};

const mockClassification = {
    retryClassification: jest.fn()
};

const mockLoggerInstance = {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn()
};

const mockLoggerModule = {
    createLogger: () => mockLoggerInstance
};

const mockSchedulerExecutionReceiptService = {
    record: jest.fn(),
};
const mockCatalogRecovery = jest.fn().mockResolvedValue({ deferred: true });
jest.unstable_mockModule('../services/libraryCatalogRecovery.mjs', () => ({ runLibraryCatalogRecovery: mockCatalogRecovery }));

const mockEventLoopDelayObservationScheduler = {
    registerEventLoopDelayObservationSchedule: jest.fn(),
    stopEventLoopDelayObservationSchedule: jest.fn(),
};

jest.unstable_mockModule('../config/database.mjs', () => createNamedMockModule('pool', mockDb));
jest.unstable_mockModule('../services/automaticClassificationRecoveryService.mjs', () => ({
    automaticClassificationRecoveryService: { run: jest.fn().mockResolvedValue(undefined) },
}));
jest.unstable_mockModule('../services/classificationProviderAdmissionService.mjs', () => ({
    classificationProviderAdmissionService: { getCurrentDependencyKey: jest.fn().mockResolvedValue('') },
}));

jest.unstable_mockModule('node-cron', () => createMockModule(mockNodeCron));

jest.unstable_mockModule('../services/queueService.mjs', () => createNamedMockModule('queueService', mockQueueService));

jest.unstable_mockModule('../services/queueMaintenanceService.mjs', () => createNamedMockModule('queueMaintenanceService', mockQueueMaintenanceService));

jest.unstable_mockModule('../services/schedulerRetentionService.mjs', () => createNamedMockModule('schedulerRetentionService', mockSchedulerRetentionService));

jest.unstable_mockModule('../services/classificationMaintenanceService.mjs', () => createNamedMockModule('classificationMaintenanceService', mockClassificationMaintenanceService));

jest.unstable_mockModule('../services/ratingNormalizationQueueService.mjs', () => createNamedMockModule('ratingNormalizationQueueService', mockRatingNormalizationQueueService));

jest.unstable_mockModule('../services/nativeIntentReconciliationService.mjs', () => createNamedMockModule('nativeIntentReconciliationService', mockNativeIntentReconciliationService));

jest.unstable_mockModule('../services/policyProfileRefreshAutomationService.mjs', () => createNamedMockModule('policyProfileRefreshAutomationService', mockPolicyProfileRefreshAutomationService));

jest.unstable_mockModule('../services/heldOutSemanticStudyLifecycleReauditService.mjs', () => createNamedMockModule('heldOutSemanticStudyLifecycleReauditService', mockHeldOutSemanticStudyLifecycleReauditService));

jest.unstable_mockModule('../services/sourceIdentityEvidenceReplayObservationService.mjs', () => (
    createNamedMockModule('sourceIdentityEvidenceReplayObservationService', mockSourceIdentityEvidenceReplayObservationService)
));

jest.unstable_mockModule('../services/mediaSync.mjs', () => createNamedMockModule('mediaSyncService', mockMediaSync));

jest.unstable_mockModule('../services/discordBot.mjs', () => createNamedMockModule('discordBotService', mockDiscordBot));

jest.unstable_mockModule('../services/ollama.mjs', () => createNamedMockModule('ollamaService', mockOllama));

jest.unstable_mockModule('../services/classification.mjs', () => createNamedMockModule('classificationService', mockClassification));

jest.unstable_mockModule('../utils/logger.mjs', () => createMockModule(mockLoggerModule));

jest.unstable_mockModule('../services/schedulerExecutionReceiptService.mjs', () => (
    createNamedMockModule('schedulerExecutionReceiptService', mockSchedulerExecutionReceiptService)
));

jest.unstable_mockModule('../services/eventLoopDelayObservationScheduler.mjs', () => (
    createMockModule(mockEventLoopDelayObservationScheduler)
));

const { schedulerService: scheduler } = await import('../services/scheduler.mjs');
const { enrichmentRetryService } = await import('../services/enrichmentRetryService.mjs');

describe('SchedulerService', () => {
    const logger = mockLoggerInstance;

    beforeEach(() => {
        jest.clearAllMocks();
        mockDb.query.mockReset();
        mockDb.withSessionAdvisoryLock.mockReset();
        mockNodeCron.schedule.mockReset();
        mockNodeCron.schedule.mockReturnValue({ stop: jest.fn() });
        mockQueueService.refillQueue.mockReset();
        mockQueueService.setScheduler.mockReset();
        mockQueueMaintenanceService.runScheduledTaskQueueCleanup.mockReset();
        mockSchedulerRetentionService.runRefreshTokenCleanup.mockReset();
        mockSchedulerRetentionService.runApiKeyAuditPrune.mockReset();
        mockSchedulerRetentionService.runErrorLogCleanup.mockReset();
        mockSchedulerRetentionService.runWebSearchProviderRetentionCleanup.mockReset();
        mockSchedulerRetentionService.runPolicyRollbackSnapshotRetentionCleanup.mockReset();
        mockSchedulerRetentionService.runPolicyObservedEvidenceProvenanceRetentionCleanup.mockReset();
        mockSchedulerRetentionService.runNativeIntentReconciliationLedgerRetentionCleanup.mockReset();
        mockSchedulerRetentionService.runPolicyNativeIntentChangeReceiptRetentionCleanup.mockReset();
        mockSchedulerRetentionService.runPolicyCandidateCorrectionRepresentativeReviewCorpusCaptureRetentionCleanup.mockReset();
        mockSchedulerRetentionService.runPolicyCandidateCorrectionPolicyChangeOutcomeObservationRetentionCleanup.mockReset();
        mockClassificationMaintenanceService.cleanupStaleAwaitingDecisions.mockReset();
        mockRatingNormalizationQueueService.queueDailyBackfill.mockReset();
        mockNativeIntentReconciliationService.run.mockReset();
        mockPolicyProfileRefreshAutomationService.run.mockReset();
        mockHeldOutSemanticStudyLifecycleReauditService.run.mockReset();
        mockSourceIdentityEvidenceReplayObservationService.observe.mockReset();
        mockSourceIdentityEvidenceReplayObservationService.prune.mockReset();
        mockMediaSync.syncLibrary.mockReset();
        mockClassification.retryClassification.mockReset();
        logger.info.mockReset();
        logger.warn.mockReset();
        logger.error.mockReset();
        logger.debug.mockReset();
        mockSchedulerExecutionReceiptService.record.mockReset();
        mockEventLoopDelayObservationScheduler.registerEventLoopDelayObservationSchedule.mockReset();
        mockEventLoopDelayObservationScheduler.stopEventLoopDelayObservationSchedule.mockReset();
        scheduler.resetState();
    });

    describe('core startup task lifecycle', () => {
        afterEach(() => {
            jest.useRealTimers();
        });

        it('tracks startup tasks and stops local event-loop sampling on reset', () => {
            jest.useFakeTimers();
            mockEventLoopDelayObservationScheduler.stopEventLoopDelayObservationSchedule.mockClear();

            scheduler.init();
            const stopDescriptionRefresh = jest.spyOn(scheduler.inventoryDescriptionRefreshWorker, 'stop');
            const stopRepresentativeRefresh = jest.spyOn(scheduler.inventoryRepresentativeProfileWorker, 'stop');
            const stopAutomaticEvaluation = jest.spyOn(scheduler.automaticDestinationEvaluationWorker, 'stop');
            const stopSourcePairEvaluation = jest.spyOn(scheduler.automaticSourcePairWorker, 'stop');
            const stopReadinessBackfill = jest.spyOn(scheduler.ollamaReadinessBackfillWorker, 'stop');
            const stopDiscordDispatch = jest.spyOn(scheduler.discordDeliveryDispatchWorker, 'stop');
            expect(scheduler.tasks.has('discord-deferred-delivery')).toBe(true);
            expect(scheduler.initialTaskTimers.has('discord-deferred-delivery')).toBe(false);
            expect(scheduler.tasks.has('waiting-question-reminder')).toBe(true);
            expect(scheduler.tasks.has('ollama-readiness-backfill')).toBe(true);
            expect(scheduler.initialTaskTimers.has('ollama-readiness-backfill')).toBe(true);
            expect(scheduler.tasks.has('automatic-source-pair-evaluation')).toBe(true);
            expect(scheduler.initialTaskTimers.has('automatic-source-pair-evaluation')).toBe(true);
            expect(scheduler.tasks.has('automatic-destination-evaluation')).toBe(true);
            expect(scheduler.initialTaskTimers.has('automatic-destination-evaluation')).toBe(true);

            expect([...scheduler.initialTaskTimers.keys()]).toEqual(expect.arrayContaining([
                'gap-analysis',
                'library-watchdog',
                'library-sync',
                'retry-queue',
                'inventory-description-refresh',
                'inventory-representative-profile-refresh',
            ]));

            scheduler.resetState();

            expect(stopDescriptionRefresh).toHaveBeenCalledTimes(1);
            expect(stopRepresentativeRefresh).toHaveBeenCalledTimes(1);
            expect(stopAutomaticEvaluation).toHaveBeenCalledTimes(1);
            expect(stopSourcePairEvaluation).toHaveBeenCalledTimes(1);
            expect(stopReadinessBackfill).toHaveBeenCalledTimes(1);
            expect(stopDiscordDispatch).toHaveBeenCalledTimes(1);
            expect(scheduler.initialTaskTimers.size).toBe(0);
            expect(mockEventLoopDelayObservationScheduler.stopEventLoopDelayObservationSchedule)
                .toHaveBeenCalledTimes(1);
        });

        it('cancels a pending enrichment retry wake-up on reset without clearing an active pass', () => {
            jest.useFakeTimers();
            const triggerProcessing = jest.spyOn(enrichmentRetryService, 'triggerProcessing').mockResolvedValue(undefined);
            let cancel;
            try {
                enrichmentRetryService.scheduleProcessing(60_000);
                expect(enrichmentRetryService.processingScheduled).toBe(true);
                cancel = jest.spyOn(enrichmentRetryService, 'cancelScheduledProcessing');
                const epoch = enrichmentRetryService.retryWakeEpoch;
                enrichmentRetryService.processingInProgress = true;

                scheduler.resetState();

                expect(cancel).toHaveBeenCalledTimes(1);
                expect(enrichmentRetryService.processingScheduled).toBe(false);
                expect(enrichmentRetryService.scheduledTimeout).toBeNull();
                // The in-flight pass will not re-arm from its finally, and overlap stays excluded.
                expect(enrichmentRetryService.retryWakeEpoch).toBe(epoch + 1);
                expect(enrichmentRetryService.processingInProgress).toBe(true);
                jest.advanceTimersByTime(300_000);
                expect(triggerProcessing).not.toHaveBeenCalled();
            } finally {
                enrichmentRetryService.processingInProgress = false;
                cancel?.mockRestore();
                enrichmentRetryService.cancelScheduledProcessing();
                triggerProcessing.mockRestore();
            }
        });
    });

    describe('Security Cleanup Tasks', () => {
        it('runRefreshTokenCleanup delegates to SchedulerRetentionService', async () => {
            mockSchedulerRetentionService.runRefreshTokenCleanup.mockResolvedValueOnce(undefined);

            await expect(scheduler.runRefreshTokenCleanup()).resolves.toBeUndefined();

            expect(mockSchedulerRetentionService.runRefreshTokenCleanup).toHaveBeenCalledTimes(1);
        });

        it('runApiKeyAuditPrune delegates to SchedulerRetentionService', async () => {
            mockSchedulerRetentionService.runApiKeyAuditPrune.mockResolvedValueOnce(undefined);

            await expect(scheduler.runApiKeyAuditPrune()).resolves.toBeUndefined();

            expect(mockSchedulerRetentionService.runApiKeyAuditPrune).toHaveBeenCalledTimes(1);
        });

        it('runErrorLogCleanup delegates to SchedulerRetentionService', async () => {
            mockSchedulerRetentionService.runErrorLogCleanup.mockResolvedValueOnce(undefined);

            await expect(scheduler.runErrorLogCleanup()).resolves.toBeUndefined();

            expect(mockSchedulerRetentionService.runErrorLogCleanup).toHaveBeenCalledTimes(1);
        });

        it('runWebSearchProviderRetentionCleanup delegates to SchedulerRetentionService', async () => {
            mockSchedulerRetentionService.runWebSearchProviderRetentionCleanup.mockResolvedValueOnce(undefined);

            await expect(scheduler.runWebSearchProviderRetentionCleanup()).resolves.toBeUndefined();

            expect(mockSchedulerRetentionService.runWebSearchProviderRetentionCleanup).toHaveBeenCalledTimes(1);
        });

        it('runPolicyRollbackSnapshotRetentionCleanup delegates to SchedulerRetentionService', async () => {
            mockSchedulerRetentionService.runPolicyRollbackSnapshotRetentionCleanup.mockResolvedValueOnce(undefined);

            await expect(scheduler.runPolicyRollbackSnapshotRetentionCleanup()).resolves.toBeUndefined();

            expect(mockSchedulerRetentionService.runPolicyRollbackSnapshotRetentionCleanup).toHaveBeenCalledTimes(1);
        });

        it('runPolicyObservedEvidenceProvenanceRetentionCleanup delegates to SchedulerRetentionService', async () => {
            mockSchedulerRetentionService.runPolicyObservedEvidenceProvenanceRetentionCleanup
                .mockResolvedValueOnce(undefined);

            await expect(scheduler.runPolicyObservedEvidenceProvenanceRetentionCleanup())
                .resolves.toBeUndefined();

            expect(mockSchedulerRetentionService.runPolicyObservedEvidenceProvenanceRetentionCleanup)
                .toHaveBeenCalledTimes(1);
        });

        it('runNativeIntentReconciliationLedgerRetentionCleanup delegates to SchedulerRetentionService', async () => {
            mockSchedulerRetentionService.runNativeIntentReconciliationLedgerRetentionCleanup.mockResolvedValueOnce(undefined);

            await expect(scheduler.runNativeIntentReconciliationLedgerRetentionCleanup()).resolves.toBeUndefined();

            expect(mockSchedulerRetentionService.runNativeIntentReconciliationLedgerRetentionCleanup)
                .toHaveBeenCalledTimes(1);
        });

        it('runPolicyNativeIntentChangeReceiptRetentionCleanup delegates to SchedulerRetentionService', async () => {
            mockSchedulerRetentionService.runPolicyNativeIntentChangeReceiptRetentionCleanup
                .mockResolvedValueOnce(undefined);

            await expect(scheduler.runPolicyNativeIntentChangeReceiptRetentionCleanup())
                .resolves.toBeUndefined();

            expect(mockSchedulerRetentionService.runPolicyNativeIntentChangeReceiptRetentionCleanup)
                .toHaveBeenCalledTimes(1);
        });

        it('runPolicyCandidateCorrectionRepresentativeReviewCorpusCaptureRetentionCleanup delegates to SchedulerRetentionService', async () => {
            mockSchedulerRetentionService.runPolicyCandidateCorrectionRepresentativeReviewCorpusCaptureRetentionCleanup
                .mockResolvedValueOnce(undefined);

            await expect(scheduler.runPolicyCandidateCorrectionRepresentativeReviewCorpusCaptureRetentionCleanup())
                .resolves.toBeUndefined();

            expect(mockSchedulerRetentionService.runPolicyCandidateCorrectionRepresentativeReviewCorpusCaptureRetentionCleanup)
                .toHaveBeenCalledTimes(1);
        });

        it('runPolicyCandidateCorrectionPolicyChangeOutcomeObservationRetentionCleanup delegates to SchedulerRetentionService', async () => {
            mockSchedulerRetentionService.runPolicyCandidateCorrectionPolicyChangeOutcomeObservationRetentionCleanup
                .mockResolvedValueOnce(undefined);

            await expect(scheduler.runPolicyCandidateCorrectionPolicyChangeOutcomeObservationRetentionCleanup())
                .resolves.toBeUndefined();

            expect(mockSchedulerRetentionService.runPolicyCandidateCorrectionPolicyChangeOutcomeObservationRetentionCleanup)
                .toHaveBeenCalledTimes(1);
        });
    });

    describe('cleanupStaleAwaitingDecisions', () => {
        it('delegates stale awaiting-decision cleanup to ClassificationMaintenanceService', async () => {
            mockClassificationMaintenanceService.cleanupStaleAwaitingDecisions.mockResolvedValueOnce(undefined);

            await expect(scheduler.cleanupStaleAwaitingDecisions()).resolves.toBeUndefined();

            expect(mockClassificationMaintenanceService.cleanupStaleAwaitingDecisions).toHaveBeenCalledTimes(1);
        });
    });

    describe('runGapAnalysis', () => {
        it('lazily resolves queueService and delegates to refillQueue', async () => {
            const queueService = mockQueueService;
            queueService.refillQueue.mockResolvedValueOnce({ queued: 3 });

            await expect(scheduler.runGapAnalysis()).resolves.toBeUndefined();

            expect(queueService.refillQueue).toHaveBeenCalledTimes(1);
        });

        it('logs the refill failure without throwing', async () => {
            const queueService = mockQueueService;
            queueService.refillQueue.mockRejectedValueOnce(new Error('refill failed'));

            await expect(scheduler.runGapAnalysis()).resolves.toBeUndefined();

            expect(logger.error).toHaveBeenCalledWith(
                'Error running gap analysis',
                expect.objectContaining({ error: 'refill failed' })
            );
        });
    });

    describe('processRetryQueue', () => {
        it('dead-letters exhausted retries before selecting eligible items', async () => {
            // 1st query: dead-letter UPDATE ... RETURNING exhausted rows
            mockDb.query.mockResolvedValueOnce({
                rows: [{ id: 5, title: 'Deep Water', retry_count: 3, max_retries: 3 }],
            });
            // 2nd query: eligible SELECT (none ready)
            mockDb.query.mockResolvedValueOnce({ rows: [] });

            await scheduler.processRetryQueue();

            const firstQuery = mockDb.query.mock.calls[0][0];
            expect(firstQuery).toContain("status = 'failed'");
            expect(firstQuery).toContain('retry_count >= max_retries');
            expect(logger.warn).toHaveBeenCalledWith(
                expect.stringContaining('Dead-lettered 1 exhausted classifications'),
                expect.objectContaining({ reasonCode: 'retry_exhausted', ids: [5] })
            );
            expect(mockClassification.retryClassification).not.toHaveBeenCalled();
        });

        it('processes eligible items after the dead-letter sweep finds nothing', async () => {
            mockDb.query.mockResolvedValueOnce({ rows: [] }); // dead-letter UPDATE (none)
            mockDb.query.mockResolvedValueOnce({ rows: [{ id: 7, title: 'Pressure' }] }); // eligible SELECT
            mockClassification.retryClassification.mockResolvedValueOnce({ queued: true });

            await scheduler.processRetryQueue();

            expect(mockClassification.retryClassification).toHaveBeenCalledWith(7);
        });

        it('does not throw when the dead-letter sweep query fails', async () => {
            mockDb.query.mockRejectedValueOnce(new Error('db down')); // dead-letter UPDATE fails
            mockDb.query.mockResolvedValueOnce({ rows: [] }); // eligible SELECT

            await expect(scheduler.processRetryQueue()).resolves.toBeUndefined();

            expect(logger.error).toHaveBeenCalledWith(
                'Error dead-lettering exhausted classification retries',
                expect.objectContaining({ error: 'db down' })
            );
        });
    });

    describe('runLibraryWatchdog', () => {
        it('issues a single bounded query and triggers syncLibrary for new or interrupted libraries', async () => {
            const dbModule = mockDb;
            const mediaSyncModule = mockMediaSync;

            mediaSyncModule.syncLibrary.mockResolvedValue();
            dbModule.query.mockResolvedValue({
                rows: [
                    { id: 1, name: 'Movies' },
                    { id: 2, name: 'Kids' }
                ]
            });

            await scheduler.runLibraryWatchdog();

            // Inventory size is not evidence that controlled adoption completed.
            expect(mockCatalogRecovery).toHaveBeenCalledWith(expect.objectContaining({ db: expect.anything(), logger: expect.anything() }));
            expect(dbModule.query).toHaveBeenCalledTimes(1);
            const [sql] = dbModule.query.mock.calls[0];
            expect(sql).not.toMatch(/media_server_items/);
            expect(sql).toMatch(/s.library_id IS NULL/);
            expect(sql).toMatch(/pg_locks/);
            expect(sql).toMatch(/media_server_sync_status/);
            expect(sql).toMatch(/status IN \('pending','running'\)/);
            expect(sql).toMatch(/LIMIT 10/);

            // syncLibrary called once per eligible library
            expect(mediaSyncModule.syncLibrary).toHaveBeenCalledTimes(2);
            expect(mediaSyncModule.syncLibrary).toHaveBeenCalledWith(1);
            expect(mediaSyncModule.syncLibrary).toHaveBeenCalledWith(2);
        });

        it('does not call syncLibrary when no eligible libraries are returned', async () => {
            const dbModule = mockDb;
            const mediaSyncModule = mockMediaSync;

            dbModule.query.mockResolvedValue({ rows: [] });

            await scheduler.runLibraryWatchdog();

            expect(dbModule.query).toHaveBeenCalledTimes(1);
            expect(mediaSyncModule.syncLibrary).not.toHaveBeenCalled();
        });

        it('logs error and does not throw on DB failure', async () => {
            const dbModule = mockDb;
            dbModule.query.mockRejectedValue(new Error('connection lost'));

            await expect(scheduler.runLibraryWatchdog()).resolves.toBeUndefined();
            expect(logger.error).toHaveBeenCalledWith(
                'Error running library watchdog',
                expect.objectContaining({ error: 'connection lost' })
            );
        });
    });

    describe('runAutoLearnRules', () => {
        it('inserts all rules in a single UNNEST query per library', async () => {
            const dbModule = mockDb;
            let callIndex = 0;

            dbModule.query.mockImplementation((_sql) => {
                callIndex++;
                // First call: find libraries needing rule learning
                if (callIndex === 1) {
                    return Promise.resolve({
                        rows: [{ id: 10, name: 'Movies', media_type: 'movie', item_count: 100 }]
                    });
                }
                // Second call: analysis query (ratings, genres, languages)
                if (callIndex === 2) {
                    return Promise.resolve({
                        rows: [{
                            ratings: ['PG', 'PG-13'],
                            genres: ['Action', 'Drama'],
                            languages: null
                        }]
                    });
                }
                // Third call: keyword analysis
                if (callIndex === 3) {
                    return Promise.resolve({
                        rows: [{ christmas_count: '0', holiday_count: '0', hallmark_count: '0', total: '100' }]
                    });
                }
                // Fourth call: the bulk INSERT
                return Promise.resolve({ rowCount: 2, rows: [] });
            });

            await scheduler.runAutoLearnRules();

            // Should be exactly 4 queries: libraries scan + analysis + keyword analysis + 1 bulk INSERT
            expect(callIndex).toBe(4);

            const insertCall = dbModule.query.mock.calls[3];
            const [insertSql, insertParams] = insertCall;
            expect(insertSql).toMatch(/UNNEST/);
            expect(insertSql).toMatch(/ON CONFLICT DO NOTHING/);
            expect(insertSql).toMatch(/INSERT INTO library_rules/);

            // library_id param
            expect(insertParams[0]).toBe(10);
            // rule_type array should contain 'rating' and 'genre'
            const ruleTypes = insertParams[1];
            expect(ruleTypes).toContain('rating');
            expect(ruleTypes).toContain('genre');
            // Each array should be the same length
            expect(insertParams[1].length).toBe(insertParams[2].length);
            expect(insertParams[1].length).toBe(insertParams[3].length);
            expect(insertParams[1].length).toBe(insertParams[4].length);
        });

        it('skips INSERT when no rules match for a library', async () => {
            const dbModule = mockDb;
            let callIndex = 0;

            dbModule.query.mockImplementation(() => {
                callIndex++;
                if (callIndex === 1) {
                    return Promise.resolve({
                        rows: [{ id: 20, name: 'Random', media_type: 'movie', item_count: 50 }]
                    });
                }
                if (callIndex === 2) {
                    // no ratings, no genres, no languages
                    return Promise.resolve({ rows: [{ ratings: null, genres: null, languages: null }] });
                }
                if (callIndex === 3) {
                    return Promise.resolve({
                        rows: [{ christmas_count: '0', holiday_count: '0', hallmark_count: '0', total: '50' }]
                    });
                }
                return Promise.resolve({ rowCount: 0, rows: [] });
            });

            await scheduler.runAutoLearnRules();

            // Only 3 queries (libraries + analysis + keyword), no INSERT
            expect(callIndex).toBe(3);
        });

        it('does nothing when no libraries need rule learning', async () => {
            const dbModule = mockDb;
            dbModule.query.mockResolvedValue({ rows: [] });

            await scheduler.runAutoLearnRules();

            expect(dbModule.query).toHaveBeenCalledTimes(1);
        });
    });

    describe('runRatingNormalizationCheck', () => {
        it('delegates daily rating normalization queuing to RatingNormalizationQueueService', async () => {
            mockRatingNormalizationQueueService.queueDailyBackfill.mockResolvedValueOnce({
                queued: 2,
                totalNeedingNormalization: 3,
            });

            await expect(scheduler.runRatingNormalizationCheck()).resolves.toEqual({
                queued: 2,
                totalNeedingNormalization: 3,
            });

            expect(mockRatingNormalizationQueueService.queueDailyBackfill).toHaveBeenCalledTimes(1);
        });
    });

    describe('schedule() advisory lock integration', () => {
        it('keeps quiet polling out of cron options without hiding failures', async () => {
            const handler = jest.fn().mockResolvedValue();
            scheduler.schedule('quiet-poll', '* * * * *', handler, null, { quiet: true, maxRandomDelay: 5000 });
            const [, run, options] = mockNodeCron.schedule.mock.calls.at(-1);
            expect(options).toEqual({ noOverlap: true, maxRandomDelay: 5000 });
            logger.info.mockClear();
            await run();
            expect(handler).toHaveBeenCalledTimes(1);
            expect(logger.info).not.toHaveBeenCalled();
            handler.mockRejectedValueOnce(new Error('synthetic failure'));
            await run();
            expect(logger.error).toHaveBeenCalledWith('Failed scheduled task: quiet-poll',
                { failureCauseId: 'unclassified' }, { persistStack: false });
        });
        it('skips handler and logs debug when advisory lock is held by another process', async () => {
            const dbModule = mockDb;
            const cron = mockNodeCron;

            // Simulate lock held by another process
            dbModule.withSessionAdvisoryLock.mockResolvedValue(false);

            const handler = jest.fn();
            scheduler.schedule('lock-test', '*/5 * * * *', handler, 9999);

            // Invoke the cron handler registered by schedule()
            const cronHandler = cron.schedule.mock.calls.at(-1)[1];
            await cronHandler();

            expect(handler).not.toHaveBeenCalled();
            expect(logger.debug).toHaveBeenCalledWith(
                expect.stringContaining('lock-test'),
                expect.objectContaining({ lockKey: 9999 })
            );
        });

        it('calls handler and logs completion when lock is acquired', async () => {
            const dbModule = mockDb;
            const cron = mockNodeCron;

            const handler = jest.fn().mockResolvedValue();
            // Simulate lock acquired: withSessionAdvisoryLock calls fn() and returns true
            dbModule.withSessionAdvisoryLock.mockImplementation(async (_key, fn) => {
                await fn();
                return true;
            });

            scheduler.schedule('lock-test-2', '*/5 * * * *', handler, 9999);

            const cronHandler = cron.schedule.mock.calls.at(-1)[1];
            await cronHandler();

            expect(handler).toHaveBeenCalledTimes(1);
            expect(logger.info).toHaveBeenCalledWith('Completed scheduled task: lock-test-2');
        });

        it('calls handler directly (no advisory lock) when lockKey is omitted', async () => {
            const dbModule = mockDb;
            const cron = mockNodeCron;

            const handler = jest.fn().mockResolvedValue();            scheduler.schedule('no-lock-test', '*/5 * * * *', handler); // no lockKey

            const cronHandler = cron.schedule.mock.calls.at(-1)[1];
            await cronHandler();

            expect(handler).toHaveBeenCalledTimes(1);
            expect(dbModule.withSessionAdvisoryLock).not.toHaveBeenCalled();
            expect(cron.schedule).toHaveBeenLastCalledWith(
                '*/5 * * * *',
                expect.any(Function),
                { noOverlap: true },
            );
        });
    });

    describe('scheduler task admission', () => {
        afterEach(() => {
            jest.useRealTimers();
        });

        it('sizes the gate from the database pool and logs the slot count on init', () => {
            jest.useFakeTimers();
            expect(scheduler.taskExecutionRunner.getAdmissionSnapshot()).toMatchObject({
                slots: 3, active: 0, queued: 0,
            });
            scheduler.init();
            expect(logger.info).toHaveBeenCalledWith('Scheduler task admission configured',
                { slots: 3, maxWaitMs: 15_000 });
            scheduler.resetState();
        });

        it('runs a burst of scheduled tasks at most slot-count at a time and completes all of them', async () => {
            let running = 0;
            let peak = 0;
            const releases = [];
            const handler = jest.fn(() => {
                running += 1;
                peak = Math.max(peak, running);
                return new Promise(resolve => { releases.push(() => { running -= 1; resolve(); }); });
            });
            const runs = Array.from({ length: 20 }, (_, index) => (
                scheduler.runScheduledTask(`burst-task-${index}`, handler)
            ));

            for (let turn = 0; turn < 10_000 && (handler.mock.calls.length < 20 || releases.length > 0); turn += 1) {
                await Promise.resolve();
                await Promise.resolve();
                releases.shift()?.();
            }

            await expect(Promise.all(runs)).resolves.toEqual(Array(20).fill(true));
            expect(peak).toBe(3);
            expect(handler).toHaveBeenCalledTimes(20);
            expect(scheduler.taskExecutionRunner.getAdmissionSnapshot()).toMatchObject({ active: 0, queued: 0 });
        });

        it('drains queued tasks on resetState without starting them', async () => {
            const releases = [];
            const blocking = () => new Promise(resolve => { releases.push(resolve); });
            const queuedHandler = jest.fn();
            const running = [0, 1, 2].map(index => scheduler.runScheduledTask(`holder-${index}`, blocking));
            await Promise.resolve();
            await Promise.resolve();
            const queued = scheduler.runScheduledTask('queued-task', queuedHandler);
            await Promise.resolve();
            expect(scheduler.taskExecutionRunner.getAdmissionSnapshot()).toMatchObject({ active: 3, queued: 1 });

            scheduler.resetState();

            await expect(queued).resolves.toBe(false);
            expect(queuedHandler).not.toHaveBeenCalled();
            expect(logger.error).not.toHaveBeenCalled();
            releases.forEach(release => release());
            await expect(Promise.all(running)).resolves.toEqual([true, true, true]);
            expect(queuedHandler).not.toHaveBeenCalled();
            expect(scheduler.taskExecutionRunner.getAdmissionSnapshot()).toMatchObject({ active: 0, queued: 0 });
        });
    });

    describe('native intent reconciliation scheduling', () => {
        afterEach(() => {
            jest.useRealTimers();
        });

        it('registers one lock-protected recurring task and one non-blocking initial run', async () => {
            jest.useFakeTimers();
            mockDb.withSessionAdvisoryLock.mockImplementation(async (_key, handler) => {
                await handler();
                return true;
            });
            mockNativeIntentReconciliationService.run.mockResolvedValue({ statusId: 'applied' });

            expect(scheduler.startNativeIntentReconciliation()).toBe(true);
            expect(scheduler.startNativeIntentReconciliation()).toBe(false);
            expect(mockNodeCron.schedule).toHaveBeenCalledWith(
                '3,13,23,33,43,53 * * * *',
                expect.any(Function),
                { noOverlap: true },
            );

            const cronHandler = mockNodeCron.schedule.mock.calls.at(-1)[1];
            await cronHandler();
            await jest.advanceTimersByTimeAsync(90_000);

            expect(mockDb.withSessionAdvisoryLock).toHaveBeenCalledWith(
                2008,
                expect.any(Function),
            );
            expect(mockNativeIntentReconciliationService.run).toHaveBeenCalledTimes(2);
        });

        it('runs reconciliation only once when the recurring and delayed-start invocations overlap in-process', async () => {
            jest.useFakeTimers();
            let releaseFirstRun;
            let lockHeld = false;
            const firstRun = new Promise(resolve => {
                releaseFirstRun = resolve;
            });
            mockDb.withSessionAdvisoryLock.mockImplementation(async (_key, handler) => {
                if (lockHeld) return false;

                lockHeld = true;
                try {
                    await handler();
                    return true;
                } finally {
                    lockHeld = false;
                }
            });
            mockNativeIntentReconciliationService.run.mockReturnValue(firstRun);

            scheduler.startNativeIntentReconciliation();
            const cronHandler = mockNodeCron.schedule.mock.calls.at(-1)[1];
            const recurringRun = cronHandler();
            await Promise.resolve();
            await Promise.resolve();

            expect(mockNativeIntentReconciliationService.run).toHaveBeenCalledTimes(1);

            await jest.advanceTimersByTimeAsync(90_000);

            expect(mockDb.withSessionAdvisoryLock).toHaveBeenCalledTimes(1);
            expect(mockDb.withSessionAdvisoryLock).toHaveBeenCalledWith(
                2008,
                expect.any(Function),
            );
            expect(mockNativeIntentReconciliationService.run).toHaveBeenCalledTimes(1);
            expect(logger.debug).toHaveBeenCalledWith(
                'Scheduled task native-intent-reconciliation skipped — already running in this process',
            );

            releaseFirstRun();
            await recurringRun;
        });

        it('schedules one fresh lock-protected initial run after scheduler reinitialization', async () => {
            jest.useFakeTimers();
            mockDb.withSessionAdvisoryLock.mockImplementation(async (_key, handler) => {
                await handler();
                return true;
            });
            mockNativeIntentReconciliationService.run.mockResolvedValue({ statusId: 'evaluated' });

            expect(scheduler.startNativeIntentReconciliation()).toBe(true);
            scheduler.resetState();
            expect(scheduler.startNativeIntentReconciliation()).toBe(true);

            await jest.advanceTimersByTimeAsync(90_000);

            expect(mockNodeCron.schedule).toHaveBeenCalledTimes(2);
            expect(mockDb.withSessionAdvisoryLock).toHaveBeenCalledTimes(1);
            expect(mockDb.withSessionAdvisoryLock).toHaveBeenCalledWith(
                2008,
                expect.any(Function),
            );
            expect(mockNativeIntentReconciliationService.run).toHaveBeenCalledTimes(1);
        });

        it('cancels a pending initial reconciliation run during scheduler reset', async () => {
            jest.useFakeTimers();
            mockDb.withSessionAdvisoryLock.mockImplementation(async (_key, handler) => {
                await handler();
                return true;
            });

            scheduler.startNativeIntentReconciliation();
            scheduler.resetState();
            await jest.advanceTimersByTimeAsync(90_000);

            expect(mockNativeIntentReconciliationService.run).not.toHaveBeenCalled();
        });
    });

    describe('policy profile refresh outbox scheduling', () => {
        afterEach(() => {
            jest.useRealTimers();
        });

        it('runs one lock-protected periodic worker and one delayed startup worker', async () => {
            jest.useFakeTimers();
            mockDb.withSessionAdvisoryLock.mockImplementation(async (_key, handler) => {
                await handler();
                return true;
            });
            mockPolicyProfileRefreshAutomationService.run.mockResolvedValue({
                planning: { statusId: 'completed' },
                delivery: { claimed: 1 },
            });

            expect(scheduler.startPolicyProfileRefreshOutboxWorker()).toBe(true);
            expect(scheduler.startPolicyProfileRefreshOutboxWorker()).toBe(false);
            expect(mockNodeCron.schedule).toHaveBeenCalledWith(
                '* * * * *',
                expect.any(Function),
                { noOverlap: true },
            );

            const cronHandler = mockNodeCron.schedule.mock.calls.at(-1)[1];
            await cronHandler();
            await jest.advanceTimersByTimeAsync(90_000);

            expect(mockDb.withSessionAdvisoryLock).toHaveBeenCalledWith(
                2011,
                expect.any(Function),
            );
            expect(mockPolicyProfileRefreshAutomationService.run).toHaveBeenCalledTimes(2);
            expect(mockDb.query).toHaveBeenCalledWith(
                expect.stringContaining('INSERT INTO profile_refresh_worker_progress'),
                ['completed', 1, 0],
            );
        });

        it('records partial failure and preserves worker errors if progress recording fails', async () => {
            mockPolicyProfileRefreshAutomationService.run.mockResolvedValueOnce({
                inventoryPlanning: { statusId: 'failed' }, delivery: { claimed: 2, completed: 1 },
            });
            await scheduler.runPolicyProfileRefreshOutboxWorker();
            expect(mockDb.query).toHaveBeenCalledWith(
                expect.stringContaining('INSERT INTO profile_refresh_worker_progress'),
                ['partial_failure', 2, 1],
            );

            mockPolicyProfileRefreshAutomationService.run.mockRejectedValueOnce(new Error('claim failed'));
            mockDb.query.mockRejectedValueOnce(new Error('progress storage failed'));
            await expect(scheduler.runPolicyProfileRefreshOutboxWorker()).rejects.toThrow('claim failed');
            expect(mockLoggerInstance.warn).toHaveBeenCalledWith(
                'Profile refresh worker progress could not be recorded',
                { reasonId: 'profile_refresh_worker_progress_write_failed' },
            );
        });
    });

    describe('held-out semantic-study lifecycle re-audit scheduling', () => {
        afterEach(() => {
            jest.useRealTimers();
        });

        it('runs one lock-protected aggregate-only re-audit and one delayed startup check', async () => {
            jest.useFakeTimers();
            mockDb.withSessionAdvisoryLock.mockImplementation(async (_key, handler) => {
                await handler();
                return true;
            });
            mockHeldOutSemanticStudyLifecycleReauditService.run.mockResolvedValue({
                version: 'policy.held_out_semantic_study_eligibility_audit.v6',
                status: { id: 'complete' },
                summary: { candidateCount: 4 },
            });

            expect(scheduler.startHeldOutSemanticStudyLifecycleReaudit()).toBe(true);
            expect(scheduler.startHeldOutSemanticStudyLifecycleReaudit()).toBe(false);
            expect(mockNodeCron.schedule).toHaveBeenCalledWith(
                '*/5 * * * *',
                expect.any(Function),
                { noOverlap: true },
            );

            const cronHandler = mockNodeCron.schedule.mock.calls.at(-1)[1];
            await cronHandler();
            await jest.advanceTimersByTimeAsync(90_000);

            expect(mockDb.withSessionAdvisoryLock).toHaveBeenCalledWith(
                2016,
                expect.any(Function),
            );
            expect(mockHeldOutSemanticStudyLifecycleReauditService.run).toHaveBeenCalledTimes(2);
        });
    });

    describe('source identity evidence replay observation scheduling', () => {
        test('runs daily after readiness, records only aggregates, and has no startup replay', async () => {
            mockDb.withSessionAdvisoryLock.mockImplementation(async (_key, handler) => {
                await handler();
                return true;
            });
            mockSourceIdentityEvidenceReplayObservationService.observe.mockResolvedValue({
                version: 'source_identity_evidence_replay_observation.v1',
                status: { id: 'complete' },
                summary: { selectedObservationCount: 1 },
            });
            mockSourceIdentityEvidenceReplayObservationService.prune.mockResolvedValue();

            expect(scheduler.startSourceIdentityEvidenceReplayObservation()).toBe(true);
            expect(scheduler.startSourceIdentityEvidenceReplayObservation()).toBe(false);
            expect(mockNodeCron.schedule).toHaveBeenNthCalledWith(
                1, '25 3 * * *', expect.any(Function), { noOverlap: true },
            );
            expect(mockNodeCron.schedule).toHaveBeenNthCalledWith(
                2, '26 3 * * *', expect.any(Function), { noOverlap: true },
            );
            expect(scheduler.initialTaskTimers.size).toBe(0);

            await mockNodeCron.schedule.mock.calls[0][1]();
            await mockNodeCron.schedule.mock.calls[1][1]();

            expect(mockDb.withSessionAdvisoryLock).toHaveBeenNthCalledWith(1, 2018, expect.any(Function));
            expect(mockDb.withSessionAdvisoryLock).toHaveBeenNthCalledWith(2, 2019, expect.any(Function));
            expect(mockSourceIdentityEvidenceReplayObservationService.observe).toHaveBeenCalledTimes(1);
            expect(mockSourceIdentityEvidenceReplayObservationService.prune).toHaveBeenCalledTimes(1);
        });

        test('marks a persisted failed replay as a scheduler failure without retaining error detail', async () => {
            mockSourceIdentityEvidenceReplayObservationService.observe.mockResolvedValue({
                version: 'source_identity_evidence_replay_observation.v1',
                status: { id: 'failed' },
                summary: null,
            });

            await expect(scheduler.runSourceIdentityEvidenceReplayObservation()).rejects.toThrow(
                'Source identity evidence replay observation failed',
            );
        });
    });

    describe('runTaskQueueCleanup', () => {
        it('delegates scheduled task_queue cleanup to QueueMaintenanceService', async () => {
            mockQueueMaintenanceService.runScheduledTaskQueueCleanup.mockResolvedValueOnce(undefined);

            await expect(scheduler.runTaskQueueCleanup()).resolves.toBeUndefined();

            expect(mockQueueMaintenanceService.runScheduledTaskQueueCleanup).toHaveBeenCalledWith({
                cleanupOrigin: 'cron',
            });
        });

        it('forwards delayed-startup cleanup provenance to QueueMaintenanceService', async () => {
            mockQueueMaintenanceService.runScheduledTaskQueueCleanup.mockResolvedValueOnce(undefined);

            await expect(
                scheduler.runTaskQueueCleanup({ cleanupOrigin: 'startup_delayed' })
            ).resolves.toBeUndefined();

            expect(mockQueueMaintenanceService.runScheduledTaskQueueCleanup).toHaveBeenCalledWith({
                cleanupOrigin: 'startup_delayed',
            });
        });
    });
});
