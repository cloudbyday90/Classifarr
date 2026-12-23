/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { createReadStream } from 'node:fs';
import { runPostgresToolChild } from '../postgresToolChild.mjs';
import { isDumpValidForContract, parseDumpManifest } from '../preContractDump/manifest.mjs';
import { hashFile, parseRestoreList } from '../preContractDump/verify.mjs';
import { PreContractRestoreError } from './reasons.mjs';

const TOOL_ENVIRONMENT = Object.freeze({ PATH: '/usr/bin:/bin', LANG: 'C' });
const MAX_LIST_BYTES = 64 * 1024 * 1024;
const VALIDITY_REASONS = Object.freeze({ manifest_invalid: 'manifest_invalid', unverified: 'unverified',
  file_missing: 'file_missing', length_mismatch: 'length_mismatch' });

/**
 * A backup's manifest checked against its own identity: it parses, both verifications are
 * `ok` and the dump file has the recorded length. The freshness window is not applied (it
 * governs applying an update, not restoring). Returns `{ manifest, reasonId }`.
 */
export async function readRestoreManifest(storage, dumpId) {
  const manifest = parseDumpManifest(await storage.readJson(`${dumpId}.manifest.json`));
  if (!manifest || manifest.dumpId !== dumpId) return { manifest: null, reasonId: 'manifest_invalid' };
  let file = null;
  try { file = await storage.stat(`${dumpId}.dump`); } catch { file = null; }
  const validity = isDumpValidForContract({ manifest, file, now: new Date(Date.parse(manifest.completedAt)),
    identity: { heldBefore: manifest.heldBefore, ledgerDigest: manifest.ledgerDigest }, freshnessMs: Number.POSITIVE_INFINITY });
  if (!validity.valid) return { manifest, reasonId: VALIDITY_REASONS[validity.reason] ?? 'manifest_invalid' };
  return { manifest, reasonId: null };
}

/**
 * Verification right before writing: the manifest again, the update it preceded is one this
 * image packages, the byte length and SHA-256 re-computed by streaming the whole file, and
 * `pg_restore --list` with one table-data entry per table the manifest recorded. Throws a
 * fixed reason; resolves the manifest.
 */
export async function verifyRestoreSource({ storage, tools, dumpId, packaged, signal, timeLimitMs,
  run = runPostgresToolChild, openStream = createReadStream }) {
  const { manifest, reasonId } = await readRestoreManifest(storage, dumpId);
  if (reasonId) throw new PreContractRestoreError(reasonId);
  if (!packaged.includes(manifest.heldBefore)) throw new PreContractRestoreError('update_not_packaged');
  const file = storage.path(`${dumpId}.dump`);
  let hashed;
  try {
    hashed = await hashFile(file, { signal, openStream });
  } catch {
    throw new PreContractRestoreError(signal?.aborted ? 'cancelled_by_administrator' : 'file_missing');
  }
  if (hashed.bytes !== manifest.bytes) throw new PreContractRestoreError('length_mismatch');
  if (hashed.sha256 !== manifest.sha256) throw new PreContractRestoreError('hash_mismatch');
  const chunks = [];
  try {
    await run(tools.pgRestore, ['--list', file], { environment: { ...TOOL_ENVIRONMENT }, signal, timeoutMs: timeLimitMs,
      maxBytes: MAX_LIST_BYTES, onChunk: async chunk => { chunks.push(chunk); } });
  } catch (error) {
    if (error?.failure === 'cancelled' || signal?.aborted) throw new PreContractRestoreError('cancelled_by_administrator');
    if (error?.failure === 'timeout') throw new PreContractRestoreError('restore_timeout');
    if (error?.failure === 'spawn') throw new PreContractRestoreError('pg_dump_missing');
    throw new PreContractRestoreError('list_failed');
  }
  const list = parseRestoreList(Buffer.concat(chunks).toString('utf8'));
  if (!list.parsed) throw new PreContractRestoreError('list_failed');
  if (list.tableDataEntries !== manifest.tableDataEntries) throw new PreContractRestoreError('table_count_mismatch');
  return manifest;
}
