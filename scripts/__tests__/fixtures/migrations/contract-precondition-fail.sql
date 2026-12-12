-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0
-- classifarr-migration: class=contract domain=pilot_logs requires=reconcile:pilot_logs,dump
-- Lint fixture, never applied: a precondition block whose message the upgrade page cannot read.
DO $$
DECLARE
  missing bigint;
BEGIN
  SELECT count(*) INTO missing FROM error_log WHERE uid IS NULL;
  IF missing > 0 THEN
    RAISE EXCEPTION 'error_log.uid has % NULL rows', missing USING ERRCODE = 'CF001';
  END IF;
END $$;

ALTER TABLE error_log ALTER COLUMN uid SET NOT NULL;
