-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0
-- Saved result of the daily automatic re-run of week-old decisions. Counts only; no item data.
CREATE TABLE IF NOT EXISTS stale_decision_rerun_progress (
    singleton_id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (singleton_id = 1),
    last_run_at TIMESTAMPTZ NOT NULL,
    outcome_id VARCHAR(24) NOT NULL
        CHECK (outcome_id IN ('completed', 'no_candidates', 'partial_failure', 'failed')),
    selected_count INTEGER NOT NULL CHECK (selected_count >= 0),
    queued_count INTEGER NOT NULL CHECK (queued_count >= 0),
    skipped_count INTEGER NOT NULL CHECK (skipped_count >= 0),
    failed_count INTEGER NOT NULL CHECK (failed_count >= 0),
    CHECK (queued_count + skipped_count + failed_count <= selected_count)
);
COMMENT ON TABLE stale_decision_rerun_progress IS
    'Single row: last automatic re-run of week-old decisions. Fixed outcome and counts; no media, provider or error payloads.';
