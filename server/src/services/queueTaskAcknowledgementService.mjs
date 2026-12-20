/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { normalizeQueueTaskFailureReasonId, QUEUE_TASK_LOG_REASON_IDS } from './queueTaskFailureReason.mjs';
import { classificationMetadataFailureLogFields } from './classificationMetadataFailure.mjs';
import { observedRetryLineageRefusalCategory, RETRY_LINEAGE_REFUSED } from './classificationRetryLineageContract.mjs';
import { FAILED_TASK_ENDED_CODE_SQL, retryEndCtes } from './classificationRetrySourceOutcomeSql.mjs';

const RETRY_DELAYS = [30, 60, 120, 300, 600];
// Completing a task created from a History row links that row to the record the task saved, in the
// same statement. Never waits on the History row; a busy or unmatched row is settled by the daily check.
const COMPLETE_CLAIM_SQL = `WITH completed AS (
    UPDATE task_queue
    SET status = 'completed', completed_at = NOW(), visible_at = NULL,
        claim_token = NULL, payload = payload || $2
    WHERE id = $1 AND status = 'processing' AND claim_token = $3::uuid
    RETURNING id, task_type, attempts, created_at, source_classification_id, routing_classification_id,
      payload -> 'result' AS task_result
  ),
  retry_task_ends AS (
    SELECT id AS task_id, task_type::text AS task_type, 'completed'::text AS task_state,
      NULL::text AS reopen_state, NULL::text AS ended_code, created_at AS task_created_at,
      source_classification_id, routing_classification_id, task_result,
      'complete'::text AS resolution_mode, 'task_completion'::text AS resolved_by
    FROM completed
    WHERE task_type = 'classification' AND source_classification_id IS NOT NULL
  ),
  ${retryEndCtes({ lookup: 'typed', skipLocked: true })}
  SELECT completed.task_type, completed.attempts,
    (SELECT min(applied.outcome) FROM retry_end_applied applied) AS retry_source_outcome
  FROM completed`;
// A terminal failure settles the History row this task was created from, in the same statement:
// linked when the task's own evidence names the record it saved, otherwise reopened as before.
// RETURNING yields the new status and error_message; a scheduled retry has no ended_state.
const FAIL_CLAIM_SQL = `WITH lineage_claim AS MATERIALIZED (
    SELECT visible_at FROM task_queue
    WHERE $2 = 'task_retry_lineage_refused' AND id = $1 AND status = 'processing' AND claim_token = $3::uuid
    FOR UPDATE
  ),
  ended AS (
    UPDATE task_queue
    SET status = CASE WHEN $2 IN ('task_metadata_not_found', 'task_retry_lineage_refused') OR attempts + 1 >= max_attempts THEN 'failed' ELSE 'pending' END,
        error_message = $2, attempts = attempts + 1, claim_token = NULL, visible_at = NULL,
        retry_lineage_refusal_category = CASE WHEN task_type = 'classification' THEN $5::text END,
        completed_at = CASE WHEN $2 IN ('task_metadata_not_found', 'task_retry_lineage_refused') OR attempts + 1 >= max_attempts THEN NOW() ELSE NULL END,
        started_at = CASE WHEN $2 IN ('task_metadata_not_found', 'task_retry_lineage_refused') OR attempts + 1 >= max_attempts THEN started_at ELSE NULL END,
        next_retry_at = CASE WHEN $2 IN ('task_metadata_not_found', 'task_retry_lineage_refused') OR attempts + 1 >= max_attempts THEN next_retry_at
          ELSE NOW() + ($4::integer[])[LEAST(attempts + 1, 5)] * INTERVAL '1 second' END
    WHERE id = $1 AND status = 'processing' AND claim_token = $3::uuid
      AND ($2 <> 'task_retry_lineage_refused' OR EXISTS (
        SELECT 1 FROM lineage_claim WHERE clock_timestamp() < visible_at
      ))
    RETURNING id, task_type, attempts, max_attempts, status, source_classification_id, routing_classification_id,
      created_at, CASE WHEN status = 'failed' THEN 'failed' END AS ended_state, ${FAILED_TASK_ENDED_CODE_SQL} AS ended_code
  ),
  retry_task_ends AS (
    SELECT id AS task_id, task_type::text AS task_type, 'failed'::text AS task_state,
      'failed'::text AS reopen_state, ended_code, created_at AS task_created_at,
      source_classification_id, routing_classification_id, NULL::jsonb AS task_result,
      'end'::text AS resolution_mode, 'task_end'::text AS resolved_by
    FROM ended
    WHERE ended_state = 'failed' AND source_classification_id IS NOT NULL
  ),
  ${retryEndCtes({ lookup: 'typed', skipLocked: false })}
  SELECT task_type, attempts, max_attempts, status FROM ended`;
const CLAIM_TOKEN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const isQueueClaimToken = value => typeof value === 'string' && CLAIM_TOKEN.test(value);

/** No logging or receipts here: callers may include this write in a transaction. */
export async function completeQueueClaim(query, taskId, result, claimToken) {
  if (!isQueueClaimToken(claimToken)) return null;
  const update = await query(`UPDATE task_queue
    SET status = 'completed', completed_at = NOW(), visible_at = NULL,
        claim_token = NULL, payload = payload || $2
    WHERE id = $1 AND status = 'processing' AND claim_token = $3::uuid
    RETURNING task_type, attempts`, [taskId, JSON.stringify({ result }), claimToken]);
  return update.rows?.[0] ?? null;
}

/** A task ID is not ownership. Never recover a missing token by reading the row. */
export class QueueTaskAcknowledgementService {
  constructor({ db, logger, receiptService }) {
    this.db = db;
    this.logger = logger;
    this.receiptService = receiptService;
  }

  rejected(taskId) {
    this.logger.debug('Queue acknowledgement ignored; claim is no longer owned', {
      taskId, reasonCode: 'queue_claim_not_owned',
    });
    return false;
  }

  async complete(taskId, result, claimToken) {
    if (!isQueueClaimToken(claimToken)) return this.rejected(taskId);
    try {
      let row;
      try {
        const update = await this.db.query(COMPLETE_CLAIM_SQL, [taskId, JSON.stringify({ result }), claimToken]);
        row = update.rows?.[0] ?? null;
      } catch {
        // The combined statement changed nothing. Complete the task alone; the daily check settles its source.
        this.logger.warn('Task completion deferred its source record update', {
          taskId, reasonCode: 'retry_source_link_deferred',
        });
        row = await completeQueueClaim((...args) => this.db.query(...args), taskId, result, claimToken);
      }
      if (!row) return this.rejected(taskId);
      if (row.task_type === 'classification') await this.receiptService.recordTerminal(taskId, 'completed', row.attempts);
      this.logger.info('Task completed', { taskId });
      return true;
    } catch {
      this.logger.error('Failed to complete task', { taskId, reasonCode: QUEUE_TASK_LOG_REASON_IDS.COMPLETE_FAILED });
      return false;
    }
  }

  async fail(taskId, failureReasonId, claimToken, observedFailure) {
    if (!isQueueClaimToken(claimToken)) return this.rejected(taskId);
    const reason = normalizeQueueTaskFailureReasonId(failureReasonId);
    const category = reason === RETRY_LINEAGE_REFUSED ? observedRetryLineageRefusalCategory(observedFailure) : null;
    try {
      // Attempt budget is authoritative in the row, not in an old worker's copy.
      const update = await this.db.query(FAIL_CLAIM_SQL, [taskId, reason, claimToken, RETRY_DELAYS, category]);
      const row = update.rows?.[0];
      if (!row) return this.rejected(taskId);
      const terminal = row.status === 'failed';
      if (row.task_type === 'classification') await this.receiptService.recordTerminal(
        taskId, terminal ? 'failed' : 'retry_scheduled', row.attempts, reason);
      this.logger[terminal ? 'error' : 'warn'](terminal ? 'Task stopped; automatic queue retries ended' : 'Task scheduled for retry', {
        ...(row.task_type === 'classification' ? classificationMetadataFailureLogFields(observedFailure) : {}),
        taskId, attempts: row.attempts, maxAttempts: row.max_attempts, reasonCode: reason,
        retryOutcome: terminal ? 'stopped' : 'scheduled',
        retryStopReason: !terminal ? null
          : { task_metadata_not_found: 'metadata_not_found', task_retry_lineage_refused: 'retry_lineage_refused' }[reason]
            ?? 'attempt_budget_exhausted',
      });
      return true;
    } catch {
      this.logger.error('Failed to update task status', { taskId, reasonCode: QUEUE_TASK_LOG_REASON_IDS.STATUS_UPDATE_FAILED });
      return false;
    }
  }
}

/** Release only a specific received claim, including AI wait and shutdown paths. */
export async function releaseQueueClaim(db, task, reason = null) {
  if (!isQueueClaimToken(task?.claim_token)) return false;
  const update = await db.query(`UPDATE task_queue
    SET status = 'pending', started_at = NULL, visible_at = NULL, claim_token = NULL,
        error_message = COALESCE($3::text, error_message)
    WHERE id = $1 AND status = 'processing' AND claim_token = $2::uuid RETURNING id`,
  [task.id, task.claim_token, reason]);
  return update.rows?.length === 1;
}
