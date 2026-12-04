/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { includesExactReferrer, referrersTag } from '../lib/ociPublisherReferrers.mjs';
import { publisherFixtureRepository } from './fixtures/loopbackPublisherRegistry.mjs';
import { decodeCopyJson, digestBytes, indexMediaType, openLocalRegistryExchange } from '../lib/localStagingRegistry.mjs';
import { encodeSingleTargetPublisherRequest, referrerIndexOperation, singleTargetRequestSchema } from '../lib/singleTargetPublisherRequest.mjs';
import { publisherFixtureVersion as version } from './fixtures/singleTargetPublisherScenario.mjs';
import { inspectHeldRegistryEffects, setupSingleTargetRegistry } from './fixtures/singleTargetRegistryRehearsal.mjs';

test('compatibility discovery preserves existing descriptors and an ambiguous index PUT keeps promotion held', async t => {
  const harness = await setupSingleTargetRegistry(t, { modes: ['tag', 'tag'] });
  const { scenarios: [one, two], store, worker, open, close, discover } = harness;
  store.setPaused(false);
  const publisher = worker(store);
  for (const [origin, other] of [[one, two], [two, one]]) {
    const request = origin.approvals[5].request;
    const changed = { ...request, target: other.approvals[5].request.target };
    await assert.rejects(publisher.run(encodeSingleTargetPublisherRequest(changed, origin.privateKey)), /Untrusted/u);
    assert.throws(() => encodeSingleTargetPublisherRequest({ ...request, schema: singleTargetRequestSchema }, origin.privateKey),
      /single-target publisher request/u);
    assert.deepEqual(origin.calls, []);
  }
  for (const source of [one, two]) {
    for (const operation of [0, 1]) assert.equal((await publisher.run(source.wire(operation))).state, 'settled');
    assert.equal((await publisher.run(source.wire(2))).reason, 'prerequisites');
    assert.equal(includesExactReferrer((await source.observer().referrers(source.layout.root.digest)).bytes,
      source.layout.sourceProof), false);
  }

  const receipt = (await publisher.run(one.wire(5))).receipt;
  assert.equal(receipt?.operation, referrerIndexOperation);
  assert.equal(receipt.ociSubjectDigest, one.layout.root.digest);
  assert.equal(receipt.observedDigest, one.index.digest);
  const { bytes } = await one.observer().referrers(one.layout.root.digest);
  assert.deepEqual(decodeCopyJson(bytes).manifests, [one.index.sibling.descriptor, one.layout.sourceProof]);
  const { referrers } = await discover(one);
  assert.deepEqual(referrers.map(({ digest }) => digest).sort(), [one.index.sibling.digest, one.layout.sourceProof.digest].sort());
  // Replace the compatibility index out of band. A receipt alone cannot clear promotion.
  await one.observer(digestBytes(one.index.prior)).put(one.index.tag, { bytes: one.index.prior, mediaType: indexMediaType });
  assert.equal((await publisher.run(one.wire(2))).reason, 'prerequisites');
  assert.equal(await one.observer().read('latest'), null);
  await one.observer().put(one.index.tag, { bytes: one.index.bytes, mediaType: indexMediaType });

  two.dropReply(two.index.tag);
  const held = await publisher.run(two.wire(5));
  assert.deepEqual([held.state, held.attempted, held.receipt], ['held', true, null]);
  const observed = await two.observer().referrers(two.layout.root.digest);
  assert.deepEqual(observed, { mode: 'tag', bytes: two.index.bytes });
  assert.equal((await discover(two)).referrers[0].digest, two.layout.sourceProof.digest);
  close(store);
  const [replayed, blocked] = await inspectHeldRegistryEffects(harness, [two.wire(5), two.wire(2)]);
  assert.deepEqual(replayed, held);
  assert.equal(blocked.reason, 'target_held');
  const restarted = worker(open());
  assert.equal((await restarted.run(one.wire(2))).state, 'settled');
  assert.equal(await two.observer().read('latest'), null);
  assert.deepEqual(two.writes, [version, two.layout.sourceProof.digest, two.index.tag]);
  assert.deepEqual(one.writes, [version, one.layout.sourceProof.digest, one.index.tag, 'latest']);
});

test('native OCI discovery qualifies promotion without a compatibility write', async t => {
  const { scenarios: [fallback, source], store, worker, discover } = await setupSingleTargetRegistry(t, { modes: ['tag', 'native'] });
  const subject = source.layout.root.digest;
  const initial = await source.observer().referrers(subject);
  assert.equal(initial.mode, 'native');
  assert.deepEqual(decodeCopyJson(initial.bytes).manifests, []);
  store.setPaused(false);
  const publisher = worker(store);
  for (const operation of [0, 1, 2]) assert.equal((await publisher.run(source.wire(operation))).state, 'settled');
  const { referrers } = await discover(source);
  assert.deepEqual(referrers.map(({ digest }) => digest), [source.layout.sourceProof.digest]);
  const { exchange } = openLocalRegistryExchange(source.origin, publisherFixtureRepository);
  assert.equal((await exchange(`manifests/${referrersTag(subject)}`, 'GET')).status, 404);
  assert.deepEqual(source.writes, [version, source.layout.sourceProof.digest, 'latest']);

  for (const operation of [0, 1]) assert.equal((await publisher.run(fallback.wire(operation))).state, 'settled');
  const unexpected = Buffer.from(JSON.stringify({ schemaVersion: 2, mediaType: indexMediaType, manifests: [] }));
  await fallback.observer(digestBytes(unexpected)).put(fallback.index.tag, { bytes: unexpected, mediaType: indexMediaType });
  const declined = await publisher.run(fallback.wire(5));
  assert.deepEqual([declined.state, declined.attempted, declined.receipt], ['held', false, null]);
  assert.deepEqual(fallback.writes, [version, fallback.layout.sourceProof.digest]);
});
