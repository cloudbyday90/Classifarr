/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
// Runs a Node fixture or script as a child process for a test. The timeout is a hang guard, not a speed budget:
// under full-suite load a fixture can take several times longer than alone, so only a genuine hang should stop it.
// A test that asserts speed measures `elapsedMs` against its own, separately named budget.
import { afterAll } from '@jest/globals';
import { spawn, spawnSync } from 'node:child_process';
import { basename, join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { StringDecoder } from 'node:string_decoder';

export const NODE_FIXTURE_HANG_GUARD_MS = 60_000;
// Jest's own test timeout must outlast the hang guard, or Jest abandons the test before the diagnostic exists.
export const NODE_FIXTURE_TEST_TIMEOUT_MS = NODE_FIXTURE_HANG_GUARD_MS + 30_000;

const DEFAULT_MAX_BUFFER = 1024 * 1024;
const STDERR_TAIL_CHARS = 2000;
// After a kill, wait this long for the streams to close before reporting with whatever output arrived.
const CLOSE_GRACE_MS = 5000;
const active = new Set();

function signalGroup(pid) {
  // POSIX children start as process-group leaders (detached), so signalling the group reaches every member,
  // including ones that outlive the leader. ESRCH: the group is already gone. EPERM: a remaining member is not ours.
  try { process.kill(-pid, 'SIGKILL'); } catch (error) {
    if (error.code !== 'ESRCH' && error.code !== 'EPERM') throw error;
  }
}

function killTree(child) {
  if (!child.pid) return;
  if (process.platform !== 'win32') {
    signalGroup(child.pid);
    return;
  }
  // Windows has no process groups: taskkill /T walks the tree from a live parent, and an exited parent's pid may
  // already belong to an unrelated process, so only a running child is targeted.
  if (child.exitCode !== null || child.signalCode !== null) return;
  // child.kill() is TerminateProcess on the child alone; taskkill /T also ends grandchildren.
  const taskkill = process.env.SystemRoot ? join(process.env.SystemRoot, 'System32', 'taskkill.exe') : 'taskkill';
  const result = spawnSync(taskkill, ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 10_000 });
  if (result.status !== 0) child.kill('SIGKILL');
}

// Anything a test abandoned (for example after Jest's own timeout) is ended with its file's suite.
afterAll(() => { for (const child of active) killTree(child); active.clear(); });

const SOURCE_OPTIONS = new Set(['-e', '--eval', '-p', '--print', '-pe']);
// Options whose value names code to load: a data: URL is inline source, anything else is shown by basename.
const MODULE_OPTIONS = new Set(['-r', '--require', '--import', '--loader', '--experimental-loader']);
// Options whose value is a fixed keyword and safe to show.
const KEYWORD_OPTIONS = new Set(['--input-type', '--experimental-default-type', '--unhandled-rejections', '--dns-result-order']);
// Other options that take a value; the value is shown as <value>.
const VALUE_OPTIONS = new Set([
  '-C', '--conditions', '--env-file', '--env-file-if-exists', '--title', '--redirect-warnings', '--disable-warning',
  '--diagnostic-dir', '--report-dir', '--report-filename', '--report-signal', '--heapsnapshot-signal', '--icu-data-dir',
  '--openssl-config', '--tls-cipher-list', '--secure-heap', '--secure-heap-min', '--inspect-port', '--debug-port',
  '--cpu-prof-dir', '--cpu-prof-name', '--heap-prof-dir', '--heap-prof-name', '--trace-event-categories',
  '--trace-event-file-pattern', '--localstorage-file', '--snapshot-blob', '--security-revert', '--watch-path',
  '--test-reporter', '--test-reporter-destination', '--test-name-pattern', '--test-skip-pattern', '--test-shard',
  '--test-concurrency', '--test-timeout', '--experimental-config-file', '--run', '--stack-size',
]);

function renderOptionValue(name, value) {
  if (SOURCE_OPTIONS.has(name)) return '<inline source>';
  if (MODULE_OPTIONS.has(name)) return value.startsWith('data:') ? '<inline source>' : basename(value);
  if (KEYWORD_OPTIONS.has(name)) return value;
  return '<value>';
}

function takesValue(name) {
  return SOURCE_OPTIONS.has(name) || MODULE_OPTIONS.has(name) || KEYWORD_OPTIONS.has(name) || VALUE_OPTIONS.has(name);
}

// Names node options and the script, never inline source, later arguments or the environment.
function summarizeCommand(args) {
  const parts = ['node'];
  let index = 0, inlineSource = false;
  while (index < args.length && args[index].startsWith('-') && args[index] !== '-') {
    const option = args[index];
    index += 1;
    if (option === '--') break;
    const equals = option.indexOf('=');
    const name = option.startsWith('--') && equals > 0 ? option.slice(0, equals) : option;
    if (name !== option) {
      // --name=value: render the value like the separate form, and keep unlisted flags (V8 sizes and similar) as given.
      parts.push(takesValue(name) ? `${name}=${renderOptionValue(name, option.slice(equals + 1))}` : option);
    } else if (takesValue(name)) {
      parts.push(index < args.length ? `${name} ${renderOptionValue(name, args[index])}` : name);
      index += 1;
    } else {
      parts.push(option);
    }
    if (SOURCE_OPTIONS.has(name)) { inlineSource = true; break; }
  }
  // With inline source every remaining argument belongs to the program; otherwise the first one is the script.
  if (!inlineSource && index < args.length) { parts.push(basename(args[index])); index += 1; }
  const remaining = args.length - index;
  if (remaining > 0) parts.push(`(+${remaining} arguments)`);
  return parts.join(' ');
}

/**
 * Runs `node ...args` and resolves with what happened. It rejects only when the process cannot be started, with
 * "could not start <command>: <reason>"; exit codes, signals, the hang guard, the output limit and an input that
 * cannot be written all resolve, the last three with `killed` set.
 * Options: env (replaces the environment when given), cwd, input (written to stdin, which is then closed),
 * maxBuffer (bytes per stream; exceeding it ends the process), timeoutMs (hang guard), encoding ('buffer' for raw).
 * @returns {Promise<{stdout, stderr, code, status, signal, killed, timedOut, maxBufferExceeded, stdinError, elapsedMs,
 *   timeoutMs, command}>}
 */
export function runNodeFixture(args, {
  env, cwd, input, maxBuffer = DEFAULT_MAX_BUFFER, timeoutMs = NODE_FIXTURE_HANG_GUARD_MS, encoding = 'utf8',
} = {}) {
  if (!Array.isArray(args) || !args.every(arg => typeof arg === 'string')) throw new TypeError('node fixture arguments must be strings');
  const command = summarizeCommand(args);
  return new Promise((resolve, reject) => {
    const started = performance.now();
    let child;
    try {
      child = spawn(process.execPath, args, {
        cwd, env, shell: false, windowsHide: true, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (error) {
      reject(new Error(`could not start ${command}: ${error.message}`, { cause: error }));
      return;
    }
    active.add(child);
    const output = { stdout: [], stderr: [] }, bytes = { stdout: 0, stderr: 0 };
    let timedOut = false, maxBufferExceeded = false, stdinError = null, killed = false, settled = false, graceTimer, hangGuard;
    const stop = reason => {
      if (killed || settled) return;
      killed = true;
      clearTimeout(hangGuard);
      if (reason === 'timeout') timedOut = true;
      else if (reason === 'maxBuffer') maxBufferExceeded = true;
      killTree(child);
      graceTimer = setTimeout(() => finish(child.exitCode, child.signalCode), CLOSE_GRACE_MS);
    };
    hangGuard = setTimeout(() => stop('timeout'), timeoutMs);
    // Output is kept as bytes up to maxBuffer; text is decoded once, so a character cut by the limit is dropped
    // rather than split into a replacement character.
    const decode = stream => {
      const buffer = Buffer.concat(output[stream]);
      if (encoding === 'buffer') return buffer;
      const decoder = new StringDecoder(encoding);
      const text = decoder.write(buffer);
      return bytes[stream] > maxBuffer ? text : text + decoder.end();
    };
    function finish(code, signal) {
      if (settled) return;
      settled = true;
      clearTimeout(hangGuard); clearTimeout(graceTimer);
      active.delete(child);
      // Group members that outlived the leader without holding its output are ended with the run.
      if (process.platform !== 'win32' && child.pid) signalGroup(child.pid);
      child.stdout.destroy(); child.stderr.destroy();
      resolve({
        // `status` repeats `code` under spawnSync's name, so spawnSync-shaped assertions read unchanged.
        stdout: decode('stdout'), stderr: decode('stderr'), code, status: code, signal, killed, timedOut, maxBufferExceeded,
        stdinError, elapsedMs: Math.round(performance.now() - started), timeoutMs, command,
      });
    }
    for (const stream of ['stdout', 'stderr']) {
      child[stream].on('data', chunk => {
        const room = maxBuffer - bytes[stream];
        bytes[stream] += chunk.length;
        if (room > 0) output[stream].push(room >= chunk.length ? chunk : chunk.subarray(0, room));
        if (bytes[stream] > maxBuffer) stop('maxBuffer');
      });
    }
    // A child that exits without reading its input closes the pipe early (EPIPE, or EOF on Windows); the exit status
    // still reports the run. Any other input failure means the fixture did not get its input, so it is stopped.
    const inputFailed = error => {
      if (stdinError) return;
      stdinError = error;
      stop('stdin');
    };
    child.stdin.on('error', error => { if (error.code !== 'EPIPE' && error.code !== 'EOF') inputFailed(error); });
    child.once('error', error => {
      if (settled) return;
      settled = true;
      clearTimeout(hangGuard); clearTimeout(graceTimer);
      active.delete(child);
      killTree(child);
      reject(new Error(`could not start ${command}: ${error.message}`, { cause: error }));
    });
    child.once('close', finish);
    try { child.stdin.end(input); } catch (error) { inputFailed(error); }
  });
}

/** An assertion-friendly account of a run: status, timing, a safe command summary and the stderr tail. */
export function describeNodeFixtureRun(result) {
  const stderr = Buffer.isBuffer(result.stderr) ? result.stderr.toString('utf8') : result.stderr;
  const tail = stderr.length > STDERR_TAIL_CHARS ? `...${stderr.slice(-STDERR_TAIL_CHARS)}` : stderr;
  const ending = result.timedOut ? `killed by the ${result.timeoutMs} ms hang guard`
    : result.maxBufferExceeded ? 'killed after exceeding its output limit'
      : result.stdinError ? `killed because its input could not be written (${result.stdinError.code ?? result.stdinError.message})`
        : `exited with code ${result.code}${result.signal ? ` (signal ${result.signal})` : ''}`;
  return [
    `Node fixture ${result.command} ${ending}`,
    `elapsed: ${result.elapsedMs} ms; hang guard: ${result.timeoutMs} ms; killed: ${result.killed}; exit code: ${result.code}; signal: ${result.signal}`,
    `stdout: ${result.stdout.length} ${Buffer.isBuffer(result.stdout) ? 'bytes' : 'characters'}`,
    `stderr tail:\n${tail || '(empty)'}`,
  ].join('\n');
}

function failure(result) {
  return Object.assign(new Error(describeNodeFixtureRun(result)), { result });
}

/** Throws the diagnostic unless the process exited by itself (any exit code), for tests that assert a failure code. */
export function assertNodeFixtureExited(result) {
  if (result.killed || result.signal || result.code === null) throw failure(result);
  return result;
}

/** Throws the diagnostic unless the process exited by itself with code 0. */
export function assertNodeFixtureSucceeded(result) {
  if (assertNodeFixtureExited(result).code !== 0) throw failure(result);
  return result;
}
