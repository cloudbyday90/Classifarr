/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { before, after } from 'node:test';
import { gatewayTlsFixture } from '../../server/src/__tests__/helpers/gatewayTlsFixture.mjs';
import { releaseAliasClaim } from '../lib/releaseAliasAdmission.mjs';
import { createReleaseAliasDispatchJournal } from '../lib/releaseAliasDispatchJournal.mjs';
import { createLocalReleaseAliasManifestTransport } from '../lib/releaseAliasManifestTransport.mjs';
import { openAliasReceiptScratchStore } from './fixtures/aliasReceiptScratchStore.mjs';
import { binding, createSyntheticAliasRegistry, ghcr, hub, old, subject, time } from './fixtures/aliasPromotionSyntheticRegistry.mjs';

const mediaType = 'application/vnd.oci.image.index.v1+json';
const manifest = Buffer.from(createSyntheticAliasRegistry().command('docker',
  ['buildx', 'imagetools', 'inspect', '--raw', `${hub}@${subject.digest}`]));
let tls;
before(async () => { tls = await gatewayTlsFixture(); });
after(async () => { await tls?.close(); });

function setup(t, { release = binding, enroll = true } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'classifarr-alias-transport-'));
  const file = join(directory, 'journal.sqlite');
  const store = openAliasReceiptScratchStore(file);
  const ownerId = randomUUID();
  const claim = releaseAliasClaim(release, ownerId);
  if (enroll) assert.equal(store.acquireWithJournal(claim, release), true);
  else assert.equal(store.admission.acquire(claim), true);
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  const input = { binding: release, ownerId, store: store.dispatchJournal, clock: () => time, manifest };
  return { input, claim, raw: () => store.dispatchJournal.read(ownerId), journal: createReleaseAliasDispatchJournal(input) };
}

async function serve(t, respond, identity = tls) {
  const calls = [];
  const server = createServer({ key: identity.key, cert: identity.cert }, (req, res) => {
    const call = { method: req.method, path: req.url, headers: req.headers };
    calls.push(call);
    const body = [];
    req.on('data', chunk => body.push(chunk));
    req.once('end', () => {
      call.manifest = Buffer.concat(body);
      respond(res, call);
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const origin = `https://127.0.0.1:${server.address().port}`;
  return { calls, origin,
    transport(repository = hub, options = {}) {
      return createLocalReleaseAliasManifestTransport({ repository, origin, ca: identity.cert,
        token: 'fixture-only', ...options });
    },
  };
}

function created(response) {
  response.writeHead(201, { 'Docker-Content-Digest': subject.digest }).end();
}

test('both registry slots send the exact bytes and private credentials only after reservation', async t => {
  const state = setup(t);
  const reserved = [];
  const first = await serve(t, res => { reserved.push(JSON.parse(state.raw()).slots[hub]); created(res); });
  const second = await serve(t, res => { reserved.push(JSON.parse(state.raw()).slots[ghcr]); created(res); });
  await first.transport(hub, { token: 'fixture-hub' })(state.input);
  await second.transport(ghcr, { token: 'fixture-ghcr' })(state.input);
  for (const [auth, server] of [['fixture-hub', first], ['fixture-ghcr', second]]) {
    assert.equal(server.calls.length, 1);
    const [call] = server.calls;
    assert.equal(call.method, 'PUT');
    assert.equal(call.path, '/v2/cloudbyday90/classifarr/manifests/latest');
    assert.equal(call.headers.authorization, `Bearer ${auth}`);
    assert.equal(call.headers['content-type'], mediaType);
    assert.deepEqual(call.manifest, manifest);
  }
  assert.equal(reserved.length, 2);
  assert.ok(reserved.every(slot => slot?.acknowledgedAt === null));
  await state.journal.fence();
  assert.equal((await state.journal.readWriterDrain(state.claim)).registries.length, 2);
  assert.doesNotMatch(state.raw(), /fixture-(hub|ghcr)/u);
  await assert.rejects(first.transport()(state.input), /fenced or already recorded/u);
  assert.equal(first.calls.length, 1);
});

test('invalid targets and credentials are refused at setup', async t => {
  const server = await serve(t, created);
  for (const options of [
    { origin: 'http://127.0.0.1:8080' }, { origin: 'https://example.invalid:4430' },
    { origin: server.origin + '/other' }, { origin: server.origin.replace('https://', 'https://user@') },
    { repository: 'docker.io/other/project' }, { token: 'fixture-secret\n' }, { timeoutMs: 0 },
  ]) {
    assert.throws(() => server.transport(hub, options), /^Error: Invalid local alias manifest transport configuration\.$/u);
  }
  assert.equal(server.calls.length, 0);
});

test('altered index bytes, incorrect index types and missing enrollment prevent network dispatch', async t => {
  const valid = setup(t);
  const original = valid.raw();
  const invalidManifest = Buffer.from('{"schemaVersion":2,"mediaType":"application/json","manifests":[]}');
  const release = { ...binding, requested: { ...binding.requested,
    index: `sha256:${createHash('sha256').update(invalidManifest).digest('hex')}` } };
  const invalid = setup(t, { release });
  const historic = setup(t, { enroll: false });
  const server = await serve(t, created);
  const send = server.transport();
  await assert.rejects(send({ ...valid.input, manifest: Buffer.concat([manifest, Buffer.from('\n')]) }),
    /digest does not match/u);
  await assert.rejects(send({ ...invalid.input, manifest: invalidManifest }), /Invalid release alias index type/u);
  await assert.rejects(send(historic.input), /originally enrolled/u);
  assert.equal(valid.raw(), original);
  assert.equal(JSON.parse(invalid.raw()).slots[hub], null);
  assert.equal(historic.raw(), null);
  assert.equal(server.calls.length, 0);
});

test('an untrusted certificate and a mismatched trusted hostname keep the reservation unresolved', async t => {
  const otherIdentity = await gatewayTlsFixture('127.0.0.2');
  t.after(() => otherIdentity.close());
  const server = await serve(t, created, otherIdentity);
  for (const ca of [tls.cert, otherIdentity.cert]) {
    const state = setup(t);
    await assert.rejects(server.transport(hub, { ca })(state.input), /^Error: Alias dispatch outcome is unresolved\.$/u);
    await state.journal.fence();
    assert.equal(await state.journal.readWriterDrain(state.claim), null);
    assert.equal(JSON.parse(state.raw()).slots[hub].acknowledgedAt, null);
  }
  assert.equal(server.calls.length, 0);
});

test('a credential challenge and redirect do not resend the request or disclose the bearer', async t => {
  const redirected = await serve(t, created);
  for (const respond of [
    res => res.writeHead(401, { 'WWW-Authenticate': `Bearer realm="${redirected.origin}/token"` }).end(),
    res => res.writeHead(307, { Location: redirected.origin + '/different' }).end(),
  ]) {
    const state = setup(t);
    const server = await serve(t, respond);
    await assert.rejects(server.transport()(state.input), /outcome is unresolved/u);
    assert.equal(server.calls.length, 1);
    await state.journal.fence();
    assert.equal(await state.journal.readWriterDrain(state.claim), null);
  }
  assert.equal(redirected.calls.length, 0);
});

test('inexact or incomplete acknowledgements leave the exact dispatch held', async t => {
  for (const respond of [
    res => res.writeHead(201, { 'Docker-Content-Digest': old }).end(),
    res => res.writeHead(201, { 'Docker-Content-Digest': [subject.digest, subject.digest] }).end(),
    res => res.writeHead(201, ['Docker-Content-Digest', subject.digest,
      ...Array.from({ length: 2001 }, () => ['x', 'x']).flat(), 'Docker-Content-Digest', subject.digest]).end(),
    res => res.writeHead(201, { 'Docker-Content-Digest': subject.digest, 'Extra': 'x'.repeat(16 * 1024) }).end(),
    res => res.writeHead(201, { 'Docker-Content-Digest': subject.digest }).end('x'.repeat(16 * 1024 + 1)),
    res => {
      res.writeHead(201, { 'Docker-Content-Digest': subject.digest, 'Content-Length': 10 });
      res.write('x', () => res.destroy());
    },
    () => {},
  ]) {
    const state = setup(t);
    const server = await serve(t, respond);
    const send = server.transport(hub, { timeoutMs: 1000 });
    await assert.rejects(send(state.input), /outcome is unresolved/u);
    assert.equal(server.calls.length, 1);
    await state.journal.fence();
    assert.equal(await state.journal.readWriterDrain(state.claim), null);
    assert.equal(JSON.parse(state.raw()).slots[hub].acknowledgedAt, null);
  }
});

test('a protocol upgrade is refused without leaving the transport pending', { timeout: 5000 }, async t => {
  const state = setup(t);
  const server = await serve(t, res => res.writeHead(101, { Connection: 'Upgrade', Upgrade: 'fixture-only' }).end());
  await assert.rejects(server.transport(hub, { timeoutMs: 500 })(state.input), /outcome is unresolved/u);
  assert.equal(server.calls.length, 1);
  await state.journal.fence();
  assert.equal(await state.journal.readWriterDrain(state.claim), null);
});
