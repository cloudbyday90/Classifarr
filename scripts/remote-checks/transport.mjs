/* Classifarr - Copyright (C) 2024-2027 Classifarr Contributors - GPL-3.0 */
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { gunzipSync } from 'node:zlib';
import { sendSnapshot } from './snapshot.mjs';

const RUNNER = readFileSync(path.join(import.meta.dirname, 'runner.mjs'), 'utf8');
// The machine keeps no copy of this tool: every call brings the runner along on standard input.
const BOOT = "const input=JSON.parse(require('fs').readFileSync(0,'utf8'));import('data:text/javascript;base64,'+Buffer.from(input.runner).toString('base64')).then(runner=>runner.main(input))";
const SILENCE_MS = 120_000, WAITING_MS = 3_600_000, MAX_BROKEN = 6, REST_MS = 3000;

/** The machine or the way to it is at fault. It says nothing about the code and is never a test result. */
export class MachineFault extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = 'MachineFault';
  }
}

/** Ends a connection together with the helper that SSH started for it; Windows would leave the helper running. */
export function endConnection(child) {
  if (process.platform !== 'win32') child.kill();
  else spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).once('error', () => child.kill());
}

/** Waits until a connection has ended. A helper that outlives it can hold its output open, so that it never closes. */
export function connectionEnd(child) {
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', resolve);
    child.once('exit', code => setTimeout(() => { child.stdout.destroy(); child.stderr.destroy(); resolve(code); }, REST_MS).unref());
  });
}

/** Runs one command of the runner on the machine and returns the events it reports. */
export function callMachine(machine, input, { onEvent = () => {}, silenceMs = SILENCE_MS, end = Infinity } = {}) {
  return new Promise((resolve, reject) => {
    const child = machine.spawn('node', ['-e', BOOT]), events = [];
    let errors = '', stopped = null;
    const stop = reason => { stopped = reason; endConnection(child); };
    const silence = setTimeout(() => stop('The machine did not answer for 2 minutes.'), silenceMs);
    createInterface({ input: child.stdout }).on('line', line => {
      silence.refresh();
      if (Date.now() > end) stop('The job took longer than all its time limits together.');
      let event;
      // A connection can print its own lines, such as a greeting, and can break off in the middle of one.
      try { event = JSON.parse(line); } catch { return; }
      events.push(event);
      onEvent(event);
    });
    child.stderr.on('data', data => { errors = (errors + data).slice(-2000); });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify({ ...input, root: machine.root, runner: RUNNER }));
    connectionEnd(child).finally(() => clearTimeout(silence)).then(code => {
      if (code === 0) resolve(events);
      else reject(new MachineFault(stopped ?? `The connection to the machine ended: ${errors.trim() || `code ${code}`}`));
    }, error => reject(new MachineFault(`The machine cannot be reached: ${error.message}`, { cause: error })));
  });
}

async function send(machine, snapshot, jobId) {
  const target = { url: machine.storeUrl, env: machine.gitEnvironment, ref: `refs/jobs/${jobId}` };
  try {
    await sendSnapshot(snapshot, target);
  } catch (first) {
    if (!machine.prepare) throw new MachineFault(`The files could not be sent: ${first.stderr || first.message}`, { cause: first });
    await machine.prepare();
    try { await sendSnapshot(snapshot, target); } catch (error) { throw new MachineFault(`The files could not be sent: ${error.stderr || error.message}`, { cause: error }); }
  }
}

/** Follows a job until its result is here. The job goes on by itself while the connection is broken. */
export async function followJob({ machine, jobId, spec, onLine = () => {}, reconnectMs = 10_000 }) {
  const files = {};
  let seen = 0, broken = 0, result = null, lost = null;
  const onEvent = event => {
    if (event.line !== undefined) { seen += 1; broken = 0; onLine(event.line); }
    if (event.file) files[event.file] = gunzipSync(Buffer.from(event.data, 'base64')).toString('utf8');
    if (event.lost) lost = event.lost;
    if (event.result) result = event.result;
  };
  const minutes = spec?.checks.reduce((sum, check) => sum + check.timeoutMinutes, 0) ?? 120;
  const end = Date.now() + minutes * 60_000 + WAITING_MS;
  while (!result && !lost) {
    try {
      await callMachine(machine, { command: spec ? 'run' : 'follow', job: jobId, spec, seen }, { onEvent, end });
      if (!result && !lost) throw new MachineFault('The machine ended the call without a result.');
    } catch (error) {
      broken += 1;
      if (!(error instanceof MachineFault) || broken > MAX_BROKEN || Date.now() > end) throw error;
      onLine(`${error.message} Trying again.`);
      await sleep(reconnectMs);
    }
  }
  if (lost) throw new MachineFault(lost);
  return { result, files };
}

/** Sends the snapshot, runs the checks on the machine and returns the result with its logs. */
export async function runJob({ machine, snapshot, jobId, checks, install = [], installMinutes = 10, docker = ['docker'], minimumFreeGb = 5, onLine, reconnectMs }) {
  await send(machine, snapshot, jobId);
  await snapshot.dispose();
  const { base, commit, tree, uncommitted, changedFiles, newFiles } = snapshot;
  const spec = { schemaVersion: 1, source: { base, commit, tree, uncommitted, changedFiles, newFiles }, checks, install, installMinutes, docker, minimumFreeGb };
  return followJob({ machine, jobId, spec, onLine, reconnectMs });
}
