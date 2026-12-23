/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import fs from 'node:fs';
import path from 'node:path';
import { createReconcileRegistry } from '../../services/uuidReconcile/registry.mjs';

/**
 * Test-only gated migrations for the statement-boundary interruption check. No packaged file
 * is gated yet, so the rehearsal applies the packaged constructor and work-table files, then
 * two probe tables, the first one's expand file (which enrols a `fill_own_uid` backfill), a
 * contract file of several statements, a rebuild file that empties the second probe table and
 * gives it a UUIDv7 key in place, and an additive file after them. They are never written to
 * the migration directory; the runner reads them from memory.
 */

const MIGRATIONS = path.resolve(import.meta.dirname, '../../../../database/migrations');
export const GATED_CONSTRUCTOR = '20261222_120000_add_backfill_uuidv7_constructor.sql';
export const GATED_WORK = '20261222_120100_add_schema_upgrade_work.sql';
export const GATED_BASE = '20990101_000050_uuid_rehearsal_probe_base.sql';
export const GATED_EXPAND = '20990101_000100_uuid_rehearsal_probe_expand.sql';
export const GATED_CONTRACT = '20990101_000200_uuid_rehearsal_probe_contract.sql';
export const GATED_REBUILD = '20990101_000250_uuid_rehearsal_probe_rebuild.sql';
export const GATED_AFTER = '20990101_000300_uuid_rehearsal_probe_after.sql';
export const GATED_DOMAIN = 'uuid_rehearsal_probe';
/** The rebuild probe as the reference manifest's rebuild marker would list it, for the lint. */
export const GATED_REBUILD_TABLES = new Map([['uuid_rehearsal_rebuild_probe', { column: 'id', sequence: 'uuid_rehearsal_rebuild_probe_id_seq' }]]);
/** Advisory lock key a boundary variant waits on, so the driver can terminate it exactly there. */
export const BOUNDARY_LOCK_KEY = 72_011;

const LICENCE = '-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0';
const program = (header, sql) => `${LICENCE}\n-- classifarr-migration: ${header}\n${sql}\n`;

/** The contract file's statements, in order; a boundary is the gap before statement `i` (or after the last). */
export const GATED_CONTRACT_STATEMENTS = Object.freeze([
  `DO $precondition$
DECLARE
  failures bigint;
BEGIN
  SELECT count(*) INTO failures FROM uuid_rehearsal_probe WHERE uid IS NULL;
  IF failures > 0 THEN
    RAISE EXCEPTION 'contract_precondition_failed reference=uuid_rehearsal_probe.id check=uid_missing count=%', failures
      USING ERRCODE = 'CF001';
  END IF;
END $precondition$;`,
  'ALTER TABLE uuid_rehearsal_probe ALTER COLUMN uid SET NOT NULL;',
  'CREATE UNIQUE INDEX uuid_rehearsal_probe_uid_id_key ON uuid_rehearsal_probe (uid, id);',
  "COMMENT ON COLUMN uuid_rehearsal_probe.uid IS 'Rehearsal probe key';",
]);

/**
 * The rebuild file's statements, in order: empty the table, retype its key in place (indexes,
 * grants and triggers survive), default it to uuidv7(), add the version check and drop the old
 * sequence. `USING NULL::uuid` fails on any row, so the retype can only succeed on the table the
 * TRUNCATE emptied.
 */
export const GATED_REBUILD_STATEMENTS = Object.freeze([
  'TRUNCATE uuid_rehearsal_rebuild_probe;',
  'ALTER TABLE uuid_rehearsal_rebuild_probe ALTER COLUMN id DROP DEFAULT;',
  'ALTER TABLE uuid_rehearsal_rebuild_probe ALTER COLUMN id TYPE uuid USING NULL::uuid;',
  'ALTER TABLE uuid_rehearsal_rebuild_probe ALTER COLUMN id SET DEFAULT uuidv7();',
  'ALTER TABLE uuid_rehearsal_rebuild_probe ADD CONSTRAINT uuid_rehearsal_rebuild_probe_id_v7 CHECK (uuid_extract_version(id) = 7);',
  'DROP SEQUENCE uuid_rehearsal_rebuild_probe_id_seq;',
]);

export const GATED_REGISTRY = createReconcileRegistry([{ referenceId: 'uuid_rehearsal_probe.id', domain: GATED_DOMAIN,
  mode: 'fill_own_uid', table: 'uuid_rehearsal_probe', keyColumns: ['id'], uidColumn: 'uid',
  createdAt: { column: 'created_at', type: 'timestamptz' } }]);

function withBoundaryWait(header, source, boundary) {
  const statements = [...source];
  if (!Number.isInteger(boundary) || boundary < 0 || boundary > statements.length) throw new Error('gated_boundary_invalid');
  statements.splice(boundary, 0, `SELECT pg_advisory_xact_lock(${BOUNDARY_LOCK_KEY});`);
  return program(header, statements.join('\n'));
}

/** The contract file with a wait on the boundary lock inserted at `boundary` (0 = before the first statement). */
export function contractWithBoundaryWait(boundary) {
  return withBoundaryWait(`class=contract domain=${GATED_DOMAIN}`, GATED_CONTRACT_STATEMENTS, boundary);
}

/** The rebuild file with the same wait at `boundary`. The wait is test-only; the rebuild lint would refuse it in a real file. */
export function rebuildWithBoundaryWait(boundary) {
  return withBoundaryWait(`class=rebuild domain=${GATED_DOMAIN}`, GATED_REBUILD_STATEMENTS, boundary);
}

export function gatedFixtureFiles({ contract = program(`class=contract domain=${GATED_DOMAIN}`, GATED_CONTRACT_STATEMENTS.join('\n')),
  rebuild = program(`class=rebuild domain=${GATED_DOMAIN}`, GATED_REBUILD_STATEMENTS.join('\n')) } = {}) {
  return {
    [GATED_CONSTRUCTOR]: fs.readFileSync(path.join(MIGRATIONS, GATED_CONSTRUCTOR), 'utf8'),
    [GATED_WORK]: fs.readFileSync(path.join(MIGRATIONS, GATED_WORK), 'utf8'),
    [GATED_BASE]: program('class=additive', `CREATE TABLE uuid_rehearsal_probe (id bigserial PRIMARY KEY, created_at timestamptz NOT NULL DEFAULT now());
INSERT INTO uuid_rehearsal_probe (created_at) SELECT timestamptz '2026-11-01 00:00:00+00' + make_interval(secs => g) FROM generate_series(1, 25) AS g;
CREATE TABLE uuid_rehearsal_rebuild_probe (id bigserial PRIMARY KEY, note text NOT NULL);
CREATE INDEX uuid_rehearsal_rebuild_probe_note_idx ON uuid_rehearsal_rebuild_probe (note);
INSERT INTO uuid_rehearsal_rebuild_probe (note) SELECT 'disposable ' || g FROM generate_series(1, 12) AS g;`),
    [GATED_EXPAND]: program(`class=expand domain=${GATED_DOMAIN}`, `ALTER TABLE uuid_rehearsal_probe ADD COLUMN uid uuid;
CREATE UNIQUE INDEX uuid_rehearsal_probe_uid_key ON uuid_rehearsal_probe (uid);
INSERT INTO public.schema_upgrade_work (work_kind, work_key, domain, backfill_ceiling, resume_after)
VALUES ('key_backfill', 'uuid_rehearsal_probe.id', '${GATED_DOMAIN}', now(), '{"phase":"fill","sweep":0,"after":null}');`),
    [GATED_CONTRACT]: contract,
    [GATED_REBUILD]: rebuild,
    [GATED_AFTER]: program('class=additive', 'CREATE TABLE uuid_rehearsal_probe_after (id integer);'),
  };
}
