-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0
-- classifarr-migration: class=additive
-- Whether an administrator lets a library receive titles by what the libraries already hold. It is off for every
-- library after this migration. Whether it is in use is worked out each time from the last test of the libraries, so
-- only the administrator's own decision is stored.
ALTER TABLE libraries
    ADD COLUMN contents_placement_enabled_at timestamptz
        CONSTRAINT libraries_contents_placement_enabled_at_finite CHECK (isfinite(contents_placement_enabled_at)),
    ADD COLUMN contents_placement_confirmed_version text
        CONSTRAINT libraries_contents_placement_confirmed_version_check CHECK (char_length(contents_placement_confirmed_version) BETWEEN 1 AND 100),
    ADD CONSTRAINT libraries_contents_placement_check
        CHECK ((contents_placement_enabled_at IS NULL) = (contents_placement_confirmed_version IS NULL));
COMMENT ON COLUMN libraries.contents_placement_enabled_at IS
    'When an administrator turned on placement from library contents for this library. NULL: off. Never set by a migration, an update or a restored backup; restoring a backup turns it off.';
COMMENT ON COLUMN libraries.contents_placement_confirmed_version IS
    'The contents score version the administrator confirmed. Placement is not in use while it differs from the running version.';

-- updated_at says when the settings of a library last changed, and an open question that names the library is out of
-- date from then on. Neither ending a pause nor using this switch changes a waiting title, so neither moves it.
CREATE OR REPLACE TRIGGER trg_libraries_updated_at BEFORE UPDATE ON libraries FOR EACH ROW
    WHEN (OLD.automatic_placement_resumed_at IS NOT DISTINCT FROM NEW.automatic_placement_resumed_at
        AND OLD.contents_placement_enabled_at IS NOT DISTINCT FROM NEW.contents_placement_enabled_at
        AND OLD.contents_placement_confirmed_version IS NOT DISTINCT FROM NEW.contents_placement_confirmed_version)
    EXECUTE FUNCTION update_updated_at_column();

COMMENT ON TABLE classification_contents_scores IS
    'Scoring from library contents beside each decision; it decides automatic placement only for libraries whose operator turned it on, and explains a waiting question. Removed after 30 days unless its question still waits, with its History row or on configuration restore; no configuration backup or learning authority.';
COMMENT ON TABLE library_contents_self_checks IS
    'Replaceable counts from testing the contents score on the titles the libraries hold; the score decides automatic placement only for libraries whose operator turned it on, and only while this test shows that it is reliable there. No titles, library names or learning authority; no configuration backup; removed on configuration restore.';
