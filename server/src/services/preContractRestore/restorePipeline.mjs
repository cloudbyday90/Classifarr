/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { spawn } from 'node:child_process';

const failure = (cause, spawnCode = null) => Object.assign(new Error('restore_process_failed'), { failure: cause, spawnCode });

/**
 * Bounded, shell-free two-child pipeline for the pre-update backup restore: `source`
 * (pg_restore writing the archive as SQL to stdout) feeds `apply` (psql running one
 * transaction from stdin), after `preamble` (SQL written to psql first, inside the same
 * transaction).
 *
 * psql commits only when its input ends, and its input is ended only after the source exited
 * cleanly. Any stderr from either child, a failed exit, a spawn error, cancellation, the time
 * limit or too much psql output kills BOTH children with SIGKILL before psql's input ends, so
 * the transaction is rolled back. The call joins both children before it settles. No stderr
 * text is kept; the rejection carries only `failure` (`cancelled`, `timeout`, `stderr`,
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
  const start = ({ command, args, environment }, stdin) => {
    const child = spawnFn(command, args, { shell: false, env: environment, stdio: [stdin, 'pipe', 'pipe'], windowsHide: true });
    children.push(child);
    child.stderr.on('data', () => stop('stderr'));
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
  const target = start(apply, 'pipe');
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
    if (preamble && !failed) target.child.stdin.write(preamble);
    reader.child.stdout.pipe(target.child.stdin, { end: false });
    const sourceOk = await reader.closed;
    if (!sourceOk && !failed) stop('exit');
    // Only a clean source ends psql's input, which lets it commit.
    if (!failed) target.child.stdin.end();
    else target.child.stdin.destroy();
    const applyOk = await target.closed;
    if (!applyOk && !failed) stop('exit');
  } finally {
    // Join both before the caller releases locks or decides the outcome.
    await Promise.all([reader.closed, target.closed]);
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
  if (failed) throw failure(cause ?? 'exit', spawnCode);
}
