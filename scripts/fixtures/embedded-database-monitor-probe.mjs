/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
// Only the isolated tmpfs harness may run this destructive lifecycle rehearsal.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, appendFileSync, readFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { EventEmitter, once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { createEmbeddedDatabaseStartupProcess } from '/app/src/bootstrap/embeddedDatabaseStartupProcess.mjs';
import { runEmbeddedDatabaseStartup } from '/app/src/bootstrap/embeddedDatabaseStartup.mjs';
import { createEmbeddedDatabaseControl } from '/app/src/bootstrap/embeddedDatabaseControl.mjs';
import { readEmbeddedDatabaseIdentityFile } from '/app/src/bootstrap/embeddedDatabaseIdentityFile.mjs';
import { runEmbeddedDatabaseShutdownCommand } from '/app/src/bootstrap/embeddedDatabaseShutdownCommand.mjs';
import { observeEmbeddedChild } from '/app/src/bootstrap/embeddedChildProcess.mjs';
import { runEmbeddedSupervisor } from '/app/src/bootstrap/embeddedSupervisor.mjs';

assert.equal(process.env.CLASSIFARR_STARTUP_DRILL, 'disposable-v1');
assert.equal(process.getuid(), 1000);
const data = '/app/data/postgres';
assert.equal(existsSync(`${data}/PG_VERSION`), false, 'Refuse a pre-existing database');
const run = (name, args) => execFileSync(`/usr/libexec/postgresql18/${name}`, args,
  { encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, LC_ALL: 'C' } });
run('initdb', ['-D', data, '--auth=trust', '--encoding=UTF8']);
appendFileSync(`${data}/postgresql.conf`, "\nlisten_addresses = 'localhost'\nunix_socket_directories = '/run/postgresql'\n");
const query = sql => run('psql', ['-h', '/run/postgresql', '-U', 'classifarr', '-d', 'postgres', '-At', '-v', 'ON_ERROR_STOP=1', '-c', sql]).trim();
const start = () => runEmbeddedDatabaseStartup(createEmbeddedDatabaseStartupProcess());
const stop = () => run('pg_ctl', ['-D', data, '-m', 'fast', '-w', '-t', '20', 'stop']);
await start();
query("CREATE TABLE monitor_sentinel(value text); INSERT INTO monitor_sentinel VALUES ('preserved')");

/** Opening a pipe that has no writer blocks a real worker thread, like a disk that does not answer. */
let pipes = 0;
function blockage() {
  const path = `/tmp/blocked-${++pipes}`;
  execFileSync('mkfifo', [path], { timeout: 2000 });
  return {
    path,
    read: async options => { const file = await open(path, 'r'); await file.close(); return readEmbeddedDatabaseIdentityFile(options); },
    // Opens and closes the other end, which lets the pending open return.
    release: () => execFileSync('sh', ['-c', `: > ${path}`], { timeout: 2000 }),
  };
}

async function supervise({ read = readEmbeddedDatabaseIdentityFile, onReport } = {}) {
  const processRef = new EventEmitter();
  const events = [], notices = [], commands = [], reasons = [];
  let started = 0;
  // The adoption reads the real file. Faults begin with the first check of the running database.
  const database = createEmbeddedDatabaseControl({
    read: options => started ? read(options) : readEmbeddedDatabaseIdentityFile(options),
    command: (kind, options) => { commands.push(kind); return runEmbeddedDatabaseShutdownCommand(kind, options); },
  });
  // A real small application child exercises drain ordering without the full
  // product's migrations, providers or background work in this lifecycle test.
  const child = spawn(process.execPath, ['--input-type=module', '-e',
    "process.on('SIGTERM', () => process.exit(0)); setInterval(() => {}, 1000); process.stdout.write('ready');"],
  { shell: false, stdio: ['ignore', 'pipe', 'inherit'] });
  const application = observeEmbeddedChild(child);
  await once(child.stdout, 'data', { signal: AbortSignal.timeout(5000) });
  const result = await runEmbeddedSupervisor({ database, processRef,
    startApplication: () => { started++; return application; },
    openNotices: () => notice => { if (notice.kind !== 'working') notices.push(notice); },
    leaveStopNote: async reason => { reasons.push(reason); },
    report: (state, reason, diagnostics) => {
      events.push([state, reason, diagnostics]);
      onReport?.({ state, reason, diagnostics, processRef, child });
    },
  });
  assert.equal(started, 1);
  assert.equal(application.hasExited(), true);
  assert.equal(processRef.eventNames().length, 0);
  const has = (state, reason) => events.some(event => event[0] === state && (reason === undefined || event[1] === reason));
  return { result, events, notices, commands, reasons, has };
}

const identity = readFileSync(`${data}/postmaster.pid`, 'utf8');
const stall = blockage();
let stalls = 0, readsAtRecovery;
const recovered = await supervise({
  read: options => ++stalls === 1 ? stall.read(options) : readEmbeddedDatabaseIdentityFile(options),
  onReport: ({ state, child, processRef }) => {
    if (state === 'supervising') setTimeout(stall.release, 22_000);
    if (state === 'database_probe_waiting') assert.equal(query('SELECT value FROM monitor_sentinel'), 'preserved');
    if (state !== 'database_probe_recovered') return;
    readsAtRecovery = stalls;
    assert.equal(child.exitCode, null);
    assert.equal(readFileSync(`${data}/postmaster.pid`, 'utf8'), identity);
    processRef.emit('SIGTERM');
  },
});
assert.equal(recovered.result, 0);
assert.equal(readsAtRecovery, 1, 'the blocked read is never repeated');
assert.ok(recovered.has('database_probe_waiting', 'database_probe_timeout'));
assert.ok(recovered.has('database_stopped'));
assert.deepEqual(recovered.reasons, []);
assert.equal(recovered.notices.length, 1);
assert.equal(recovered.notices[0].kind, 'recovered');
assert.ok(recovered.notices[0].durationMs >= 15_000 && recovered.notices[0].durationMs < 20_000);
const records = recovered.events.filter(([state]) => state === 'database_probe_diagnostic');
assert.deepEqual(records.map(([, phase]) => phase), ['waiting', 'recovered']);
assert.equal(records[1][2].episodeId, records[0][2].episodeId);
assert.ok(JSON.stringify(records[0][2]).length < 2000);
process.stdout.write('PASS: a read that blocks for 17 seconds is never repeated; application and database run on unchanged\n');

await start();
const hung = blockage();
let killedAt, stoppingAt;
const killed = await supervise({ read: hung.read, onReport: ({ state }) => {
  if (state === 'database_probe_waiting') {
    process.kill(Number(readFileSync(`${data}/postmaster.pid`, 'utf8').split('\n')[0]), 'SIGKILL');
    killedAt = performance.now();
  }
  if (state === 'stopping') stoppingAt = performance.now();
} });
assert.equal(killed.result, 1);
assert.ok(killed.has('stopping', 'database_process_ended'));
assert.ok(stoppingAt - killedAt < 6000, 'the end of the database is seen within one round');
assert.ok(killed.has('database_probe_exit_unconfirmed'));
assert.deepEqual(killed.commands, [], 'no database command over an unfinished read');
assert.deepEqual(killed.reasons, ['database_process_ended']);
hung.release();
process.stdout.write('PASS: a database that dies during a blocked read stops the application within one round\n');

// process.exit() alone would wait here for as long as the storage does.
const ending = blockage();
const helper = spawn(process.execPath, ['--input-type=module', '-e',
  `import { open } from 'node:fs/promises';
   import { endLifecycleProcess } from '/app/src/bootstrap/embeddedProcessEnd.mjs';
   void open('${ending.path}', 'r');
   setTimeout(() => endLifecycleProcess(1), 300);`], { shell: false, stdio: 'inherit' });
const [, endedBy] = await once(helper, 'exit', { signal: AbortSignal.timeout(10_000) });
assert.equal(endedBy, 'SIGKILL');
process.stdout.write('PASS: a failed lifecycle process ends although a read is still blocked\n');

await start();
assert.equal(query('SELECT value FROM monitor_sentinel'), 'preserved');
const dead = await supervise({ onReport: ({ state }) => { if (state === 'supervising') stop(); } });
assert.equal(dead.result, 1);
assert.ok(dead.has('stopping', 'database_process_ended'));
assert.equal(dead.has('database_probe_waiting'), false);
assert.deepEqual(dead.reasons, ['database_process_ended']);
process.stdout.write('PASS: a stopped PostgreSQL is seen in the first round\n');

for (const inTime of [true, false]) {
  await start();
  const pending = blockage();
  let first = true;
  const asked = await supervise({
    read: options => { if (!first) return readEmbeddedDatabaseIdentityFile(options); first = false; return pending.read(options); },
    onReport: ({ state, processRef }) => {
      if (state !== 'database_probe_waiting') return;
      processRef.emit('SIGTERM');
      if (inTime) setTimeout(pending.release, 4000);
    },
  });
  assert.equal(asked.result, inTime ? 0 : 1);
  assert.equal(asked.has('application_stopped'), true);
  assert.equal(asked.has('database_stopped'), inTime);
  assert.equal(asked.has('database_probe_exit_unconfirmed'), !inTime);
  assert.deepEqual(asked.commands, inTime ? ['stop', 'control'] : []);
  assert.deepEqual(asked.reasons, []);
  if (inTime) continue;
  pending.release();
  await sleep(100);
  stop();
}
process.stdout.write('PASS: a host stop waits for a slow read and stops cleanly; without an answer no database command is sent\n');

await start();
assert.equal(query('SELECT value FROM monitor_sentinel'), 'preserved');
assert.equal(query('SHOW fsync'), 'on');
stop();
process.stdout.write('PASS: committed data survives every restart\n');
