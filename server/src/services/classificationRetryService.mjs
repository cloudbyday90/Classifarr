/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * Transactional retry service for pending decisions and eligible exhausted AI failures.
 */

import * as db from '../config/database.mjs';
import { createLogger } from '../utils/logger.mjs';
import { ValidationError } from '../utils/appError.mjs';
import { classificationOutcomeService } from './classificationOutcomeService.mjs';
import { ClassificationRetryFollowupService } from './classificationRetryFollowupService.mjs';
import { ClassificationRetryStateService } from './classificationRetryStateService.mjs';
import * as classificationRetryPayloads from '../utils/classificationRetryPayloads.mjs';
import { parseRetryTargetId, RETRY_TARGET_ID_VALIDATION_MESSAGE } from './classificationRetryTargetIds.mjs';
import { prepareRetryLineageProof, saveRetryLineageProof } from './classificationRetryLineageRepository.mjs';
import { requireRetryLineage } from './classificationRetryLineageContract.mjs';
import { AUTOMATIC_RECOVERY_TASK_SOURCE, AUTOMATIC_RECOVERY_MAX_RETRIES } from './automaticClassificationRecoveryPolicy.mjs';
import {
  getClassificationRetryEligibility,
  MANUAL_RETRY_TASK_SOURCE,
  SCHEDULER_RETRY_TASK_SOURCE,
  STALE_DECISION_RERUN_TASK_SOURCE,
} from './classificationRetryEligibility.mjs';

const logger = createLogger('ClassificationRetryService');

const MAX_BATCH_SIZE = 100;
const RETRY_ROUTE = '/api/classification/retry';
const DEFAULT_RETRY_TASK_SOURCE = MANUAL_RETRY_TASK_SOURCE;
const DEFAULT_RETRY_FOLLOWUP_SOURCE = 'manual_retry_followup';
const DEFAULT_INELIGIBLE_RETRY_REASON_CODE = 'retry_eligibility_not_met';
const RETRY_REASON_CODE_PATTERN = /^[a-z0-9_]{1,120}$/;
// Background admissions with a caller-owned check take the identity lock before the row lock.
const IDENTITY_LOCKED_RETRY_SOURCES = new Set([
  AUTOMATIC_RECOVERY_TASK_SOURCE, SCHEDULER_RETRY_TASK_SOURCE, STALE_DECISION_RERUN_TASK_SOURCE,
]);

function normalizeEligibilityResult(value) {
  if (value?.eligible === true) {
    return { eligible: true, reasonCode: null };
  }

  const reasonCode = typeof value?.reasonCode === 'string' &&
    RETRY_REASON_CODE_PATTERN.test(value.reasonCode)
    ? value.reasonCode
    : DEFAULT_INELIGIBLE_RETRY_REASON_CODE;
  return { eligible: false, reasonCode };
}

export class ClassificationRetryService {
  constructor(deps = {}) {
    this.db = deps.db || db;
    this.logger = deps.logger || logger;
    this.followupService = deps.followupService || new ClassificationRetryFollowupService();
    this.stateService = deps.stateService || new ClassificationRetryStateService();
    this.classificationRetryPayloads = deps.classificationRetryPayloads || classificationRetryPayloads;
  }

  normalizeIds(rawIds) {
    if (!Array.isArray(rawIds)) {
      return { error: 'classificationIds must be an array', ids: [] };
    }
    if (rawIds.length === 0) {
      return { error: 'classificationIds must contain at least one id', ids: [] };
    }
    if (rawIds.length > MAX_BATCH_SIZE) {
      return { error: `classificationIds exceeds maximum batch size (${MAX_BATCH_SIZE})`, ids: [] };
    }

    const deduped = [];
    const seen = new Set();

    for (const rawId of rawIds) {
      const id = parseRetryTargetId(rawId);
      if (id === null) return { error: RETRY_TARGET_ID_VALIDATION_MESSAGE, ids: [] };
      if (!seen.has(id)) {
        seen.add(id);
        deduped.push(id);
      }
    }

    return { error: null, ids: deduped };
  }

  async retryClassifications({
    classificationIds,
    actor = 'admin',
    correlationId = null,
    taskSource = DEFAULT_RETRY_TASK_SOURCE,
    metadataEnrichmentSource = DEFAULT_RETRY_FOLLOWUP_SOURCE,
    route = RETRY_ROUTE,
    retryEligibilityCheck = null,
    retryReceiptRecorder = null,
  } = {}) {
    const normalized = this.normalizeIds(classificationIds);
    if (normalized.error) {
      throw new ValidationError(normalized.error);
    }

    const ids = normalized.ids;
    const startedAt = Date.now();
    const results = [];

    this.logger.info('Classification retry requested', {
      correlationId,
      actor,
      batchSize: ids.length,
      route,
      result: 'request_accepted'
    });

    for (const classificationId of ids) {
      const itemResult = await this.retrySingle({
        classificationId,
        actor,
        correlationId,
        taskSource,
        metadataEnrichmentSource,
        route,
        retryEligibilityCheck,
        retryReceiptRecorder,
      });
      results.push(itemResult);
    }

    const queued = results.filter((row) => row.queued === true).length;
    const skipped = results.filter((row) => row.skipped === true).length;
    const failed = results.filter((row) => row.failed === true).length;

    this.logger.info('Classification retry batch completed', {
      correlationId,
      actor,
      route,
      batchSize: ids.length,
      queued,
      skipped,
      failed,
      result: 'batch_completed',
      durationMs: Date.now() - startedAt
    });

    return {
      correlationId,
      requested: ids.length,
      queued,
      skipped,
      failed,
      results
    };
  }

  async hasPendingClassificationTask(client, identity) {
    return this.stateService.hasPendingClassificationTask(client, identity);
  }

  async resolveMediaItemId(client, metadata, identity) {
    return this.stateService.resolveMediaItemId(client, metadata, identity);
  }

  async cleanupClassificationArtifacts(client, classificationId) {
    return this.stateService.cleanupClassificationArtifacts(client, classificationId);
  }

  async captureRetryLineage(client, classificationId) {
    return this.stateService.captureRetryLineage(client, classificationId);
  }

  async cleanupEnrichmentState(client, mediaItemId) {
    return this.stateService.cleanupEnrichmentState(client, mediaItemId);
  }

  async retrySingle({
    classificationId,
    actor,
    correlationId,
    taskSource = DEFAULT_RETRY_TASK_SOURCE,
    metadataEnrichmentSource = DEFAULT_RETRY_FOLLOWUP_SOURCE,
    route = RETRY_ROUTE,
    retryEligibilityCheck = null,
    retryReceiptRecorder = null,
  }) {
    const baseResult = {
      classificationId,
      queued: false,
      skipped: false,
      failed: false,
      reasonCode: null,
      taskId: null,
      purgedLearning: false,
      enrichmentQueueRowsRemoved: 0,
      metadataEnrichmentTasksRemoved: 0,
      enrichmentMetadataReset: false,
      enrichmentCleanupSkipped: null,
      metadataEnrichmentQueued: false,
      metadataEnrichmentTaskId: null,
      metadataEnrichmentReason: null,
      oldClassificationId: classificationId,
      newClassificationId: null,
    };

    if (parseRetryTargetId(classificationId) === null) {
      return { ...baseResult, failed: true, reasonCode: 'retry_failed' };
    }

    try {
      const txResult = await this.db.withTransaction(async (client) => {
      if (taskSource === STALE_DECISION_RERUN_TASK_SOURCE) {
        // Bounded background admission: a busy row waits at most 1 s and retries on the next run.
        await client.query("SET LOCAL statement_timeout = '10s'");
        await client.query("SET LOCAL lock_timeout = '1s'");
      }
      const providerCheckedRetry = typeof retryEligibilityCheck === 'function' &&
        IDENTITY_LOCKED_RETRY_SOURCES.has(taskSource);
      let lockedIdentity = null;
      if (providerCheckedRetry) {
        const identityResult = await client.query(
          'SELECT pending_identity_key FROM classification_history WHERE id = $1', [classificationId],
        );
        lockedIdentity = identityResult.rows[0]?.pending_identity_key || null;
        if (lockedIdentity) {
          // Pending-decision replacement takes identity before row locks as well.
          await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [lockedIdentity]);
        }
      }

      const rowResult = await client.query(
        `SELECT id, tmdb_id, media_type, title, year, status, metadata, policy_question,
                retry_count, max_retries, method, library_id, retry_after,
                retry_failure_code, retry_exhausted_at, retry_recovery_attempts,
                pending_identity_key, recorded_at
         FROM classification_history
         WHERE id = $1
         FOR UPDATE`,
        [classificationId]
      );

      const row = rowResult.rows[0];
      if (!row) {
        this.logger.warn('Classification retry skipped: not found', {
          correlationId,
          actor,
          route,
          classificationId,
          result: 'skipped',
          reasonCode: 'not_found'
        });
        return { ...baseResult, skipped: true, reasonCode: 'not_found' };
      }
      if (providerCheckedRetry && (row.pending_identity_key || null) !== lockedIdentity) {
        return { ...baseResult, skipped: true, reasonCode: 'recovery_identity_changed' };
      }

      const retryEligibility = getClassificationRetryEligibility(row, taskSource);
      if (!retryEligibility.eligible) {
        this.logger.warn('Classification retry skipped: state ineligible', {
          correlationId,
          actor,
          route,
          classificationId,
          result: 'skipped',
          status: row.status,
          reasonCode: retryEligibility.reasonCode
        });
        return { ...baseResult, skipped: true, reasonCode: retryEligibility.reasonCode };
      }

      const {
        buildRetryIdentity,
        buildRetryPayload,
        safeParseJsonObject,
      } = this.classificationRetryPayloads;
      if (taskSource === AUTOMATIC_RECOVERY_TASK_SOURCE && typeof retryEligibilityCheck !== 'function') {
        return { ...baseResult, skipped: true, reasonCode: 'recovery_readiness_required' };
      }
      if (taskSource === STALE_DECISION_RERUN_TASK_SOURCE && typeof retryEligibilityCheck !== 'function') {
        return { ...baseResult, skipped: true, reasonCode: 'stale_rerun_check_required' };
      }
      const metadata = safeParseJsonObject(row.metadata, {});
      if (typeof retryEligibilityCheck === 'function') {
        const eligibility = normalizeEligibilityResult(await retryEligibilityCheck({
          classification: row,
          client,
        }));
        if (!eligibility.eligible) {
          this.logger.warn('Classification retry skipped: eligibility not met', {
            correlationId,
            actor,
            route,
            classificationId,
            result: 'skipped',
            reasonCode: eligibility.reasonCode,
          });
          return { ...baseResult, skipped: true, reasonCode: eligibility.reasonCode };
        }
      }
      const identity = buildRetryIdentity(row, metadata);
      const existingTask = await this.hasPendingClassificationTask(client, identity);
      if (existingTask) {
        this.logger.warn('Classification retry skipped: duplicate pending task', {
          correlationId,
          actor,
          route,
          classificationId,
          result: 'skipped',
          existingTaskId: existingTask.id,
          existingTaskStatus: existingTask.status,
          reasonCode: 'duplicate_pending_task'
        });
        return { ...baseResult, skipped: true, reasonCode: 'duplicate_pending_task' };
      }

      const mediaItemId = await this.resolveMediaItemId(client, metadata, identity);
      const retryLineage = await this.captureRetryLineage(client, classificationId);
      const retryMetadata = { ...metadata };
      delete retryMetadata.retry_lineage;
      if (retryLineage) retryMetadata.retry_lineage = {
        original_classification_id: classificationId,
        media_request_ids: retryLineage.requests.map(row => row.id),
        webhook_log_ids: retryLineage.webhooks.map(row => row.id),
      };

      const retryPayload = buildRetryPayload(row, retryMetadata, mediaItemId, {
        // Scheduled retries and stale re-runs keep their budget; explicit and bounded recovery start a cycle.
        resetRetryBudget: taskSource !== SCHEDULER_RETRY_TASK_SOURCE &&
          taskSource !== STALE_DECISION_RERUN_TASK_SOURCE,
      });
      if (taskSource === AUTOMATIC_RECOVERY_TASK_SOURCE) {
        retryPayload.max_retries = Math.min(retryPayload.max_retries, AUTOMATIC_RECOVERY_MAX_RETRIES);
      }
      const lineageProof = retryLineage ? prepareRetryLineageProof({
        row: { ...row, metadata }, references: retryLineage, taskSource, payload: retryPayload,
      }) : null;
      await this.cleanupClassificationArtifacts(client, classificationId);
      const enrichmentCleanup = await this.cleanupEnrichmentState(client, mediaItemId);

      const queueResult = await client.query(
        `INSERT INTO task_queue (task_type, payload, priority, source, max_attempts, classification_recovery_attempts,
                                 source_classification_id)
         VALUES ($1, $2::jsonb, $3, $4, $5, $6, $7)
         RETURNING id`,
        ['classification', JSON.stringify(retryPayload), 2, taskSource, 5,
          taskSource === MANUAL_RETRY_TASK_SOURCE ? 0
            : taskSource === AUTOMATIC_RECOVERY_TASK_SOURCE ? 1 : (row.retry_recovery_attempts ?? 0),
          classificationId]
      );
      const taskId = queueResult.rows[0]?.id || null;
      if (lineageProof) await saveRetryLineageProof(client, {
        sourceId: classificationId, taskId, proof: lineageProof,
      });

      if (typeof retryReceiptRecorder === 'function') {
        await retryReceiptRecorder({
          client,
          classificationId,
          retryTaskId: taskId,
          correlationId,
          taskSource,
        });
      }

      await client.query(
        `UPDATE classification_history
         SET status = 'reclassified',
             pending_reason = NULL,
             -- A new handoff supersedes any earlier ended-task marker and resolution note.
             metadata = CASE WHEN jsonb_typeof(metadata) = 'object'
               THEN metadata - 'retry_task_outcome' - 'retry_task_resolution' ELSE metadata END,
             retry_recovery_attempts = GREATEST(retry_recovery_attempts, $2)
         WHERE id = $1`,
        [classificationId, taskSource === AUTOMATIC_RECOVERY_TASK_SOURCE ? 1 : 0]
      );
      const outcome = await classificationOutcomeService.recordOutcome(classificationId, {
        type: 'retried',
        source: taskSource,
        actor,
        purged_learning: false,
        replacement_task_id: taskId,
        correlation_id: correlationId,
        route
      }, lineageProof ? { client, requireWrite: true } : { client });
      if (lineageProof) requireRetryLineage(outcome.updated === true);

      return {
        taskId,
        purgedLearning: false,
        enrichmentCleanup,
        mediaItemId,
        retryPayload,
        metadata,
      };
      }); // end withTransaction

      if (txResult.skipped) return txResult;

      const metadataEnrichmentResult = await this.followupService.enqueueMetadataEnrichmentTask({
        classificationId,
        mediaItemId: txResult.mediaItemId,
        retryPayload: txResult.retryPayload,
        metadata: txResult.metadata,
        actor,
        correlationId,
        metadataEnrichmentSource,
        route
      });

      this.logger.info('Classification retry queued', {
        correlationId,
        actor,
        route,
        classificationId,
        taskId: txResult.taskId,
        metadataEnrichmentTaskId: metadataEnrichmentResult.metadataEnrichmentTaskId,
        metadataEnrichmentQueued: metadataEnrichmentResult.metadataEnrichmentQueued,
        result: 'queued',
        reasonCode: 'queued'
      });

      return {
        ...baseResult,
        queued: true,
        reasonCode: 'queued',
        taskId: txResult.taskId,
        purgedLearning: txResult.purgedLearning,
        ...txResult.enrichmentCleanup,
        ...metadataEnrichmentResult
      };
      } catch {
      this.logger.error('Classification retry failed', {
        correlationId,
        actor,
        route,
        classificationId,
        result: 'failed',
        reasonCode: 'retry_failed',
      });

      return {
        ...baseResult,
        failed: true,
        reasonCode: 'retry_failed',
      };
    }
  }
}

export const classificationRetryService = new ClassificationRetryService();
