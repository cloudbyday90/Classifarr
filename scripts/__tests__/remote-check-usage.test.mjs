/* Classifarr - Copyright (C) 2024-2027 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { openLedger } from '../remote-checks/ledger.mjs';
import { heavyRunProblem } from '../local-heavy-work.mjs';
import { temporaryFolder } from './fixtures/remoteCheckRepo.mjs';

const at = text => Date.parse(`2027-03-${text}:00Z`);
const ledgerFor = (t, allowance = 180) => openLedger(path.join(temporaryFolder(t), 'deep', 'usage.json'), { allowance });

test('time on the machine is counted in core-hours', t => {
  const ledger = ledgerFor(t);
  ledger.record({ from: at('05T10:00'), to: at('05T11:30'), cores: 4 });

  assert.equal(ledger.usedThisMonth(at('06T00:00')), 6);
});

test('overlapping times count once', t => {
  const ledger = ledgerFor(t);
  ledger.record({ from: at('05T10:00'), to: at('05T11:00'), cores: 4 });
  ledger.record({ from: at('05T10:30'), to: at('05T11:30'), cores: 4 });
  ledger.record({ from: at('05T10:15'), to: at('05T10:20'), cores: 4 });

  assert.equal(ledger.usedThisMonth(at('06T00:00')), 6);
});

test('a new month starts at midnight UTC on its first day', t => {
  const ledger = ledgerFor(t);
  ledger.record({ from: Date.parse('2027-02-28T23:00:00Z'), to: at('01T01:00'), cores: 2 });

  assert.equal(ledger.usedThisMonth(at('01T02:00')), 2);
});

test('time that has been booked ahead ends when the machine is stopped', t => {
  const ledger = ledgerFor(t);
  ledger.record({ from: at('05T10:00'), to: at('05T11:10'), cores: 4 });
  ledger.stoppedAt(at('05T11:00'));

  assert.equal(ledger.usedThisMonth(at('06T00:00')), 4);
});

test('warns after two thirds of the allowance and stops with a reserve of one ninth', t => {
  const ledger = ledgerFor(t), stateAfter = hours => {
    ledger.record({ from: at('01T00:00'), to: at('01T00:00') + hours * 3_600_000, cores: 1 });
    return ledger.state(at('20T00:00'));
  };

  assert.deepEqual(stateAfter(119), { used: 119, allowance: 180, level: 'ok' });
  assert.equal(stateAfter(120).level, 'warn');
  assert.equal(stateAfter(160).level, 'stop');
});

test('the record survives the next start and forgets months that are over', t => {
  const file = path.join(temporaryFolder(t), 'usage.json');
  openLedger(file, { allowance: 180 }).record({ from: Date.parse('2027-01-05T10:00:00Z'), to: Date.parse('2027-01-05T11:00:00Z'), cores: 4 });
  openLedger(file, { allowance: 180 }).record({ from: at('05T10:00'), to: at('05T11:00'), cores: 4 });

  assert.equal(openLedger(file, { allowance: 180 }).usedThisMonth(at('06T00:00')), 4);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).length, 1);
});

const jest = (...argv) => heavyRunProblem({ tool: 'jest', argv, setting: 'remote', env: {} });
const vitest = (...argv) => heavyRunProblem({ tool: 'vitest', argv, setting: 'remote', env: {} });

test('without the setting of this computer nothing is stopped', () => {
  for (const setting of [undefined, '', 'local']) assert.equal(heavyRunProblem({ tool: 'jest', argv: [], setting, env: {} }), null);
});

for (const [name, problem, remote] of [
  ['the whole server suite', jest('--maxWorkers=2', '--workerIdleMemoryLimit=512MB', '--no-coverage'), 'server-unit'],
  ['the whole server suite with a separate worker option', jest('--maxWorkers', '4'), 'server-unit'],
  ['a part of the whole server suite', jest('--shard=1/4'), 'server-unit'],
  ['one test name searched in every file', jest('-t', 'adds numbers'), 'server-unit'],
  ['the integration suite', jest('-c', 'jest.integration.config.mjs', '--runInBand'), 'integration'],
  ['a single integration file', jest('-c', 'jest.integration.config.mjs', '--testPathPatterns=queue'), 'integration'],
  ['a single integration file named directly', jest('-c', '/work/server/jest.integration.config.mjs', 'src/__tests__/integration/queue.test.mjs'), 'integration'],
  ['the whole client suite', vitest('run'), 'client-unit'],
  ['the whole client suite with options', vitest('run', '--coverage', '--reporter', 'verbose'), 'client-unit'],
]) {
  test(`${name} is sent to the remote machine`, () => {
    assert.match(problem, new RegExp(`npm run check:remote -- ${remote}\\b`));
    assert.match(problem, /CLASSIFARR_LOCAL_HEAVY=allowed/);
  });
}

for (const [name, problem] of [
  ['one server test file', jest('src/__tests__/a.test.mjs')],
  ['server tests chosen by path', jest('--no-coverage', '--testPathPatterns=retry')],
  ['server tests chosen by path, older spelling', jest('--testPathPatterns', 'retry')],
  ['named server files', jest('--runTestsByPath', 'src/__tests__/a.test.mjs')],
  ['the list of server tests', jest('--listTests')],
  ['one client test file', vitest('run', 'src/__tests__/System.test.js')],
  ['client tests chosen by name part', vitest('run', '--reporter', 'verbose', 'System')],
]) {
  test(`${name} may run on this computer`, () => assert.equal(problem, null));
}

test('a single command can be allowed on this computer', () => {
  assert.equal(heavyRunProblem({ tool: 'jest', argv: [], setting: 'remote', env: { CLASSIFARR_LOCAL_HEAVY: 'allowed' } }), null);
  assert.ok(heavyRunProblem({ tool: 'jest', argv: [], setting: 'remote', env: { CLASSIFARR_LOCAL_HEAVY: '1' } }));
});
