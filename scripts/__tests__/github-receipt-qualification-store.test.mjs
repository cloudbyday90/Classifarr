/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createGitHubReceiptQualificationStore, qualificationReceiptTag } from '../lib/githubReceiptQualificationStore.mjs';

const repository = 'fixture-owner/Classifarr';
const repositoryId = 123;
const namespace = 'classifarr-receipt-qualification-20261202-0123456789ab';
const targetCommit = 'a'.repeat(40);
const objectSha = 'b'.repeat(40);
const operation = `sha256:${'c'.repeat(64)}`;
const phase = 'intent';
const envelope = Buffer.from('{"synthetic":"exact UTF-8 bytes"}');
const tag = qualificationReceiptTag(namespace, operation, phase);
const base = `/repos/${repository}`;
const git = `${base}/git`;
const ref = { ref: `refs/tags/${tag}`, object: { type: 'tag', sha: objectSha } };
const remoteTag = { sha: objectSha, tag, message: `classifarr-release-receipt-v1:${envelope.toString('base64url')}`,
  object: { type: 'commit', sha: targetCommit } };
const repositoryResponse = { status: 200, body: { id: repositoryId, full_name: repository, private: false } };

function fixture(overrides = {}) {
  const calls = [];
  let occupied = false;
  const store = createGitHubReceiptQualificationStore({ repository, repositoryId, namespace, targetCommit, slots: [[operation, phase]],
    request(method, route, input) {
      calls.push([method, route]);
      const handler = overrides[`${method} ${route}`];
      if (handler) return handler(input);
      if (method === 'GET' && route === base) return repositoryResponse;
      if (method === 'GET' && route === `${git}/matching-refs/tags/${tag}`) return { status: 200, body: occupied ? [ref] : [] };
      if (method === 'GET' && route === `${git}/tags/${objectSha}`) return { status: 200, body: remoteTag };
      if (method === 'POST' && route === `${git}/tags`) {
        assert.equal(input.tag, tag);
        assert.equal(input.type, 'commit');
        assert.equal(input.object, targetCommit);
        assert.equal(input.message, remoteTag.message);
        return { status: 201, body: remoteTag };
      }
      if (method === 'POST' && route === `${git}/refs`) {
        assert.deepEqual(input, { ref: ref.ref, sha: objectSha });
        if (occupied) return { status: 422, body: {} };
        occupied = true;
        return { status: 201, body: ref };
      }
      assert.fail(`Unexpected ${method} ${route}`);
    } });
  return { store, calls };
}

test('reads an empty exact slot, creates it once and returns the exact original bytes', () => {
  const f = fixture();
  assert.equal(f.store.read(operation, phase), null);
  assert.equal(f.store.create(operation, phase, envelope), true);
  assert.deepEqual(f.store.read(operation, phase), envelope);
  assert.equal(f.store.create(operation, phase, envelope), false);
  assert.ok(f.calls.every(([method]) => method === 'GET' || method === 'POST'));
});

test('bounded qualification slots cannot address release tags or invalid selectors', () => {
  const f = fixture();
  assert.throws(() => qualificationReceiptTag('v1.2.3', operation, phase));
  assert.throws(() => f.store.read(`${operation}\n`, phase));
  assert.throws(() => f.store.create(operation, 'refs/heads/main', envelope));
  assert.throws(() => f.store.create(operation, 'result', envelope), /outside the approved qualification/u);
  assert.throws(() => f.store.read(`sha256:${'e'.repeat(64)}`, phase), /outside the approved qualification/u);
  assert.throws(() => f.store.create(operation, phase, Buffer.alloc(8193)));
  assert.throws(() => f.store.create(operation, phase, Buffer.alloc(0)));
  assert.deepEqual(f.calls, []);
});

test('requires the independently pinned public repository identity before interpreting absence', () => {
  for (const changed of [{ id: 456 }, { full_name: 'different/repo' }, { private: true }]) {
    const f = fixture({ [`GET ${base}`]: () => ({ status: 200, body: { ...repositoryResponse.body, ...changed } }) });
    assert.throws(() => f.store.read(operation, phase), /repository differs/u);
    assert.deepEqual(f.calls, [['GET', base]]);
  }
});

test('a missing exact ref is distinct from unauthorized, unavailable, or prefix-only results', () => {
  for (const status of [302, 403, 404, 429, 500]) {
    const f = fixture({ [`GET ${git}/matching-refs/tags/${tag}`]: () => ({ status, body: [] }) });
    assert.throws(() => f.store.read(operation, phase), /read is inconclusive/u);
  }
  for (const body of [[{ ...ref, ref: `${ref.ref}-extra` }], [ref, ref], {}, [{ ...ref, object: { ...ref.object, type: 'commit' } }]]) {
    const f = fixture({ [`GET ${git}/matching-refs/tags/${tag}`]: () => ({ status: 200, body }) });
    assert.throws(() => f.store.read(operation, phase));
  }
});

test('rejects unpinned, unavailable, or noncanonical tag objects', () => {
  for (const changed of [{ sha: 'd'.repeat(40) }, { tag: `${tag}-extra` }, { object: { ...remoteTag.object, sha: 'd'.repeat(40) } },
    { message: `${remoteTag.message}\n` }, { message: `${remoteTag.message}=` }, { message: 'unsigned historical fixture' },
    { message: 'classifarr-release-receipt-v1:' + 'A'.repeat(10924) }]) {
    const f = fixture({ [`GET ${git}/matching-refs/tags/${tag}`]: () => ({ status: 200, body: [ref] }),
      [`GET ${git}/tags/${objectSha}`]: () => ({ status: 200, body: { ...remoteTag, ...changed } }) });
    assert.throws(() => f.store.read(operation, phase));
  }
});

test('only the exact 201 ref acknowledgement can grant a winning claim', () => {
  for (const response of [{ status: 201, body: { ...ref, object: { ...ref.object, sha: 'd'.repeat(40) } } },
    { status: 202, body: ref }, { status: 409, body: {} }, { status: 422, body: {} }, { status: 500, body: {} }]) {
    const f = fixture({ [`POST ${git}/refs`]: () => response });
    assert.throws(() => f.store.create(operation, phase, envelope));
  }
  const f = fixture({ [`POST ${git}/tags`]: () => ({ status: 201, body: { ...remoteTag, message: 'wrong' } }) });
  assert.throws(() => f.store.create(operation, phase, envelope), /tag object was not confirmed/u);
  assert.ok(f.calls.every(([, route]) => route !== `${git}/refs`));
});
