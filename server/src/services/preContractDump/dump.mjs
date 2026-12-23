/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { runPostgresToolChild } from '../postgresToolChild.mjs';
import { createCollationWarningFilter } from '../postgresToolWarnings.mjs';
import { PreContractDumpError } from './reasons.mjs';
import { dumpConnectionEnvironment } from './readiness.mjs';

/** pg_dump reports a full disk on stderr; only this classification is kept, never the text. */
export function classifyToolStderr(text) {
  return /No space left on device/i.test(text) ? 'no_space' : null;
}

/**
 * Maps a tool or file-system failure to a fixed reason. `fallback` is the reason for an
 * ordinary tool failure in this phase (`dump_failed`, `verify_list_failed`, ...).
 */
export function classifyDumpFailure(error, fallback) {
  if (error instanceof PreContractDumpError) return error;
  if (error?.failure === 'cancelled' || error?.message === 'backup_cancelled' || error?.name === 'AbortError') {
    return new PreContractDumpError('cancelled_by_administrator', { cancelled: true });
  }
  if (error?.failure === 'timeout') return new PreContractDumpError('dump_timeout');
  if (error?.stderrClass === 'no_space' || error?.code === 'ENOSPC') return new PreContractDumpError('no_space_left');
  if (error?.failure === 'spawn' && ['ENOENT', 'EACCES'].includes(error?.spawnCode)) return new PreContractDumpError('pg_dump_missing');
  if (error?.message === 'backup_process_failed') return new PreContractDumpError(fallback);
  return new PreContractDumpError('storage_write_failed');
}

/**
 * Runs `pg_dump --format=custom` into `<dumpId>.dump.partial`, created first as an exclusive
 * 0600 file, then fsyncs it and renames it to `<dumpId>.dump` with a directory fsync. Output
 * goes to the file, not through this process. The partial file is removed on any failure,
 * including cancellation and the time limit (SIGKILL). The server's collation version warning is
 * the only stderr output that does not fail it; the verification that follows is the same either
 * way. `onProgress(bytes)` reports the file
 * size about once a second.
 */
export async function runPgDumpToFile({ storage, tools, connection, dumpId, signal, timeLimitMs,
  run = runPostgresToolChild, onProgress = () => {}, progressIntervalMs = 1000 }) {
  const partial = `${dumpId}.dump.partial`;
  const final = `${dumpId}.dump`;
  let target;
  try {
    target = await storage.createExclusive(partial);
  } catch (error) {
    throw classifyDumpFailure(error, 'storage_write_failed');
  }
  const progress = setInterval(() => {
    storage.stat(partial).then(stat => { if (stat) onProgress(stat.bytes); }, () => {}); // swallow-error: progress is advisory; the run's own result decides.
  }, progressIntervalMs);
  progress.unref?.();
  try {
    await run(tools.pgDump, ['--format=custom', '--no-password', '--lock-wait-timeout=5000', `--file=${target}`], {
      environment: dumpConnectionEnvironment(connection), signal, timeoutMs: timeLimitMs, requireOutput: false,
      maxBytes: 64 * 1024, classifyStderr: classifyToolStderr, stderrFilter: createCollationWarningFilter() });
    clearInterval(progress);
    await storage.syncFile(partial);
    const stat = await storage.stat(partial);
    if (!stat?.bytes) throw new PreContractDumpError('dump_failed');
    onProgress(stat.bytes);
    await storage.rename(partial, final);
    return Object.freeze({ file: final, bytes: stat.bytes });
  } catch (error) {
    await storage.remove(partial).catch(() => {}); // swallow-error: removal is retried by the next attempt's cleanup; the original failure is reported.
    throw classifyDumpFailure(error, 'dump_failed');
  } finally {
    clearInterval(progress);
  }
}
