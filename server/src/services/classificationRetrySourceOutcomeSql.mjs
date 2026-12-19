/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
// A task created from a History row owns that row's open state. When the task ends without
// a result, reopen the row in the same statement; when it is revived, restore the handoff.
// Fixed module-owned SQL: callers compose these constants at module scope, never with input.

export const RETRY_TASK_OUTCOME_VERSION = 'classification.retry_task_outcome.v1';

/** Composed into a RETURNING list for updated/deleted failed tasks; never exposes free text. */
export const FAILED_TASK_ENDED_CODE_SQL =
  "CASE WHEN error_message ~ '^task_[a-z0-9_]{1,100}$' THEN error_message ELSE 'task_processing_failed' END";

/** Requires CTE ended(id, task_type, source_classification_id, created_at, ended_state, ended_code). */
export const REOPEN_ENDED_RETRY_SOURCES_CTE = `reopened_retry_sources AS (
  UPDATE classification_history history
  SET status = 'failed',
      pending_reason = CASE ended.ended_state
        WHEN 'cancelled' THEN 'The classification task for this item was cancelled before it saved a result.'
        WHEN 'dismissed' THEN 'The failed classification task for this item was dismissed before it saved a result.'
        ELSE 'The classification task for this item stopped before it saved a result.' END,
      metadata = jsonb_set(history.metadata, '{retry_task_outcome}', jsonb_build_object(
        'version', '${RETRY_TASK_OUTCOME_VERSION}', 'task_id', ended.id::text,
        'state', ended.ended_state, 'code', ended.ended_code, 'ended_at', NOW()), true)
  FROM ended
  WHERE ended.ended_state IN ('failed', 'cancelled', 'dismissed')
    AND ended.task_type = 'classification'
    AND ended.source_classification_id IS NOT NULL
    AND history.id = ended.source_classification_id
    AND history.status = 'reclassified'
    AND jsonb_typeof(history.metadata) = 'object'
    AND history.metadata #>> '{classification_details,outcome_link,type}' = 'retried'
    AND history.metadata #>> '{classification_details,outcome_link,replacement_task_id}' = ended.id::text
    AND COALESCE(history.metadata #> '{classification_details,outcome_link,replacement_classification_id}',
      'null'::jsonb) = 'null'::jsonb
    AND NOT (history.tmdb_id > 0 AND EXISTS (SELECT 1 FROM classification_history newer
      WHERE newer.tmdb_id = history.tmdb_id AND newer.media_type = history.media_type
        AND newer.id <> history.id AND newer.created_at >= ended.created_at))
    AND NOT (COALESCE(history.tmdb_id, 0) <= 0 AND history.pending_identity_key IS NOT NULL
      AND EXISTS (SELECT 1 FROM classification_history newer
        WHERE newer.pending_identity_key = history.pending_identity_key
          AND newer.id <> history.id AND newer.created_at >= ended.created_at))
  RETURNING history.id
)`;

/** Requires CTE revived(id, task_type, source_classification_id). */
export const RESTORE_REVIVED_RETRY_SOURCES_CTE = `restored_retry_sources AS (
  UPDATE classification_history history
  SET status = 'reclassified', pending_reason = NULL,
      metadata = history.metadata - 'retry_task_outcome'
  FROM revived
  WHERE revived.task_type = 'classification'
    AND revived.source_classification_id IS NOT NULL
    AND history.id = revived.source_classification_id
    AND history.status = 'failed'
    AND jsonb_typeof(history.metadata) = 'object'
    AND history.metadata #>> '{retry_task_outcome,task_id}' = revived.id::text
    AND history.metadata #>> '{classification_details,outcome_link,replacement_task_id}' = revived.id::text
  RETURNING history.id
)`;
