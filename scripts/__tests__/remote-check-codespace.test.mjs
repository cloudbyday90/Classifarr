/* Classifarr - Copyright (C) 2024-2027 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { connectCodespace } from '../remote-checks/codespace.mjs';
import { MachineFault } from '../remote-checks/transport.mjs';
import { temporaryFolder } from './fixtures/remoteCheckRepo.mjs';

const REPOSITORY = 'someone/checks';
const codespace = more => ({ name: 'checks-1', state: 'Available', repository: { full_name: REPOSITORY }, machine: { cpus: 4 }, ...more });

/** Answers like GitHub for the given machines and remembers what was asked. */
function gitHub(codespaces, { startsAfter = 0, refusal } = {}) {
  const asked = [], list = structuredClone(codespaces);
  let looks = 0;
  return {
    asked,
    api: async (method, route) => {
      asked.push(`${method} ${route}`);
      const [, name, action] = route.match(/^user\/codespaces(?:\/([^/?]+)(?:\/(start|stop))?)?/) ?? [];
      if (action === 'start' && refusal) throw new Error(refusal);
      const one = list.find(item => item.name === name);
      if (action) { one.state = action === 'start' ? 'Starting' : 'Shutdown'; return one; }
      if (name) { looks += 1; if (one.state === 'Starting' && looks > startsAfter) one.state = 'Available'; return one; }
      return { codespaces: list };
    },
  };
}

function connect(t, github, more = {}) {
  const stateFolder = temporaryFolder(t), prepared = [];
  const options = { repository: REPOSITORY, stateFolder, api: github.api, versions: { node: '24.22.3', npm: '12.2.2' }, origin: 'https://example.test/project.git', lookMs: 1, prepare: async machine => { prepared.push(machine.name); }, makeKey: async () => {}, find: program => `/usr/bin/${program}`, ...more };
  return { stateFolder, prepared, connect: again => connectCodespace({ ...options, ...again }) };
}

test('uses the machine of the named repository and knows its size', async t => {
  const github = gitHub([codespace({ name: 'other', repository: { full_name: 'someone/else' } }), codespace({ machine: { cpus: 8 } })]);

  const machine = await connect(t, github, { repository: 'Someone/Checks' }).connect();

  assert.match(machine.name, /checks-1/);
  assert.equal(machine.cores, 8);
  assert.deepEqual(github.asked, ['GET user/codespaces?per_page=100']);
});

test('switches a stopped machine on and waits until it is ready', async t => {
  const github = gitHub([codespace({ state: 'Shutdown' })], { startsAfter: 2 });

  await connect(t, github).connect();

  assert.equal(github.asked[1], 'POST user/codespaces/checks-1/start');
  assert.equal(github.asked.filter(call => call === 'GET user/codespaces/checks-1').length, 3);
});

test('does not switch a stopped machine on when only its state is asked for', async t => {
  const github = gitHub([codespace({ state: 'Shutdown' })]);

  assert.equal(await connect(t, github).connect({ start: false }), null);
  assert.ok(github.asked.every(call => call.startsWith('GET')));
});

test('stops the machine on request', async t => {
  const github = gitHub([codespace()]);

  await (await connect(t, github).connect()).stop();

  assert.equal(github.asked.at(-1), 'POST user/codespaces/checks-1/stop');
});

for (const [name, github, message] of [
  ['there is no machine', gitHub([]), /no Codespace/],
  ['the machine does not start in time', gitHub([codespace({ state: 'Shutdown' })], { startsAfter: 1e9 }), /did not start/],
  ['the allowance is used up', gitHub([codespace({ state: 'Shutdown' })], { refusal: 'gh: Payment required (HTTP 402)' }), /included hours/],
  ['GitHub cannot be reached, named once', { api: async () => { throw Object.assign(new Error('Command failed: gh api user\nno connection\n'), { stderr: 'no connection\n' }); } }, /^GitHub did not answer as expected: no connection$/],
  ['the permission is missing', { api: async () => { throw new Error('This API operation needs the "codespace" scope. (HTTP 403)'); } }, /codespace permission/],
]) {
  test(`reports a machine fault when ${name}`, async t => {
    await assert.rejects(connect(t, github, { startMs: 30 }).connect(), error => error instanceof MachineFault && message.test(error.message));
  });
}

test('prepares a machine once, and again for other tool versions or another machine', async t => {
  const first = connect(t, gitHub([codespace()]));
  await first.connect();
  await first.connect();
  assert.equal(first.prepared.length, 1);

  await first.connect({ versions: { node: '24.23.0', npm: '12.2.2' } });
  assert.equal(first.prepared.length, 2);

  await first.connect({ versions: { node: '24.23.0', npm: '12.2.2' }, api: gitHub([codespace({ name: 'checks-2' })]).api });
  assert.equal(first.prepared.length, 3);
});

test('a preparation that failed is tried again at the next call', async t => {
  const place = connect(t, gitHub([codespace()]));

  await assert.rejects(place.connect({ prepare: async () => { throw new MachineFault('no network'); } }), MachineFault);
  await place.connect();

  assert.equal(place.prepared.length, 1);
});

test('connects with its own key and never asks a password manager or changes personal SSH settings', async t => {
  const place = connect(t, gitHub([codespace()]), { find: program => `C:\\Program Files\\GitHub CLI\\${program}.exe` });

  const machine = await place.connect();

  const settings = readFileSync(path.join(place.stateFolder, 'ssh-config'), 'utf8');
  assert.match(settings, /ProxyCommand "C:\/Program Files\/GitHub CLI\/gh\.exe" codespace ssh --codespace checks-1 --stdio -- -i "[^"]+key"/);
  for (const line of ['IdentitiesOnly yes', 'IdentityAgent none', 'BatchMode yes', 'ServerAliveInterval 15']) assert.match(settings, new RegExp(`^ +${line}$`, 'm'));
  assert.match(machine.gitEnvironment.GIT_SSH_COMMAND, /-F "[^"]+ssh-config"$/);
  assert.equal(machine.gitEnvironment.GITHUB_TOKEN, undefined);
  assert.ok(existsSync(path.join(place.stateFolder, 'prepared.json')));
});
