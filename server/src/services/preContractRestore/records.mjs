/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { cancelContractGateAfterRestore } from '../contractGateRecord.mjs';
import { writeRestoreRowAfterRestore } from './workRow.mjs';

/**
 * The records a restore must keep. The backup restores `schema_upgrade_work` as it was when the
 * backup was taken, so after the restore commits three things are written again from memory, in
 * one short bounded transaction: the restore row itself, the cancelled gate record of the update
 * the backup preceded, and the backup rows (`pre_contract_dump`, and earlier restore rows) as
 * they were right before the restore. A failure there does not undo the restore; it is shown and
 * can be retried.
 *
 * Until the records are saved, a marker file `<dumpId>.restore.json` beside the backup keeps
 * the backup from counting as evidence for applying the update again, and lets the next start
 * of upgrade maintenance finish the records if the process stopped in between.
 */

const MARKER_CONTRACT = 'classifarr.pre-contract-restore-marker.v1';
const RECORD_KINDS = Object.freeze(['pre_contract_dump', 'pre_contract_restore']);
const MIGRATION = /^[A-Za-z0-9_.+-]{1,200}\.sql$/;
const DUMP_ID = /^pcd-\d{8}T\d{6}Z-[a-f0-9]{8}$/;

/** The backup and restore rows as they are right before the restore, verbatim. */
export async function snapshotRecordRows(queryable) {
  const { rows } = await queryable.query(`SELECT work_kind, work_key, domain, status, rows_total, rows_done, rows_unresolved, resume_after, reason_id,
  attempts, revision, last_fill_at, verified_at, started_at, updated_at, completed_at FROM public.schema_upgrade_work
    WHERE work_kind = ANY($1::text[]) ORDER BY work_kind, work_key LIMIT 200`, [RECORD_KINDS]);
  return rows;
}

async function writeRawRow(client, row) {
  await client.query(`INSERT INTO public.schema_upgrade_work (work_kind, work_key, domain, status, rows_total, rows_done, rows_unresolved, resume_after, reason_id,
  attempts, revision, last_fill_at, verified_at, started_at, updated_at, completed_at)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11, $12, $13, $14, $15, $16)
    ON CONFLICT (work_kind, work_key) DO UPDATE SET domain = EXCLUDED.domain, status = EXCLUDED.status,
      rows_total = EXCLUDED.rows_total, rows_done = EXCLUDED.rows_done, rows_unresolved = EXCLUDED.rows_unresolved,
      resume_after = EXCLUDED.resume_after, reason_id = EXCLUDED.reason_id, attempts = EXCLUDED.attempts,
      revision = EXCLUDED.revision, last_fill_at = EXCLUDED.last_fill_at, verified_at = EXCLUDED.verified_at,
      started_at = EXCLUDED.started_at, updated_at = EXCLUDED.updated_at, completed_at = EXCLUDED.completed_at`,
  [row.work_kind, row.work_key, row.domain, row.status, row.rows_total, row.rows_done, row.rows_unresolved,
    row.resume_after === null || row.resume_after === undefined ? null : JSON.stringify(row.resume_after), row.reason_id,
    row.attempts, row.revision, row.last_fill_at, row.verified_at, row.started_at, row.updated_at, row.completed_at]);
}

/**
 * One bounded transaction after the restore committed. `restore` is the restore row to write
 * (`{ workKey, revision, status, reasonId, attempts, details }`), `gate` the update the backup
 * preceded (`{ workKey, domain }`), `rows` the snapshot. Resolves the restore row and gate record.
 */
export async function rewriteRecordsAfterRestore(database, { restore, gate, rows = [] }) {
  return database.withTransaction(async client => {
    await client.query("SET LOCAL statement_timeout = '10s'");
    await client.query("SET LOCAL lock_timeout = '5s'");
    for (const row of rows) {
      if (RECORD_KINDS.includes(row.work_kind) && !(row.work_kind === 'pre_contract_restore' && row.work_key === restore.workKey)) {
        await writeRawRow(client, row);
      }
    }
    const gateRecord = await cancelContractGateAfterRestore(client, gate);
    const restoreRow = await writeRestoreRowAfterRestore(client, restore);
    return { restore: restoreRow, gate: gateRecord };
  });
}

const MARKER_ROWS = 12;
const markerRows = rows => (Array.isArray(rows) ? rows : [])
  .filter(row => row && typeof row === 'object' && row.work_kind === 'pre_contract_dump' && typeof row.work_key === 'string')
  .slice(0, MARKER_ROWS);

/**
 * The marker written right before `pg_restore` starts. It carries the backup rows of the
 * snapshot (a few at most), so a start that finishes the records after a stop keeps them too.
 */
export function buildRestoreMarker({ dumpId, heldBefore, domain, ledgerDigest, ledgerCount, revision, attempts, details, rows = [] }) {
  return { contract: MARKER_CONTRACT, dumpId, heldBefore, domain, ledgerDigest, ledgerCount, revision, attempts, details,
    rows: markerRows(rows) };
}

/** A marker read from disk, or null when it is not one of ours. */
export function parseRestoreMarker(value) {
  if (!value || typeof value !== 'object' || value.contract !== MARKER_CONTRACT || !DUMP_ID.test(value.dumpId ?? '')
    || !MIGRATION.test(value.heldBefore ?? '') || !/^[a-z][a-z0-9_]{0,62}$/.test(value.domain ?? '')
    || !/^[a-f0-9]{64}$/.test(value.ledgerDigest ?? '') || !Number.isSafeInteger(value.ledgerCount)
    || !Number.isSafeInteger(value.revision) || !Number.isSafeInteger(value.attempts)) return null;
  return Object.freeze({ ...value, details: value.details && typeof value.details === 'object' ? value.details : {},
    rows: markerRows(value.rows) });
}

/** Atomic; a marker too large for its rows is written without them (the restore row and gate are what matter). */
export async function writeRestoreMarker(storage, marker) {
  const name = `${marker.dumpId}.restore.json`;
  try {
    await storage.writeJsonAtomic(name, marker);
  } catch (error) {
    if (error?.message !== 'pre_contract_entry_too_large' || !marker.rows?.length) throw error;
    await storage.writeJsonAtomic(name, { ...marker, rows: [] });
  }
}
export const removeRestoreMarker = (storage, dumpId) => storage.remove(`${dumpId}.restore.json`);

/** Every marker left in the backup directory. */
export async function readRestoreMarkers(storage) {
  let entries;
  try { entries = await storage.list(); } catch { return []; }
  const markers = [];
  for (const entry of entries.filter(item => item.kind === 'restore_marker')) {
    const marker = parseRestoreMarker(await storage.readJson(entry.name));
    if (marker && marker.dumpId === entry.id) markers.push(marker);
  }
  return markers;
}
