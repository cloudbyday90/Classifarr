/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

export const legacyClaims = 'release_alias_custody.dispatch_claim';
export const custodyScope = 'receipt_custody_fixture.scope';
export const custodyOperation = 'receipt_custody_fixture.operation';
export const custodyReceipt = 'receipt_custody_fixture.receipt';

export const postgresCustodyFixtureSchema = `
CREATE SCHEMA receipt_custody_fixture;
REVOKE ALL ON SCHEMA receipt_custody_fixture FROM PUBLIC;
CREATE TABLE ${custodyScope} (
  target text COLLATE "C" PRIMARY KEY, pins text COLLATE "C" NOT NULL, blocked boolean NOT NULL
);
CREATE TABLE ${custodyOperation} (
  id text COLLATE "C" PRIMARY KEY, target text COLLATE "C" NOT NULL REFERENCES ${custodyScope}(target),
  version text COLLATE "C" NOT NULL CHECK (version IN ('v1', 'v2')),
  operation_id text COLLATE "C" NOT NULL, attempt_id uuid NOT NULL, owner_id uuid NOT NULL,
  state text COLLATE "C" NOT NULL CHECK (state IN ('held', 'started', 'settled'))
);
CREATE UNIQUE INDEX receipt_custody_open_target ON ${custodyOperation} (target) WHERE state IN ('held', 'started');
CREATE TABLE ${custodyReceipt} (
  id text COLLATE "C" REFERENCES ${custodyOperation}(id),
  phase text COLLATE "C" CHECK (phase IN ('intent', 'write_started', 'result')),
  hash text COLLATE "C" NOT NULL CHECK (hash ~ '^sha256:[0-9a-f]{64}$'),
  envelope bytea NOT NULL CHECK (octet_length(envelope) BETWEEN 1 AND 8192), PRIMARY KEY (id, phase)
);
CREATE FUNCTION receipt_custody_fixture.check_phases() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE expected text;
DECLARE phases text[];
BEGIN
  SELECT state INTO expected FROM ${custodyOperation} WHERE id = NEW.id;
  SELECT array_agg(phase ORDER BY phase) INTO phases FROM ${custodyReceipt} WHERE id = NEW.id;
  IF NOT COALESCE(CASE expected
      WHEN 'held' THEN phases = ARRAY['intent']
      WHEN 'started' THEN phases IN (ARRAY['intent', 'write_started'], ARRAY['intent', 'result', 'write_started'])
      WHEN 'settled' THEN phases = ARRAY['intent', 'result', 'write_started']
      ELSE false END, false) THEN
    RAISE EXCEPTION 'Receipt phases do not match custody state' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER custody_operation_phases AFTER INSERT OR UPDATE ON ${custodyOperation}
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION receipt_custody_fixture.check_phases();
CREATE CONSTRAINT TRIGGER custody_receipt_phases AFTER INSERT ON ${custodyReceipt}
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION receipt_custody_fixture.check_phases();
CREATE ROLE receipt_custody_writer NOLOGIN;
GRANT USAGE ON SCHEMA receipt_custody_fixture TO receipt_custody_writer, release_alias_observer;
GRANT SELECT ON ${custodyScope}, ${custodyOperation}, ${custodyReceipt} TO receipt_custody_writer, release_alias_observer;
GRANT INSERT ON ${custodyOperation}, ${custodyReceipt} TO receipt_custody_writer;
GRANT UPDATE (state) ON ${custodyOperation} TO receipt_custody_writer;
`;

export const legacyWriterFenced = `EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'alias_writer' AND NOT rolcanlogin)
  AND NOT pg_has_role('alias_writer', 'release_alias_writer', 'MEMBER')
  AND EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'release_alias_custody' AND c.relname = 'dispatch_claim'
    AND NOT has_any_column_privilege('alias_writer', c.oid, 'INSERT, UPDATE')
    AND NOT has_table_privilege('alias_writer', c.oid, 'DELETE, TRUNCATE'))`;
