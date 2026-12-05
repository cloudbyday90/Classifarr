/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { indexMediaType, openLocalRegistryExchange } from '../lib/localStagingRegistry.mjs';
import { createSingleTargetPublisher, singleTargetStageKey } from '../lib/singleTargetPublisher.mjs';
import { openSingleTargetPublisherStore } from '../lib/singleTargetPublisherStore.mjs';
import { createLoopbackPublisherRegistry, publisherFixtureRepository } from './fixtures/loopbackPublisherRegistry.mjs';
import { seedProtectedPublisherRegistry } from './fixtures/seedProtectedPublisherRegistry.mjs';
import { openSingleTargetCredentialGateway } from './fixtures/singleTargetCredentialGateway.mjs';
import { createSingleTargetScenario, publisherFixtureVersion as version } from './fixtures/singleTargetPublisherScenario.mjs';
import { writeReferrerWorkerInput } from './fixtures/singleTargetReferrerSupervisor.mjs';
import { startReferrerIdentity } from './fixtures/singleTargetRegistryIdentity.mjs';
import { enrollDiscovery } from './fixtures/singleTargetRegistryRehearsal.mjs';
import { openStagingCopyRegistryPair } from './fixtures/stagingCopyRegistryPair.mjs';

const requireServer = createRequire(new URL('../../server/package.json', import.meta.url));
const scratch = fileURLToPath(new URL('../../.tmp/', import.meta.url));

async function prepareCase(t, options) {
  await mkdir(scratch, { recursive: true });
  const directory = await mkdtemp(join(scratch, 'classifarr-registry-credentials-'));
  const closeIdentities = [];
  let store;
  t.after(async () => {
    const closed = await Promise.allSettled(closeIdentities.map(close => close()));
    store?.close();
    await rm(directory, { recursive: true, force: true });
    for (const result of closed) if (result.status === 'rejected') throw result.reason;
  });
  const password = randomBytes(32).toString('base64url');
  const backendAuthorization = `Basic ${Buffer.from(`fixture:${password}`).toString('base64')}`;
  const authFile = join(directory, 'htpasswd');
  await writeFile(authFile, `fixture:${await requireServer('bcrypt').hash(password, 10)}\n`, { flag: 'wx', mode: 0o600 });
  const { publicOrigin, manifestPutCount } = await openStagingCopyRegistryPair(t, { authFile, observeWrites: true });
  const source = enrollDiscovery(createSingleTargetScenario(join(directory, 'source'), 'one', { previousDigest: null }), 'tag');
  const { name, publicKey, approvals, layout, index, staged } = source;
  const { root, sourceProof } = layout;
  await seedProtectedPublisherRegistry({ layout, origin: publicOrigin, authorization: backendAuthorization });
  const manifests = [[version, root], ['latest', root], [sourceProof.digest, sourceProof],
    [index.tag, { digest: index.digest, mediaType: indexMediaType }]]
    .map(([reference, { digest, mediaType }]) => ({ reference, digest, mediaType }));
  const gateway = await openSingleTargetCredentialGateway(t, { origin: publicOrigin, upstreamAuthorization: backendAuthorization,
    manifests, subject: root.digest, indexTag: index.tag, ...options });
  const paths = { queuePath: join(directory, 'queue.sqlite'), witnessPath: join(directory, 'witness.sqlite') };
  const enrollments = [{ publicKey, approvals }];
  store = openSingleTargetPublisherStore({ ...paths, enrollments, initialize: true });
  store.setPaused(false);
  const registry = createLoopbackPublisherRegistry({ name, version, origin: gateway.origin, authorization: gateway.writer,
    imageDigest: root.digest, proofDigest: sourceProof.digest, referrerIndexDigest: index.digest });
  const publisher = createSingleTargetPublisher({ store, stagedArtifacts: new Map([[singleTargetStageKey(approvals[0].build), staged]]),
    registries: new Map([[name, registry]]) });
  for (const operation of [0, 1]) assert.equal((await publisher.run(source.wire(operation))).state, 'settled');
  const handoff = writeReferrerWorkerInput({ directory, paths, enrollments }, source);
  return { source, store, gateway, publicOrigin,
    connect: authorization => startReferrerIdentity(close => closeIdentities.push(close), handoff, { origin: gateway.origin, authorization }),
    puts: (reference = index.tag, options) => manifestPutCount(publicOrigin, reference, options) };
}

test('rotation fences a live writer and a separate recovery identity remains read-only', async t => {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  let indexRequests = 0;
  const { source, gateway, publicOrigin, connect, puts } = await prepareCase(t, {
    async beforeIndexDispatch() {
      if (++indexRequests !== 2) return;
      entered.resolve();
      await release.promise;
    },
  });
  const retired = await connect(gateway.writer);
  const recovery = await connect(gateway.reader);
  const held = await retired('index');
  assert.deepEqual([held.state, held.attempted], ['held', true]);
  assert.equal(await puts(), 1);

  const alreadyAdmitted = retired('probe');
  let replacementCredential;
  try {
    await Promise.race([entered.promise, alreadyAdmitted.then(() => assert.fail('The old request skipped the forwarding barrier.'))]);
    replacementCredential = gateway.rotateWriter();
  } finally { release.resolve(); }
  assert.deepEqual(await alreadyAdmitted, { status: 401 });
  assert.deepEqual(await retired('probe'), { status: 401 });
  assert.deepEqual(await recovery('probe'), { status: 403 });
  assert.equal(await puts(), 1, 'No gateway denial should reach Distribution.');
  assert.deepEqual(await retired('probe', { origin: publicOrigin }), { status: 401 });
  assert.deepEqual(await recovery('probe', { origin: publicOrigin }), { status: 401 });
  const { exchange } = openLocalRegistryExchange(publicOrigin, publisherFixtureRepository);
  assert.equal((await exchange(`manifests/${source.index.tag}`, 'GET')).status, 401);
  assert.equal(await puts(source.index.tag, { successfulOnly: true }), 1);
  const beforeRecovery = gateway.putAttempts();
  assert.deepEqual(await recovery('read'), { mode: 'tag', bytes: source.index.bytes.toString('base64') });
  assert.equal((await recovery('recover')).receipt?.outcome, 'reconciled_write');
  assert.equal(gateway.putAttempts(), beforeRecovery);
  assert.equal(await puts(source.index.tag, { successfulOnly: true }), 1);
  assert.equal(await puts('latest'), 0);
  const replacement = await connect(replacementCredential);
  assert.equal((await replacement('promote', { wire: source.wire(2).toString('base64') })).state, 'settled');
  assert.equal(await puts('latest'), 1);
});

test('rotation after forwarding cannot reconcile an index when the writer loses the reply', async t => {
  const forwarded = Promise.withResolvers();
  const dropReply = Promise.withResolvers();
  const { source, store, gateway, connect, puts } = await prepareCase(t, { afterIndexPut() {
    forwarded.resolve();
    return dropReply.promise;
  } });
  const retired = await connect(gateway.writer);
  const recovery = await connect(gateway.reader);
  const effect = retired('index');
  let replacementCredential;
  try {
    await Promise.race([forwarded.promise, effect.then(() => assert.fail('The PUT did not reach the acknowledgement barrier.'))]);
    replacementCredential = gateway.rotateWriter();
    assert.deepEqual(await retired('probe'), { status: 401 });
  } finally { dropReply.resolve(false); }
  const held = await effect;
  assert.deepEqual([held.state, held.attempted, held.receipt], ['held', true, null]);
  assert.deepEqual(store.admit(source.wire(5)), held);
  const beforeRecovery = gateway.putAttempts();
  assert.deepEqual(await recovery('read'), { mode: 'tag', bytes: source.index.bytes.toString('base64') });
  assert.deepEqual(await recovery('recover'), { outcome: 'no_durable_acknowledgement' });
  const replacement = await connect(replacementCredential);
  assert.equal((await replacement('promote', { wire: source.wire(2).toString('base64') })).reason, 'target_held');
  assert.equal(gateway.putAttempts(), beforeRecovery);
  assert.equal(await puts(), 1);
  assert.equal(await puts('latest'), 0);
});
