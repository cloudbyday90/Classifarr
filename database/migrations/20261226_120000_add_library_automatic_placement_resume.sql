-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0
-- classifarr-migration: class=additive
-- When an administrator last let a library receive automatic placements again. Whether a library is paused is worked
-- out from History each time it is asked. Only this moment is stored, because the count starts again from it and
-- nothing else marks it.
ALTER TABLE libraries ADD COLUMN automatic_placement_resumed_at timestamptz
    CONSTRAINT libraries_automatic_placement_resumed_at_finite CHECK (isfinite(automatic_placement_resumed_at));
COMMENT ON COLUMN libraries.automatic_placement_resumed_at IS
    'When an administrator last ended the pause of automatic placements into this library; corrections of earlier placements no longer count. Not restored from a configuration backup.';

-- updated_at says when the settings of a library last changed, and an open question that names the library is out of
-- date from then on. Ending a pause changes no setting, so it must not make those questions run again.
CREATE OR REPLACE TRIGGER trg_libraries_updated_at BEFORE UPDATE ON libraries FOR EACH ROW
    WHEN (OLD.automatic_placement_resumed_at IS NOT DISTINCT FROM NEW.automatic_placement_resumed_at)
    EXECUTE FUNCTION update_updated_at_column();

-- The scores of an open question are now kept until it is answered, because they explain it.
COMMENT ON TABLE classification_contents_scores IS
    'Scoring from library contents beside each decision, for comparison and to explain a waiting question; removed after 30 days unless its question still waits, with its History row or on configuration restore; no configuration backup, routing or learning authority.';
