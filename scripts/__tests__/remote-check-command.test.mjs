/* Classifarr - Copyright (C) 2024-2027 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { main } from '../remote-check.mjs';
import { MachineFault } from '../remote-checks/transport.mjs';
import { check, inline, node, setup } from './fixtures/remoteCheckMachine.mjs';
import { git, write } from './fixtures/remoteCheckRepo.mjs';

const ROOT = path.resolve(import.meta.dirname, '../..');
const DEFINITIONS = {
  install: [], minimumFreeGb: 0,
  checks: [
    check('unit', { ...inline('import { readFileSync } from "node:fs"; if (readFileSync("value.txt", "utf8").includes("broken")) { console.error("value is broken"); process.exit(1); }') }),
    check('chosen', { ...inline('console.log(process.argv.slice(1).join(`|`))'), filesOption: ['--'], filesPattern: '^chosen/.+\\.test\\.mjs$' }),
    check('other', { ...inline('console.log(process.argv.slice(1).join(`|`))'), filesOption: ['--'], filesPattern: '^other/.+\\.test\\.mjs$' }),
    check('damaging', inline('import { writeFileSync } from "node:fs"; writeFileSync("../state/usage.json", "damaged")')),
    check('slow', inline('setTimeout(() => {}, 60000)'), { timeoutMinutes: 0.02 }),
  ],
};

/** Calls the command as a person would, with a folder on this computer as the remote machine. */
function prepare(t, more = {}) {
  const place = setup(t), lines = [];
  let connections = 0;
  const call = (...argv) => main(argv, {
    cwd: place.repo, stateFolder: path.join(place.folder, 'state'), definitions: DEFINITIONS, allowance: 180, write: line => lines.push(line),
    connect: async () => { connections += 1; return { ...place.machine, name: 'test machine', cores: 4, stop: async () => {} }; }, ...more,
  });
  const results = path.join(place.repo, '.tmp', 'remote-checks');
  const result = () => { const [job] = readdirSync(results); return JSON.parse(readFileSync(path.join(results, job, 'result.json'), 'utf8')); };
  return { ...place, call, lines, results, result, connections: () => connections, text: () => lines.join('\n') };
}

describe('npm run check:remote', { concurrency: 4 }, () => {
  test('ends with 0 when all checks passed and keeps the result with its logs', async t => {
    const place = prepare(t);

    assert.equal(await place.call('unit'), 0);

    const result = place.result();
    assert.equal(result.outcome, 'passed');
    assert.equal(result.environment.provider, 'test machine');
    assert.equal(result.cost.allowance, 180);
    assert.ok(result.cost.usedThisMonth > 0);
    assert.deepEqual(result.artifacts.sort(), ['unit.err.log', 'unit.out.log']);
    for (const name of result.artifacts) assert.ok(existsSync(path.join(place.results, result.jobId, name)));
    assert.match(place.text(), /core-hours/);
  });

  test('ends with 1 and prints what failed', async t => {
    const place = prepare(t);
    write(place.repo, 'value.txt', 'broken\n');

    assert.equal(await place.call('unit'), 1);

    assert.match(place.text(), /value is broken/);
    assert.equal(place.result().source.uncommitted, true);
  });

  test('ends with 4 when a check took too long', async t => {
    assert.equal(await prepare(t).call('slow'), 4);
  });

  test('ends with 3 when the machine is at fault', async t => {
    const place = prepare(t, { connect: async () => { throw new MachineFault('No connection to GitHub.'); } });

    assert.equal(await place.call('unit'), 3);

    assert.match(place.text(), /No connection to GitHub\.[\s\S]*not a test result/);
  });

  test('ends with 2 and sends nothing when a new file looks like a secret', async t => {
    const place = prepare(t);
    write(place.repo, 'token.json', '{}');

    assert.equal(await place.call('unit'), 2);

    assert.match(place.text(), /token\.json/);
    assert.equal(place.connections(), 0);
    assert.equal(git(place.machine.storeUrl, 'for-each-ref'), '');
  });

  for (const [name, argv, expected] of [
    ['no check', [], /Choose/], ['an unknown check', ['everything'], /everything/], ['an unknown option', ['unit', '--quick'], /--quick/],
    ['files for a check that runs as a whole', ['unit', '--files', 'value.txt'], /unit/], ['a file that does not exist', ['chosen', '--files', 'missing.test.mjs'], /missing\.test\.mjs/],
    ['a file that is no test of the chosen check', ['chosen', '--files', 'value.txt'], /value\.txt/],
    ['a limit that is no number', ['unit', '--timeout', 'soon'], /--timeout/], ['a job number missing', ['cancel'], /job/],
  ]) {
    test(`ends with 2 for ${name}`, async t => {
      const place = prepare(t);

      assert.equal(await place.call(...argv), 2);

      assert.match(place.text(), expected);
      assert.equal(place.connections(), 0);
    });
  }

  test('gives every check the files that belong to it', async t => {
    const place = prepare(t);
    for (const file of ['chosen/a.test.mjs', 'other/b.test.mjs']) write(place.repo, file, '');

    assert.equal(await place.call('chosen', 'other', '--files', 'chosen/a.test.mjs', 'other/b.test.mjs'), 0);

    const log = name => readFileSync(path.join(place.results, place.result().jobId, `${name}.out.log`), 'utf8').trim();
    assert.deepEqual([log('chosen'), log('other')], ['chosen/a.test.mjs', 'other/b.test.mjs']);
  });

  test('ends with 2 when a check would get none of the files', async t => {
    const place = prepare(t);
    write(place.repo, 'chosen/a.test.mjs', '');

    assert.equal(await place.call('chosen', 'other', '--files', 'chosen/a.test.mjs'), 2);
    assert.match(place.text(), /other/);
  });

  test('ends with 2 for a file that is not sent because Git ignores it', async t => {
    const place = prepare(t);
    write(place.repo, 'chosen/node_modules/a.test.mjs', '');

    assert.equal(await place.call('chosen', '--files', 'chosen/node_modules/a.test.mjs'), 2);
    assert.equal(place.connections(), 0);
  });

  test('ends with 3, never with 1, when something unexpected happens on this computer', async t => {
    const place = prepare(t);

    assert.equal(await main(['unit'], { cwd: path.dirname(place.folder), stateFolder: place.folder, write: line => place.lines.push(line) }), 3);
    write(place.folder, 'state/usage.json', 'damaged');
    assert.equal(await place.call('unit'), 3);
    assert.match(place.text(), /usage\.json/);
  });

  test('keeps the result of a finished job when the usage count cannot be written', async t => {
    const place = prepare(t);

    assert.equal(await place.call('damaging'), 0);
    assert.equal(place.result().outcome, 'passed');
    assert.match(place.text(), /usage\.json/);
  });

  test('counts the time of an earlier job when it ran, not until its result is fetched', async t => {
    const place = prepare(t);
    await place.call('unit');
    const { jobId } = place.result(), file = path.join(place.folder, 'jobs', jobId, 'result.json');
    write(place.folder, `jobs/${jobId}/result.json`, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), finishedAt: new Date(Date.now() - 14 * 3_600_000).toISOString(), uptimeSeconds: 3600 }));
    write(place.folder, 'state/usage.json', '[]');

    await place.call('result', jobId);

    assert.ok(place.result().cost.usedThisMonth < 7, String(place.result().cost.usedThisMonth));
  });

  test('starts nothing when the monthly allowance is nearly used up', async t => {
    const place = prepare(t, { allowance: 0 });

    assert.equal(await place.call('unit'), 3);

    assert.match(place.text(), /allowance/);
    assert.equal(place.connections(), 0);
  });

  test('explains what is missing when no machine has been set up', async t => {
    const place = prepare(t, { connect: undefined });

    assert.equal(await place.call('unit'), 2);

    assert.match(place.text(), /classifarr\.remoteChecksRepository/);
  });

  test('shows the jobs of the machine and fetches an earlier result again', async t => {
    const place = prepare(t);
    await place.call('unit');
    const { jobId } = place.result();
    place.lines.length = 0;

    assert.equal(await place.call('status'), 0);
    assert.match(place.text(), new RegExp(`${jobId}.*passed`));
    assert.equal(await place.call('result', jobId), 0);
  });
});

test('every named check uses commands and folders the project has', () => {
  const { checks } = JSON.parse(readFileSync(path.join(ROOT, 'scripts/remote-checks/checks.json'), 'utf8'));
  assert.deepEqual(checks.map(item => item.name), ['static', 'server-unit', 'client-unit', 'integration']);
  const tests = { 'server-unit': 'server/src/__tests__/services/a.test.mjs', 'client-unit': 'client/src/__tests__/A.test.js', integration: 'server/src/__tests__/integration/a.test.mjs' };
  for (const { name, steps, packages } of checks) {
    for (const { filesPattern } of steps) assert.deepEqual(Object.keys(tests).filter(key => filesPattern && new RegExp(filesPattern).test(tests[key])), tests[name] ? [name] : []);
    assert.ok(packages.every(folder => existsSync(path.join(ROOT, folder, 'package-lock.json'))), name);
    for (const { folder, command } of steps) {
      if (command[0] === 'npm') assert.ok(JSON.parse(readFileSync(path.join(ROOT, folder, 'package.json'), 'utf8')).scripts[command[2]], `${name}: ${command.join(' ')}`);
      else assert.ok(command.filter(part => part.endsWith('.mjs') && !part.startsWith('jest.')).every(part => existsSync(path.join(ROOT, folder, part))), `${name}: ${command.join(' ')}`);
    }
  }
});
