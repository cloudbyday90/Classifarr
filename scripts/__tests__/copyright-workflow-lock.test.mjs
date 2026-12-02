/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { copyrightWorkflowPath, verifyCopyrightWorkflowLock } from '../lib/copyrightWorkflowLock.mjs';

const require = createRequire(new URL('../../server/package.json', import.meta.url));
const { load } = require('js-yaml');
const checkout = 'actions/checkout';
const setupNode = 'actions/setup-node';

function fixture() {
  const read = path => load(readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8'));
  return { workflow: read(copyrightWorkflowPath), lock: read('.github/workflows/actions.lock') };
}

function liveMetadata(repository) {
  return {
    full_name: repository,
    id: repository === checkout ? 197814629 : 189476904,
    owner: { login: 'actions', id: 44036562 },
  };
}

test('checks both official repository identities using bounded, fixed HTTPS requests', async () => {
  const { workflow, lock } = fixture();
  const calls = [];
  const request = async (url, options) => {
    calls.push(url);
    const repository = url.slice('https://api.github.com/repos/'.length);
    assert.equal(options.method, 'GET');
    assert.equal(options.redirect, 'error');
    assert.ok(options.signal instanceof AbortSignal);
    assert.equal(options.headers.Authorization, 'Bearer fixture-token');
    assert.equal(options.headers['X-GitHub-Api-Version'], '2026-03-10');
    return { status: 200, json: async () => liveMetadata(repository) };
  };

  assert.equal(await verifyCopyrightWorkflowLock(workflow, lock, { request, token: 'fixture-token' }), 2);
  assert.deepEqual(calls.sort(), [`https://api.github.com/repos/${checkout}`, `https://api.github.com/repos/${setupNode}`]);
});

for (const [description, mutate, error] of [
  ['extra workflow', (_, lock) => { lock.workflows['another.yml'] = []; }, /must cover exactly/],
  ['missing pin', (_, lock) => { lock.workflows[copyrightWorkflowPath].pop(); }, /must cover exactly/],
  ['duplicate pin', (_, lock) => { lock.workflows[copyrightWorkflowPath][1] = lock.workflows[copyrightWorkflowPath][0]; }, /must cover exactly/],
  ['changed owner ID', (_, lock, pin) => { lock.dependencies[pin].owner_id = 1; }, /identity differs/],
  ['changed repository ID', (_, lock, pin) => { lock.dependencies[pin].repo_id = 1; }, /identity differs/],
  ['numeric string', (_, lock, pin) => { lock.dependencies[pin].repo_id = '197814629'; }, /identity differs/],
  ['changed commit', (_, lock, pin) => { lock.dependencies[pin].commit = `sha1-${'0'.repeat(40)}`; }, /commit or release reference/],
  ['extra action', workflow => { workflow.jobs['copyright-check'].steps.push({ uses: 'example/extra@v1' }); }, /Expected both direct actions/],
]) {
  test(`refuses ${description} before starting a network lookup`, async () => {
    const { workflow, lock } = fixture();
    mutate(workflow, lock, lock.workflows[copyrightWorkflowPath][0]);
    let calls = 0;
    const request = async () => { calls++; };
    await assert.rejects(verifyCopyrightWorkflowLock(workflow, lock, { request }), error);
    assert.equal(calls, 0);
  });
}

for (const [description, mutate] of [
  ['owner-only drift', body => { body.owner.id = 1; }],
  ['repository-only drift', body => { body.id = 1; }],
  ['a different canonical repository name', body => { body.full_name = 'renamed/checkout'; }],
  ['a different canonical owner login', body => { body.owner.login = 'renamed'; }],
  ['missing owner metadata', body => { delete body.owner; }],
]) {
  test(`refuses live metadata with ${description}`, async () => {
    const { workflow, lock } = fixture();
    const request = async url => {
      const repository = new URL(url).pathname.slice('/repos/'.length);
      const body = liveMetadata(repository);
      if (repository === checkout) mutate(body);
      return { status: 200, json: async () => body };
    };
    await assert.rejects(verifyCopyrightWorkflowLock(workflow, lock, { request }), /GitHub owner or repository identity differs/);
  });
}

for (const status of [301, 403, 404, 429, 500]) {
  test(`refuses HTTP ${status} from GitHub`, async () => {
    const { workflow, lock } = fixture();
    const request = async () => ({ status });
    await assert.rejects(verifyCopyrightWorkflowLock(workflow, lock, { request }), /GitHub repository metadata is unavailable/);
  });
}

test('refuses malformed JSON and timed-out metadata without including raw errors', async () => {
  const { workflow, lock } = fixture();
  const malformed = async () => ({ status: 200, json: async () => { throw new SyntaxError('fixture content'); } });
  const timedOut = async () => { throw new DOMException('fixture content', 'TimeoutError'); };
  for (const request of [malformed, timedOut]) {
    await assert.rejects(verifyCopyrightWorkflowLock(workflow, lock, { request }), error => (
      error.message.startsWith('GitHub repository metadata is unavailable') && !error.message.includes('fixture content')
    ));
  }
});
