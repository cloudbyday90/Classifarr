-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0
-- Repair History rows left in the retired 'pending' status, then remove the status.
-- Startup migration: the runner owns the transaction; CONCURRENTLY is not valid here.
-- Rows are never deleted. Rules, in order: newer row for the item -> superseded; linked task live ->
-- retried hand-off; linked task failed/cancelled -> reopened failed; otherwise failed for an operator.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '300s';

-- Task rows before History rows, as in every propagation statement. The History lock is the one the
-- CHECK change needs; taking it first keeps planning, repair and constraint on one consistent state.
LOCK TABLE task_queue IN SHARE MODE;
LOCK TABLE classification_history IN ACCESS EXCLUSIVE MODE;

WITH clock AS (
  SELECT to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS iso
), pending AS MATERIALIZED (
  SELECT h.id, h.created_at, h.media_type, h.tmdb_id, h.pending_identity_key, h.pending_reason,
    CASE WHEN jsonb_typeof(h.metadata) = 'object' THEN h.metadata
      WHEN h.metadata IS NULL OR jsonb_typeof(h.metadata) = 'null' THEN '{}'::jsonb
      -- Arrays and scalars are kept, never discarded.
      ELSE jsonb_build_object('legacy_metadata', h.metadata) END AS base_metadata,
    COALESCE(jsonb_typeof(h.metadata) = 'object' AND h.metadata ? 'stale_cleanup', false) AS has_receipt,
    COALESCE(starts_with(h.pending_reason, 'Re-queued after stale awaiting_decision'), false) AS has_legacy_reason,
    -- Nested CASE keeps each cast behind its shape check; AND operands have no evaluation order.
    CASE WHEN jsonb_typeof(h.metadata) = 'object' THEN
      CASE WHEN (h.metadata #>> '{stale_cleanup,queue_task_id}') ~ '^[1-9][0-9]{0,18}$' THEN
        CASE WHEN (h.metadata #>> '{stale_cleanup,queue_task_id}')::numeric <= 9223372036854775807
          THEN (h.metadata #>> '{stale_cleanup,queue_task_id}')::bigint END END END AS linked_task_id
  FROM classification_history h
  WHERE h.status = 'pending'
), tmdb_successor AS (
  SELECT DISTINCT ON (p.id) p.id, s.id AS successor_id
  FROM pending p
  JOIN classification_history s
    ON s.tmdb_id = p.tmdb_id AND s.media_type = p.media_type AND s.id <> p.id
  WHERE p.tmdb_id > 0
    AND CASE WHEN s.created_at IS NULL OR p.created_at IS NULL THEN s.id > p.id
      ELSE (s.created_at, s.id) > (p.created_at, p.id) END
  ORDER BY p.id, s.created_at ASC NULLS LAST, s.id ASC
), key_successor AS (
  SELECT DISTINCT ON (p.id) p.id, s.id AS successor_id
  FROM pending p
  JOIN classification_history s
    ON s.pending_identity_key = p.pending_identity_key AND s.id <> p.id
  WHERE COALESCE(p.tmdb_id, 0) <= 0
    AND CASE WHEN s.created_at IS NULL OR p.created_at IS NULL THEN s.id > p.id
      ELSE (s.created_at, s.id) > (p.created_at, p.id) END
  ORDER BY p.id, s.created_at ASC NULLS LAST, s.id ASC
), planned AS MATERIALIZED (
  SELECT p.id, p.pending_reason, p.base_metadata, p.has_receipt, p.has_legacy_reason, p.linked_task_id,
    task.id AS task_id, task.status AS task_status,
    CASE WHEN COALESCE(ts.successor_id, ks.successor_id) IS NULL THEN NULL
      WHEN COALESCE(ts.successor_id, ks.successor_id) <= 9007199254740991
        THEN to_jsonb(COALESCE(ts.successor_id, ks.successor_id))
      ELSE to_jsonb(COALESCE(ts.successor_id, ks.successor_id)::text) END AS successor_json,
    CASE WHEN COALESCE(ts.successor_id, ks.successor_id) IS NOT NULL THEN 'superseded'
      WHEN task.status IN ('pending', 'processing') THEN 'task_live'
      WHEN task.status IN ('failed', 'cancelled') THEN 'task_ended'
      ELSE 'outcome_unknown' END AS rule,
    CASE task.status WHEN 'cancelled' THEN 'task_cancelled'
      WHEN 'failed' THEN CASE WHEN task.error_message ~ '^task_[a-z0-9_]{1,100}$'
        THEN task.error_message ELSE 'task_processing_failed' END END AS ended_code
  FROM pending p
  LEFT JOIN tmdb_successor ts ON ts.id = p.id
  LEFT JOIN key_successor ks ON ks.id = p.id
  -- Exact link only: the receipt's task ID and the typed column must agree.
  LEFT JOIN task_queue task ON task.id = p.linked_task_id
    AND task.task_type = 'classification' AND task.source_classification_id = p.id
), prepared AS (
  SELECT planned.id, planned.rule, planned.task_id, planned.task_status, planned.ended_code,
    planned.successor_json, clock.iso,
    -- Keep the once-per-item marker the stale re-run eligibility reads; pending_reason is overwritten.
    (CASE WHEN planned.has_receipt OR NOT planned.has_legacy_reason THEN planned.base_metadata
      ELSE planned.base_metadata || jsonb_build_object('stale_cleanup', jsonb_build_object(
        'queue_task_id', NULL, 'admitted_at', NULL, 'source', 'legacy_pending_reason')) END)
    || jsonb_build_object('pending_status_repair', jsonb_build_object(
      'version', 'classification.pending_status_repair.v1',
      'rule', planned.rule,
      'repaired_at', clock.iso,
      'previous_pending_reason', planned.pending_reason,
      'successor_classification_id', planned.successor_json,
      'task_id', planned.task_id::text,
      'task_status', CASE WHEN planned.linked_task_id IS NULL THEN NULL
        ELSE COALESCE(planned.task_status, 'unavailable') END)) AS repaired_metadata
  FROM planned CROSS JOIN clock
), linked AS (
  -- The outcome link the retry hand-off writes, so terminal propagation and revival apply.
  SELECT prepared.*, jsonb_set(prepared.repaired_metadata, '{classification_details}',
    CASE WHEN jsonb_typeof(prepared.repaired_metadata -> 'classification_details') = 'object'
      THEN prepared.repaired_metadata -> 'classification_details' ELSE '{}'::jsonb END
    || jsonb_build_object('outcome_link',
      CASE WHEN jsonb_typeof(prepared.repaired_metadata #> '{classification_details,outcome_link}') = 'object'
        THEN prepared.repaired_metadata #> '{classification_details,outcome_link}' ELSE '{}'::jsonb END
      || jsonb_build_object('type', 'retried', 'source', 'stale_decision_rerun', 'actor', 'scheduler',
        'purged_learning', false, 'replacement_task_id', prepared.task_id::text, 'correlation_id', NULL,
        'route', 'scheduler:stale-awaiting-cleanup',
        'recorded_at', COALESCE(NULLIF(prepared.repaired_metadata #> '{classification_details,outcome_link,recorded_at}',
          'null'::jsonb), to_jsonb(prepared.iso)),
        'updated_at', prepared.iso)), true) AS linked_metadata
  FROM prepared
), repaired AS (
  UPDATE classification_history h
  SET status = CASE WHEN r.rule IN ('superseded', 'task_live') THEN 'reclassified' ELSE 'failed' END,
      clarification_status = CASE WHEN r.rule = 'superseded' THEN 'superseded' ELSE h.clarification_status END,
      policy_question = CASE WHEN r.rule = 'superseded' THEN NULL ELSE h.policy_question END,
      pending_reason = CASE r.rule
        WHEN 'superseded' THEN 'Superseded by a newer decision for the same media item'
        WHEN 'task_live' THEN NULL
        WHEN 'task_ended' THEN CASE r.task_status
          WHEN 'cancelled' THEN 'The classification task for this item was cancelled before it saved a result.'
          ELSE 'The classification task for this item stopped before it saved a result.' END
        ELSE 'This record was left waiting by an earlier version and never saved a result.' END,
      metadata = CASE r.rule
        WHEN 'superseded' THEN jsonb_set(r.repaired_metadata, '{pending_decision_lifecycle}', jsonb_build_object(
          'version', 'classification.pending_decision_identity.v1', 'state', 'superseded',
          'superseded_by_classification_id', r.successor_json, 'superseded_at', NOW()), true)
        WHEN 'task_live' THEN r.linked_metadata
        WHEN 'task_ended' THEN jsonb_set(r.linked_metadata, '{retry_task_outcome}', jsonb_build_object(
          'version', 'classification.retry_task_outcome.v1', 'task_id', r.task_id::text,
          'state', r.task_status, 'code', r.ended_code, 'ended_at', NOW()), true)
        ELSE r.repaired_metadata END
  FROM linked r
  WHERE h.id = r.id AND h.status = 'pending'
  RETURNING h.id
)
-- Same predicate as the supersede convention: mark read, never delete.
UPDATE app_notifications n
SET is_read = true, read_at = COALESCE(n.read_at, NOW())
WHERE n.is_read = false
  AND n.data IS NOT NULL
  AND n.data->>'notificationType' = 'awaiting_decision'
  AND (n.data->>'classificationId') ~ '^[0-9]+$'
  AND (ltrim(n.data->>'classificationId', '0') COLLATE "C") IN (SELECT repaired.id::text FROM repaired);

-- Replace the status CHECK only while it still allows 'pending'; a replay changes nothing.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
      WHERE conrelid = 'public.classification_history'::regclass
        AND conname = 'classification_history_status_check'
        AND pg_get_constraintdef(oid) !~ '''pending''::') THEN
    ALTER TABLE public.classification_history DROP CONSTRAINT IF EXISTS classification_history_status_check;
    ALTER TABLE public.classification_history ADD CONSTRAINT classification_history_status_check CHECK (
      status IN ('completed', 'failed', 'corrected', 'awaiting_decision', 'pending_retry',
        'verified', 'reclassified', 'routed'));
  END IF;
END $$;

DROP INDEX IF EXISTS public.idx_classification_history_pending;

-- The History route's DISTINCT ON ordering must match this expression exactly.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_indexes
      WHERE schemaname = 'public' AND indexname = 'idx_classification_history_canonical_outcome'
        AND indexdef !~ '''pending''::') THEN
    DROP INDEX IF EXISTS public.idx_classification_history_canonical_outcome;
    CREATE INDEX idx_classification_history_canonical_outcome ON public.classification_history (
      (CASE
        WHEN tmdb_id IS NOT NULL THEN 'tmdb:' || media_type || ':' || tmdb_id::text
        ELSE 'title:' || media_type || ':' || LOWER(TRIM(title)) || ':' || COALESCE(year::text, '')
      END),
      (CASE
        WHEN method != 'source_library' AND status IN ('completed', 'corrected', 'verified', 'routed') THEN 0
        WHEN method != 'source_library' AND status IN ('awaiting_decision', 'pending_retry') THEN 1
        WHEN method != 'source_library' THEN 2
        ELSE 3
      END),
      created_at DESC, id DESC);
  END IF;
END $$;
