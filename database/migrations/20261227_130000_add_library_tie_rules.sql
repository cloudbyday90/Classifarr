-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0
-- classifarr-migration: class=additive
-- What an administrator decided for two libraries with the same contents, for example a standard and a 4K library.
-- Scoring can show that a title belongs to one of the two, but never to which. Without a row Classifarr asks.
CREATE TABLE library_tie_rules (
    id uuid PRIMARY KEY DEFAULT uuidv7(),
    first_library_id integer NOT NULL REFERENCES libraries(id) ON DELETE CASCADE,
    second_library_id integer NOT NULL REFERENCES libraries(id) ON DELETE CASCADE,
    rule text NOT NULL CHECK (rule IN ('always', 'by_request_quality')),
    chosen_library_id integer NOT NULL,
    created_by integer REFERENCES users(id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now() CHECK (isfinite(created_at)),
    updated_at timestamptz NOT NULL DEFAULT now() CHECK (isfinite(updated_at)),
    CONSTRAINT library_tie_rules_order_check CHECK (first_library_id < second_library_id),
    CONSTRAINT library_tie_rules_chosen_check CHECK (chosen_library_id IN (first_library_id, second_library_id)),
    CONSTRAINT library_tie_rules_pair_key UNIQUE (first_library_id, second_library_id)
);
COMMENT ON TABLE library_tie_rules IS
    'An administrator''s choice between two libraries with the same contents, one row for each pair; removed with either library. Part of the configuration backup.';
COMMENT ON COLUMN library_tie_rules.chosen_library_id IS
    'always: the library that receives every title of the pair. by_request_quality: the library that receives 4K requests; the other one receives standard requests.';

-- The test of the libraries counts more now, so its earlier reports cannot be read any more. Waiting and due: the
-- background worker tests again by itself, and until then the app says why there is no result.
UPDATE library_contents_self_checks
SET status = 'waiting', status_at = now(), reason_code = 'formula_changed', next_check_at = now()
WHERE status = 'complete';
