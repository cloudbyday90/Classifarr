/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { createPublicKey } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { indexMediaType, openLocalRegistryExchange } from '../../lib/localStagingRegistry.mjs';
import { buildReferrersIndex } from '../../lib/ociPublisherReferrers.mjs';
import { createSingleTargetPublisher, singleTargetStageKey } from '../../lib/singleTargetPublisher.mjs';
import { openSingleTargetPublisherStore } from '../../lib/singleTargetPublisherStore.mjs';
import { reconcileLocalReferrerIndex } from '../../lib/singleTargetReferrerReconciliation.mjs';
import { createLoopbackPublisherRegistry, publisherFixtureRepository } from './loopbackPublisherRegistry.mjs';
import { openPublisherFixtureStage, publisherFixtureVersion } from './singleTargetPublisherScenario.mjs';
import { startPreparedReferrerWorker } from './singleTargetReferrerSupervisor.mjs';

const handoff = process.argv[2];
const input = JSON.parse(readFileSync(handoff, 'utf8'));
const enrollments = input.enrollments.map(entry => ({ ...entry, publicKey: createPublicKey(entry.publicKey) }));
const store = openSingleTargetPublisherStore({ ...input.paths, enrollments });
const active = new Set();

try {
  const [{ origin, authorization }] = await once(process, 'message');
  const { id } = store.admit(Buffer.from(input.wire, 'base64'));
  const { request } = store.readApproval(id);
  const { root, sourceProof, sourceKey } = input.layout;
  const stage = openPublisherFixtureStage({ ...input.layout, sourceKey: createPublicKey(sourceKey) }, input.build.stagingRepository);
  const registry = createLoopbackPublisherRegistry({ name: input.name, origin, authorization, version: publisherFixtureVersion,
    imageDigest: root.digest, proofDigest: sourceProof.digest, referrerIndexDigest: request.artifact.digest });
  const observer = Object.freeze({ name: registry.name, read: registry.read, referrers: registry.referrers });

  async function run(message) {
    switch (message.action) {
      case 'index':
        return startPreparedReferrerWorker({ handoff, store, id, transport: registry }).result();
      case 'probe': {
        const { exchange } = openLocalRegistryExchange(message.origin ?? origin, publisherFixtureRepository);
        const bytes = buildReferrersIndex(null, sourceProof);
        const response = await exchange(`manifests/${request.target.reference}`, 'PUT', { Authorization: authorization,
          'Content-Type': indexMediaType, 'Content-Length': bytes.length }, bytes);
        return { status: response.status };
      }
      case 'read': {
        const { mode, bytes } = await observer.referrers(root.digest);
        return { mode, bytes: bytes?.toString('base64') ?? null };
      }
      case 'recover':
        try { return await reconcileLocalReferrerIndex({ store, id, observer, staged: stage }); }
        catch (error) {
          if (error.message !== 'The referrer dispatch has no durable drain acknowledgement.') throw error;
          return { outcome: 'no_durable_acknowledgement' };
        }
      case 'promote': {
        const publisher = createSingleTargetPublisher({ store, stagedArtifacts: new Map([[singleTargetStageKey(input.build), stage]]),
          registries: new Map([[registry.name, registry]]) });
        return publisher.run(Buffer.from(message.wire, 'base64'));
      }
      default: throw new Error('Unexpected credential rehearsal action.');
    }
  }

  const shutdown = Promise.withResolvers();
  process.on('message', message => {
    if (message.action === 'shutdown') {
      shutdown.resolve();
      return;
    }
    const task = run(message).then(result => ({ result }), () => ({ failed: true })).then(report => {
      if (process.connected) process.send({ sequence: message.sequence, ...report }, () => {});
    });
    active.add(task);
    void task.then(() => active.delete(task));
  });
  process.send({ ready: true });
  await Promise.race([shutdown.promise, once(process, 'disconnect')]);
  await Promise.allSettled(active);
} finally {
  store.close();
  if (process.connected) process.disconnect();
}
