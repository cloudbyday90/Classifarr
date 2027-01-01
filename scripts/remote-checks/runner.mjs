/* Classifarr - Copyright (C) 2024-2027 Classifarr Contributors - GPL-3.0 */
// Runs on the remote machine. It is sent along with every call, so it may only use what Node itself provides.
import { execFile, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, closeSync, existsSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statfsSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { gzipSync } from 'node:zlib';

const LOOK_MS = 250, ALIVE_MS = 30_000, START_MS = 20_000, PROGRESS_MS = 300_000;
const KEPT_JOBS = 20, MAX_LOG_BYTES = 5 * 1024 * 1024, MAX_FAILURES = 50, MAX_MESSAGE = 3000;
// Nothing else of the machine's environment reaches a check; the access token of the machine stays out of it.
const PASSED_ON = ['HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'DOCKER_HOST', 'SystemRoot', 'SystemDrive', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'PATHEXT', 'ComSpec'];
// A failed installation is the fault of the machine or the network, unless npm names a mistake in the project.
const PACKAGE_MISTAKE = /\b(EUSAGE|ERESOLVE|ETARGET|E404|EJSONPARSE|EBADENGINE|E(STRICT)?ALLOWSCRIPTS)\b/;
const MARK = 'CLASSIFARR_REMOTE_JOB';
const run = promisify(execFile);

const readJson = file => JSON.parse(readFileSync(file, 'utf8'));
const readIfThere = file => (existsSync(file) ? readFileSync(file, 'utf8') : '');
const emit = event => process.stdout.write(`${JSON.stringify(event)}\n`);
const duration = ms => (ms < 60_000 ? `${Math.round(ms / 1000)} s` : `${Math.floor(ms / 60_000)} min ${Math.round(ms / 1000) % 60} s`);
function writeWhole(file, value) {
  writeFileSync(`${file}.new`, JSON.stringify(value));
  renameSync(`${file}.new`, file);
}

class MachineProblem extends Error {}

// ---- Calls from the other side -------------------------------------------------------------------------------------

export async function main({ command, root, job, runner, spec, seen = 0 }) {
  const home = path.resolve(os.homedir(), root), folder = job && path.join(home, 'jobs', job);
  if (command === 'list') return emit({ jobs: listJobs(home) });
  if (command === 'cancel') return writeFileSync(path.join(folder, 'cancel'), '');
  if (command === 'run' && !existsSync(path.join(folder, 'spec.json'))) {
    mkdirSync(folder, { recursive: true });
    writeFileSync(path.join(folder, 'runner.mjs'), runner);
    writeWhole(path.join(folder, 'spec.json'), spec);
    const log = openSync(path.join(folder, 'supervisor.log'), 'a');
    spawn(process.execPath, [path.join(folder, 'runner.mjs'), 'supervise', home, folder], { cwd: home, detached: true, windowsHide: true, stdio: ['ignore', log, log] }).unref();
  }
  return follow(folder, seen);
}

function isAlive(folder) {
  if (!existsSync(path.join(folder, 'spec.json'))) return false;
  if (!existsSync(path.join(folder, 'state.json'))) return Date.now() - statSync(path.join(folder, 'spec.json')).mtimeMs < START_MS;
  const { pid } = readJson(path.join(folder, 'state.json'));
  try { process.kill(pid, 0); } catch { return false; }
  // After a restart of the machine the number may belong to another process.
  return process.platform !== 'linux' || readIfThere(`/proc/${pid}/cmdline`).includes(folder);
}

function listJobs(home) {
  const jobs = path.join(home, 'jobs');
  if (!existsSync(jobs)) return [];
  return readdirSync(jobs).sort().filter(job => existsSync(path.join(jobs, job, 'spec.json'))).map(job => {
    const folder = path.join(jobs, job);
    if (existsSync(path.join(folder, 'result.json'))) return { job, state: readJson(path.join(folder, 'result.json')).outcome };
    return { job, state: isAlive(folder) ? 'running' : 'lost' };
  });
}

async function follow(folder, seen) {
  if (!existsSync(path.join(folder, 'spec.json'))) return emit({ lost: 'The machine does not know this job.' });
  let position = seen, lastSign = Date.now();
  const passOn = () => {
    const lines = readIfThere(path.join(folder, 'progress.log')).split('\n').slice(0, -1);
    for (const line of lines.slice(position)) { emit({ line }); lastSign = Date.now(); }
    position = Math.max(position, lines.length);
  };
  for (;;) {
    const alive = isAlive(folder);
    passOn();
    if (existsSync(path.join(folder, 'result.json'))) break;
    if (!alive) return emit({ lost: 'The job ended on the machine without a result.' });
    if (Date.now() - lastSign > ALIVE_MS) { emit({ alive: true }); lastSign = Date.now(); }
    await sleep(LOOK_MS);
  }
  for (const name of readdirSync(path.join(folder, 'files'))) {
    emit({ file: name, data: gzipSync(readFileSync(path.join(folder, 'files', name)).subarray(-MAX_LOG_BYTES)).toString('base64') });
  }
  return emit({ result: readJson(path.join(folder, 'result.json')) });
}

// ---- The job -------------------------------------------------------------------------------------------------------

function killTree(child, folder) {
  if (process.platform === 'win32') {
    if (child.exitCode === null) spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    return;
  }
  try { process.kill(-child.pid, 'SIGKILL'); } catch { /* The group is already gone. */ }
  endMarkedProcesses(folder);
}

/** A long step can run in parts side by side. Chosen files stay together, because a part without a test fails. */
function divide({ steps, files }) {
  return steps.flatMap(step => (step.shards > 1 && !files?.length ? Array.from({ length: step.shards }, (_, index) => ({
    ...step, name: `${step.name}, part ${index + 1} of ${step.shards}`, command: [...step.command, `--shard=${index + 1}/${step.shards}`],
  })) : [step]));
}

/** Also finds processes that left the group of their check: the folder of the job is in their environment. */
function endMarkedProcesses(folder) {
  if (process.platform !== 'linux') return;
  for (const pid of readdirSync('/proc').filter(name => /^\d+$/.test(name))) {
    try {
      if (readFileSync(`/proc/${pid}/environ`, 'latin1').split('\0').some(value => value.startsWith(`${MARK}=${folder}`))) process.kill(Number(pid), 'SIGKILL');
    } catch { /* Ended in the meantime, or not ours. */ }
  }
}

function runStep([command, ...args], { cwd, env, signal, folder, base }) {
  const out = openSync(`${base}.out`, 'w'), err = openSync(`${base}.err`, 'w');
  return new Promise(resolve => {
    const child = spawn(command, args, { cwd, env, windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', out, err] });
    const end = () => killTree(child, folder);
    const finish = (exitCode, reason) => {
      signal.removeEventListener('abort', end);
      closeSync(out); closeSync(err);
      if (reason) appendFileSync(`${base}.err`, `${reason}\n`);
      resolve({ exitCode, killedBySystem: !signal.aborted && (exitCode === 137 || child.signalCode === 'SIGKILL') });
    };
    child.once('error', error => finish(127, error.message));
    child.once('exit', code => finish(code ?? 1));
    if (signal.aborted) end(); else signal.addEventListener('abort', end, { once: true });
  });
}

const lastLines = text => text.replace(/\u001B\[[\d;]*m/g, '').trimEnd().split('\n').slice(-40).join('\n').slice(-MAX_MESSAGE);

/** Reads the report that Jest and Vitest write in the same form. A test run that was ended can leave a part of it. */
function readReport(file) {
  let report;
  try { report = readJson(file); } catch { return null; }
  const failures = report.testResults.flatMap(suite => {
    const failed = suite.assertionResults.filter(result => result.status === 'failed')
      .map(result => ({ file: suite.name, name: result.fullName, message: lastLines(result.failureMessages.join('\n').slice(0, MAX_MESSAGE)) }));
    return failed.length || suite.status !== 'failed' ? failed : [{ file: suite.name, name: 'the whole file', message: lastLines(suite.message.slice(0, MAX_MESSAGE)) }];
  });
  return { tests: { passed: report.numPassedTests, failed: report.numFailedTests, skipped: report.numPendingTests }, failures };
}

/** Since when this machine is ours: its container can be younger than the computer below it. */
function secondsSinceStart() {
  const started = Number(readIfThere('/proc/1/stat').split(') ')[1]?.split(' ')[19] ?? 0) / 100;
  return Math.round(os.uptime() - started);
}

const processorSeconds = () => os.cpus().reduce((sum, { times }) => sum + times.user + times.nice + times.sys + times.irq, 0) / 1000;
/** How many processes the system has ended for lack of memory, also inside containers. */
const memoryKills = () => Number(readIfThere('/proc/vmstat').match(/^oom_kill (\d+)$/m)?.[1] ?? 0);
const usedMemoryMb = () => Math.round((os.totalmem() - os.freemem()) / 1024 / 1024);

class Job {
  constructor(home, folder) {
    Object.assign(this, { home, folder, name: path.basename(folder), work: path.join(home, 'work'), files: path.join(folder, 'files') });
    this.spec = readJson(path.join(folder, 'spec.json'));
    this.cancelled = new AbortController();
    // Short, because the path of a Unix socket may have only about 100 characters.
    this.temporary = path.join(os.tmpdir(), `cc-${createHash('sha256').update(home).digest('hex').slice(0, 8)}`);
  }

  say(line) { appendFileSync(path.join(this.folder, 'progress.log'), `${line}\n`); }

  async git(cwd, ...args) { return (await run('git', args, { cwd, windowsHide: true, maxBuffer: 64 * 1024 * 1024 })).stdout.trim(); }

  async docker(...args) {
    const [command, ...first] = this.spec.docker;
    return (await run(command, [...first, ...args], { cwd: this.work, env: this.environment(), windowsHide: true, timeout: 60_000 })).stdout.trim();
  }

  environment() {
    const kept = Object.fromEntries(PASSED_ON.filter(name => process.env[name] !== undefined).map(name => [name, process.env[name]]));
    const PATH = [path.dirname(process.execPath), process.env.PATH ?? process.env.Path].join(path.delimiter);
    // A machine that is a container itself gets another address for test containers, which some tests refuse.
    const nearby = /^(unix:|npipe:|$)/.test(process.env.DOCKER_HOST ?? '') ? { TESTCONTAINERS_HOST_OVERRIDE: 'localhost' } : {};
    return { ...kept, ...nearby, PATH, CI: 'true', TMPDIR: this.temporary, TEMP: this.temporary, TMP: this.temporary, [MARK]: this.folder };
  }

  /** One job at a time: two would falsify each other's times and could run out of memory. */
  async waitForTurn() {
    const lock = path.join(this.home, 'running'), own = path.join(this.folder, 'name');
    writeFileSync(own, this.name);
    for (let told = null; !this.cancelled.signal.aborted; await sleep(LOOK_MS)) {
      // The link appears together with its content, so an empty file is always a leftover.
      try { linkSync(own, lock); return () => rmSync(lock, { force: true }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
      const other = readIfThere(lock);
      if (!other || !isAlive(path.join(this.home, 'jobs', other))) { rmSync(lock, { force: true }); continue; }
      if (told !== other) { this.say(`Waiting for job ${other}`); told = other; }
    }
    return null;
  }

  /** The machine has no other use, so every labelled container belongs to a check that has ended. */
  async removeTestContainers() {
    const list = (await this.docker('ps', '--all', '--quiet', '--filter', 'label=org.testcontainers=true')).split('\n').filter(Boolean);
    // One of them removes itself at the same time; that is no reason to lose a finished result.
    if (list.length) await this.docker('rm', '--force', '--volumes', ...list).catch(error => this.say(`Docker: ${lastLines(error.stderr || error.message)}`));
  }

  async checkOut() {
    const { source } = this.spec, store = path.join(this.home, 'store.git');
    const update = async () => {
      if (!existsSync(path.join(this.work, '.git'))) await this.git(this.home, 'clone', '--quiet', '--shared', '--no-checkout', store, this.work);
      await this.git(this.work, 'fetch', '--quiet', '--force', '--tags', 'origin', `+refs/jobs/${this.name}:refs/remote-check`);
      await this.git(this.work, 'checkout', '--quiet', '--force', '--detach', source.commit);
      await this.git(this.work, 'clean', '-ffdxq', '--exclude=node_modules');
    };
    try { await update(); } catch (error) {
      this.say(`Starting with a new checkout: ${lastLines(error.message)}`);
      rmSync(this.work, { recursive: true, force: true });
      rmSync(path.join(this.home, 'installed.json'), { force: true });
      await update();
    }
    for (const area of ['.', 'server', 'client']) for (const cache of ['.cache', '.vite', '.vitest']) rmSync(path.join(this.work, area, 'node_modules', cache), { recursive: true, force: true });
    const tree = await this.git(this.work, 'rev-parse', 'HEAD^{tree}');
    if (tree !== source.tree) throw new MachineProblem(`The machine checked out ${tree} instead of ${source.tree}.`);
  }

  async describeMachine() {
    const ask = async question => { try { return await question(); } catch { return null; } };
    return {
      system: readIfThere('/etc/os-release').match(/^PRETTY_NAME="(.+)"$/m)?.[1] ?? `${os.type()} ${os.release()}`,
      cores: os.availableParallelism(), memoryGb: Math.round(os.totalmem() / 1024 ** 3),
      node: process.version, npm: await ask(async () => (await run('npm', ['--version'], { env: this.environment() })).stdout.trim()),
      docker: this.spec.checks.some(check => check.docker) ? await ask(() => this.docker('version', '--format', '{{.Server.Version}}')) : null,
    };
  }

  /** Package folders are kept between jobs as long as everything that decides their content is the same. */
  installSteps(check) {
    const record = path.join(this.home, 'installed.json'), installed = existsSync(record) ? readJson(record) : {};
    return check.packages.flatMap(area => {
      const parts = ['package-lock.json', 'package.json', '.npmrc'].map(name => readIfThere(path.join(this.work, area, name)));
      const key = createHash('sha256').update(JSON.stringify([parts, process.version, this.machine.npm])).digest('hex');
      if (installed[area] === key) return [];
      const note = value => { installed[area] = value; writeWhole(record, installed); };
      return [{ name: `install packages in ${area}`, folder: area, command: this.spec.install, install: true, before: () => note(null), after: () => note(key) }];
    });
  }

  async runSteps(check, steps, signal, atATime) {
    const waiting = steps.map((step, index) => ({ step, base: path.join(this.folder, `${check.name}.${steps[0]?.install ? 'install' : 'step'}${index}`) }));
    const finished = waiting.map(() => null);
    const worker = async () => {
      for (let next; (next = waiting.shift()) && !signal.aborted;) {
        const { step, base } = next, report = step.report ? `${base}.report.json` : null;
        const files = step.filesOption && check.files?.length ? [...step.filesOption, ...check.files.map(file => path.posix.relative(step.folder, file))] : [];
        const command = [...step.command, ...files].map(part => part.replaceAll('{report}', report).replaceAll('{cores}', String(os.availableParallelism())));
        step.before?.();
        const outcome = await runStep(command, { cwd: path.join(this.work, step.folder), env: this.environment(), signal, folder: this.folder, base });
        if (outcome.exitCode === 0) step.after?.();
        finished[steps.indexOf(step)] = { step, base, ...outcome, report: report && readReport(report) };
      }
    };
    await Promise.all(Array.from({ length: atATime }, worker));
    return finished.filter(Boolean);
  }

  collectFiles(check, steps, failed) {
    for (const kind of ['out', 'err']) {
      const text = steps.map(({ step, base }) => (steps.length > 1 ? `--- ${step.name}\n` : '') + readIfThere(`${base}.${kind}`)).join('\n');
      writeFileSync(path.join(this.files, `${check.name}.${kind}.log`), text);
    }
    const reports = steps.map(({ base }) => `${base}.report.json`).filter(existsSync);
    if (failed) reports.forEach((file, index) => writeFileSync(path.join(this.files, `${check.name}.report${index || ''}.json`), readFileSync(file)));
    for (const { base } of steps) for (const kind of ['out', 'err', 'report.json']) rmSync(`${base}.${kind}`, { force: true });
  }

  /** Says what a check has shown. It passed only when every step ran to its end; anything unclear is a machine fault. */
  judge(check, { installs, installed, installLimit, steps, limit, memoryShort }) {
    if (this.cancelled.signal.aborted) return ['cancelled'];
    const last = ({ base }) => lastLines(`${readIfThere(`${base}.out`).slice(-MAX_MESSAGE)}\n${readIfThere(`${base}.err`).slice(-MAX_MESSAGE)}`);
    const broken = installed.find(step => step.exitCode !== 0);
    if (broken && !installLimit.aborted && PACKAGE_MISTAKE.test(last(broken))) return ['failed'];
    if (broken || installed.length < installs.length) return ['infrastructure', `Installing packages failed: ${broken ? last(broken) : 'it took too long.'}`];
    if (limit.aborted) return ['timeout', `${check.name} took longer than ${check.timeoutMinutes} minutes.`];
    if (memoryShort || steps.some(step => step.killedBySystem)) return ['infrastructure', `The system ended a process of ${check.name}, probably for lack of memory.`];
    const unfinished = steps.find(({ step, report }) => step.report && !report?.failures.length && !(report?.tests.passed + report?.tests.failed > 0));
    if (unfinished) return ['infrastructure', `The tests of ${check.name} did not run to their end: ${last(unfinished)}`];
    if (steps.some(step => step.exitCode !== 0)) return ['failed'];
    return steps.length === check.steps.length ? ['passed'] : ['infrastructure', `${check.name} did not run completely.`];
  }

  async runCheck(asked) {
    const check = { ...asked, steps: divide(asked) };
    if (check.docker && !this.machine.docker) return { name: check.name, outcome: 'infrastructure', reason: 'Docker does not answer on the machine.' };
    if (check.docker) await this.removeTestContainers();
    const installs = this.installSteps(check), installLimit = AbortSignal.timeout(this.spec.installMinutes * 60_000);
    if (installs.length) this.say(`${check.name}: installing packages`);
    const installed = await this.runSteps(check, installs, AbortSignal.any([this.cancelled.signal, installLimit]), 1);
    const ready = installed.length === installs.length && installed.every(step => step.exitCode === 0);

    this.say(`${check.name}: started`);
    const begin = Date.now(), processor = processorSeconds(), kills = memoryKills(), limit = AbortSignal.timeout(check.timeoutMinutes * 60_000);
    let highestMemoryMb = usedMemoryMb(), steps = [];
    const memory = setInterval(() => { highestMemoryMb = Math.max(highestMemoryMb, usedMemoryMb()); }, 1000);
    const progress = setInterval(() => this.say(`${check.name}: still running after ${duration(Date.now() - begin)}`), PROGRESS_MS);
    try {
      const atATime = check.parallel ? Math.max(2, Math.floor(os.availableParallelism() / 2)) : Math.max(1, ...check.steps.map(step => step.shards ?? 1));
      if (ready) steps = await this.runSteps(check, check.steps, AbortSignal.any([this.cancelled.signal, limit]), atATime);
    } finally {
      clearInterval(memory); clearInterval(progress);
      endMarkedProcesses(this.folder);
    }
    const spent = Date.now() - begin, usedProcessor = processorSeconds() - processor;
    if (check.docker) await this.removeTestContainers();

    const all = [...installed, ...steps], bad = all.filter(step => step.exitCode !== 0);
    const [outcome, reason] = this.judge(check, { installs, installed, installLimit, steps, limit, memoryShort: memoryKills() > kills });
    const failures = bad.flatMap(({ step, base, report }) => (report?.failures.length ? report.failures
      : [{ name: step.name, message: lastLines(`${readIfThere(`${base}.out`).slice(-MAX_MESSAGE)}\n${readIfThere(`${base}.err`).slice(-MAX_MESSAGE)}`) }]));
    const reports = steps.map(step => step.report).filter(Boolean);
    const count = kind => reports.reduce((sum, { tests }) => sum + tests[kind], 0);
    const tests = reports.length ? { passed: count('passed'), failed: count('failed'), skipped: count('skipped') } : null;
    this.collectFiles(check, all, outcome !== 'passed');
    this.say(`${check.name}: ${outcome} after ${duration(spent)}${tests ? `, ${tests.passed} passed, ${tests.failed} failed, ${tests.skipped} skipped` : ''}`);
    return {
      name: check.name, outcome, reason, startedAt: new Date(begin).toISOString(), seconds: spent / 1000, exitCode: bad[0]?.exitCode ?? 0,
      tests, failures: failures.slice(0, MAX_FAILURES), processorSeconds: Math.round(usedProcessor), highestMemoryMb,
      steps: all.length > 1 ? all.map(({ step, exitCode }) => ({ name: step.name, exitCode })) : undefined,
    };
  }
  removeOldJobs() {
    const jobs = path.join(this.home, 'jobs');
    for (const job of readdirSync(jobs).sort().slice(0, -KEPT_JOBS)) {
      if (job === this.name || isAlive(path.join(jobs, job))) continue;
      rmSync(path.join(jobs, job), { recursive: true, force: true });
      spawnSync('git', ['update-ref', '-d', `refs/jobs/${job}`], { cwd: path.join(this.home, 'store.git'), stdio: 'ignore', windowsHide: true });
    }
  }

  async run() {
    writeWhole(path.join(this.folder, 'state.json'), { pid: process.pid });
    mkdirSync(this.files, { recursive: true });
    const startedAt = new Date().toISOString(), checks = [];
    const watch = setInterval(() => { if (existsSync(path.join(this.folder, 'cancel'))) this.cancelled.abort(); }, LOOK_MS);
    let release = null, problem = null;
    const clearTemporary = () => rmSync(this.temporary, { recursive: true, force: true, maxRetries: 5 });
    try {
      release = await this.waitForTurn();
      if (release) {
        // A job that was lost can have left processes and files behind.
        endMarkedProcesses(path.join(this.home, 'jobs'));
        clearTemporary();
        mkdirSync(this.temporary, { recursive: true });
        this.removeOldJobs();
        const { bavail, bsize } = statfsSync(this.home), free = (bavail * bsize) / 1024 ** 3;
        if (free < this.spec.minimumFreeGb) throw new MachineProblem(`Only ${free.toFixed(1)} GB are free on the machine; a job needs ${this.spec.minimumFreeGb} GB.`);
        await this.checkOut();
        this.machine = await this.describeMachine();
        for (const check of this.spec.checks) {
          const done = await this.runCheck(check);
          checks.push(done);
          if (done.outcome === 'cancelled' || done.outcome === 'infrastructure') break;
        }
      }
    } catch (error) {
      problem = error instanceof MachineProblem ? error.message : `The machine could not run the job: ${lastLines(error.stderr || error.stack)}`;
    } finally {
      clearInterval(watch);
      // Only the job whose turn it is owns the folder for temporary files.
      if (release) { try { clearTemporary(); } finally { release(); } }
    }    const has = outcome => checks.some(check => check.outcome === outcome);
    const outcome = (this.cancelled.signal.aborted && 'cancelled') || (has('failed') && 'failed') || ((problem || has('infrastructure')) && 'infrastructure') || (has('timeout') && 'timeout')
      || (checks.length === this.spec.checks.length ? 'passed' : 'infrastructure');
    writeWhole(path.join(this.folder, 'result.json'), {
      schemaVersion: 1, jobId: this.name, outcome, reason: problem ?? checks.find(check => check.reason)?.reason ?? null,
      source: this.spec.source, environment: this.machine ?? null, startedAt, finishedAt: new Date().toISOString(), uptimeSeconds: secondsSinceStart(), checks,
    });
  }
}

if (import.meta.filename && process.argv[2] === 'supervise') await new Job(process.argv[3], process.argv[4]).run();
