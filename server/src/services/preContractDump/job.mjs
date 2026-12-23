/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { runPostgresToolChild } from '../postgresToolChild.mjs';
import { runPgDumpToFile } from './dump.mjs';
import { verifyDumpArchive } from './verify.mjs';
import { buildDumpManifest } from './manifest.mjs';
import { newEntryId } from './storage.mjs';
import { PreContractDumpError } from './reasons.mjs';

/**
 * One verified backup, start to finish: dump to a partial file, rename, verify (table of
 * contents, read-through, SHA-256), then write the manifest last and atomically. Until the
 * manifest exists the dump is not evidence; on any failure every file of this attempt is
 * removed. Returns the manifest. Throws `PreContractDumpError`. `createdAt` is when pg_dump
 * started (the state it holds), `completedAt` when the verification finished (what its age counts
 * from).
 *
 * `catalog` is the literal catalog read taken just before (`serverVersionNum`,
 * `databaseBytes`, `baseTables`); `identity` is `{ heldBefore, ledgerDigest, ledgerCount }`.
 * `onPhase('dump' | 'verify')` and `onProgress(bytes)` report progress.
 * @public A later administrator dry run reuses this with its own retention.
 */
export async function takeVerifiedDump({ storage, tools, toolVersion, connection, catalog, identity, buildRevision,
  timeLimitMs, signal, run = runPostgresToolChild, now = () => new Date(), onPhase = () => {}, onProgress = () => {},
  dumpId = newEntryId('pcd', now()) }) {
  const createdAt = now().toISOString();
  try {
    onPhase('dump', { dumpId });
    const dumped = await runPgDumpToFile({ storage, tools, connection, dumpId, signal, timeLimitMs, run, onProgress });
    if (signal?.aborted) throw new PreContractDumpError('cancelled_by_administrator', { cancelled: true });
    onPhase('verify', { dumpId, bytes: dumped.bytes });
    const verified = await verifyDumpArchive({ storage, tools, file: dumped.file, baseTables: catalog.baseTables, signal,
      timeLimitMs, run });
    if (signal?.aborted) throw new PreContractDumpError('cancelled_by_administrator', { cancelled: true });
    const manifest = buildDumpManifest({
      dumpId, createdAt, completedAt: now().toISOString(), bytes: verified.bytes, sha256: verified.sha256, serverVersionNum: catalog.serverVersionNum,
      pgDumpVersion: toolVersion, databaseBytes: catalog.databaseBytes, ledgerCount: identity.ledgerCount,
      ledgerDigest: identity.ledgerDigest, heldBefore: identity.heldBefore, buildRevision,
      tableDataEntries: verified.tableDataEntries, verification: verified.verification,
    });
    try {
      await storage.writeJsonAtomic(`${dumpId}.manifest.json`, manifest);
    } catch (error) {
      throw new PreContractDumpError(error?.code === 'ENOSPC' ? 'no_space_left' : 'storage_write_failed');
    }
    return manifest;
  } catch (error) {
    await removeAttempt(storage, dumpId);
    throw error instanceof PreContractDumpError ? error : new PreContractDumpError('dump_failed');
  }
}

/** Every file one attempt may have left behind. Never touches another attempt's files. */
export async function removeAttempt(storage, dumpId) {
  for (const name of [`${dumpId}.manifest.json`, `${dumpId}.manifest.json.partial`, `${dumpId}.dump`, `${dumpId}.dump.partial`]) {
    await storage.remove(name).catch(() => {}); // swallow-error: leftovers are removed by the next attempt's cleanup.
  }
}
