/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { spawn } from 'node:child_process';
import { createCollationWarningFilter } from '../postgresToolWarnings.mjs';

const failure = (cause, spawnCode = null) => Object.assign(new Error('restore_process_failed'), { failure: cause, spawnCode });

/**
 * Bounded, shell-free two-child pipeline for the pre-update backup restore: `source`
 * (pg_restore writing the archive as SQL to stdout) feeds `apply` (psql reading stdin), after
 * `preamble` (SQL written to psql first).
 *
 * This function owns the transaction: it writes `BEGIN` before the preamble and `COMMIT` only
 * after the source exited cleanly. psql must not wrap its input itself (`--single-transaction`):
 * it takes any end of input as success and would commit half a backup when this process dies.
 * Without the `COMMIT`, the server rolls back once psql is gone.
 *
 * Any stderr from either child (but not the server's collation version warning, which psql prints
 * when it connects), a failed exit, a spawn error, cancellation, the time limit or
 * too much psql output kills BOTH children with SIGKILL, so the transaction is rolled back
 * unless psql already had its `COMMIT`. The call joins both children before it settles. No
 * stderr text is kept; the rejection carries only `failure` (`cancelled`, `timeout`, `stderr`,
 * `output_limit`, `spawn` or `exit`) and `spawnCode`.
 */
export async function runRestorePipeline({ source, apply, preamble = '', signal, timeoutMs = 60_000, spawnFn = spawn,
  maxOutputBytes = 1024 * 1024 }) {
  if (signal?.aborted) throw failure('cancelled');
  let cause = null;
  let spawnCode = null;
  let failed = false;
  const children = [];
  const stop = reason => {
    if (!cause && reason) cause = reason;
    failed = true;
    for (const child of children) child.kill('SIGKILL');
  };
  const start = ({ command, args, environment }, stdin, warnings = null) => {
    const child = spawnFn(command, args, { shell: false, env: environment, stdio: [stdin, 'pipe', 'pipe'], windowsHide: true });
    children.push(child);
    child.stderr.on('data', chunk => { if (!warnings?.accept(chunk)) stop('stderr'); });
    const closed = new Promise(resolve => {
      child.once('error', error => {
        if (spawnCode === null && typeof error?.code === 'string') spawnCode = error.code;
        stop('spawn');
      });
      child.once('close', (code, exitSignal) => resolve(code === 0 && exitSignal === null));
    });
    return { child, closed };
  };

  // psql first, so nothing the source writes is lost; its stdout carries only result rows.
  const warnings = createCollationWarningFilter();
  const target = start(apply, 'pipe', warnings);
  const reader = start(source, 'ignore');
  let printed = 0;
  target.child.stdout.on('data', chunk => {
    printed += chunk.length;
    if (printed > maxOutputBytes) stop('output_limit');
  });
  // psql ending early (an error with ON_ERROR_STOP) closes its input; the closed pipe is that failure.
  target.child.stdin.on('error', () => stop('exit'));
  const timer = setTimeout(() => stop('timeout'), timeoutMs);
  const abort = () => stop('cancelled');
  signal?.addEventListener('abort', abort, { once: true });
  try {
    if (!failed) target.child.stdin.write(`BEGIN;\n${preamble}`);
    reader.child.stdout.pipe(target.child.stdin, { end: false });
    const sourceOk = await reader.closed;
    if (!sourceOk && !failed) stop('exit');
    // Only a clean source, whose whole output is already written, gets the COMMIT.
    if (!failed) target.child.stdin.end('COMMIT;\n');
    else target.child.stdin.destroy();
    const applyOk = await target.closed;
    if (!failed && !warnings.finish()) stop('stderr');
    if (!applyOk && !failed) stop('exit');
  } finally {
    // Join both before the caller releases locks or decides the outcome.
    await Promise.all([reader.closed, target.closed]);
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
  if (failed) throw failure(cause ?? 'exit', spawnCode);
}
