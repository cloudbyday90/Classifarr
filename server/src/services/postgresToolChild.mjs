/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { spawn } from 'node:child_process';

/**
 * Bounded, shell-free PostgreSQL client tool subprocess (pg_dump, pg_restore). No stderr text
 * or connection details escape: any stderr output stops the child, because a warning can mean
 * an incomplete archive. The one exception is what a caller's `stderrFilter` accepts (see
 * postgresToolWarnings.mjs); the exit must be clean all the same. Cancellation, the time limit, the output limit and a failing sink all
 * end the child with SIGKILL, and the call joins the child before it settles, so a caller
 * never releases locks or admits more work while a tool is still running.
 *
 * Resolves the number of stdout bytes. Rejects with `backup_cancelled` before spawning when the
 * signal is already aborted, otherwise with `backup_process_failed`. The rejection carries only
 * fixed fields: `code` (ENOSPC, EACCES or EPERM from the sink, else undefined), `failure`
 * (`cancelled`, `timeout`, `stderr`, `output_limit`, `sink`, `spawn`, `exit` or `empty`),
 * `stderrClass` (what `classifyStderr` returned for the first chunk it recognised; the text
 * itself is never kept) and `spawnCode` (the spawn error code, such as ENOENT).
 *
 * `requireOutput: false` is for tools that write to a file and print nothing.
 */
export async function runPostgresToolChild(command, args, { environment, onChunk = async () => {},
  signal, spawnFn = spawn, timeoutMs = 60_000, maxBytes = 256 * 1024 * 1024, requireOutput = true,
  classifyStderr = null, stderrFilter = null } = {}) {
  let child, bytes = 0, failed = false, storageCode, cause = null, stderrClass = null, spawnCode = null;
  const stop = reason => {
    if (!cause && reason) cause = reason;
    failed = true;
    child?.kill('SIGKILL');
  };
  if (signal?.aborted) throw Object.assign(new Error('backup_cancelled'), { failure: 'cancelled' });
  child = spawnFn(command, args, { shell: false, env: environment, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  // Warnings can mean an incomplete export; refuse without retaining sensitive output.
  child.stderr.on('data', chunk => {
    if (stderrClass === null && typeof classifyStderr === 'function') stderrClass = classifyStderr(String(chunk)) || null;
    if (!stderrFilter?.accept(chunk)) stop('stderr');
  });
  const closed = new Promise(resolveClose => {
    child.once('error', error => {
      failed = true;
      if (!cause) cause = 'spawn';
      if (spawnCode === null && typeof error?.code === 'string') spawnCode = error.code;
    });
    child.once('close', (code, exitSignal) => resolveClose(code === 0 && exitSignal === null));
  });
  const timer = setTimeout(() => stop('timeout'), timeoutMs);
  const abort = () => stop('cancelled');
  signal?.addEventListener('abort', abort, { once: true });
  try {
    for await (const chunk of child.stdout) {
      bytes += chunk.length;
      if (bytes > maxBytes) { stop('output_limit'); break; }
      if (failed) { stop(); break; }
      await onChunk(chunk);
    }
  } catch (error) {
    if (['ENOSPC', 'EACCES', 'EPERM'].includes(error?.code)) storageCode = error.code;
    stop('sink');
  }
  finally {
    const succeeded = await closed; // Join before releasing locks or admitting another run.
    if (stderrFilter && !stderrFilter.finish()) stop('stderr');
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
    if (!succeeded || failed || (requireOutput && !bytes)) {
      throw Object.assign(new Error('backup_process_failed'), { code: storageCode,
        failure: cause ?? (succeeded ? 'empty' : 'exit'), stderrClass, spawnCode });
    }
  }
  return bytes;
}
