-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0
-- Typed link from a classification task to the History row it was created from.
-- Startup migration: fail atomically rather than wait indefinitely for other writers.
-- The migration runner owns the transaction; CONCURRENTLY is not valid here.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

ALTER TABLE task_queue ADD COLUMN IF NOT EXISTS source_classification_id bigint
    CHECK (source_classification_id > 0);
COMMENT ON COLUMN task_queue.source_classification_id IS
    'History row this classification task was created from. Set by retry and stale decision re-run handoffs. No history FK: history and queue retention are independent.';

-- Copy only canonical positive bigint text written by the earlier stale handoff.
-- Never infer a link from titles, catalog IDs or retry outcome metadata.
UPDATE task_queue
SET source_classification_id = (payload->>'source_classification_id')::bigint
WHERE task_type = 'classification'
  AND source_classification_id IS NULL
  AND jsonb_typeof(payload->'source_classification_id') = 'string'
  -- CASE keeps the cast behind the shape check; AND operands have no evaluation order.
  AND CASE WHEN (payload->>'source_classification_id') ~ '^[1-9][0-9]{0,18}$'
    THEN (payload->>'source_classification_id')::numeric <= 9223372036854775807
    ELSE false END;

CREATE INDEX IF NOT EXISTS idx_task_queue_source_classification
    ON task_queue (source_classification_id)
    WHERE source_classification_id IS NOT NULL;
