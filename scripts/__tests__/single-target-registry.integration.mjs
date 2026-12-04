/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeCopyJson, digestBytes } from '../lib/localStagingRegistry.mjs';
import { encodeSingleTargetPublisherRequest } from '../lib/singleTargetPublisherRequest.mjs';
import { publisherFixtureVersion as version } from './fixtures/singleTargetPublisherScenario.mjs';
import { inspectHeldRegistryEffects, setupSingleTargetRegistry } from './fixtures/singleTargetRegistryRehearsal.mjs';

test('two disposable distributions verify exact writes and preserve a lost acknowledgement across process restart', async t => {
  const harness = await setupSingleTargetRegistry(t);
  const { scenarios: [one, two], store, worker, open, close } = harness;
  store.setPaused(false);
  const publisher = worker(store);

  assert.equal(one.layout.root.digest, two.layout.root.digest);
  for (const [origin, other] of [[one, two], [two, one]]) {
    const wrong = { ...origin.approvals[0].request, target: other.approvals[0].request.target };
    await assert.rejects(publisher.run(encodeSingleTargetPublisherRequest(wrong, origin.privateKey)), /Untrusted/u);
    assert.deepEqual(origin.calls, []);
    assert.deepEqual(origin.stageReads, []);
  }
  for (const source of [one, two]) {
    for (const operation of [0, 1]) {
      const result = await publisher.run(source.wire(operation));
      const { request } = source.approvals[operation];
      const stored = await source.observer().read(request.target.reference);
      assert.equal(result.receipt?.outcome, 'verified_write');
      assert.equal(digestBytes(stored), result.receipt.observedDigest);
      assert.deepEqual(stored, (await source.staged.registry.manifest(request.artifact.digest)).bytes);
      if (operation === 1) {
        assert.deepEqual(decodeCopyJson(stored).subject, source.layout.root);
        assert.equal(result.receipt.ociSubjectDigest, source.layout.root.digest);
      }
    }
  }

  one.dropReply('latest');
  const held = await publisher.run(one.wire(2));
  assert.deepEqual([held.state, held.attempted, held.receipt], ['held', true, null]);
  assert.equal(digestBytes(await one.observer().read('latest')), one.layout.root.digest);
  assert.equal(await two.observer().read('latest'), null);
  assert.deepEqual(one.writes, [version, one.layout.sourceProof.digest, 'latest']);
  close(store);

  const [replayed, blocked] = await inspectHeldRegistryEffects(harness, [one.wire(2), one.wire(4)]);
  assert.deepEqual(replayed, held);
  assert.equal(blocked.reason, 'target_held');
  const restarted = worker(open());
  assert.deepEqual(await restarted.run(one.wire(2)), held);
  const settled = await restarted.run(two.wire(2));
  assert.equal(settled.receipt?.outcome, 'verified_write');
  assert.equal(digestBytes(await two.observer().read('latest')), settled.receipt.observedDigest);
  assert.deepEqual(one.writes, [version, one.layout.sourceProof.digest, 'latest']);
  assert.deepEqual(two.writes, [version, two.layout.sourceProof.digest, 'latest']);
});
