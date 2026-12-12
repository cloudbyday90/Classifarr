/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import fs from 'node:fs';
import path from 'node:path';
import { createReconcileRegistry } from '../../services/uuidReconcile/registry.mjs';

/**
 * Test-only gated migrations for the statement-boundary interruption check. No packaged file
 * is gated yet, so the rehearsal applies the packaged constructor and work-table files, then
 * a probe table, its expand file (which enrols a `fill_own_uid` backfill), a contract file of
 * several statements and an additive file after it. They are never written to the migration
 * directory; the runner reads them from memory.
 */

const MIGRATIONS = path.resolve(import.meta.dirname, '../../../../database/migrations');
export const GATED_CONSTRUCTOR = '20261211_202315_add_backfill_uuidv7_constructor.sql';
export const GATED_WORK = '20261211_230000_add_schema_upgrade_work.sql';
export const GATED_BASE = '20990101_000050_uuid_rehearsal_probe_base.sql';
export const GATED_EXPAND = '20990101_000100_uuid_rehearsal_probe_expand.sql';
export const GATED_CONTRACT = '20990101_000200_uuid_rehearsal_probe_contract.sql';
export const GATED_AFTER = '20990101_000300_uuid_rehearsal_probe_after.sql';
export const GATED_DOMAIN = 'uuid_rehearsal_probe';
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

export const GATED_REGISTRY = createReconcileRegistry([{ referenceId: 'uuid_rehearsal_probe.id', domain: GATED_DOMAIN,
  mode: 'fill_own_uid', table: 'uuid_rehearsal_probe', keyColumns: ['id'], uidColumn: 'uid',
  createdAt: { column: 'created_at', type: 'timestamptz' } }]);

/** The contract file with a wait on the boundary lock inserted at `boundary` (0 = before the first statement). */
export function contractWithBoundaryWait(boundary) {
  const statements = [...GATED_CONTRACT_STATEMENTS];
  if (!Number.isInteger(boundary) || boundary < 0 || boundary > statements.length) throw new Error('gated_boundary_invalid');
  statements.splice(boundary, 0, `SELECT pg_advisory_xact_lock(${BOUNDARY_LOCK_KEY});`);
  return program(`class=contract domain=${GATED_DOMAIN}`, statements.join('\n'));
}

export function gatedFixtureFiles({ contract = program(`class=contract domain=${GATED_DOMAIN}`, GATED_CONTRACT_STATEMENTS.join('\n')) } = {}) {
  return {
    [GATED_CONSTRUCTOR]: fs.readFileSync(path.join(MIGRATIONS, GATED_CONSTRUCTOR), 'utf8'),
    [GATED_WORK]: fs.readFileSync(path.join(MIGRATIONS, GATED_WORK), 'utf8'),
    [GATED_BASE]: program('class=additive', `CREATE TABLE uuid_rehearsal_probe (id bigserial PRIMARY KEY, created_at timestamptz NOT NULL DEFAULT now());
INSERT INTO uuid_rehearsal_probe (created_at) SELECT timestamptz '2026-11-01 00:00:00+00' + make_interval(secs => g) FROM generate_series(1, 25) AS g;`),
    [GATED_EXPAND]: program(`class=expand domain=${GATED_DOMAIN}`, `ALTER TABLE uuid_rehearsal_probe ADD COLUMN uid uuid;
CREATE UNIQUE INDEX uuid_rehearsal_probe_uid_key ON uuid_rehearsal_probe (uid);
INSERT INTO public.schema_upgrade_work (work_kind, work_key, domain, backfill_ceiling, resume_after)
VALUES ('key_backfill', 'uuid_rehearsal_probe.id', '${GATED_DOMAIN}', now(), '{"phase":"fill","sweep":0,"after":null}');`),
    [GATED_CONTRACT]: contract,
    [GATED_AFTER]: program('class=additive', 'CREATE TABLE uuid_rehearsal_probe_after (id integer);'),
  };
}
