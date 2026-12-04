/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { receiptPhases, releaseReceiptMaxEnvelopeBytes, requireReceipt } from '../../lib/classifarrReleaseReceiptWire.mjs';
import { requireStoppedCheckpoint } from './releaseReceiptCutoverCheckpoint.mjs';
import { custodyInventoryLimit } from './releaseReceiptPostgresCustodyInventory.mjs';
import { legacyClaims, legacyWriterFenced } from './releaseReceiptPostgresCustodySchema.mjs';

const receiptLimit = custodyInventoryLimit * receiptPhases.length;
const sourceSchema = 'classifarr.legacy-release-custody-snapshot.v1';
const digest = raw => `sha256:${createHash('sha256').update(raw).digest('hex')}`;
const matches = (value, pattern) => typeof value === 'string' && pattern.exec(value)?.[0] === value;
const sourceIdentity = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const fingerprintPattern = /^sha256:[0-9a-f]{64}$/u;
const postgresSource = `SELECT id, NOT pg_is_in_recovery() AS primary,
  EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'alias_writer' AND NOT rolcanlogin) AS paused,
  NOT EXISTS (SELECT 1 FROM pg_stat_activity WHERE usename = 'alias_writer') AS disconnected,
  current_setting('max_prepared_transactions') = '0' AS no_prepared
  FROM release_alias_custody.export_source LIMIT 2`;
const writerFence = `SELECT (${legacyWriterFenced}) AS fenced`;

function fingerprint(sourceId, domain, tuples) {
  requireReceipt(matches(sourceId, sourceIdentity), 'Expected a pinned custody snapshot identity.');
  return digest(JSON.stringify([sourceSchema, sourceId, domain, tuples]));
}

export function journalFingerprint(sourceId, rows) {
  return fingerprint(sourceId, 'dispatch', rows.map(row => [row.ownerId, row.target, row.operationId,
    row.sourceRevision, row.digest, row.resultHash, digest(row.journal)]));
}

export function receiptFingerprint(sourceId, rows) {
  return fingerprint(sourceId, 'receipt', rows.map(row => [row.operationId, row.phase, digest(row.envelope)]));
}

export async function readLegacyDispatchRows(connection) {
  const { rows } = await connection.query(`SELECT owner_id AS "ownerId",
    CASE WHEN octet_length(target) <= 512 THEN target END AS target,
    CASE WHEN octet_length(operation_id) <= 71 THEN operation_id END AS "operationId",
    CASE WHEN octet_length(source_revision) <= 40 THEN source_revision END AS "sourceRevision",
    CASE WHEN octet_length(digest) <= 71 THEN digest END AS digest,
    CASE WHEN octet_length(journal) <= 4096 THEN journal END AS journal, result_hash AS "resultHash"
    FROM ${legacyClaims} ORDER BY operation_id COLLATE "C" LIMIT $1`, [custodyInventoryLimit + 1]);
  requireReceipt(rows.length <= custodyInventoryLimit && rows.every(row =>
    [row.target, row.operationId, row.sourceRevision, row.digest, row.journal].every(value => value !== null)),
  'Legacy journal inventory exceeded its bounds.');
  return rows;
}

export function readLegacyReceiptRows(path, sourceId) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout = 1800; BEGIN');
    const ids = db.prepare('SELECT CASE WHEN length(id) = 36 THEN id END AS id FROM receipt_export_source LIMIT 2').all();
    requireReceipt(ids.length === 1 && ids[0].id === sourceId, 'Legacy receipt snapshot identity differs.');
    const rows = db.prepare(`SELECT CASE WHEN length(CAST(operation_id AS BLOB)) <= 71 THEN operation_id END AS operationId,
      CASE WHEN length(CAST(phase AS BLOB)) <= 13 THEN phase END AS phase,
      CASE WHEN length(envelope) BETWEEN 1 AND ? THEN envelope END AS envelope
      FROM receipt ORDER BY operation_id COLLATE BINARY, phase COLLATE BINARY LIMIT ?`)
      .all(releaseReceiptMaxEnvelopeBytes, receiptLimit + 1);
    requireReceipt(rows.length <= receiptLimit && rows.every(row => row.operationId !== null && row.phase !== null &&
      row.envelope instanceof Uint8Array), 'Legacy receipt inventory exceeded its bounds.');
    db.exec('COMMIT');
    return rows.map(row => ({ ...row, envelope: Buffer.from(row.envelope) }));
  } finally { db.close(); }
}

async function requireStoppedWriter(connection, sourceId, requireRevoked) {
  const { rows } = await connection.query(postgresSource);
  const state = rows[0];
  requireReceipt(rows.length === 1 && state.id === sourceId && state.primary && state.paused && state.disconnected &&
    state.no_prepared, 'Legacy dispatch source or writer stop could not be confirmed.');
  if (requireRevoked) {
    const fence = await connection.query(writerFence);
    requireReceipt(fence.rows[0]?.fenced === true, 'Legacy writer grants were not fenced.');
  }
}

async function readStoppedSnapshot(pool, checkpoint, { path, archive } = {}) {
  requireStoppedCheckpoint(checkpoint);
  const { sourceId, dispatch, receipt } = checkpoint;
  requireReceipt(matches(sourceId, sourceIdentity) && matches(dispatch, fingerprintPattern),
    'Expected a complete, pinned legacy cutover checkpoint.');
  if (archive !== undefined) {
    requireReceipt(matches(archive, fingerprintPattern) && checkpoint.archive === archive,
      'Legacy checkpoint names a different provider archive.');
  } else {
    requireReceipt(matches(receipt, fingerprintPattern), 'Expected a pinned legacy receipt checkpoint.');
  }
  const client = await pool.connect();
  let committed = false;
  try {
    await client.query(`BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
      SET LOCAL lock_timeout = '2s'; SET LOCAL statement_timeout = '4s'; SET LOCAL idle_in_transaction_session_timeout = '10s'`);
    await requireStoppedWriter(client, sourceId, archive !== undefined);
    const claims = await readLegacyDispatchRows(client);
    const receipts = path === undefined ? [] : readLegacyReceiptRows(path, sourceId);
    requireReceipt(journalFingerprint(sourceId, claims) === dispatch &&
      (path === undefined || receiptFingerprint(sourceId, receipts) === receipt),
      'Legacy custody snapshots differ from the stopped writer checkpoint.');
    const committedRead = await client.query('COMMIT');
    requireReceipt(committedRead.command === 'COMMIT', 'Legacy source snapshot was not confirmed.');
    // Use a fresh PostgreSQL view to check that the role and source still agree.
    await requireStoppedWriter(client, sourceId, archive !== undefined);
    committed = true;
    return { claims, receipts };
  } finally { client.release(!committed); }
}

/** Check the inputs against a separately retained checkpoint from the supervised writer. */
export async function exportLegacyCutoverEvidence(pool, path, checkpoint) {
  requireReceipt(typeof path === 'string' && path.length > 0, 'Expected a legacy SQLite receipt path.');
  return readStoppedSnapshot(pool, checkpoint, { path });
}

export async function exportStoppedArchiveDispatch(pool, checkpoint, archive) {
  requireReceipt(typeof archive === 'string', 'Expected a pinned provider archive.');
  return (await readStoppedSnapshot(pool, checkpoint, { archive })).claims;
}
