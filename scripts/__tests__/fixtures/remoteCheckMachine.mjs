/* Classifarr - Copyright (C) 2024-2027 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createSnapshot } from '../../remote-checks/snapshot.mjs';
import { runJob } from '../../remote-checks/transport.mjs';
import { copyOfRepository, temporaryFolder } from './remoteCheckRepo.mjs';

const REPORT = `import { writeFileSync } from 'node:fs';
const failed = process.argv[3] === 'fail';
writeFileSync(process.argv[2], JSON.stringify({ numPassedTests: 7, numFailedTests: failed ? 1 : 0, numPendingTests: 2, testResults: [
  { name: '/work/a.test.mjs', message: '', assertionResults: [{ fullName: 'adds numbers', status: failed ? 'failed' : 'passed', failureMessages: failed ? ['Expected 2, received 3'] : [] }] },
] }));
process.exit(failed ? 1 : 0);`;
const HANG = `import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { writeFileSync } from 'node:fs';
const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', detached: process.argv[3] === 'apart' });
writeFileSync(process.argv[2], String(child.pid));
setInterval(() => {}, 1000);`;
const INSTALL = `import { appendFileSync, mkdirSync } from 'node:fs';
mkdirSync('node_modules', { recursive: true });
appendFileSync(process.argv[2], process.cwd() + '\\n');`;
const DOCKER = `import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
const [list, command, ...rest] = process.argv.slice(2);
if (command === 'version') { if (list.endsWith('down')) process.exit(1); console.log('29.0.0'); }
if (command === 'ps') console.log(existsSync(list) ? readFileSync(list, 'utf8') : '');
if (command === 'rm') {
  appendFileSync(list + '.removed', rest.slice(2).join(' ') + '\\n');
  writeFileSync(list, '');
  if (rest.includes('stubborn')) { console.error('removal already in progress'); process.exit(1); }
}`;
const START = {
  '.gitignore': 'node_modules/\n',
  'package.json': '{}\n', 'package-lock.json': '{}\n',
  'value.txt': 'committed\n',
  'report.mjs': REPORT, 'hang.mjs': HANG, 'install.mjs': INSTALL, 'docker.mjs': DOCKER,
};

export const node = (...command) => ({ name: 'step', folder: '.', command: ['node', ...command] });
export const inline = source => node('--input-type=module', '--eval', source);
export const check = (name, steps, more) => ({ name, timeoutMinutes: 1, packages: [], steps: [steps].flat(), ...more });

/** Stands for the remote computer: another folder on this one, reached by starting a process. */
function localMachine(root, env = {}) {
  return {
    root,
    storeUrl: path.join(root, 'store.git'),
    spawn: (command, args) => spawn(command === 'node' ? process.execPath : command, args, { env: { ...process.env, ...env }, windowsHide: true }),
  };
}

export function setup(t, env) {
  const folder = temporaryFolder(t), place = copyOfRepository(folder, START);
  return { folder, repo: place.repo, machine: localMachine(folder, env) };
}

let lastJob = 0;
export async function start({ repo, machine }, checks, more = {}) {
  const snapshot = await createSnapshot({ cwd: repo }), lines = [];
  const jobId = more.jobId ?? `job-${lastJob += 1}`;
  try {
    const { result, files } = await runJob({ machine, snapshot, jobId, checks: [checks].flat(), minimumFreeGb: 0, onLine: line => lines.push(line), ...more });
    return { result, files, lines, jobId };
  } finally {
    await snapshot.dispose();
  }
}

export function isRunning(pid) {
  try { process.kill(pid, 0); } catch { return false; }
  // On Linux an ended process stays listed as a zombie until its parent asks for it.
  try { return process.platform !== 'linux' || !/^State:\s+Z/m.test(readFileSync(`/proc/${pid}/status`, 'utf8')); } catch { return false; }
}
export async function until(condition, what) {
  for (const end = Date.now() + 30_000; Date.now() < end; await sleep(50)) if (await condition()) return;
  assert.fail(`Waited 30 seconds for ${what}`);
}
