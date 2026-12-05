/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { indexMediaType } from '../../lib/localStagingRegistry.mjs';
import { createSingleTargetPublisher, singleTargetStageKey } from '../../lib/singleTargetPublisher.mjs';
import { openSingleTargetPublisherStore } from '../../lib/singleTargetPublisherStore.mjs';
import { createLoopbackPublisherRegistry } from './loopbackPublisherRegistry.mjs';
import { seedProtectedPublisherRegistry } from './seedProtectedPublisherRegistry.mjs';
import { createSingleTargetScenario, publisherFixtureVersion as version } from './singleTargetPublisherScenario.mjs';
import { writeReferrerWorkerInput } from './singleTargetReferrerSupervisor.mjs';
import { startReferrerIdentity } from './singleTargetRegistryIdentity.mjs';
import { enrollDiscovery } from './singleTargetRegistryRehearsal.mjs';
import { openStagingCopyRegistryPair } from './stagingCopyRegistryPair.mjs';

const requireServer = createRequire(new URL('../../../server/package.json', import.meta.url));
const scratch = fileURLToPath(new URL('../../../.tmp/', import.meta.url));

export async function prepareProtectedPublisher({ directory, origin: publicOrigin, upstreamAuthorization, stageDirectory = join(directory, 'source') }) {
  const source = enrollDiscovery(createSingleTargetScenario(stageDirectory, 'one', { previousDigest: null }), 'tag');
  const { name, publicKey, approvals, layout, index, staged } = source;
  const { root, sourceProof } = layout;
  if (upstreamAuthorization) {
    await seedProtectedPublisherRegistry({ layout, origin: publicOrigin, authorization: upstreamAuthorization });
  }
  const manifests = [[version, root], ['latest', root], [sourceProof.digest, sourceProof],
    [index.tag, { digest: index.digest, mediaType: indexMediaType }]]
    .map(([reference, { digest, mediaType }]) => ({ reference, digest, mediaType }));
  const gatewayOptions = { origin: publicOrigin, upstreamAuthorization, manifests, subject: root.digest, indexTag: index.tag };
  const paths = { queuePath: join(directory, 'queue.sqlite'), witnessPath: join(directory, 'witness.sqlite') };
  const enrollments = [{ publicKey, approvals }];
  const store = openSingleTargetPublisherStore({ ...paths, enrollments, initialize: true });
  let handoff;
  try {
    store.setPaused(false);
    handoff = writeReferrerWorkerInput({ directory, paths, enrollments }, source);
  } catch (error) {
    store.close();
    throw error;
  }

  function publisher(gateway) {
    const registry = createLoopbackPublisherRegistry({ name, version, origin: gateway.origin, authorization: gateway.writer,
      imageDigest: root.digest, proofDigest: sourceProof.digest, referrerIndexDigest: index.digest });
    return createSingleTargetPublisher({ store, stagedArtifacts: new Map([[singleTargetStageKey(approvals[0].build), staged]]),
      registries: new Map([[name, registry]]) });
  }

  return { source, store, paths, directory, handoff, gatewayOptions, publisher };
}

export async function createProtectedRegistryLogin(authFile) {
  const password = randomBytes(32).toString('base64url');
  const authorization = `Basic ${Buffer.from(`fixture:${password}`).toString('base64')}`;
  await writeFile(authFile, `fixture:${await requireServer('bcrypt').hash(password, 10)}\n`, { flag: 'wx', mode: 0o600 });
  return authorization;
}

export async function openProtectedPublisherRehearsal(t) {
  await mkdir(scratch, { recursive: true });
  const directory = await mkdtemp(join(scratch, 'classifarr-registry-credentials-'));
  const resources = [];
  let fixture;
  t.after(async () => {
    const closed = await Promise.allSettled(resources.map(close => close()));
    fixture?.store.close();
    await rm(directory, { recursive: true, force: true });
    for (const result of closed) if (result.status === 'rejected') throw result.reason;
  });
  const onClose = close => resources.push(close);
  const authFile = join(directory, 'htpasswd');
  const upstreamAuthorization = await createProtectedRegistryLogin(authFile);
  const { publicOrigin, manifestPutCount } = await openStagingCopyRegistryPair(t, { authFile, observeWrites: true });
  fixture = await prepareProtectedPublisher({ directory, origin: publicOrigin, upstreamAuthorization });
  return { ...fixture, onClose,
    connect: (gateway, authorization) => startReferrerIdentity(onClose, fixture.handoff, { origin: gateway.origin, authorization }),
    puts: (reference = fixture.source.index.tag, options) => manifestPutCount(publicOrigin, reference, options) };
}
