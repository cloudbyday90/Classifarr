/* Classifarr - Copyright (C) 2024-2027 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { callMachine, MachineFault } from '../remote-checks/transport.mjs';
import { check, inline, isRunning, node, setup, start, until } from './fixtures/remoteCheckMachine.mjs';

describe('limits and faults of a job on the remote machine', { concurrency: 4 }, () => {
  test('ends a check at its time limit, together with the processes it started', async t => {
    const place = setup(t), pidFile = path.join(place.folder, 'pid');

    const { result } = await start(place, check('unit', node('hang.mjs', pidFile), { timeoutMinutes: 0.03 }));

    assert.equal(result.outcome, 'timeout');
    await until(() => !isRunning(Number(readFileSync(pidFile, 'utf8'))), 'the started process to end');
  });

  test('ends a process that left the group of its check', { skip: process.platform !== 'linux' }, async t => {
    const place = setup(t), pidFile = path.join(place.folder, 'pid');

    await start(place, check('unit', node('hang.mjs', pidFile, 'apart'), { timeoutMinutes: 0.03 }));

    await until(() => !isRunning(Number(readFileSync(pidFile, 'utf8'))), 'the separate process to end');
  });

  test('can be cancelled, which also ends the processes it started', async t => {
    const place = setup(t), pidFile = path.join(place.folder, 'pid');

    const running = start(place, check('unit', node('hang.mjs', pidFile)), { jobId: 'job-cancel' });
    await until(() => existsSync(pidFile) && readFileSync(pidFile, 'utf8'), 'the check to start');
    await callMachine(place.machine, { command: 'cancel', job: 'job-cancel' });

    assert.equal((await running).result.outcome, 'cancelled');
    await until(() => !isRunning(Number(readFileSync(pidFile, 'utf8'))), 'the started process to end');
  });

  for (const [name, source, outcome, installMinutes] of [
    ['the package server limits requests', 'console.error("npm error code E429"); process.exit(1)', 'infrastructure'],
    ['the installation gives no reason', 'process.exit(1)', 'infrastructure'],
    ['the installation hangs', 'setInterval(() => {}, 1000)', 'infrastructure', 0.03],
    ['the lockfile does not fit', 'console.error("npm error code EUSAGE"); process.exit(1)', 'failed'],
    ['a package wants to run an unreviewed script', 'console.error("npm error code ESTRICTALLOWSCRIPTS"); process.exit(1)', 'failed'],
  ]) {
    test(`packages: ${outcome} when ${name}`, async t => {
      const { result } = await start(setup(t), check('unit', inline(''), { packages: ['.'] }), { install: ['node', '--input-type=module', '--eval', source], installMinutes });

      assert.equal(result.outcome, outcome);
      assert.equal(result.checks[0].failures[0].name, 'install packages in .');
    });
  }

  for (const [name, source] of [
    ['leaves no report', ''], ['writes only a part of its report', 'writeFileSync(process.argv[1], "{\\"numPassedTests\\": 7,")'],
    ['ran no test', 'writeFileSync(process.argv[1], JSON.stringify({ numPassedTests: 0, numFailedTests: 0, numPendingTests: 0, testResults: [] }))'],
  ]) {
    test(`a test run that ${name} is no result, even when it ends without an error`, async t => {
      const step = { ...node('--input-type=module', '--eval', `import { writeFileSync } from "node:fs"; ${source}`, '{report}'), report: true };

      const { result } = await start(setup(t), check('unit', step));

      assert.equal(result.outcome, 'infrastructure');
      assert.match(result.reason, /did not run to their end/);
    });
  }
  test('a check ended by the system for lack of memory is a machine fault', async t => {
    const { result } = await start(setup(t), check('unit', inline('process.exit(137)')));

    assert.equal(result.outcome, 'infrastructure');
    assert.match(result.reason, /memory/);
  });

  test('a check that needs Docker is a machine fault when Docker does not answer', async t => {
    const place = setup(t);

    const { result } = await start(place, check('integration', inline(''), { docker: true }), { docker: ['node', 'docker.mjs', 'down'] });

    assert.equal(result.outcome, 'infrastructure');
    assert.match(result.reason, /Docker/);
  });

  test('a second job waits for the first and says so', async t => {
    const place = setup(t), log = path.join(place.folder, 'order'), go = path.join(place.folder, 'go');
    const step = (name, wait) => inline(`import { appendFileSync, existsSync } from "node:fs"; const log = ${JSON.stringify(log)}; appendFileSync(log, "${name} starts ");
      const look = setInterval(() => { if (${wait} && !existsSync(${JSON.stringify(go)})) return; clearInterval(look); appendFileSync(log, "${name} ends "); }, 50);`);

    const first = start(place, check('unit', step('first', true)), { jobId: 'job-first' });
    await until(() => existsSync(log), 'the first job to start');
    await start(place, check('unit', step('second', false)), { onLine: line => { if (line === 'Waiting for job job-first') writeFileSync(go, ''); } });
    await first;

    assert.equal(readFileSync(log, 'utf8'), 'first starts first ends second starts second ends ');
  });
  test('cancelling a job that still waits leaves the files of the running one alone', async t => {
    const place = setup(t), started = path.join(place.folder, 'started'), go = path.join(place.folder, 'go');
    const first = start(place, check('unit', inline(`import { existsSync, readFileSync, writeFileSync } from "node:fs"; import { tmpdir } from "node:os"; import { join } from "node:path";
      const file = join(tmpdir(), "kept"); writeFileSync(file, "still here"); writeFileSync(${JSON.stringify(started)}, "");
      const look = setInterval(() => { if (!existsSync(${JSON.stringify(go)})) return; clearInterval(look); console.log(readFileSync(file, "utf8")); }, 50);`)));
    await until(() => existsSync(started), 'the first job to start');

    const second = await start(place, check('unit', inline('')), { jobId: 'job-waits', onLine: line => { if (line.startsWith('Waiting')) callMachine(place.machine, { command: 'cancel', job: 'job-waits' }); } });
    writeFileSync(go, '');

    assert.equal(second.result.outcome, 'cancelled');
    assert.match((await first).files['unit.out.log'], /still here/);
  });

  test('leftovers of calls that broke off do not stop later jobs', async t => {
    const place = setup(t);
    for (let i = 10; i < 32; i += 1) mkdirSync(path.join(place.folder, 'jobs', `broken-${i}`), { recursive: true });
    writeFileSync(path.join(place.folder, 'running'), '');

    assert.equal((await start(place, check('unit', inline('')))).result.outcome, 'passed');
  });

  test('goes on when the connection breaks in the middle of a line', async t => {
    const place = setup(t), spawnCall = place.machine.spawn;
    let calls = 0;
    place.machine.spawn = (...call) => { calls += 1; return calls === 1 ? spawnCall('node', ['-e', 'process.stdout.write(`{"line":"half a`); process.exitCode = 255']) : spawnCall(...call); };

    const { result } = await start(place, check('unit', inline('')), { reconnectMs: 50 });

    assert.equal(result.outcome, 'passed');
  });

  test('gives up when the machine keeps answering without a result', async t => {
    const place = setup(t), spawnCall = place.machine.spawn;
    let calls = 0;
    place.machine.spawn = () => { calls += 1; return spawnCall('node', ['-e', '']); };

    await assert.rejects(start(place, check('unit', inline('')), { reconnectMs: 1 }), MachineFault);
    assert.ok(calls < 10);
  });

  test('goes on when the connection breaks, and the result is fetched afterwards', async t => {
    const place = setup(t), spawnCall = place.machine.spawn;
    let calls = 0;
    place.machine.spawn = (...call) => {
      const child = spawnCall(...call);
      calls += 1;
      if (calls === 1) child.stdout.once('data', () => child.kill());
      return child;
    };

    const { result } = await start(place, check('unit', inline('setTimeout(() => {}, 1500)')), { reconnectMs: 50 });

    assert.equal(result.outcome, 'passed', result.reason);
    assert.ok(calls > 1);
  });

  test('is never reported as passed when the machine lost it', async t => {
    const place = setup(t), pidFile = path.join(place.folder, 'pid');
    const running = start(place, check('unit', node('hang.mjs', pidFile)), { jobId: 'job-lost' });
    await until(() => existsSync(pidFile) && readFileSync(pidFile, 'utf8'), 'the check to start');

    const state = JSON.parse(readFileSync(path.join(place.folder, 'jobs', 'job-lost', 'state.json'), 'utf8'));
    process.kill(state.pid, 'SIGKILL');

    await assert.rejects(running, error => error instanceof MachineFault && /without a result/.test(error.message));

    // The next job also ends what the lost one left running.
    await start(place, check('unit', inline('')));
    await until(() => !isRunning(Number(readFileSync(pidFile, 'utf8'))), 'the processes of the lost job to end');
  });

  // SSH starts a helper that shares its error output. When SSH ends without it, the output never closes.
  for (const [name, rest, message] of [
    ['ended', 'process.exitCode = 255', /connection to the machine ended/],
    ['went silent', 'setInterval(() => {}, 1000)', /did not answer/],
  ]) {
    test(`notices that the connection ${name} while its helper goes on`, async t => {
      const pidFile = path.join(setup(t).folder, 'pid');
      const source = `const helper = require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { detached: true, stdio: ['ignore', 'ignore', 'inherit'] });
        require('fs').writeFileSync(process.argv[1], String(helper.pid)); helper.unref(); ${rest}`;
      t.after(() => { try { process.kill(Number(readFileSync(pidFile, 'utf8'))); } catch { /* It has ended already. */ } });
      const answer = callMachine({ spawn: () => spawn(process.execPath, ['-e', source, pidFile], { windowsHide: true }) }, {}, { silenceMs: name === 'ended' ? 60_000 : 3000 });

      await assert.rejects(Promise.race([answer, sleep(20_000, null, { ref: false })]), error => error instanceof MachineFault && message.test(error.message));

      // SSH for Linux ends its helper itself. On Windows nobody else does.
      if (name === 'went silent' && process.platform === 'win32') await until(() => !isRunning(Number(readFileSync(pidFile, 'utf8'))), 'the helper to end');
    });
  }

  test('an unreachable machine is a machine fault', async t => {
    const place = setup(t);
    rmSync(place.machine.storeUrl, { recursive: true });

    await assert.rejects(start(place, check('unit', inline(''))), MachineFault);
  });

  test('too little free space is a machine fault', async t => {
    const { result } = await start(setup(t), check('unit', inline('')), { minimumFreeGb: 1e9 });

    assert.equal(result.outcome, 'infrastructure');
    assert.match(result.reason, /free/);
  });
});
