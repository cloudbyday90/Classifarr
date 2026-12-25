-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0
-- classifarr-migration: class=additive
-- What scoring from library contents says about each classified request, beside the decision that was made.
-- A row is written as 'pending' when the classification is saved and finished in the background, so it cannot
-- live in classification_policy_evaluation_captures, whose rows are complete when written and never change.
CREATE TABLE classification_contents_scores (
    classification_id bigint PRIMARY KEY REFERENCES classification_history(id) ON DELETE CASCADE,
    media_type text NOT NULL CHECK (media_type IN ('movie', 'tv')),
    decided_at timestamptz NOT NULL CHECK (isfinite(decided_at)),
    expires_at timestamptz NOT NULL CHECK (isfinite(expires_at) AND expires_at = decided_at + INTERVAL '720 hours'),
    status text NOT NULL CHECK (status IN ('pending', 'scored', 'too_little_evidence', 'not_applicable', 'failed')),
    reason_code text CHECK (reason_code ~ '^[a-z][a-z_]{0,59}$'),
    request jsonb NOT NULL CHECK (jsonb_typeof(request) = 'object' AND octet_length(request::text) <= 65536),
    attempts smallint NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    score_version text CHECK (char_length(score_version) BETWEEN 1 AND 100),
    inventory_revision text CHECK (inventory_revision ~ '^[a-f0-9]{64}$'),
    result jsonb CHECK (jsonb_typeof(result) = 'object' AND octet_length(result::text) <= 65536),
    finished_at timestamptz CHECK (isfinite(finished_at)),
    CONSTRAINT classification_contents_scores_status_reason_check
        CHECK ((status IN ('not_applicable', 'failed')) = (reason_code IS NOT NULL)),
    CONSTRAINT classification_contents_scores_status_result_check
        CHECK ((status IN ('scored', 'too_little_evidence')) = (result IS NOT NULL)
            AND (result IS NULL) = (score_version IS NULL) AND (result IS NULL) = (inventory_revision IS NULL)),
    CONSTRAINT classification_contents_scores_status_finished_check
        CHECK ((status = 'pending') = (finished_at IS NULL))
);
CREATE INDEX idx_classification_contents_scores_pending ON classification_contents_scores (classification_id)
    WHERE status = 'pending';
CREATE INDEX idx_classification_contents_scores_expiry ON classification_contents_scores (expires_at, classification_id);
COMMENT ON TABLE classification_contents_scores IS
    'Scoring from library contents beside each decision, for comparison only; removed after 30 days, with its History row or on configuration restore; no configuration backup, routing or learning authority.';
