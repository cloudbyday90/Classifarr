/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { digestBytes, indexMediaType, openLocalRegistryExchange } from '../lib/localStagingRegistry.mjs';
import { publisherFixtureRepository } from './fixtures/loopbackPublisherRegistry.mjs';
import { openProtectedPublisherRehearsal } from './fixtures/protectedPublisherRehearsal.mjs';
import { openCurrentCoordinatorAuthority } from './fixtures/singleTargetCoordinatorCustody.mjs';
import { prepareDurableCoordinatorRehearsal } from './fixtures/singleTargetDurableCoordinator.mjs';
import { startGatewayExitObserver } from './fixtures/singleTargetGatewayExitObserver.mjs';
import { publisherFixtureVersion as version } from './fixtures/singleTargetPublisherScenario.mjs';

function portOf(gateway) { return Number(new URL(gateway.origin).port); }

async function probeVersion(gateway, method, { bytes, authorization = gateway.writer } = {}) {
  const { exchange } = openLocalRegistryExchange(gateway.origin, publisherFixtureRepository);
  const headers = { Authorization: authorization, Accept: indexMediaType };
  if (bytes) Object.assign(headers, { 'Content-Type': indexMediaType, 'Content-Length': bytes.length });
  return exchange(`manifests/${version}`, method, headers, bytes);
}

function authorityStatus(context) {
  const authority = openCurrentCoordinatorAuthority(context);
  try { return authority.status(); } finally { authority.close(); }
}

function readObservedOwner({ queuePath, witnessPath }) {
  const primary = new DatabaseSync(queuePath, { readOnly: true });
  try {
    const authority = primary.prepare(`SELECT a.generation, a.owner, a.grant_hash, e.signature, c.head
      FROM gateway_authority a JOIN gateway_exit_observations e USING (generation)
      JOIN control c ON c.id = a.id WHERE a.id = 1`).get();
    const witness = new DatabaseSync(witnessPath, { readOnly: true });
    try {
      return { ...authority, witnessHead: witness.prepare('SELECT head FROM control WHERE id = 1').get().head };
    } finally { witness.close(); }
  } finally { primary.close(); }
}

test('clean coordinator restart preserves monotonic authority and rejects a complete old grant', async t => {
  const fixture = await openProtectedPublisherRehearsal(t);
  const { source, store, puts } = fixture;
  const { start, authorityContext } = prepareDurableCoordinatorRehearsal(fixture);
  const attempts = await Promise.all([start(), start()]);
  const predecessor = attempts.find(result => result.status === 'ready');
  const contender = attempts.find(result => result.status === 'owner_outstanding');
  assert.ok(predecessor && contender);
  assert.deepEqual([predecessor.generation, contender.generation], [1, 1]);
  const authority = openCurrentCoordinatorAuthority(authorityContext);
  try {
    const changed = structuredClone(predecessor.grant);
    assert.equal(changed.checkpoint.paused, false);
    changed.checkpoint.paused = true;
    assert.equal(authority.authorizes(changed), false);
  } finally { authority.close(); }
  await contender.stop();
  const port = portOf(predecessor);
  const earlierPrimary = await readFile(authorityContext.paths.queuePath);
  await predecessor.stop();
  assert.deepEqual(authorityStatus(authorityContext), { generation: 1, outstanding: false });

  const { queuePath } = authorityContext.paths;
  const retiredPrimary = await readFile(queuePath);
  await writeFile(queuePath, earlierPrimary);
  try {
    const staleAuthority = await start({ port });
    assert.equal(staleAuthority.status, 'authority_unavailable');
    assert.equal(staleAuthority.origin, undefined);
    await staleAuthority.stop();
  } finally { await writeFile(queuePath, retiredPrimary); }

  const candidate = await start({ port, replayGrant: predecessor.grant });
  assert.equal(candidate.status, 'stale_authorization');
  assert.equal(candidate.generation, 2);
  assert.notEqual(candidate.coordinatorPid, predecessor.coordinatorPid);
  assert.equal(candidate.origin, predecessor.origin);
  assert.equal((await probeVersion(candidate, 'GET')).status, 503);
  await candidate.stop();

  const unattached = await start({ port, omitAuthorityContext: true });
  assert.equal(unattached.generation, 3);
  assert.equal(unattached.status, 'stale_authorization');
  assert.equal((await probeVersion(unattached, 'GET')).status, 503);
  await unattached.stop();

  const current = await start({ port, holdDispatch: `manifests/${version}` });
  assert.equal(current.status, 'ready');
  assert.equal(current.generation, 4);
  assert.equal((await probeVersion(current, 'GET', { authorization: predecessor.writer })).status, 401);
  const { id } = store.admit(source.wire(0));
  const { owner } = store.claim(id);
  assert.equal(store.beginWrite(id, owner), true);
  const root = source.layout.root;
  const bytes = await readFile(join(source.layout.staged, 'blobs', 'sha256', root.digest.slice(7)));
  const permit = store.inspectRegistryCustody(source.wire(0));
  assert.equal(permit.permit.reference, version);

  const witness = new DatabaseSync(authorityContext.paths.witnessPath);
  try {
    const { head } = witness.prepare('SELECT head FROM control WHERE id = 1').get();
    const update = witness.prepare('UPDATE control SET head = ? WHERE id = 1');
    const pending = probeVersion(current, 'PUT', { bytes });
    try {
      await Promise.race([current.dispatching, pending.then(() => assert.fail('The write bypassed the dispatch barrier.'))]);
      update.run('synthetic-authority-mismatch');
      current.releaseDispatch();
      assert.equal((await pending).status, 503);
      assert.equal((await probeVersion(current, 'GET')).status, 503);
      assert.equal(await puts(version), 0);
      assert.deepEqual(store.inspectRegistryCustody(source.wire(0)), permit);
    } finally {
      current.releaseDispatch();
      update.run(head);
    }
  } finally { witness.close(); }

  assert.equal((await probeVersion(current, 'PUT', { bytes })).status, 201);
  const readback = await probeVersion(current, 'GET');
  assert.deepEqual(readback.bytes, bytes);
  assert.equal(store.settle(id, owner, digestBytes(readback.bytes)).state, 'settled');
  assert.equal(await puts(version), 1);
  await current.stop();
  assert.deepEqual(authorityStatus(authorityContext), { generation: 4, outstanding: false });
});

test('coordinator loss before the registry reply preserves unknown ownership', async t => {
  const fixture = await openProtectedPublisherRehearsal(t);
  const { source, store, puts } = fixture;
  const { start, authorityContext } = prepareDurableCoordinatorRehearsal(fixture);
  const predecessor = await start({ holdReply: true });
  assert.equal(predecessor.status, 'ready');
  const publisher = fixture.publisher(predecessor);
  for (const operation of [0, 1]) assert.equal((await publisher.run(source.wire(operation))).state, 'settled');

  const writer = await fixture.connect(predecessor, predecessor.writer);
  const effect = writer('index');
  await Promise.race([predecessor.forwarded, effect.then(() => assert.fail('The predecessor did not hold the registry reply.'))]);
  assert.equal(store.inspectRegistryCustody(source.wire(5)).active, 'write_started');
  await predecessor.stop({ crash: true });
  const replacement = await start({ port: portOf(predecessor) });
  assert.notEqual(replacement.coordinatorPid, predecessor.coordinatorPid);
  assert.deepEqual([replacement.status, replacement.generation, replacement.origin], ['owner_outstanding', 1, undefined]);
  assert.deepEqual(authorityStatus(authorityContext), { generation: 1, outstanding: true });
  const reopened = openCurrentCoordinatorAuthority(authorityContext);
  try { assert.throws(() => reopened.retire(predecessor.grant), /no verified gateway exit/u); }
  finally { reopened.close(); }

  const held = await effect;
  assert.deepEqual([held.state, held.attempted, held.receipt], ['held', true, null]);
  assert.deepEqual(store.admit(source.wire(5)), held);
  assert.throws(() => store.readReferrerReconciliation(held.id), /no durable drain acknowledgement/u);
  assert.equal((await publisher.run(source.wire(2))).reason, 'target_held');
  const upstream = fixture.gatewayOptions;
  const { exchange } = openLocalRegistryExchange(upstream.origin, publisherFixtureRepository);
  const visible = await exchange(`manifests/${source.index.tag}`, 'GET', {
    Authorization: upstream.upstreamAuthorization, Accept: indexMediaType,
  });
  assert.deepEqual([visible.status, visible.bytes], [200, source.index.bytes]);
  assert.equal(await puts(), 1);
  assert.equal(await puts('latest'), 0);
});

test('independent exit survives both processes and clears only the exact owner', async t => {
  const fixture = await openProtectedPublisherRehearsal(t);
  const observer = await startGatewayExitObserver(fixture);
  const { start, authorityContext } = prepareDurableCoordinatorRehearsal(fixture, observer.observerPublicKey);
  const predecessor = await start({ observerPublicKey: observer.observerPublicKey });
  assert.equal(predecessor.status, 'reserved');
  const gateway = await observer.launch(authorityContext, predecessor.grant);
  assert.equal(gateway.status, 'ready');
  const port = portOf(gateway);
  await predecessor.stop({ crash: true });
  const blocked = await start({ port, recoverObserved: true });
  assert.deepEqual([blocked.status, blocked.generation, blocked.origin], ['owner_outstanding', 1, undefined]);
  await blocked.stop();
  assert.equal((await probeVersion(gateway, 'GET')).status, 404);

  const authority = openCurrentCoordinatorAuthority(authorityContext);
  try {
    assert.throws(() => authority.recordGatewayExit(predecessor.grant, Buffer.alloc(64)), /Invalid gateway exit signature/u);
    assert.equal(authority.retireObserved(), false);
  } finally { authority.close(); }
  await observer.stop();
  assert.deepEqual(authorityStatus(authorityContext), { generation: 1, outstanding: true });

  const database = new DatabaseSync(authorityContext.paths.queuePath);
  const { signature } = database.prepare('SELECT signature FROM gateway_exit_observations WHERE generation = 1').get();
  assert.equal(signature.length, 64);
  const setSignature = database.prepare('UPDATE gateway_exit_observations SET signature = ? WHERE generation = 1');
  try {
    setSignature.run(Buffer.alloc(64));
    const corrupted = await start({ port, recoverObserved: true });
    assert.deepEqual([corrupted.status, corrupted.origin], ['authority_unavailable', undefined]);
    await corrupted.stop();
    assert.deepEqual(authorityStatus(authorityContext), { generation: 1, outstanding: true });
  } finally {
    setSignature.run(signature);
    database.close();
  }

  const candidates = await Promise.all([start({ port, recoverObserved: true }), start({ port, recoverObserved: true })]);
  const replacement = candidates.find(result => result.status === 'ready');
  const contender = candidates.find(result => result.status === 'owner_outstanding');
  assert.ok(replacement && contender);
  assert.equal(replacement.generation, 2);
  assert.equal(replacement.origin, gateway.origin);
  await contender.stop();
  const newAuthority = openCurrentCoordinatorAuthority(authorityContext);
  try {
    assert.throws(() => newAuthority.recordGatewayExit(predecessor.grant, Buffer.from(signature)), /differs from the current owner/u);
    assert.equal(newAuthority.retireObserved(), false);
    assert.equal(newAuthority.authorizes(replacement.grant), true);
  } finally { newAuthority.close(); }
  assert.equal((await probeVersion(replacement, 'GET', { authorization: gateway.writer })).status, 401);
  assert.equal((await fixture.publisher(replacement).run(fixture.source.wire(0))).state, 'settled');
  assert.equal(await fixture.puts(version), 1);
});

test('a retired predecessor leaves an accepted index without a durable reply held', async t => {
  const fixture = await openProtectedPublisherRehearsal(t);
  const { source, store, puts } = fixture;
  const observer = await startGatewayExitObserver(fixture);
  const { start, authorityContext } = prepareDurableCoordinatorRehearsal(fixture, observer.observerPublicKey);
  const predecessor = await start({ observerPublicKey: observer.observerPublicKey });
  const gateway = await observer.launch(authorityContext, predecessor.grant, { holdReply: true });
  assert.equal(gateway.status, 'ready');
  const publisher = fixture.publisher(gateway);
  for (const operation of [0, 1]) assert.equal((await publisher.run(source.wire(operation))).state, 'settled');
  const writer = await fixture.connect(gateway, gateway.writer);
  const effect = writer('index');
  await Promise.race([gateway.forwarded, effect.then(() => assert.fail('The observer did not hold the registry reply.'))]);
  await predecessor.stop({ crash: true });
  await observer.stop();
  const held = await effect;
  assert.deepEqual([held.state, held.attempted, held.receipt], ['held', true, null]);

  const replacement = await start({ port: portOf(gateway), recoverObserved: true });
  assert.deepEqual([replacement.status, replacement.generation], ['target_held', 2]);
  const { exchange } = openLocalRegistryExchange(replacement.origin, publisherFixtureRepository);
  const path = `manifests/${source.index.tag}`;
  const headers = { Authorization: replacement.writer, Accept: indexMediaType };
  const visible = await exchange(path, 'GET', headers);
  assert.deepEqual([visible.status, visible.bytes], [200, source.index.bytes]);
  assert.equal((await exchange(path, 'PUT', { ...headers, 'Content-Type': indexMediaType,
    'Content-Length': source.index.bytes.length }, source.index.bytes)).status, 503);
  assert.deepEqual(store.admit(source.wire(5)), held);
  assert.throws(() => store.readReferrerReconciliation(held.id), /no durable drain acknowledgement/u);
  assert.equal((await fixture.publisher(replacement).run(source.wire(2))).reason, 'target_held');
  assert.equal(await puts(), 1);
  assert.equal(await puts('latest'), 0);
});

test('observer loss before saving an exact exit leaves the owner and accepted write held', async t => {
  const fixture = await openProtectedPublisherRehearsal(t);
  const { source, store, puts } = fixture;
  const observer = await startGatewayExitObserver(fixture, { holdExitRecord: true });
  const { start, authorityContext } = prepareDurableCoordinatorRehearsal(fixture, observer.observerPublicKey);
  const predecessor = await start({ observerPublicKey: observer.observerPublicKey });
  assert.equal(predecessor.status, 'reserved');
  const gateway = await observer.launch(authorityContext, predecessor.grant, { holdReply: true });
  assert.equal(gateway.status, 'ready');
  const publisher = fixture.publisher(gateway);
  for (const operation of [0, 1]) assert.equal((await publisher.run(source.wire(operation))).state, 'settled');
  const writer = await fixture.connect(gateway, gateway.writer);
  const effect = writer('index');
  await Promise.race([gateway.forwarded, effect.then(() => assert.fail('The observer did not hold the registry reply.'))]);
  assert.equal(store.inspectRegistryCustody(source.wire(5)).active, 'write_started');
  const enrolled = readObservedOwner(authorityContext.paths);
  assert.deepEqual([enrolled.generation, enrolled.owner, enrolled.signature, enrolled.head],
    [1, predecessor.grant.configuration.instance, null, enrolled.witnessHead]);
  assert.match(enrolled.grant_hash, /^[a-f0-9]{64}$/u);

  await predecessor.stop({ crash: true });
  await observer.waitBeforeExitRecord();
  await assert.rejects(fetch(gateway.origin, { signal: AbortSignal.timeout(4_000) }), error => error.cause?.code === 'ECONNREFUSED');
  assert.deepEqual(readObservedOwner(authorityContext.paths), enrolled);
  await observer.stop();
  const held = await effect;
  assert.deepEqual([held.state, held.attempted, held.receipt], ['held', true, null]);

  const successors = await Promise.all(Array.from({ length: 2 }, () => start({ port: portOf(gateway), recoverObserved: true })));
  for (const successor of successors) {
    assert.deepEqual([successor.status, successor.generation, successor.origin, successor.reader, successor.writer],
      ['owner_outstanding', 1, undefined, undefined, undefined]);
    await successor.stop();
  }
  assert.deepEqual(readObservedOwner(authorityContext.paths), enrolled);
  await assert.rejects(fetch(gateway.origin, { signal: AbortSignal.timeout(4_000) }), error => error.cause?.code === 'ECONNREFUSED');

  assert.deepEqual(store.admit(source.wire(5)), held);
  assert.throws(() => store.readReferrerReconciliation(held.id), /no durable drain acknowledgement/u);
  assert.equal((await publisher.run(source.wire(2))).reason, 'target_held');
  const upstream = fixture.gatewayOptions;
  const { exchange } = openLocalRegistryExchange(upstream.origin, publisherFixtureRepository);
  const visible = await exchange(`manifests/${source.index.tag}`, 'GET', {
    Authorization: upstream.upstreamAuthorization, Accept: indexMediaType,
  });
  assert.deepEqual([visible.status, visible.bytes], [200, source.index.bytes]);
  assert.equal(await puts(), 1);
  assert.equal(await puts('latest'), 0);
});
