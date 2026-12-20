-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0
-- Find History rows still waiting for the record their re-run saved, and keep the daily check's last result.
-- Startup migration: the runner owns the transaction; CONCURRENTLY is not valid here. No data changes:
-- the first daily check settles rows left by earlier versions.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '300s';

-- The predicate must match OPEN_RETRY_HANDOFF_SQL in classificationRetrySourceOutcomeSql.mjs exactly.
CREATE INDEX IF NOT EXISTS idx_classification_history_retry_handoff_task
  ON classification_history ((metadata #>> '{classification_details,outcome_link,replacement_task_id}'))
  WHERE status = 'reclassified'
    AND metadata #>> '{classification_details,outcome_link,type}' = 'retried'
    AND COALESCE(metadata #> '{classification_details,outcome_link,replacement_classification_id}', 'null'::jsonb) = 'null'::jsonb;

-- Rows reopened for an ended task, by task: lets reviving a task created before the typed task link
-- restore its source row. The predicate must match RESTORE_REVIVED_RETRY_SOURCES_CTE.
CREATE INDEX IF NOT EXISTS idx_classification_history_ended_retry_task
  ON classification_history ((metadata #>> '{retry_task_outcome,task_id}'))
  WHERE status = 'failed' AND metadata ? 'retry_task_outcome';

CREATE TABLE IF NOT EXISTS retry_result_check_progress (
    singleton_id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (singleton_id = 1),
    last_run_at TIMESTAMPTZ NOT NULL,
    outcome_id VARCHAR(24) NOT NULL
        CHECK (outcome_id IN ('completed', 'no_candidates', 'more_remaining', 'partial_failure', 'failed')),
    selected_count INTEGER NOT NULL CHECK (selected_count >= 0),
    linked_count INTEGER NOT NULL CHECK (linked_count >= 0),
    no_record_count INTEGER NOT NULL CHECK (no_record_count >= 0),
    not_linked_count INTEGER NOT NULL CHECK (not_linked_count >= 0),
    reopened_count INTEGER NOT NULL CHECK (reopened_count >= 0),
    deferred_count INTEGER NOT NULL CHECK (deferred_count >= 0),
    CHECK (linked_count + no_record_count + not_linked_count + reopened_count + deferred_count <= selected_count)
);
COMMENT ON TABLE retry_result_check_progress IS
    'Single row: last daily check of finished re-runs. Fixed outcome and counts; no media, provider or error payloads.';
COMMENT ON INDEX idx_classification_history_retry_handoff_task IS
    'Open re-run hand-offs by task: lets task removal and the daily check find a source row without the typed task link.';
COMMENT ON INDEX idx_classification_history_ended_retry_task IS
    'Rows reopened for an ended re-run, by task: lets a revived task without the typed task link restore its source row.';
