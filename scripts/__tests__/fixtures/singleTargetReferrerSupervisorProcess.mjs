/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { createPublicKey } from 'node:crypto';
import { once } from 'node:events';
import { copyFileSync, readFileSync } from 'node:fs';
import { openSingleTargetPublisherStore } from '../../lib/singleTargetPublisherStore.mjs';
import { reconcileLocalReferrerIndex } from '../../lib/singleTargetReferrerReconciliation.mjs';
import { createLoopbackPublisherRegistry } from './loopbackPublisherRegistry.mjs';
import { openPublisherFixtureStage, publisherFixtureVersion } from './singleTargetPublisherScenario.mjs';
import { startPreparedReferrerWorker } from './singleTargetReferrerSupervisor.mjs';

const [handoff, origin, mode] = process.argv.slice(2);
const input = JSON.parse(readFileSync(handoff, 'utf8'));
const enrollments = input.enrollments.map(entry => ({ ...entry, publicKey: createPublicKey(entry.publicKey) }));
const store = openSingleTargetPublisherStore({ ...input.paths, enrollments });

async function stopAt(boundary) {
  if (mode !== boundary) return;
  process.send({ boundary });
  await once(process, 'disconnect');
  assert.fail('The coordinator disconnected without interrupting the supervisor.');
}

try {
  const { id } = store.admit(Buffer.from(input.wire, 'base64'));
  const { request } = store.readApproval(id);
  const { root, sourceKey, sourceProof } = input.layout;
  const registry = createLoopbackPublisherRegistry({ name: input.name, origin, version: publisherFixtureVersion,
    imageDigest: root.digest, proofDigest: sourceProof.digest, referrerIndexDigest: request.artifact.digest });
  if (mode === 'recover') {
    const observer = { name: registry.name, read: registry.read, referrers: registry.referrers };
    const staged = openPublisherFixtureStage({ ...input.layout, sourceKey: createPublicKey(sourceKey) }, input.build.stagingRepository);
    try {
      const result = await reconcileLocalReferrerIndex({ store, id, observer, staged });
      process.send({ state: result.state, outcome: result.receipt.outcome });
    } catch (error) {
      if (error.message !== 'The referrer dispatch has no durable drain acknowledgement.') throw error;
      const { state } = store.admit(Buffer.from(input.wire, 'base64'));
      process.send({ state, outcome: 'no_durable_acknowledgement' });
    }
  } else {
    const journal = { ...store, async confirmReferrerDrain(proof) {
      copyFileSync(input.paths.queuePath, `${handoff}.pre-ack.sqlite`);
      await stopAt('before-commit');
      store.confirmReferrerDrain(proof);
      await stopAt('after-commit');
    } };
    const transport = { ...registry, async put(reference, artifact) {
      await registry.put(reference, artifact);
      await stopAt('before-worker-reply');
    } };
    await startPreparedReferrerWorker({ handoff, id, store: journal, transport }).result();
    assert.fail('The supervisor reached normal completion before the test interruption.');
  }
} finally {
  store.close();
  if (process.connected) process.disconnect();
}
