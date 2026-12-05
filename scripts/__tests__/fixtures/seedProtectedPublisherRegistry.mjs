/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodeCopyJson, indexMediaType, manifestMediaType, openLocalRegistryExchange,
  verifyCopyDescriptor } from '../../lib/localStagingRegistry.mjs';
import { publisherFixtureRepository } from './loopbackPublisherRegistry.mjs';

/** Seed only pinned synthetic dependencies, leaving the named writes to the publisher. */
export async function seedProtectedPublisherRegistry({ layout, origin, authorization }) {
  const { exchange } = openLocalRegistryExchange(origin, publisherFixtureRepository);
  const uploadPath = `/v2/${publisherFixtureRepository}/blobs/uploads/`;
  const seeded = new Set();
  function read(descriptor) {
    assert.match(descriptor.digest, /^sha256:[0-9a-f]{64}$/u);
    const bytes = readFileSync(join(layout.staged, 'blobs', 'sha256', descriptor.digest.slice(7)));
    verifyCopyDescriptor(descriptor, bytes);
    return bytes;
  }

  async function seedBlob(descriptor) {
    if (seeded.has(descriptor.digest)) return;
    const bytes = read(descriptor);
    const started = await fetch(new URL(uploadPath, origin), {
      method: 'POST', headers: { Authorization: authorization }, redirect: 'error', signal: AbortSignal.timeout(4000),
    });
    await started.body?.cancel();
    assert.equal(started.status, 202, 'Distribution refused fixture upload initiation.');
    const location = started.headers.get('location');
    assert.ok(location && location.length <= 2048);
    const target = new URL(location, origin);
    assert.ok(target.origin === origin && target.pathname.startsWith(uploadPath) && !target.username && !target.password &&
      !target.hash && /^[0-9a-f-]{36}$/u.test(target.pathname.slice(uploadPath.length)) &&
      target.searchParams.size === 1 && target.searchParams.has('_state'), 'The upload location escaped the fixture.');
    target.searchParams.set('digest', descriptor.digest);
    const completed = await fetch(target, { method: 'PUT', headers: { Authorization: authorization,
      'Content-Type': 'application/octet-stream', 'Content-Length': bytes.length }, body: bytes,
    redirect: 'error', signal: AbortSignal.timeout(4000) });
    await completed.body?.cancel();
    assert.equal(completed.status, 201, 'Distribution refused the pinned fixture blob.');
    assert.equal(completed.headers.get('docker-content-digest'), descriptor.digest);
    seeded.add(descriptor.digest);
  }

  async function seedLayers(document) {
    for (const descriptor of [document.config, ...document.layers]) await seedBlob(descriptor);
  }

  const index = decodeCopyJson(read(layout.root));
  assert.equal(index.mediaType, indexMediaType);
  for (const manifest of index.manifests) {
    assert.equal(manifest.mediaType, manifestMediaType);
    const bytes = read(manifest);
    await seedLayers(decodeCopyJson(bytes));
    const saved = await exchange(`manifests/${manifest.digest}`, 'PUT', { Authorization: authorization,
      'Content-Type': manifestMediaType, 'Content-Length': bytes.length }, bytes);
    assert.equal(saved.status, 201);
    assert.deepEqual(saved.headers['docker-content-digest'], [manifest.digest]);
  }
  await seedLayers(decodeCopyJson(read(layout.sourceProof)));
}
