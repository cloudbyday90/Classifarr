import { QueueOmdbEnrichmentService } from './queueOmdbEnrichmentService.mjs';
import { QueueWebSearchEnrichmentService } from './queueWebSearchEnrichmentService.mjs';
import { QueueTmdbResolutionService } from './queueTmdbResolutionService.mjs';
import { QueueInventoryTmdbEnrichmentService } from './queueInventoryTmdbEnrichmentService.mjs';
import { QueueClassificationHistoryService } from './queueClassificationHistoryService.mjs';
import { EnrichmentItemStateService } from './enrichmentItemStateService.mjs';
import * as metadataEnrichment from '../utils/metadataEnrichment.mjs';
import { ratingNormalizer } from '../utils/ratingNormalizer.mjs';
import { parsePayload } from '../utils/queueHelpers.mjs';
import { requireRequestIdentity } from './requestIdentityNormalization.mjs';
import { queryWithTimeout as _sharedQueryWithTimeout } from '../utils/queryWithTimeout.mjs';
import { processRatingNormalization as _processRatingNormalization } from './queueTaskProcessorRating.mjs';
import { resolveSourceLibraryName as _resolveSourceLibraryName, processMetadataEnrichmentTask as _processMetadataEnrichmentTask } from './queueTaskProcessorEnrichment.mjs';
import { rebuildImageIndexes as _rebuildImageIndexes } from './queueTaskProcessorIndexing.mjs';
import { QUEUE_TASK_FAILURE_REASON_IDS } from './queueTaskFailureReason.mjs';
import { ClassificationMetadataFailure, classificationMetadataFailureReason, classificationMetadataFailureLogFields } from './classificationMetadataFailure.mjs';
import { QueueClaimWriteError } from './queueClaimWriteGuard.mjs';
import {
    isRetryLineageSource, RetryLineageRefusal, RETRY_LINEAGE_REFUSED, RetryLineageAlreadyCompleted,
} from './classificationRetryLineageContract.mjs';
import { runOllamaTaskScope } from './ollamaTaskScope.mjs';
import { runDatabaseOperation } from '../utils/databaseOperationContext.mjs';
import { createOmdbSslRecovery } from './omdbSslRecovery.mjs';
import { omdbRecentLookup } from './omdbRecentLookup.mjs';
import { imageIndexFailureLogFields } from '../utils/imageIndexResultProtocol.mjs';
import {
    buildClassificationDestinationSummary,
} from './classificationResultOutcomeSummary.mjs';
import {
    POLICY_REQUEST_IMPORT_DESTINATION_ADMISSION_STATUS_IDS,
    policyRequestImportDestinationAdmissionService,
} from './policyRequestImportDestinationAdmission.mjs';

function parseEnvMs(envValue, defaultValue) {
    const parsed = Number.parseInt(envValue || '', 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : defaultValue;
}

export class QueueTaskProcessorService {
    constructor(deps = {}) {
        this.db = deps.db;
        this.logger = deps.logger;
        this.classificationService = deps.classificationService;
        this.omdbService = deps.omdbService;
        this.tmdbService = deps.tmdbService;
        this.completeTask = deps.completeTask || (async () => {});
        this.failTask = deps.failTask || (async () => {});
        this.indexMaintenance = deps.indexMaintenance;
        this.createEnrichmentWriteSession = deps.createEnrichmentWriteSession;
        this.policyRequestImportDestinationAdmissionService =
            deps.policyRequestImportDestinationAdmissionService || policyRequestImportDestinationAdmissionService;
        this.ratingNormalizer = deps.ratingNormalizer || ratingNormalizer;
        this.metadataEnrichment = deps.metadataEnrichment || metadataEnrichment;
        this.enrichmentItemStateService = deps.enrichmentItemStateService || new EnrichmentItemStateService({
            db: this.db,
            logger: this.logger
        });
        this.queryWithTimeout = deps.queryWithTimeout || ((sql, params, ms) => _sharedQueryWithTimeout(this.db, sql, params, ms));
        this.omdbLimitHit = false;
        this.lastOmdbCircuitWarnAt = 0;
        this.lastOmdbSslWarnAt = 0;
        this.omdbSslBlockedUntil = 0;
        this.lastOmdbSslProbeAt = 0;
        this.omdbSslRecoveryEpoch = 0;
        this.omdbSslRecoveryInFlight = false;
        this.omdbRecentLookup = deps.omdbRecentLookup || omdbRecentLookup;
        this.probeOmdbSslRecovery = deps.probeOmdbSslRecovery || createOmdbSslRecovery({
            db: this.db, recentLookup: this.omdbRecentLookup,
        });
        this.omdbCircuitWarnThrottleMs = deps.omdbCircuitWarnThrottleMs || 60_000;
        this.omdbSslWarnThrottleMs = deps.omdbSslWarnThrottleMs || parseEnvMs(process.env.OMDB_SSL_WARN_THROTTLE_MS, 15 * 60 * 1000);
        this.omdbSslBlockMs = deps.omdbSslBlockMs || parseEnvMs(process.env.OMDB_SSL_BLOCK_MS, 15 * 60 * 1000);
        this.omdbSslRecoveryProbeMs = deps.omdbSslRecoveryProbeMs || parseEnvMs(process.env.OMDB_SSL_RECOVERY_PROBE_MS, 60 * 1000);
        this.queueOmdbEnrichmentService = deps.queueOmdbEnrichmentService || new QueueOmdbEnrichmentService({
            db: this.db,
            logger: this.logger,
            omdbService: this.omdbService,
            queryWithTimeout: (...args) => this.queryWithTimeout(...args),
            isOmdbSslBlocked: (...args) => this.isOmdbSslBlocked(...args),
            getRuntimeState: () => ({
                omdbLimitHit: this.omdbLimitHit,
                lastOmdbCircuitWarnAt: this.lastOmdbCircuitWarnAt,
                lastOmdbSslWarnAt: this.lastOmdbSslWarnAt,
                omdbSslBlockedUntil: this.omdbSslBlockedUntil,
            }),
            setRuntimeState: (patch) => {
                if (Object.prototype.hasOwnProperty.call(patch, 'omdbLimitHit')) {
                    this.omdbLimitHit = patch.omdbLimitHit;
                }
                if (Object.prototype.hasOwnProperty.call(patch, 'lastOmdbCircuitWarnAt')) {
                    this.lastOmdbCircuitWarnAt = patch.lastOmdbCircuitWarnAt;
                }
                if (Object.prototype.hasOwnProperty.call(patch, 'lastOmdbSslWarnAt')) {
                    this.lastOmdbSslWarnAt = patch.lastOmdbSslWarnAt;
                }
                if (Object.prototype.hasOwnProperty.call(patch, 'omdbSslBlockedUntil')) {
                    this.omdbRecentLookup.invalidate();
                    this.omdbSslRecoveryEpoch += 1;
                    this.omdbSslBlockedUntil = patch.omdbSslBlockedUntil;
                }
            },
            omdbCircuitWarnThrottleMs: this.omdbCircuitWarnThrottleMs,
            omdbSslWarnThrottleMs: this.omdbSslWarnThrottleMs,
            omdbSslBlockMs: this.omdbSslBlockMs,
        });
        this.queueWebSearchEnrichmentService = deps.queueWebSearchEnrichmentService
            || new QueueWebSearchEnrichmentService({
            logger: this.logger,
        });
        this.queueTmdbResolutionService = deps.queueTmdbResolutionService || new QueueTmdbResolutionService({
            logger: this.logger,
            tmdbService: this.tmdbService,
            queryWithTimeout: (...args) => this.queryWithTimeout(...args),
        });
        this.queueInventoryTmdbEnrichmentService = deps.queueInventoryTmdbEnrichmentService || new QueueInventoryTmdbEnrichmentService({
            tmdbService: this.tmdbService, logger: this.logger,
        });
        this.queueClassificationHistoryService = deps.queueClassificationHistoryService || new QueueClassificationHistoryService({
            db: this.db,
            logger: this.logger,
        });
    }

    async resolveSourceLibraryName(sourceLibraryId, sourceLibraryName, taskContext) {
        return _resolveSourceLibraryName(sourceLibraryId, sourceLibraryName, taskContext, { db: this.db, logger: this.logger });
    }

    async processRatingNormalization(task) {
        return _processRatingNormalization(task, {
            db: this.db,
            logger: this.logger,
            completeTask: (...args) => this.completeTask(...args),
            ratingNormalizer: this.ratingNormalizer
        });
    }

    async processClassificationTask(task) {
        const payload = parsePayload(task.payload);
        const retry = isRetryLineageSource(task.source);
        const classificationPayload = { ...payload, taskId: task.id };
        const result = retry
            ? await this.classificationService.classifyQueueTask(task, classificationPayload, { checkMediaType: true })
            : requireRequestIdentity(payload).mediaType
                ? await this.classificationService.classifyQueueTask(task, classificationPayload)
                : { success: true, skipped: true, reason: 'unsupported_media_type' };
        if (result.skipped && result.reason === 'unsupported_media_type') {
            if (await this.completeTask(task.id, result, task.claim_token) === false) return;
            if (task.webhook_log_id) await this.db.query(
                "UPDATE webhook_log SET processing_status = 'skipped' WHERE id = $1",
                [task.webhook_log_id],
            );
            return;
        }
        const requestDestinationAdmission = this.policyRequestImportDestinationAdmissionService.build({
            task,
            classification: result,
            queueQuestionReduction: result.runtimeQueueQuestionReduction,
        });
        const completedResult = requestDestinationAdmission.statusId ===
            POLICY_REQUEST_IMPORT_DESTINATION_ADMISSION_STATUS_IDS.NOT_APPLICABLE
            ? result
            : {
                ...result,
                requestDestinationAdmission,
            };
        if (await this.completeTask(task.id, completedResult, task.claim_token) === false) return;
        if (retry && result.recovered) return;

        if (payload.itemId && result.bestMatch) {
            const newMetadata = {
                content_analysis: {
                    type: result.bestMatch.type,
                    confidence: result.bestMatch.confidence,
                    detected_at: new Date().toISOString()
                }
            };

            await this.queryWithTimeout(
                `UPDATE media_server_items 
                 SET metadata = metadata || $1::jsonb
                 WHERE id = $2`,
                [JSON.stringify(newMetadata), payload.itemId]
            );
        }

        if (task.webhook_log_id) {
            const destination = buildClassificationDestinationSummary(result);
            await this.db.query(
                `UPDATE webhook_log SET processing_status = 'completed', 
   routed_to_library = $2, processing_time_ms = EXTRACT(EPOCH FROM (NOW() - $3)) * 1000
   WHERE id = $1`,
                [task.webhook_log_id, destination.libraryName, task.started_at]
            );
        }
    }

    async processMetadataEnrichmentTask(task) {
        return _processMetadataEnrichmentTask(task, {
            db: this.db,
            logger: this.logger,
            metadataEnrichment: this.metadataEnrichment,
            enrichmentItemStateService: this.enrichmentItemStateService,
            resolveSourceLibraryName: (...args) => this.resolveSourceLibraryName(...args),
            queueOmdbEnrichmentService: this.queueOmdbEnrichmentService,
            queueWebSearchEnrichmentService: this.queueWebSearchEnrichmentService,
            queueTmdbResolutionService: this.queueTmdbResolutionService,
            queueInventoryTmdbEnrichmentService: this.queueInventoryTmdbEnrichmentService,
            queueClassificationHistoryService: this.queueClassificationHistoryService,
            createWriteSession: this.createEnrichmentWriteSession,
        });
    }

    async rebuildImageIndexes(task) {
        return _rebuildImageIndexes(task, {
            db: this.db,
            logger: this.logger,
            maintenance: this.indexMaintenance,
        });
    }

    async processTask(task) {
        return runDatabaseOperation(`queue:${task?.task_type}`, () => runOllamaTaskScope(task, async () => {
            this.logger.info('Processing task', { taskId: task.id, taskType: task.task_type });

            try {
                switch (task.task_type) {
                    case 'classification':
                        await this.processClassificationTask(task);
                        break;

                    case 'metadata_enrichment':
                        await this.processMetadataEnrichmentTask(task);
                        break;

                    case 'rating_normalization':
                        await this.processRatingNormalization(task);
                        break;

                    case 'rebuild_hnsw_index':
                        await this.rebuildImageIndexes(task);
                        break;

                    default:
                        this.logger.warn('Unknown task type', { taskType: task.task_type });
                        await this.failTask(
                            task.id,
                            QUEUE_TASK_FAILURE_REASON_IDS.UNKNOWN_TASK_TYPE,
                            task.attempts,
                            task.max_attempts,
                            task.claim_token,
                        );
                }
            } catch (error) {
                if (error instanceof RetryLineageAlreadyCompleted) return;
                if (error instanceof QueueClaimWriteError && error.reason === 'queue_claim_not_owned') {
                    this.logger.debug('Stale task result discarded; queue claim is no longer owned', {
                        taskId: task.id, reasonCode: error.reason,
                    });
                    return;
                }
                const lineageRefused = task.task_type === 'classification' && error instanceof RetryLineageRefusal;
                const failureReason = (lineageRefused && RETRY_LINEAGE_REFUSED)
                    || (task.task_type === 'classification' && classificationMetadataFailureReason(error))
                    || QUEUE_TASK_FAILURE_REASON_IDS.PROCESSING_FAILED;
                this.logger.error('Task processing failed', {
                    taskId: task.id,
                    taskType: task.task_type,
                    reasonCode: failureReason,
                    ...(task.task_type === 'classification' ? classificationMetadataFailureLogFields(error) : {}),
                    ...(task.task_type === 'rebuild_hnsw_index' ? imageIndexFailureLogFields(error) : {}),
                });
                const acknowledged = await this.failTask(
                    task.id,
                    failureReason,
                    task.attempts,
                    task.max_attempts,
                    task.claim_token,
                    ...(lineageRefused || error instanceof ClassificationMetadataFailure ? [error] : []),
                );
                if (acknowledged === false || lineageRefused) return;

                if (task.task_type === 'metadata_enrichment') {
                    const payload = parsePayload(task.payload);
                    if (payload?.itemId) {
                        await this.enrichmentItemStateService.syncItemState(payload.itemId);
                    }
                }

                if (task.webhook_log_id) {
                    await this.db.query(
                        `UPDATE webhook_log SET processing_status = 'failed', error_message = $2 WHERE id = $1`,
                        [task.webhook_log_id, failureReason]
                    );
                }
            }
        }));
    }

    async isOmdbSslBlocked(config) {
        const now = Date.now();

        if (this.omdbSslBlockedUntil === 0 || now >= this.omdbSslBlockedUntil) {
            return false;
        }

        if (this.omdbSslRecoveryInFlight || (now - this.lastOmdbSslProbeAt) < this.omdbSslRecoveryProbeMs) {
            return true;
        }

        this.lastOmdbSslProbeAt = now;
        this.omdbSslRecoveryInFlight = true;
        const epoch = this.omdbSslRecoveryEpoch;
        const blockedUntil = this.omdbSslBlockedUntil;

        try {
            const result = await this.probeOmdbSslRecovery(config);
            if (epoch !== this.omdbSslRecoveryEpoch || blockedUntil !== this.omdbSslBlockedUntil) return true;
            if (result.status === 'recovered') {
                this.omdbSslBlockedUntil = 0;
                this.lastOmdbSslWarnAt = 0;
                this.logger.info('OMDb SSL recovery detected; resuming OMDb enrichment');
                return false;
            }

            if (result.status === 'ssl_error') {
                this.omdbRecentLookup.invalidate();
                this.omdbSslBlockedUntil = now + this.omdbSslBlockMs;
                if ((now - this.lastOmdbSslWarnAt) >= this.omdbSslWarnThrottleMs) {
                    this.lastOmdbSslWarnAt = now;
                    this.logger.warn('OMDb SSL certificate issue persists; OMDb enrichment remains temporarily paused', {
                        reasonCode: 'certificate_validation_failed',
                    });
                } else {
                    this.logger.debug('OMDb SSL persistent warning suppressed');
                }
                return true;
            }
            this.logger.debug('OMDb SSL recovery remains pending', { reasonCode: result.code });
        } catch (_error) {
            this.logger.debug('OMDb SSL recovery remains pending', { reasonCode: 'probe_unavailable' });
        } finally {
            this.omdbSslRecoveryInFlight = false;
        }

        return true;
    }

    resetOmdbState() {
        this.omdbRecentLookup.invalidate();
        this.omdbSslRecoveryEpoch += 1;
        this.omdbLimitHit = false;
        this.lastOmdbCircuitWarnAt = 0;
        this.lastOmdbSslWarnAt = 0;
        this.omdbSslBlockedUntil = 0;
        this.lastOmdbSslProbeAt = 0;
    }
}
