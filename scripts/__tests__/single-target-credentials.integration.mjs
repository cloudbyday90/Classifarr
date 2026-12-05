/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { openLocalRegistryExchange } from '../lib/localStagingRegistry.mjs';
import { publisherFixtureRepository } from './fixtures/loopbackPublisherRegistry.mjs';
import { openProtectedPublisherRehearsal } from './fixtures/protectedPublisherRehearsal.mjs';
import { openSingleTargetCredentialGateway } from './fixtures/singleTargetCredentialGateway.mjs';

async function prepareCase(t, options) {
  const fixture = await openProtectedPublisherRehearsal(t);
  const { source } = fixture;
  const gateway = await openSingleTargetCredentialGateway(t, { ...fixture.gatewayOptions, ...options });
  const publisher = fixture.publisher(gateway);
  for (const operation of [0, 1]) assert.equal((await publisher.run(source.wire(operation))).state, 'settled');
  return { ...fixture, gateway, publicOrigin: fixture.gatewayOptions.origin,
    connect: authorization => fixture.connect(gateway, authorization) };
}

test('rotation fences a live writer and a separate recovery identity remains read-only', async t => {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  let indexRequests = 0;
  const { source, gateway, publicOrigin, connect, puts } = await prepareCase(t, {
    async authorizeForwarding(method, path) {
      if (method === 'PUT' && /^manifests\/sha256-/u.test(path) && ++indexRequests === 2) {
        entered.resolve();
        await release.promise;
      }
      return true;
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
