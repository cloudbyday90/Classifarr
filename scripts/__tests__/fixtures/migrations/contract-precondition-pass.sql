-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0
-- classifarr-migration: class=contract domain=pilot_logs
-- Lint fixture, never applied: the documented precondition block of a contract file.
-- The header lists no gates; the contract gate still requires reconcile:pilot_logs and dump.
DO $precondition$
DECLARE
  failures bigint;
BEGIN
  SELECT count(*) INTO failures FROM error_log WHERE uid IS NULL;
  IF failures > 0 THEN
    RAISE EXCEPTION 'contract_precondition_failed reference=error_log.id check=uid_missing count=%', failures
      USING ERRCODE = 'CF001';
  END IF;

  SELECT count(*) INTO failures FROM rag_logs r
    WHERE r.error_log_id IS NOT NULL AND r.error_log_uid IS NULL
      AND EXISTS (SELECT 1 FROM error_log e WHERE e.id = r.error_log_id);
  IF failures > 0 THEN
    RAISE EXCEPTION 'contract_precondition_failed reference=rag_logs.error_log_id check=reference_uid_missing count=%',
      failures USING ERRCODE = 'CF001';
  END IF;

  SELECT count(*) INTO failures FROM rag_logs r JOIN error_log e ON e.id = r.error_log_id
    WHERE r.error_log_uid IS DISTINCT FROM e.uid;
  IF failures > 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'CF001', MESSAGE = format(
      'contract_precondition_failed reference=%s check=reference_uid_mismatch count=%s', 'rag_logs.error_log_id', failures);
  END IF;

  -- rag_logs.error_log_id does not survive deletion of its error_log row, so an orphan blocks the contract.
  SELECT count(*) INTO failures FROM rag_logs r
    WHERE r.error_log_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM error_log e WHERE e.id = r.error_log_id);
  IF failures > 0 THEN
    RAISE SQLSTATE 'CF001' USING MESSAGE = format(
      'contract_precondition_failed reference=rag_logs.error_log_id check=reference_orphaned count=%s', failures);
  END IF;
END $precondition$;

ALTER TABLE error_log ALTER COLUMN uid SET NOT NULL;
ALTER TABLE rag_logs VALIDATE CONSTRAINT rag_logs_error_log_uid_fkey;
