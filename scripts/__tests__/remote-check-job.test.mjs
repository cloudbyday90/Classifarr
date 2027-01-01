/* Classifarr - Copyright (C) 2024-2027 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { callMachine } from '../remote-checks/transport.mjs';
import { check, inline, node, setup, start } from './fixtures/remoteCheckMachine.mjs';
import { git, write } from './fixtures/remoteCheckRepo.mjs';

describe('a job on the remote machine', { concurrency: 4 }, () => {
  test('passes, names the tested tree and brings back counts and separate logs', async t => {
    const place = setup(t);

    const { result, files } = await start(place, check('unit', [
      { ...node('report.mjs', '{report}'), report: true }, inline('console.log("to output"); console.error("to errors")'),
    ]));

    assert.equal(result.outcome, 'passed');
    assert.equal(result.source.tree, git(place.repo, 'rev-parse', 'HEAD^{tree}'));
    assert.equal(result.checks[0].outcome, 'passed');
    assert.deepEqual(result.checks[0].tests, { passed: 7, failed: 0, skipped: 2 });
    assert.match(files['unit.out.log'], /to output/);
    assert.doesNotMatch(files['unit.out.log'], /to errors/);
    assert.match(files['unit.err.log'], /to errors/);
    assert.ok(result.checks[0].seconds > 0 && result.checks[0].highestMemoryMb > 0);
    assert.equal(result.environment.node, process.version);
  });

  test('fails and names the failing test with its message', async t => {
    const { result, files } = await start(setup(t), check('unit', { ...node('report.mjs', '{report}', 'fail'), report: true }));

    assert.equal(result.outcome, 'failed');
    assert.deepEqual(result.checks[0].failures, [{ file: '/work/a.test.mjs', name: 'adds numbers', message: 'Expected 2, received 3' }]);
    assert.equal(result.checks[0].exitCode, 1);
    assert.ok(files['unit.report.json'].includes('adds numbers'));
  });

  test('a step that fails without a test report is named with its last output', async t => {
    const { result } = await start(setup(t), check('static', [
      { ...inline('console.log("all good")'), name: 'lint' }, { ...inline('console.error("line 3 is wrong"); process.exit(2)'), name: 'types' },
    ], { parallel: true }));

    assert.equal(result.outcome, 'failed');
    assert.equal(result.checks[0].failures.length, 1);
    assert.equal(result.checks[0].failures[0].name, 'types');
    assert.match(result.checks[0].failures[0].message, /line 3 is wrong/);
  });

  test('tests the uncommitted state of the working folder', async t => {
    const place = setup(t);
    write(place.repo, 'value.txt', 'edited\n');
    write(place.repo, 'extra.txt', 'new\n');

    const { files } = await start(place, check('unit', inline('import { readFileSync } from "node:fs"; console.log(readFileSync("value.txt", "utf8"), readFileSync("extra.txt", "utf8"))')));

    assert.match(files['unit.out.log'], /edited\s+new/);
  });

  test('runs the remaining checks after one has failed', async t => {
    const { result } = await start(setup(t), [check('first', inline('process.exit(1)')), check('second', inline(''))]);

    assert.deepEqual(result.checks.map(item => item.outcome), ['failed', 'passed']);
    assert.equal(result.outcome, 'failed');
  });

  test('hands the chosen test files to the check, relative to its folder', async t => {
    const place = setup(t);
    write(place.repo, 'server/print.mjs', 'console.log(process.argv.slice(2).join("|"))\n');

    const { files } = await start(place, check('unit', { ...node('print.mjs'), folder: 'server', filesOption: ['--only'] }, { files: ['server/src/a.test.mjs'] }));

    assert.match(files['unit.out.log'], /^--only\|src\/a\.test\.mjs$/m);
  });

  test('divides a long step into parts that run side by side, and adds up their tests', async t => {
    const place = setup(t);
    // Each part waits for the other one, so parts that run one after the other would fail.
    write(place.repo, 'meet.mjs', `import { existsSync, writeFileSync } from 'node:fs';
      const [report, folder, part] = process.argv.slice(2), file = number => folder + '/part-' + number;
      writeFileSync(file(part.at(-3)), '');
      for (const end = Date.now() + 10000; !existsSync(file(part.at(-3) === '1' ? 2 : 1));) { if (Date.now() > end) process.exit(9); await new Promise(next => setTimeout(next, 20)); }
      writeFileSync(report, JSON.stringify({ numPassedTests: 5, numFailedTests: 0, numPendingTests: 1, testResults: [] }));`);

    const { result } = await start(place, check('unit', { ...node('meet.mjs', '{report}', place.folder), report: true, shards: 2 }));

    assert.equal(result.outcome, 'passed', JSON.stringify(result.checks));
    assert.deepEqual(result.checks[0].tests, { passed: 10, failed: 0, skipped: 2 });
    assert.deepEqual(result.checks[0].steps.map(step => step.name), ['step, part 1 of 2', 'step, part 2 of 2']);
  });

  test('keeps chosen test files together', async t => {
    const place = setup(t);
    write(place.repo, 'print.mjs', 'console.log("got " + process.argv.slice(2).join("|"))\n');

    const { files } = await start(place, check('unit', { ...node('print.mjs'), filesOption: ['--only'], shards: 2 }, { files: ['a.test.mjs'] }));

    assert.deepEqual(files['unit.out.log'].match(/^got .*$/gm), ['got --only|a.test.mjs']);
  });

  test('gives the checks a fixed short list of environment values, without access tokens', async t => {
    const { files } = await start(setup(t, { GITHUB_TOKEN: 'secret', CODESPACES: 'true' }), check('unit', inline('console.log(Object.keys(process.env).join(" ")); console.log("CI=" + process.env.CI)')));

    assert.doesNotMatch(files['unit.out.log'], /GITHUB_TOKEN|CODESPACES/);
    assert.match(files['unit.out.log'], /CI=true/);
  });

  // Testcontainers names another address when it runs inside a container, and some tests accept only this computer.
  for (const [docker, expected] of [[undefined, 'localhost'], ['unix:///var/run/docker.sock', 'localhost'], ['tcp://192.0.2.1:2376', undefined]]) {
    test(`reaches test containers at ${expected ?? 'the address of Docker'} with Docker at ${docker ?? 'its usual place'}`, async t => {
      const { files } = await start(setup(t, { DOCKER_HOST: docker }), check('unit', inline('console.log("host=" + process.env.TESTCONTAINERS_HOST_OVERRIDE + ".")')));

      assert.match(files['unit.out.log'], new RegExp(`host=${expected}\\.`));
    });
  }

  test('installs packages again only when their description changed', async t => {
    const place = setup(t), log = path.join(place.folder, 'installs');
    const more = { install: ['node', 'install.mjs', log] }, unit = check('unit', inline(''), { packages: ['.'] });
    const installs = () => readFileSync(log, 'utf8').trim().split('\n').length;

    await start(place, unit, more);
    await start(place, unit, more);
    assert.equal(installs(), 1);
    write(place.repo, 'package-lock.json', '{ "changed": true }\n');
    await start(place, unit, more);
    assert.equal(installs(), 2);
  });

  test('starts from a clean checkout after an earlier job left files and edits behind', async t => {
    const place = setup(t);
    await start(place, check('unit', inline('import { writeFileSync } from "node:fs"; writeFileSync("left.txt", ""); writeFileSync("value.txt", "spoiled")')));

    const { files } = await start(place, check('unit', inline('import { existsSync, readFileSync } from "node:fs"; console.log(existsSync("left.txt"), readFileSync("value.txt", "utf8"))')));

    assert.match(files['unit.out.log'], /false committed/);
  });

  test('removes test containers before and after a check, also when Docker reports a problem with it', async t => {
    const place = setup(t), list = path.join(place.folder, 'containers');
    write(place.folder, 'containers', 'from-a-lost-job\n');
    const leave = inline(`import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(list)}, "left-behind\\nstubborn\\n")`);

    const { result } = await start(place, check('integration', leave, { docker: true }), { docker: ['node', 'docker.mjs', list] });

    assert.equal(result.outcome, 'passed', result.reason);
    assert.equal(result.environment.docker, '29.0.0');
    assert.equal(readFileSync(`${list}.removed`, 'utf8'), 'from-a-lost-job\nleft-behind stubborn\n');
  });
  test('lists the jobs of the machine with their outcome', async t => {
    const place = setup(t);
    mkdirSync(path.join(place.folder, 'jobs'), { recursive: true });
    await start(place, check('unit', inline('')), { jobId: 'job-listed' });

    const [{ jobs }] = await callMachine(place.machine, { command: 'list' });

    assert.deepEqual(jobs.map(({ job, state }) => ({ job, state })), [{ job: 'job-listed', state: 'passed' }]);
  });
});
