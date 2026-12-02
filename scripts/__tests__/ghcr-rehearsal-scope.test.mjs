/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { createRegistryCheck, rehearsalRepository, rehearsalTag } from '../fixtures/ghcr-rehearsal/registry.mjs';

const actor = 'fixture-user';
const token = 'synthetic-rehearsal-job-token';
const basic = `Basic ${Buffer.from(`${actor}:${token}`).toString('base64')}`;
const tag = 'run-123456-2';
const contentType = 'application/vnd.oci.image.manifest.v1+json';
const manifest = '{"schemaVersion":2}';
const digest = `sha256:${createHash('sha256').update(manifest).digest('hex')}`;

function denied() {
  return Response.json({ errors: [{ code: 'DENIED' }] }, { status: 403 });
}

test('requires a direct dispatch on the exact rehearsal repository and main ref', () => {
  const environment = { GITHUB_REPOSITORY: rehearsalRepository, GITHUB_REF: 'refs/heads/main', GITHUB_EVENT_NAME: 'workflow_dispatch',
    GITHUB_RUN_ID: '123456', GITHUB_RUN_ATTEMPT: '2' };
  assert.equal(rehearsalTag(environment), tag);
  for (const override of [{ GITHUB_REPOSITORY: 'cloudbyday90/Classifarr' }, { GITHUB_EVENT_NAME: 'push' },
    { GITHUB_REF: 'refs/tags/main' }, { GITHUB_RUN_ID: '0001' }, { GITHUB_RUN_ATTEMPT: '2\n' }]) {
    assert.throws(() => rehearsalTag({ ...environment, ...override }), /Unexpected rehearsal workflow context/u);
  }
});

test('probes production push, fixture push and anonymous pull with GET only and fixed credential custody', async () => {
  const calls = [];
  const registry = createRegistryCheck({ actor, token, async request(url, options) {
    assert.equal(url.origin, 'https://ghcr.io');
    assert.equal(url.pathname, '/token');
    assert.equal(url.searchParams.get('service'), 'ghcr.io');
    assert.equal(options.method, 'GET');
    assert.equal(options.redirect, 'error');
    assert.ok(options.signal instanceof AbortSignal);
    calls.push([url.searchParams.get('scope'), options.headers.Authorization]);
    return denied();
  } });
  await registry.requireProductionPushDenied();
  await registry.requireFixturePushDenied();
  await registry.requireAnonymousFixturePullDenied();
  assert.deepEqual(calls, [['repository:cloudbyday90/classifarr:push', basic], ['repository:cloudbyday90/classifarr:pull,push', basic],
    [`repository:${rehearsalRepository}:pull,push`, basic], [`repository:${rehearsalRepository}:pull`, undefined]]);
});

test('uses the same scope against the known writable fixture without returning its token', async () => {
  const registry = createRegistryCheck({ actor, token, async request(url, options) {
    assert.equal(url.origin, 'https://ghcr.io');
    assert.equal(url.pathname, '/token');
    assert.equal(url.searchParams.get('scope'), `repository:${rehearsalRepository}:pull,push`);
    assert.equal(options.headers.Authorization, basic);
    return Response.json({ token: 'leased-token' });
  } });
  assert.equal(await registry.requireFixtureWriterScope(), undefined);
});

test('a scope token, authentication failure or ambiguous provider error cannot satisfy the denial check', async () => {
  for (const [response, outcome] of [[() => Response.json({ token: 'granted' }), 'token_issued'],
    [() => new Response(null, { status: 401 }), 'http_401'],
    [() => Response.json({ errors: [{ code: 'UNKNOWN' }] }, { status: 403 }), 'http_403'],
    [() => new Response(null, { status: 429 }), 'http_429']]) {
    const registry = createRegistryCheck({ actor, token, request: async () => response() });
    await assert.rejects(registry.requireProductionPushDenied(), error => error.message ===
      `The expected GHCR scope denial was not observed (push ${outcome}, pull and push ${outcome}).`);
  }
});

test('verifies the exact manifest digest and same-run tag independently', async () => {
  const requests = [];
  const registry = createRegistryCheck({ actor, token, async request(url, options) {
    assert.equal(url.origin, 'https://ghcr.io');
    assert.equal(options.method, 'GET');
    requests.push(url.pathname);
    if (url.pathname === '/token') {
      assert.equal(url.searchParams.get('scope'), `repository:${rehearsalRepository}:pull`);
      assert.equal(options.headers.Authorization, basic);
      return Response.json({ token: 'leased-token' });
    }
    assert.equal(options.headers.Authorization, 'Bearer leased-token');
    assert.equal(options.headers.Accept, contentType);
    return new Response(manifest, { headers: { 'Content-Type': contentType, 'Docker-Content-Digest': digest } });
  } });
  await registry.verifyFixture(tag, digest);
  assert.deepEqual(requests, ['/token', `/v2/${rehearsalRepository}/manifests/${digest}`, `/v2/${rehearsalRepository}/manifests/${tag}`]);
});

test('rejects an unsafe ref, a mismatched header and a changed tag body', async () => {
  const noRead = createRegistryCheck({ actor, token, request: async () => assert.fail('Unexpected registry read') });
  await assert.rejects(noRead.verifyFixture('latest', digest), /Invalid fixture reference/u);
  for (const corrupt of ['header', 'tag']) {
    const registry = createRegistryCheck({ actor, token, async request(url) {
      if (url.pathname === '/token') return Response.json({ token: 'leased-token' });
      const header = corrupt === 'header' ? `sha256:${'0'.repeat(64)}` : digest;
      const body = corrupt === 'tag' && url.pathname.endsWith(`/${tag}`) ? '{}' : manifest;
      return new Response(body, { headers: { 'Content-Type': contentType, 'Docker-Content-Digest': header } });
    } });
    await assert.rejects(registry.verifyFixture(tag, digest), /manifest did not match the expected digest/u);
  }
});
