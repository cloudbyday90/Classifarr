/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { verifyProductionGrant } from '../fixtures/ghcr-rehearsal/production-grant.mjs';
import { createRegistryCheck, rehearsalRepository, rehearsalTag } from '../fixtures/ghcr-rehearsal/registry.mjs';

const actor = 'fixture-user';
const token = 'synthetic-rehearsal-job-token';
const basic = `Basic ${Buffer.from(`${actor}:${token}`).toString('base64')}`;
const tag = 'run-123456-2';
const contentType = 'application/vnd.oci.image.manifest.v1+json';
const dockerType = 'application/vnd.docker.distribution.manifest.v2+json';
const manifest = '{"schemaVersion":2}';
const digest = `sha256:${createHash('sha256').update(manifest).digest('hex')}`;
const uploadPath = `/v2/${rehearsalRepository}/blobs/uploads/`;
const session = '00000000-0000-0000-0000-000000000001';
const workflow = readFileSync(new URL('../fixtures/ghcr-rehearsal/qualify-ghcr.yml', import.meta.url));
const recordedReview = JSON.parse(readFileSync(new URL('../fixtures/ghcr-rehearsal/production-grant-review.json', import.meta.url)));
const review = { ...recordedReview, fixture: { ...recordedReview.fixture, visibility: 'private' } };
const observed = Date.parse(review.fixture.observedAt);

function denied(status = 403) {
  return Response.json({ errors: [{ code: 'DENIED' }] }, { status });
}

function manifestReply(body = manifest, header = digest, type = contentType) {
  return new Response(body, { headers: { 'Content-Type': type, 'Docker-Content-Digest': header } });
}

function fixture({ writerLease = () => Response.json({ token: 'reader-combined' }), upload = () => denied(), anonymous = () => denied(),
  manifestRead = () => manifestReply() } = {}) {
  const requests = [];
  const registry = createRegistryCheck({ actor, token, async request(url, options) {
    assert.equal(url.origin, 'https://ghcr.io');
    assert.equal(options.redirect, 'error');
    assert.ok(options.signal instanceof AbortSignal);
    const { method, headers } = options;
    assert.ok(url.pathname === '/token' || url.pathname.startsWith(`/v2/${rehearsalRepository}/`));
    requests.push({ method, path: url.pathname, authorization: headers.Authorization });
    if (url.pathname === '/token') {
      assert.equal(method, 'GET');
      assert.equal(url.searchParams.get('service'), 'ghcr.io');
      const scope = url.searchParams.get('scope');
      if (!headers.Authorization) {
        assert.equal(scope, `repository:${rehearsalRepository}:pull`);
        return anonymous();
      }
      assert.equal(headers.Authorization, basic);
      if (scope === `repository:${rehearsalRepository}:pull,push`) return writerLease();
      assert.equal(scope, `repository:${rehearsalRepository}:pull`);
      return Response.json({ token: 'reader-pull' });
    }
    if (url.pathname === uploadPath) {
      assert.equal(method, 'POST');
      assert.equal(headers['Content-Length'], '0');
      assert.equal(headers.Authorization, 'Bearer reader-combined');
      assert.equal(options.body, undefined);
      return upload();
    }
    if (url.pathname === uploadPath + session) {
      assert.equal(method, 'DELETE');
      assert.equal(headers.Authorization, 'Bearer reader-combined');
      return new Response(null, { status: 204 });
    }
    assert.equal(method, 'GET');
    assert.equal(headers.Accept, `${contentType}, ${dockerType}`);
    return manifestRead(url, headers.Authorization);
  } });
  return { registry, requests };
}

test('requires the exact owner, repository, workflow revision and main dispatch', () => {
  const environment = { GITHUB_REPOSITORY: rehearsalRepository, GITHUB_REPOSITORY_ID: '1481208656',
    GITHUB_ACTOR_ID: '56266760', GITHUB_TRIGGERING_ACTOR: 'cloudbyday90', RUNNER_ENVIRONMENT: 'github-hosted',
    GITHUB_REF: 'refs/heads/main', GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_RUN_ID: '123456', GITHUB_RUN_ATTEMPT: '2',
    GITHUB_SHA: 'a'.repeat(40), GITHUB_WORKFLOW_SHA: 'a'.repeat(40),
    GITHUB_WORKFLOW_REF: `${rehearsalRepository}/.github/workflows/qualify-ghcr.yml@refs/heads/main` };
  assert.equal(rehearsalTag(environment), tag);
  for (const override of [{ GITHUB_REPOSITORY_ID: '1118329568' }, { GITHUB_EVENT_NAME: 'push' },
    { GITHUB_TRIGGERING_ACTOR: 'different' }, { GITHUB_ACTOR_ID: '1234' }, { RUNNER_ENVIRONMENT: 'self-hosted' },
    { GITHUB_WORKFLOW_SHA: 'b'.repeat(40) }, { GITHUB_REF: 'refs/tags/main' },
    { GITHUB_RUN_ID: '0001' }, { GITHUB_RUN_ATTEMPT: '2\n' }]) {
    assert.throws(() => rehearsalTag({ ...environment, ...override }), /Unexpected rehearsal workflow context/u);
  }
});

test('requires current production grants bound to the exact workflow bytes and an existing private fixture', () => {
  assert.deepEqual(verifyProductionGrant(review, workflow, observed + 1),
    { observedAt: review.observedAt, fixtureDigest: review.fixture.digest });
  for (const patched of [{ ...review, sourceRepositoryId: '1481208656' }, { ...review, inheritsFromSource: false },
    { ...review, actionsAccess: [...review.actionsAccess, { repositoryId: '1481208656', role: 'write' }] }]) {
    assert.throws(() => verifyProductionGrant(patched, workflow, observed), /did not match/u);
  }
  assert.throws(() => verifyProductionGrant(review, Buffer.from('changed'), observed), /did not match/u);
  assert.throws(() => verifyProductionGrant(recordedReview, workflow, observed), /existing private fixture/u);
  assert.throws(() => verifyProductionGrant(review, workflow, observed - 1), /existing private fixture/u);
  const productionTime = Date.parse(review.observedAt);
  for (const now of [productionTime - 1, productionTime + 3_600_000]) {
    assert.throws(() => verifyProductionGrant(review, workflow, now), /stale or invalid/u);
  }
});

test('preflight reads the existing private digest and refuses a public or missing fixture before any write', async () => {
  const privateFixture = fixture({ manifestRead: () => manifestReply(manifest, digest, dockerType) });
  await privateFixture.registry.verifyPrivateBaseline(digest);
  assert.ok(privateFixture.requests.every(value => value.method === 'GET'));
  const publicFixture = fixture({ anonymous: () => Response.json({ token: 'anonymous-lease' }) });
  await assert.rejects(publicFixture.registry.verifyPrivateBaseline(digest), /Anonymous pull denial was not verified/u);
  const missing = fixture({ manifestRead: () => new Response(null, { status: 404 }) });
  await assert.rejects(missing.registry.verifyPrivateBaseline(digest), /manifest did not match/u);
});

test('uses the fixture writer scope without returning its token', async () => {
  const { registry, requests } = fixture();
  assert.equal(await registry.requireFixtureWriterScope(), undefined);
  assert.deepEqual(requests, [{ method: 'GET', path: '/token', authorization: basic }]);
});

test('checks manifest bytes by digest and tag, then challenges upload with a known-good combined bearer', async () => {
  const { registry, requests } = fixture();
  assert.deepEqual(await registry.verifyFixture(tag, digest), { readerPush: 'upload_denied', anonymousPull: 'denied' });
  assert.deepEqual(requests.map(value => value.authorization),
    [basic, 'Bearer reader-pull', 'Bearer reader-pull', basic, 'Bearer reader-combined', 'Bearer reader-combined', undefined]);
  assert.deepEqual(requests.map(value => value.path), ['/token', `/v2/${rehearsalRepository}/manifests/${digest}`,
    `/v2/${rehearsalRepository}/manifests/${tag}`, '/token', `/v2/${rehearsalRepository}/manifests/${digest}`, uploadPath, '/token']);
});

test('requires explicit errors and bypasses empty upload when the provider denies scope', async () => {
  const { registry, requests } = fixture({ writerLease: () => denied() });
  assert.deepEqual(await registry.verifyFixture(tag, digest), { readerPush: 'scope_denied', anonymousPull: 'denied' });
  assert.ok(requests.every(value => value.method === 'GET'));
  const unknown = fixture({ upload: () => Response.json({ errors: [{ code: 'UNKNOWN' }] }, { status: 403 }) });
  await assert.rejects(unknown.registry.verifyFixture(tag, digest), /denial was not verified/u);
});

test('rejects an unsafe reference, a mismatched digest header and altered tag bytes', async () => {
  const { registry, requests } = fixture();
  await assert.rejects(registry.verifyFixture('latest', digest), /Invalid fixture reference/u);
  assert.equal(requests.length, 0);
  for (const manifestRead of [() => manifestReply(manifest, `sha256:${'0'.repeat(64)}`),
    url => manifestReply(url.pathname.endsWith(tag) ? '{}' : manifest)]) {
    await assert.rejects(fixture({ manifestRead }).registry.verifyFixture(tag, digest), /manifest did not match/u);
  }
});

test('requires positive digest readback using the combined bearer before any upload', async () => {
  const { registry, requests } = fixture({
    manifestRead: (_, authorization) => authorization === 'Bearer reader-combined' ? denied(401) : manifestReply(),
  });
  await assert.rejects(registry.verifyFixture(tag, digest), /manifest did not match/u);
  assert.ok(requests.every(value => value.method === 'GET'));
});

test('fails on upload success and cancels only the validated exact empty session', async () => {
  for (const location of [uploadPath + session, `https://other.invalid${uploadPath}${session}`, '/v2/production/blobs/uploads/' + session]) {
    const { registry, requests } = fixture({ upload: () => new Response(null, { status: 202, headers: {
      location, 'docker-upload-uuid': session,
    } }) });
    await assert.rejects(registry.verifyFixture(tag, digest), /Reader opened an empty upload session/u);
    assert.equal(requests.some(value => value.method === 'DELETE'), location === uploadPath + session);
  }
});

test('rejects an anonymous token that can read the fixture', async () => {
  const { registry } = fixture({ anonymous: () => Response.json({ token: 'anonymous-lease' }) });
  await assert.rejects(registry.verifyFixture(tag, digest), /Anonymous pull denial was not verified/u);
});
