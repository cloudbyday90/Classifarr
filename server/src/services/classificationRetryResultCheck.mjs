/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
// Settles History rows whose re-run task ended or is gone without settling them: completions from
// earlier versions, busy rows at completion, tasks that saved a record and then failed. Bounded,
// idempotent, never touches a live task. Saves a count-only result for the Command Center.
import * as defaultDb from '../config/database.mjs';
import { createLogger } from '../utils/logger.mjs';
import {
  FAILED_TASK_ENDED_CODE_SQL,
  OPEN_RETRY_HANDOFF_SQL,
  RETRY_HANDOFF_TASK_ID_SQL,
  RETRY_HANDOFF_TASK_TEXT_SQL,
  retryEndCtes,
} from './classificationRetrySourceOutcomeSql.mjs';
import { recordRetryResultCheckProgress } from './retryResultCheckProgress.mjs';

export const RETRY_RESULT_CHECK_LIMITS = Object.freeze({ batchSize: 100, maxBatches: 20, budgetMs: 30_000 });

// No locks. Superseded rows already read "Replaced by newer record". Live tasks are never selected.
// The open hand-offs come from idx_classification_history_retry_handoff_task.
export const RETRY_RESULT_CHECK_CANDIDATES_SQL = `WITH open_handoffs AS MATERIALIZED (
    SELECT history.id, ${RETRY_HANDOFF_TASK_ID_SQL} AS task_id
    FROM classification_history history
    WHERE ${OPEN_RETRY_HANDOFF_SQL}
      AND jsonb_typeof(history.metadata) = 'object'
      AND history.clarification_status IS DISTINCT FROM 'superseded'
      AND NOT COALESCE(history.metadata #>> '{retry_task_resolution,task_id}' = ${RETRY_HANDOFF_TASK_TEXT_SQL}, false)
      AND history.id > $1::bigint
  )
  SELECT open_handoffs.id::text AS source_id, open_handoffs.task_id::text AS task_id,
    task.id IS NOT NULL AS task_present
  FROM open_handoffs
  LEFT JOIN task_queue task ON task.id = open_handoffs.task_id
  WHERE open_handoffs.task_id IS NOT NULL
    AND (task.id IS NULL OR (task.task_type = 'classification'
      AND task.status IN ('completed', 'failed', 'cancelled')
      AND (task.source_classification_id IS NULL OR task.source_classification_id = open_handoffs.id)))
  ORDER BY open_handoffs.id
  LIMIT $2`;

// Task before History. A task that is busy or no longer terminal is deferred to the next run.
export const RETRY_RESULT_CHECK_LOCK_SQL = `SELECT id::text AS task_id FROM task_queue
  WHERE id = ANY($1::bigint[]) AND task_type = 'classification'
    AND status IN ('completed', 'failed', 'cancelled')
  ORDER BY id
  FOR SHARE SKIP LOCKED`;

// $1 locked present task IDs, $2 task IDs gone at selection, $3 the selected source row IDs.
export const RETRY_RESULT_CHECK_SETTLE_SQL = `WITH retry_task_ends AS (
    SELECT task.id AS task_id, task.task_type::text AS task_type, task.status::text AS task_state,
      CASE WHEN task.status IN ('failed', 'cancelled') THEN task.status::text END AS reopen_state,
      CASE task.status WHEN 'cancelled' THEN 'task_cancelled'
        WHEN 'failed' THEN ${FAILED_TASK_ENDED_CODE_SQL.replaceAll('error_message', 'task.error_message')} END AS ended_code,
      task.created_at AS task_created_at, task.source_classification_id, task.routing_classification_id,
      CASE WHEN task.status = 'completed' THEN task.payload -> 'result' END AS task_result,
      'settle'::text AS resolution_mode, 'scheduled_check'::text AS resolved_by
    FROM task_queue task
    WHERE task.id = ANY($1::bigint[]) AND task.task_type = 'classification'
      AND task.status IN ('completed', 'failed', 'cancelled')
    UNION ALL
    SELECT removed.id, 'classification'::text, 'removed'::text, NULL::text, NULL::text,
      NULL::timestamp, NULL::bigint, NULL::bigint, NULL::jsonb, 'settle'::text, 'scheduled_check'::text
    FROM unnest($2::bigint[]) AS removed(id)
    WHERE NOT EXISTS (SELECT 1 FROM task_queue present WHERE present.id = removed.id)
  ),
  ${retryEndCtes({ lookup: 'selected', skipLocked: true })}
  SELECT outcome, count(*)::integer AS count FROM retry_end_applied GROUP BY outcome`;

const COUNT_KEYS = Object.freeze({
  linked: 'linked', no_record: 'noRecord', not_linked: 'notLinked', reopened: 'reopened',
});
const emptyCounts = () => ({ linked: 0, noRecord: 0, notLinked: 0, reopened: 0 });

export class ClassificationRetryResultCheck {
  constructor({
    db = defaultDb,
    logger = createLogger('ClassificationRetryResultCheck'),
    recordProgress = summary => recordRetryResultCheckProgress(db, summary),
    now = Date.now,
    limits = RETRY_RESULT_CHECK_LIMITS,
  } = {}) {
    Object.assign(this, { db, logger, recordProgress, now, limits });
  }

  async runBatch(cursor) {
    return this.db.withTransaction(async client => {
      await client.query("SET LOCAL statement_timeout = '10s'");
      await client.query("SET LOCAL lock_timeout = '1s'");
      await client.query("SET LOCAL idle_in_transaction_session_timeout = '10s'");
      await client.query("SET LOCAL transaction_timeout = '15s'");
      const { rows } = await client.query(RETRY_RESULT_CHECK_CANDIDATES_SQL, [cursor, this.limits.batchSize]);
      const counts = emptyCounts();
      if (rows.length === 0) return { selected: 0, counts, cursor, full: false };
      // IDs stay decimal text end to end; PostgreSQL casts them back to bigint.
      const present = [...new Set(rows.filter(row => row.task_present === true).map(row => row.task_id))];
      const removed = [...new Set(rows.filter(row => row.task_present !== true).map(row => row.task_id))];
      const locked = present.length === 0 ? []
        : (await client.query(RETRY_RESULT_CHECK_LOCK_SQL, [present])).rows.map(row => row.task_id);
      // Only the rows selected above are settled, never another row that anchors the same task.
      const sources = rows.map(row => row.source_id);
      const settled = await client.query(RETRY_RESULT_CHECK_SETTLE_SQL, [locked, removed, sources]);
      for (const row of settled.rows) {
        if (Object.hasOwn(COUNT_KEYS, row.outcome)) counts[COUNT_KEYS[row.outcome]] += Number(row.count) || 0;
      }
      return {
        selected: rows.length, counts, cursor: rows.at(-1).source_id, full: rows.length === this.limits.batchSize,
      };
    });
  }

  async run() {
    const summary = { outcomeId: 'failed', selected: 0, linked: 0, noRecord: 0, notLinked: 0, reopened: 0, deferred: 0 };
    const startedAt = this.now();
    let cursor = '0';
    let batches = 0;
    let remaining = false;
    try {
      for (;;) {
        const batch = await this.runBatch(cursor);
        batches += 1;
        const applied = Object.values(batch.counts).reduce((sum, value) => sum + value, 0);
        summary.selected += batch.selected;
        for (const key of Object.keys(batch.counts)) summary[key] += batch.counts[key];
        summary.deferred += Math.max(batch.selected - applied, 0);
        cursor = batch.cursor;
        if (!batch.full) break;
        if (batches >= this.limits.maxBatches || this.now() - startedAt >= this.limits.budgetMs) {
          remaining = true;
          break;
        }
      }
      summary.outcomeId = summary.selected === 0 ? 'no_candidates' : remaining ? 'more_remaining' : 'completed';
      this.logger.info('Re-run result check finished', { ...summary });
    } catch {
      summary.outcomeId = summary.selected > 0 ? 'partial_failure' : 'failed';
      this.logger.warn('Re-run result check stopped early', { reasonCode: 'retry_result_check_failed' });
    } finally {
      try {
        await this.recordProgress(summary);
      } catch {
        this.logger.warn('Re-run result check result could not be saved', {
          reasonCode: 'retry_result_check_progress_write_failed',
        });
      }
    }
    return summary;
  }
}
