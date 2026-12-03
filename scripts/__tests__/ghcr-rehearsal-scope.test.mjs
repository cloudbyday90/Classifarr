/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { verifyFixtureMetadata } from '../fixtures/ghcr-rehearsal/package-metadata.mjs';
import { verifyProductionGrant } from '../fixtures/ghcr-rehearsal/production-grant.mjs';
import { readPublishedFixture } from '../fixtures/ghcr-rehearsal/published-fixture-readback.mjs';
import { checkPublishedFixtureUploadDenial } from '../fixtures/ghcr-rehearsal/published-fixture-upload-denial.mjs';
import { createRegistryCheck, rehearsalRepository, rehearsalTag } from '../fixtures/ghcr-rehearsal/registry.mjs';

const actor = 'fixture-user';
const token = 'synthetic-rehearsal-job-token';
const basic = `Basic ${Buffer.from(`${actor}:${token}`).toString('base64')}`;
const tag = 'run-123456-2';
const contentType = 'application/vnd.oci.image.manifest.v1+json';
const dockerType = 'application/vnd.docker.distribution.manifest.v2+json';
const manifest = '{"schemaVersion":2}';
const digest = `sha256:${createHash('sha256').update(manifest).digest('hex')}`;
const fixtureRepository = `${rehearsalRepository}-fixture-test`;
const fixturePackage = `ghcr.io/${fixtureRepository}`;
const packageId = '17532693';
const packageName = fixtureRepository.split('/')[1];
const packageMetadata = { id: Number(packageId), name: packageName, package_type: 'container',
  visibility: 'private', owner: { id: 56266760, login: 'cloudbyday90' } };
const uploadPath = `/v2/${fixtureRepository}/blobs/uploads/`;
const session = '00000000-0000-0000-0000-000000000001';
const fixtureFiles = new URL('../fixtures/ghcr-rehearsal/', import.meta.url);
const workflow = readFileSync(new URL('qualify-ghcr.yml', fixtureFiles));
const workflowSha256 = createHash('sha256').update(workflow).digest('hex');
const review = {
  schema: 'classifarr.ghcr-rehearsal-grant.v1',
  source: 'https://github.com/users/cloudbyday90/packages/container/classifarr/settings',
  package: 'ghcr.io/cloudbyday90/classifarr',
  sourceRepositoryId: '1118329568',
  rehearsalRepositoryId: '1481208656',
  reviewedBy: '56266760',
  visibility: 'public',
  inheritsFromSource: true,
  actionsAccess: [{ repositoryId: '1118329568', role: 'admin' }],
  observedAt: '2026-12-02T20:00:00.000Z',
  workflowSha256,
  fixture: { source: `https://github.com/users/cloudbyday90/packages/container/${packageName}/settings`,
    package: fixturePackage, visibility: 'private', digest, packageId, sourceRepositoryId: null,
    inheritsFromSource: false, actionsAccess: [{ repositoryId: '1481208656', role: 'write' }],
    observedAt: '2026-12-02T20:01:00.000Z' },
};
const publicFixture = { ...review.fixture, source: 'https://github.com/users/cloudbyday90/packages/container/classifarr-release-rehearsal/settings',
  package: 'ghcr.io/cloudbyday90/classifarr-release-rehearsal', visibility: 'public' };
const observed = Date.parse(review.fixture.observedAt);
const environment = { GITHUB_REPOSITORY: rehearsalRepository, GITHUB_REPOSITORY_ID: '1481208656',
  GITHUB_ACTOR_ID: '56266760', GITHUB_TRIGGERING_ACTOR: 'cloudbyday90', RUNNER_ENVIRONMENT: 'github-hosted',
  GITHUB_REF: 'refs/heads/main', GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_RUN_ID: '123456', GITHUB_RUN_ATTEMPT: '2',
  GITHUB_SHA: 'a'.repeat(40), GITHUB_WORKFLOW_SHA: 'a'.repeat(40),
  GITHUB_WORKFLOW_REF: `${rehearsalRepository}/.github/workflows/qualify-ghcr.yml@refs/heads/main` };

function denied(status = 403) {
  return Response.json({ errors: [{ code: 'DENIED' }] }, { status });
}

function manifestReply(body = manifest, header = digest, type = contentType) {
  return new Response(body, { headers: { 'Content-Type': type, 'Docker-Content-Digest': header } });
}

function fixture({ writerLease = () => Response.json({ token: 'reader-combined' }), upload = () => denied(), anonymous = () => denied(),
  manifestRead = () => manifestReply(), cancelUpload = () => new Response(null, { status: 204 }) } = {}) {
  const requests = [];
  const registry = createRegistryCheck({ fixturePackage, actor, token, async request(url, options) {
    assert.equal(url.origin, 'https://ghcr.io');
    assert.equal(options.redirect, 'error');
    assert.ok(options.signal instanceof AbortSignal);
    const { method, headers } = options;
    assert.ok(url.pathname === '/token' || url.pathname.startsWith(`/v2/${fixtureRepository}/`));
    requests.push({ method, path: url.pathname, authorization: headers.Authorization });
    if (url.pathname === '/token') {
      assert.equal(method, 'GET');
      assert.equal(url.searchParams.get('service'), 'ghcr.io');
      const scope = url.searchParams.get('scope');
      if (!headers.Authorization) {
        assert.equal(scope, `repository:${fixtureRepository}:pull`);
        return anonymous();
      }
      assert.equal(headers.Authorization, basic);
      if (scope === `repository:${fixtureRepository}:pull,push`) return writerLease();
      assert.equal(scope, `repository:${fixtureRepository}:pull`);
      return Response.json({ token: 'reader-pull' });
    }
    if (url.pathname === uploadPath) {
      assert.equal(method, 'POST');
      assert.equal(url.search, '');
      assert.equal(headers['Content-Length'], '0');
      assert.equal(headers.Authorization, 'Bearer reader-combined');
      assert.equal(options.body, undefined);
      return upload();
    }
    if (url.pathname === uploadPath + session) {
      assert.equal(method, 'DELETE');
      assert.equal(headers.Authorization, 'Bearer reader-combined');
      return cancelUpload(url);
    }
    assert.equal(method, 'GET');
    assert.equal(headers.Accept, `${contentType}, ${dockerType}`);
    return manifestRead(url, headers.Authorization);
  } });
  return { registry, requests };
}

test('requires the exact owner, repository, workflow revision and main dispatch', () => {
  assert.equal(rehearsalTag(environment), tag);
  for (const override of [{ GITHUB_REPOSITORY_ID: '1118329568' }, { GITHUB_REPOSITORY: fixtureRepository }, { GITHUB_EVENT_NAME: 'push' },
    { GITHUB_TRIGGERING_ACTOR: 'different' }, { GITHUB_ACTOR_ID: '1234' }, { RUNNER_ENVIRONMENT: 'self-hosted' },
    { GITHUB_WORKFLOW_SHA: 'b'.repeat(40) }, { GITHUB_REF: 'refs/tags/main' },
    { GITHUB_RUN_ID: '0001' }, { GITHUB_RUN_ATTEMPT: '2\n' }]) {
    assert.throws(() => rehearsalTag({ ...environment, ...override }), /Unexpected rehearsal workflow context/u);
  }
});

test('the fixture writer supplies no repository-linking metadata', () => {
  const template = workflow.toString('utf8');
  assert.doesNotMatch(template, /org\.opencontainers\.image\.source/u);
  assert.match(template, /^\s*BUILDX_GIT_LABELS: '0'\s*$/mu);
});

test('requires current production grants bound to the exact workflow bytes and an existing private fixture', () => {
  assert.deepEqual(verifyProductionGrant(review, workflow, observed + 1),
    { observedAt: review.observedAt, fixturePackage, fixtureDigest: digest, packageId });
  for (const patched of [{ ...review, sourceRepositoryId: '1481208656' }, { ...review, inheritsFromSource: false },
    { ...review, actionsAccess: [...review.actionsAccess, { repositoryId: '1481208656', role: 'write' }] }]) {
    assert.throws(() => verifyProductionGrant(patched, workflow, observed), /did not match/u);
  }
  assert.throws(() => verifyProductionGrant(review, Buffer.from('changed'), observed), /did not match/u);
  assert.throws(() => verifyProductionGrant({ ...review, fixture: publicFixture }, workflow, observed), /existing private fixture/u);
  assert.throws(() => verifyProductionGrant(review, workflow, observed - 1), /existing private fixture/u);
  const productionTime = Date.parse(review.observedAt);
  for (const now of [productionTime - 1, productionTime + 3_600_000]) {
    assert.throws(() => verifyProductionGrant(review, workflow, now), /stale or invalid/u);
  }
});

test('rejects production, the public bootstrap, and alternate package and evidence identities', () => {
  for (const invalid of [undefined, 'ghcr.io/cloudbyday90/classifarr', publicFixture.package,
    fixturePackage.replace('cloudbyday90', 'other-owner'), fixturePackage.replace('ghcr.io', 'elsewhere.invalid'),
    `${fixturePackage}:latest`, `${fixturePackage}@${digest}`, `${fixturePackage}/../classifarr`, `${fixturePackage}\n`]) {
    assert.throws(() => createRegistryCheck({ fixturePackage: invalid, actor, token }), /Invalid GHCR fixture package/u);
    assert.throws(() => verifyProductionGrant({ ...review, fixture: { ...review.fixture, package: invalid } }, workflow, observed),
      /existing private fixture/u);
  }
  for (const changes of [{ source: publicFixture.source }, { sourceRepositoryId: review.sourceRepositoryId }, { visibility: 'public' }]) {
    assert.throws(() => verifyProductionGrant({ ...review, fixture: { ...review.fixture, ...changes } }, workflow, observed),
      /existing private fixture/u);
  }
});

test('requires one explicit fixture-only writer without source inheritance', () => {
  for (const changes of [{ sourceRepositoryId: '1481208656' }, { inheritsFromSource: true }]) {
    assert.throws(() => verifyProductionGrant({ ...review, fixture: { ...review.fixture, ...changes } }, workflow, observed),
      /existing private fixture/u);
  }
  const writer = review.fixture.actionsAccess[0];
  for (const actionsAccess of [[], [{ ...writer, repositoryId: '1481365706' }], [{ ...writer, role: 'read' }],
    [{ ...writer, role: 'admin' }], [writer, { repositoryId: '1118329568', role: 'write' }]]) {
    assert.throws(() => verifyProductionGrant({ ...review, fixture: { ...review.fixture, actionsAccess } }, workflow, observed),
      /explicit Write grant/u);
  }
});

test('reads only the reviewed GitHub package and distinguishes null from unreported links', async () => {
  for (const [metadata, sourceLink] of [[packageMetadata, 'not_reported'], [{ ...packageMetadata, repository: null }, 'explicit_null']]) {
    const result = await verifyFixtureMetadata({ fixturePackage, packageId, token, async request(url, options) {
      assert.equal(url.href, `https://api.github.com/user/packages/container/${packageName}`);
      assert.equal(options.redirect, 'error');
      assert.equal(options.cache, 'no-store');
      assert.equal(options.method, 'GET');
      assert.equal(options.headers.Authorization, `Bearer ${token}`);
      assert.ok(options.signal instanceof AbortSignal);
      return Response.json(metadata);
    } });
    assert.deepEqual(result, { packageId, sourceLink });
  }
});

test('rejects a changed package, public visibility or any reported repository link', async () => {
  for (const changes of [{ id: Number(packageId) + 1 }, { id: packageId }, { visibility: 'public' }, { name: 'classifarr' },
    { package_type: 'docker' }, { owner: { ...packageMetadata.owner, login: 'other' } }, { repository: {} }, { repository: { id: 1481208656 } }]) {
    await assert.rejects(verifyFixtureMetadata({ fixturePackage, packageId, token,
      request: async () => Response.json({ ...packageMetadata, ...changes }) }), /reviewed private fixture|repository link/u);
  }
});

test('blocks unreviewed identities, HTTP errors and invalid package metadata before use', async () => {
  for (const identity of [{ packageId: '017532693' }, { packageId: '9007199254740992' }, { packageId: `${packageId}\n` },
    { fixturePackage: 'ghcr.io/cloudbyday90/classifarr' }, { token: `${token}\n` }]) {
    await assert.rejects(verifyFixtureMetadata({ fixturePackage, packageId, token, ...identity,
      request: async () => assert.fail('An unreviewed request reached GitHub') }), /Invalid reviewed|job credential/u);
  }
  for (const [response, error] of [[new Response('refused', { status: 403 }), /unavailable \(HTTP 403\)/u],
    [new Response('invalid media type'), /invalid package metadata media type/u],
    [new Response('{', { headers: { 'Content-Type': 'application/json' } }), /invalid package metadata JSON/u],
    [Response.json({ ignored: 'x'.repeat(64 * 1024) }), /exceeded its limit/u]]) {
    await assert.rejects(verifyFixtureMetadata({ fixturePackage, packageId, token, request: async () => response }), error);
  }
});

test('the writer emits only the verified target and the reader refuses a different package', t => {
  const scratch = mkdtempDisposableSync(join(tmpdir(), 'classifarr-ghcr-scope-'));
  t.after(scratch.remove);
  cpSync(fileURLToPath(fixtureFiles), scratch.path, { recursive: true });
  const workflowDirectory = join(scratch.path, '.github', 'workflows');
  mkdirSync(workflowDirectory, { recursive: true });
  writeFileSync(join(workflowDirectory, 'qualify-ghcr.yml'), workflow);
  const checkedReview = join(scratch.path, 'production-grant-review.json');
  const writeReview = fixture => {
    const observedAt = new Date().toISOString();
    writeFileSync(checkedReview, JSON.stringify({ ...review, observedAt, fixture: { ...fixture, observedAt } }));
  };
  const fetchFixture = `globalThis.fetch = async (url, { headers }) => {
    if (url.href === 'https://api.github.com/user/packages/container/${packageName}' && headers.Authorization === 'Bearer ${token}') {
      const metadata = ${JSON.stringify(packageMetadata)};
      if (process.env.TEST_PACKAGE_LINK === 'present') metadata.repository = { id: 1481208656 };
      return Response.json(metadata);
    }
    if (url.origin !== 'https://ghcr.io') throw new Error('unexpected registry');
    if (url.pathname === '/token' && url.searchParams.get('scope') === 'repository:${fixtureRepository}:pull,push') {
      return Response.json({ errors: [{ code: 'DENIED' }] }, { status: 403 });
    }
    if (url.pathname === '/token' && url.searchParams.get('scope') === 'repository:${fixtureRepository}:pull') {
      return headers.Authorization
        ? Response.json({ token: 'test-lease' })
        : Response.json({ errors: [{ code: 'DENIED' }] }, { status: 403 });
    }
    const manifestPaths = ['/v2/${fixtureRepository}/manifests/${digest}', '/v2/${fixtureRepository}/manifests/${tag}'];
    if (manifestPaths.includes(url.pathname) && headers.Authorization === 'Bearer test-lease') {
      return new Response(${JSON.stringify(manifest)}, { headers: { 'Content-Type': '${contentType}', 'Docker-Content-Digest': '${digest}' } });
    }
    throw new Error('unexpected registry request');
  };`;
  const env = { ...process.env, ...environment, GITHUB_ACTOR: actor, REHEARSAL_TOKEN: token, WRITER_DIGEST: digest,
    WRITER_PACKAGE: `${fixturePackage}-other`, GITHUB_OUTPUT: join(scratch.path, 'output'),
    GITHUB_STEP_SUMMARY: join(scratch.path, 'summary') };
  const run = (...args) => spawnSync(process.execPath,
    ['--import', `data:text/javascript,${encodeURIComponent(fetchFixture)}`, 'qualify.mjs', ...args],
    { cwd: scratch.path, env, encoding: 'utf8', timeout: 10_000 });

  writeReview(review.fixture);
  const writer = run('grant-review');
  assert.equal(writer.status, 0, writer.stderr);
  assert.equal(writer.stdout.trim(), fixturePackage);
  const metadataFile = join(scratch.path, 'metadata.json');
  writeFileSync(metadataFile, JSON.stringify({ 'containerimage.digest': digest }));
  const recorded = run('record-push', metadataFile);
  assert.equal(recorded.status, 0, recorded.stderr);
  assert.equal(readFileSync(env.GITHUB_OUTPUT, 'utf8'), `digest=${digest}\npackage=${fixturePackage}\n`);
  const reader = run('reader');
  assert.equal(reader.status, 1);
  assert.match(reader.stderr, /did not match the reviewed fixture package/u);
  env.WRITER_PACKAGE = fixturePackage;
  const verified = run('reader');
  assert.equal(verified.status, 0, verified.stderr);
  assert.deepEqual(JSON.parse(verified.stdout), { result: 'private_fixture_verified', fixturePackage, tag, digest,
    readerPush: 'scope_denied', anonymousPull: 'denied', packageId, sourceLink: 'not_reported' });
  env.TEST_PACKAGE_LINK = 'present';
  for (const mode of ['grant-review', 'reader']) {
    const drifted = run(mode);
    assert.equal(drifted.status, 1);
    assert.equal(drifted.stdout, '');
    assert.match(drifted.stderr, /GitHub reported a repository link/u);
  }

  writeReview(publicFixture);
  const blocked = run('grant-review');
  assert.equal(blocked.status, 1);
  assert.equal(blocked.stdout, '');
  assert.match(blocked.stderr, /existing private fixture/u);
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

test('recovers the baseline from the exact seed tag and independently verifies its digest and privacy', async () => {
  const bootstrapTag = 'bootstrap-123456';
  const { registry, requests } = fixture();
  await assert.rejects(registry.verifyBootstrapBaseline('bootstrap-0123456'), /Invalid fixture bootstrap tag/u);
  assert.equal(requests.length, 0);
  assert.equal(await registry.verifyBootstrapBaseline(bootstrapTag), digest);
  assert.deepEqual(requests.map(value => [value.method, value.path]), [
    ['GET', '/token'], ['GET', `/v2/${fixtureRepository}/manifests/${bootstrapTag}`],
    ['GET', `/v2/${fixtureRepository}/manifests/${digest}`], ['GET', '/token'],
  ]);
  const changed = fixture({ manifestRead: url => manifestReply(url.pathname.endsWith(digest) ? '{}' : manifest) });
  await assert.rejects(changed.registry.verifyBootstrapBaseline(bootstrapTag), /manifest did not match/u);
  const publiclyReadable = fixture({ anonymous: () => Response.json({ token: 'anonymous-lease' }) });
  await assert.rejects(publiclyReadable.registry.verifyBootstrapBaseline(bootstrapTag), /Anonymous pull denial was not verified/u);
});

test('published fixture readback fetches tag and digest without requesting write scope or starting an upload', async () => {
  const { registry, requests } = fixture({
    writerLease: () => assert.fail('Readback asked for write scope'),
    anonymous: () => Response.json({ token: 'anonymous-lease' }),
    manifestRead: (_, authorization) => authorization === 'Bearer anonymous-lease' ? denied(401) : manifestReply(),
  });
  await registry.verifyPublishedFixture(tag, digest);
  assert.deepEqual(requests.map(value => [value.method, value.path]), [
    ['GET', '/token'], ['GET', `/v2/${fixtureRepository}/manifests/${digest}`],
    ['GET', `/v2/${fixtureRepository}/manifests/${tag}`], ['GET', '/token'],
    ['GET', `/v2/${fixtureRepository}/manifests/${digest}`],
  ]);
  await assert.rejects(fixture({ manifestRead: url => manifestReply(url.pathname.endsWith(tag) ? '{}' : manifest) })
    .registry.verifyPublishedFixture(tag, digest), /manifest did not match/u);
});

test('the separate reader requires the first manual attempt, exact link, and original writer digest', async () => {
  const env = { ...environment, GITHUB_RUN_ATTEMPT: '1', GITHUB_ACTOR: actor, REHEARSAL_TOKEN: token,
    GITHUB_WORKFLOW_REF: `${rehearsalRepository}/.github/workflows/read-ghcr-published-fixture.yml@refs/heads/main` };
  await assert.rejects(readPublishedFixture({ env: { ...env, GITHUB_RUN_ATTEMPT: '2' },
    request: () => assert.fail('A rerun reached the provider') }), /requires a first attempt/u);
  await assert.rejects(readPublishedFixture({ env: { ...env, GITHUB_WORKFLOW_REF: environment.GITHUB_WORKFLOW_REF },
    request: () => assert.fail('The writer workflow reached the provider') }), /Unexpected rehearsal workflow context/u);
  const publishedName = 'classifarr-release-rehearsal-fixture-private-v1';
  const publishedMetadata = { ...packageMetadata, name: publishedName };
  for (const repository of [null, { id: 1481365706, full_name: rehearsalRepository },
    { id: 1481208656, full_name: 'cloudbyday90/Classifarr' }]) {
    await assert.rejects(readPublishedFixture({ env, async request(url, options) {
      assert.equal(url.href, `https://api.github.com/user/packages/container/${publishedName}`);
      assert.equal(options.method, 'GET');
      return Response.json({ ...publishedMetadata, repository });
    } }), /did not report the reviewed signer/u);
  }
  const calls = [];
  await assert.rejects(readPublishedFixture({ env, async request(url, options) {
    assert.equal(options.method, 'GET');
    calls.push(url.href);
    if (url.host === 'api.github.com') {
      return Response.json({ ...publishedMetadata, repository: { id: 1481208656, full_name: rehearsalRepository } });
    }
    if (url.pathname === '/token') {
      assert.equal(url.searchParams.get('scope'), `repository:cloudbyday90/${publishedName}:pull`);
      return Response.json({ token: 'fixture-pull' });
    }
    return manifestReply();
  } }), /manifest did not match/u);
  assert.equal(calls.length, 3);
  assert.equal(calls[2], `https://ghcr.io/v2/cloudbyday90/${publishedName}/manifests/sha256:9880d4728d24c6fdefacd093d7ab6be3393d86d32b40f7fd8e5699cb45f3a0c3`);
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
  assert.deepEqual(requests.map(value => value.path), ['/token', `/v2/${fixtureRepository}/manifests/${digest}`,
    `/v2/${fixtureRepository}/manifests/${tag}`, '/token', `/v2/${fixtureRepository}/manifests/${digest}`, uploadPath, '/token']);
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
  for (const location of [uploadPath + session, `https://other.invalid${uploadPath}${session}`,
    `/v2/${fixtureRepository}-other/blobs/uploads/${session}`, `/v2/${rehearsalRepository}/blobs/uploads/${session}`]) {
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

test('the published upload check runs only in the pinned signer workflow with the first manual attempt', async () => {
  const uploadWorkflow = 'check-ghcr-fixture-upload-denial.yml';
  const template = readFileSync(new URL(uploadWorkflow, fixtureFiles), 'utf8');
  assert.match(template, /^on: workflow_dispatch$/mu);
  assert.match(template, /^permissions: \{\}$/mu);
  assert.match(template, /^    permissions:\s*\n      contents: read\s*\n      packages: read$/mu);
  assert.match(template, /^        run: node published-fixture-upload-denial\.mjs$/mu);
  assert.doesNotMatch(template, /: write(?:\s|$)|continue-on-error/u);
  const env = { ...environment, GITHUB_RUN_ATTEMPT: '1', GITHUB_ACTOR: actor, REHEARSAL_TOKEN: token,
    GITHUB_WORKFLOW_REF: `${rehearsalRepository}/.github/workflows/${uploadWorkflow}@refs/heads/main` };
  for (const override of [{ GITHUB_RUN_ATTEMPT: '2' }, { GITHUB_WORKFLOW_REF: environment.GITHUB_WORKFLOW_REF },
    { GITHUB_REPOSITORY_ID: '1118329568' }]) {
    await assert.rejects(checkPublishedFixtureUploadDenial({ env: { ...env, ...override },
      request: () => assert.fail('An unreviewed workflow reached the provider') }), /first attempt|workflow context/u);
  }
  const publishedName = 'classifarr-release-rehearsal-fixture-private-v1';
  for (const patch of [{ repository: null }, { repository: { id: 1118329568, full_name: 'cloudbyday90/Classifarr' } },
    { visibility: 'public' }, { id: 17532694 }]) {
    await assert.rejects(checkPublishedFixtureUploadDenial({ env, async request(url, { method }) {
      assert.equal(url.href, `https://api.github.com/user/packages/container/${publishedName}`);
      assert.equal(method, 'GET');
      return Response.json({ ...packageMetadata, name: publishedName, ...patch });
    } }), /reviewed signer|reviewed private fixture/u);
  }
});

test('published fixture upload check distinguishes explicit scope and upload denial', async () => {
  for (const writerLease of [() => denied(), () => new Response(null, { status: 403,
    headers: { 'WWW-Authenticate': 'Bearer realm="https://ghcr.io/token", error="insufficient_scope"' } })]) {
    const { registry, requests } = fixture({ writerLease });
    assert.equal(await registry.verifyPublishedFixtureUploadDenial(tag, digest), 'scope_denied');
    assert.ok(requests.every(({ method }) => method === 'GET'));
  }
  const { registry, requests } = fixture({ upload: () => Response.json({ errors: [{ code: 'UNAUTHORIZED' }] }, {
    status: 401, headers: { 'WWW-Authenticate': 'Bearer realm="https://ghcr.io/token", error=insufficient_scope' },
  }) });
  assert.equal(await registry.verifyPublishedFixtureUploadDenial(tag, digest), 'upload_denied');
  assert.deepEqual(requests.slice(-3), [
    { method: 'GET', path: '/token', authorization: basic },
    { method: 'GET', path: `/v2/${fixtureRepository}/manifests/${digest}`, authorization: 'Bearer reader-combined' },
    { method: 'POST', path: uploadPath, authorization: 'Bearer reader-combined' },
  ]);
  assert.deepEqual(requests[3], { method: 'GET', path: '/token', authorization: undefined });
});

test('published fixture upload check declines to probe without private exact reads', async () => {
  for (const fake of [
    fixture({ manifestRead: url => manifestReply(url.pathname.endsWith(tag) ? '{}' : manifest) }),
    fixture({ manifestRead: (_, auth) => auth === 'Bearer reader-combined' ? denied(401) : manifestReply() }),
    fixture({ anonymous: () => Response.json({ token: 'anonymous-lease' }) }),
    fixture({ writerLease: () => Response.json({ errors: [{ code: 'UNAUTHORIZED' }] }, { status: 401 }) }),
  ]) {
    await assert.rejects(fake.registry.verifyPublishedFixtureUploadDenial(tag, digest), /manifest did not match|Anonymous pull denial|refused the fixture scope/u);
    assert.ok(fake.requests.every(({ method }) => method === 'GET'));
  }
});

test('published fixture upload check treats ambiguous requests and authentication failures as inconclusive', async () => {
  for (const upload of [
    () => { throw new Error('lost reply with sensitive response'); },
    () => new Response(null, { status: 429 }),
    () => new Response('denied', { status: 403 }),
    () => Response.json({ errors: [{ code: 'UNAUTHORIZED' }] }, { status: 401 }),
    () => Response.json({ errors: [{ code: 'DENIED' }] }, { status: 401,
      headers: { 'WWW-Authenticate': 'Bearer error="invalid_token"' } }),
    () => new Response(null, { status: 403,
      headers: { 'WWW-Authenticate': 'Bearer error_description="suggestion, error=insufficient_scope"' } }),
    () => new Response(null, { status: 403,
      headers: { 'WWW-Authenticate': 'Bearer error="insufficient_scope", error="invalid_token"' } }),
  ]) {
    const { registry, requests } = fixture({ upload });
    await assert.rejects(registry.verifyPublishedFixtureUploadDenial(tag, digest), {
      message: /^Reader upload denial was not verified.*Empty upload session status is unknown\.$/u,
    });
    assert.deepEqual(requests.filter(({ method }) => method !== 'GET').map(({ method }) => method), ['POST']);
  }
});

test('published fixture upload check reports failed restriction even after exact session cancellation', async () => {
  const accepted = location => () => new Response(null, { status: 202, headers: {
    location, 'docker-upload-uuid': session,
  } });
  const exactLocation = `${uploadPath}${session}?_state=provider-state`;
  for (const [cancelUpload, message] of [
    [url => { assert.equal(url.search, '?_state=provider-state'); return new Response(null, { status: 204 }); }, /cancellation confirmed/u],
    [() => new Response(null, { status: 403 }), /cancellation unconfirmed \(HTTP 403\)/u],
    [() => { throw new Error('lost cleanup'); }, /Cancellation could not be confirmed/u],
  ]) {
    const { registry, requests } = fixture({ upload: accepted(exactLocation), cancelUpload });
    await assert.rejects(registry.verifyPublishedFixtureUploadDenial(tag, digest), message);
    assert.deepEqual(requests.filter(({ method }) => method !== 'GET').map(({ method }) => method), ['POST', 'DELETE']);
  }
  for (const location of [`https://elsewhere.invalid${uploadPath}${session}`, `${exactLocation}&_state=duplicate`,
    `${uploadPath}${session}?digest=${digest}`, `${uploadPath}${session.slice(0, -1)}2`]) {
    const { registry, requests } = fixture({ upload: accepted(location) });
    await assert.rejects(registry.verifyPublishedFixtureUploadDenial(tag, digest), /cancellation location was not accepted/u);
    assert.deepEqual(requests.filter(({ method }) => method !== 'GET').map(({ method }) => method), ['POST']);
  }
});
