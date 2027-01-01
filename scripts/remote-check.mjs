/* Classifarr - Copyright (C) 2024-2027 Classifarr Contributors - GPL-3.0 */
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { connectCodespace } from './remote-checks/codespace.mjs';
import { openLedger } from './remote-checks/ledger.mjs';
import { createSnapshot, SnapshotRefused } from './remote-checks/snapshot.mjs';
import { callMachine, followJob, MachineFault, runJob } from './remote-checks/transport.mjs';

const EXIT = { passed: 0, failed: 1, infrastructure: 3, cancelled: 4, timeout: 4 };
const REFUSED = 2, KEPT_RESULTS = 30, SHOWN_FAILURES = 20, SHOWN_LINES = 12;
/** The machine switches itself off this long after the last sign of life, and the time counts. */
const IDLE_MS = 10 * 60_000;
const FREE_CORE_HOURS = 120;
const USAGE = `Usage: npm run check:remote -- <check ...> [--files <test file ...>] [--timeout <minutes>]
       npm run check:remote -- status | stop | cancel <job> | result <job>`;

const NO_RESULT = 'This is not a test result, and nothing was run on this computer.';

class Refused extends Error {}

function gitSetting(cwd, name) {
  try { return execFileSync('git', ['config', '--get', `classifarr.${name}`], { cwd, encoding: 'utf8', windowsHide: true }).trim(); } catch { return undefined; }
}

const stateFolderOf = ({ LOCALAPPDATA, XDG_STATE_HOME }) => path.join(LOCALAPPDATA ?? XDG_STATE_HOME ?? path.join(os.homedir(), '.local', 'state'), 'classifarr-remote-checks');

function readRequest(argv, root, cwd, definitions) {
  const [action, job, ...rest] = argv;
  if (['status', 'stop'].includes(action)) return { action };
  if (['cancel', 'result'].includes(action)) {
    if (!/^[\w-]+$/.test(job ?? '') || rest.length) throw new Refused(`Name one job number. "status" lists them.\n${USAGE}`);
    return { action, job };
  }
  const names = [], files = [];
  let timeout, list = names;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--files') list = files;
    else if (argv[i] === '--timeout') { timeout = Number(argv[i += 1]); list = names; if (!(timeout > 0)) throw new Refused(`--timeout needs a number of minutes.\n${USAGE}`); }
    else if (argv[i].startsWith('-')) throw new Refused(`Unknown option ${argv[i]}.\n${USAGE}`);
    else list.push(argv[i]);
  }
  const known = definitions.checks.map(check => check.name).join(', ');
  if (!names.length) throw new Refused(`Choose at least one check: ${known}.\n${USAGE}`);
  const checks = [...new Set(names)].map(name => definitions.checks.find(check => check.name === name) ?? (() => { throw new Refused(`There is no check "${name}". Known checks: ${known}.`); })());
  const chosen = files.map(file => {
    if (!existsSync(path.resolve(cwd, file))) throw new Refused(`There is no file ${file}.`);
    return path.relative(root, path.resolve(cwd, file)).replaceAll('\\', '/');
  });
  return { action: 'run', files: chosen, checks: shareFiles(checks, chosen).map(check => ({ ...check, timeoutMinutes: timeout ?? check.timeoutMinutes })) };
}

/** Gives every check the named files that belong to it. A file or a check left over would look tested without being it. */
function shareFiles(checks, files) {
  if (!files.length) return checks;
  const shared = checks.map(check => {
    const patterns = check.steps.filter(step => step.filesPattern).map(step => new RegExp(step.filesPattern));
    return { ...check, files: files.filter(file => patterns.some(pattern => pattern.test(file))) };
  });
  const unused = files.find(file => !shared.some(check => check.files.includes(file))), empty = shared.find(check => !check.files.length);
  if (unused) throw new Refused(`${unused} is no test file of ${checks.map(check => check.name).join(' or ')}.`);
  if (empty) throw new Refused(`None of the files belongs to the check "${empty.name}".`);
  return shared;
}
const indent = (text, lines) => text.split('\n').slice(0, lines).map(line => `      ${line}`).join('\n');

function report(result, folder, write) {
  for (const check of result.checks) {
    write(`${check.outcome.toUpperCase().padEnd(8)} ${check.name}${check.tests ? `: ${check.tests.passed} passed, ${check.tests.failed} failed, ${check.tests.skipped} skipped` : ''}`);
    for (const { file, name, message } of (check.failures ?? []).slice(0, SHOWN_FAILURES)) write(`    ${file ? `${file}: ` : ''}${name}\n${indent(message, SHOWN_LINES)}`);
    if (check.failures?.length > SHOWN_FAILURES) write(`    and ${check.failures.length - SHOWN_FAILURES} more in the result file`);
  }
  if (result.reason) write(result.reason);
  if (result.outcome === 'infrastructure') write(`The machine is at fault. ${NO_RESULT}`);
  if (result.cost) write(`Machine time this month: about ${result.cost.usedThisMonth} of ${result.cost.allowance} core-hours${result.cost.level === 'warn' ? '. This is more than two thirds.' : ''}`);
  write(`Result: ${path.join(folder, 'result.json')}`);
}

/** Runs the command and returns its exit code: 0 passed, 1 failed, 2 refused, 3 machine fault, 4 cancelled or too slow. */
export async function main(argv, options = {}) {
  const { write = line => console.log(line) } = options;
  try { return await carryOut(argv, { ...options, write }); } catch (error) {
    if (error instanceof Refused || error instanceof SnapshotRefused) { write(error.message); return REFUSED; }
    // Only a failed check may end with 1, so everything unexpected counts as a fault of the machinery.
    write(`${error instanceof MachineFault ? error.message : `The command could not do its work: ${error.stderr || error.stack}`}\n${NO_RESULT}`);
    return EXIT.infrastructure;
  }
}

async function carryOut(argv, { cwd = process.cwd(), stateFolder = stateFolderOf(process.env), write, definitions, allowance, connect }) {
  const root = path.resolve(execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8', windowsHide: true, stdio: 'pipe' }).trim());
  const results = path.join(root, '.tmp', 'remote-checks');
  const ledger = openLedger(path.join(stateFolder, 'usage.json'), { allowance: allowance ?? Number(gitSetting(root, 'remoteChecksCoreHours') ?? FREE_CORE_HOURS) });
  const known = definitions ?? JSON.parse(readFileSync(path.join(import.meta.dirname, 'remote-checks', 'checks.json'), 'utf8'));
  const bookFromNow = machine => ledger.record({ from: Date.now(), to: Date.now() + IDLE_MS, cores: machine.cores });

  const reach = async more => {
    if (connect) return connect(more);
    const repository = gitSetting(root, 'remoteChecksRepository');
    if (!repository) throw new Refused('No remote machine is set up. Name its private GitHub repository in the Git setting classifarr.remoteChecksRepository; docs/architecture/remote-checks-design.md describes the steps.');
    const origin = execFileSync('git', ['config', '--get', 'remote.origin.url'], { cwd: root, encoding: 'utf8', windowsHide: true }).trim();
    const versionIn = (file, pattern) => readFileSync(path.join(root, file), 'utf8').match(pattern)[1];
    const versions = { node: versionIn('.nvmrc', /([\d.]+)/), npm: versionIn('package.json', /"packageManager": "npm@([\d.]+)"/) };
    return connectCodespace({ repository, stateFolder, say: write, origin, versions, ...more });
  };
  const keep = (machine, { result, files }) => {
    const folder = path.join(results, result.jobId), resultFile = path.join(folder, 'result.json');
    const whole = { ...result, environment: { ...result.environment, provider: machine.name }, artifacts: Object.keys(files) };
    mkdirSync(folder, { recursive: true });
    for (const [name, content] of Object.entries(files)) writeFileSync(path.join(folder, path.basename(name)), content);
    writeFileSync(resultFile, `${JSON.stringify(whole, null, 2)}\n`);
    // The result is safe now; a problem with the count must not turn it into a fault.
    try {
      const finished = Date.parse(result.finishedAt);
      ledger.record({ from: finished - result.uptimeSeconds * 1000, to: finished + IDLE_MS, cores: machine.cores });
      bookFromNow(machine);
      const { used, allowance: limit, level } = ledger.state();
      whole.cost = { usedThisMonth: used, allowance: limit, level };
      writeFileSync(resultFile, `${JSON.stringify(whole, null, 2)}\n`);
    } catch (error) { write(error.message); }
    for (const old of readdirSync(results).sort().slice(0, -KEPT_RESULTS)) rmSync(path.join(results, old), { recursive: true, force: true });
    report(whole, folder, write);
    return EXIT[whole.outcome] ?? EXIT.infrastructure;
  };

  const request = readRequest(argv, root, cwd, known);
  if (request.action === 'status' || request.action === 'stop') {
    const machine = await reach({ start: false });
    if (!machine) write('The machine is switched off.');
    else if (request.action === 'stop') { await machine.stop(); ledger.stoppedAt(Date.now()); write('The machine is switched off now.'); }
    else for (const { jobs } of await callMachine(machine, { command: 'list' })) write(jobs.map(({ job, state }) => `${job}  ${state}`).join('\n') || 'The machine has no jobs.');
    const { used, allowance: limit } = ledger.state();
    write(`Machine time this month: about ${used} of ${limit} core-hours`);
    return 0;
  }
  if (request.action === 'cancel') {
    const machine = await reach({ start: false });
    if (!machine) throw new Refused('The machine is switched off, so no job is running.');
    await callMachine(machine, { command: 'cancel', job: request.job });
    write(`Job ${request.job} is being cancelled.`);
    return 0;
  }

  const { level, used, allowance: limit } = ledger.state();
  if (level === 'stop') throw new MachineFault(`The monthly allowance is nearly used up: about ${used} of ${limit} core-hours. Nothing was started.`);
  if (request.action === 'result') {
    const machine = await reach({});
    return keep(machine, await followJob({ machine, jobId: request.job, onLine: write }));
  }
  const snapshot = await createSnapshot({ cwd: root });
  try {
    const [missing] = await snapshot.missing(request.files);
    if (missing) throw new Refused(`${missing} would not be sent: Git ignores it, or its name is spelled differently.`);
    write(`Testing ${snapshot.uncommitted ? `${snapshot.changedFiles} uncommitted files on top of ` : ''}${snapshot.base.slice(0, 9)}${snapshot.newFiles.length ? `; new: ${snapshot.newFiles.join(', ')}` : ''}`);
    const machine = await reach({});
    bookFromNow(machine);
    const jobId = `${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}-${randomBytes(3).toString('hex')}`;
    write(`Job ${jobId} on ${machine.name}`);
    return keep(machine, await runJob({ machine, snapshot, jobId, checks: request.checks, install: known.install, installMinutes: known.installMinutes, minimumFreeGb: known.minimumFreeGb, onLine: write }));
  } finally {
    await snapshot.dispose();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) process.exitCode = await main(process.argv.slice(2));