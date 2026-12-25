-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0
-- classifarr-migration: class=additive
-- How well scoring from library contents does on this installation's own libraries, one row per media type.
-- The other evaluation tables hold one report of at most 16 KB without library IDs. This one needs the counts of
-- every library and every pair of up to 64 libraries, and what a long run had counted when it was interrupted.
CREATE TABLE library_contents_self_checks (
    media_type text PRIMARY KEY CHECK (media_type IN ('movie', 'tv')),
    status text NOT NULL CHECK (status IN ('running', 'waiting', 'complete', 'not_possible', 'failed')),
    status_at timestamptz NOT NULL CHECK (isfinite(status_at)),
    reason_code text CHECK (reason_code ~ '^[a-z][a-z_]{0,59}$'),
    formula_version text CHECK (char_length(formula_version) BETWEEN 1 AND 100),
    library_ids integer[],
    input_fingerprint text CHECK (input_fingerprint ~ '^[a-f0-9]{64}$'),
    report jsonb CHECK (jsonb_typeof(report) = 'object' AND octet_length(report::text) <= 524288),
    evaluated_at timestamptz CHECK (isfinite(evaluated_at)),
    checked_at timestamptz CHECK (isfinite(checked_at)),
    progress jsonb CHECK (jsonb_typeof(progress) = 'object' AND octet_length(progress::text) <= 4194304),
    heartbeat_at timestamptz CHECK (isfinite(heartbeat_at)),
    next_check_at timestamptz NOT NULL CHECK (isfinite(next_check_at)),
    failure_count smallint NOT NULL DEFAULT 0 CHECK (failure_count BETWEEN 0 AND 7),
    CONSTRAINT library_contents_self_checks_reason_check
        CHECK ((status IN ('waiting', 'not_possible', 'failed')) = (reason_code IS NOT NULL)),
    CONSTRAINT library_contents_self_checks_report_time_check
        CHECK ((report IS NULL) = (evaluated_at IS NULL) AND (status <> 'complete' OR report IS NOT NULL)),
    CONSTRAINT library_contents_self_checks_input_check
        CHECK ((input_fingerprint IS NULL) = (checked_at IS NULL) AND (input_fingerprint IS NULL) = (library_ids IS NULL)
            AND (input_fingerprint IS NULL) = (formula_version IS NULL) AND (report IS NULL OR input_fingerprint IS NOT NULL)),
    CONSTRAINT library_contents_self_checks_running_check
        CHECK (status <> 'running' OR heartbeat_at IS NOT NULL)
);
COMMENT ON TABLE library_contents_self_checks IS
    'Replaceable counts from testing the contents score on the titles the libraries hold; for comparison only. No titles, library names, routing or learning authority; no configuration backup; removed on configuration restore.';
