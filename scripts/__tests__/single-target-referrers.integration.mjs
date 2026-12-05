/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { includesExactReferrer, referrersTag } from '../lib/ociPublisherReferrers.mjs';
import { publisherHash } from '../lib/releasePublisherRequest.mjs';
import { superviseLocalReferrerWrite } from '../lib/singleTargetReferrerDrain.mjs';
import { reconcileLocalReferrerIndex } from '../lib/singleTargetReferrerReconciliation.mjs';
import { publisherFixtureRepository } from './fixtures/loopbackPublisherRegistry.mjs';
import { decodeCopyJson, digestBytes, indexMediaType, openLocalRegistryExchange } from '../lib/localStagingRegistry.mjs';
import { encodeSingleTargetPublisherRequest, referrerIndexOperation, singleTargetRequestSchema } from '../lib/singleTargetPublisherRequest.mjs';
import { publisherFixtureVersion as version } from './fixtures/singleTargetPublisherScenario.mjs';
import { inspectHeldRegistryEffects, setupSingleTargetRegistry } from './fixtures/singleTargetRegistryRehearsal.mjs';
import { startReferrerWorker } from './fixtures/singleTargetReferrerSupervisor.mjs';

test('compatibility discovery preserves descriptors and reconciles exactly one drained index write', async t => {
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

  const dispatching = Promise.withResolvers();
  const allowWrite = Promise.withResolvers();
  const { id } = store.admit(two.wire(5));
  const supervised = startReferrerWorker(harness, two, { beforeWrite() {
    dispatching.resolve();
    return allowWrite.promise;
  } });
  try {
    assert.throws(() => superviseLocalReferrerWrite({ child: supervised.child }), /already supervised/u);
    await Promise.race([dispatching.promise, supervised.closed.then(() => assert.fail('Writer stopped before dispatch.'))]);
    const competitor = open();
    const original = competitor.readReferrerWrite(id);
    assert.throws(() => competitor.reserveReferrerDispatch(original), /already reserved/u);
    assert.throws(() => competitor.confirmReferrerDrain(original), /verified supervisor acknowledgement/u);
    assert.throws(() => competitor.readReferrerReconciliation(id), /no durable drain/u);
    assert.equal((await publisher.run(two.wire(2))).reason, 'target_held');
  } finally { allowWrite.resolve(); }
  const held = await supervised.result();
  assert.deepEqual([held.state, held.attempted, held.receipt], ['held', true, null]);
  const { claim: drain } = store.readReferrerReconciliation(id);
  const observed = await two.observer().referrers(two.layout.root.digest);
  assert.deepEqual(observed, { mode: 'tag', bytes: two.index.bytes });
  assert.equal((await discover(two)).referrers[0].digest, two.layout.sourceProof.digest);
  close(store);
  const [replayed, blocked] = await inspectHeldRegistryEffects(harness, [two.wire(5), two.wire(2)]);
  assert.deepEqual(replayed, held);
  assert.equal(blocked.reason, 'target_held');
  const reopened = open();
  const restarted = worker(reopened);
  assert.equal((await restarted.run(one.wire(2))).state, 'settled');
  assert.equal(await two.observer().read('latest'), null);
  assert.deepEqual(two.writes, [version, two.layout.sourceProof.digest, two.index.tag]);
  assert.deepEqual(one.writes, [version, one.layout.sourceProof.digest, one.index.tag, 'latest']);

  const registry = two.observer();
  const observer = Object.freeze({ name: registry.name, read: registry.read, referrers: registry.referrers });
  const recovery = { store: reopened, id, observer, staged: two.staged };
  await assert.rejects(reconcileLocalReferrerIndex({ ...recovery, id: { ...drain } }), /job identity/u);
  await assert.rejects(reconcileLocalReferrerIndex({ ...recovery, observer: one.observer() }), /differs from the claim/u);
  await assert.rejects(reconcileLocalReferrerIndex({ ...recovery, observer: { ...observer, read: async () => null } }),
    /descriptor did not match/u);

  const empty = Buffer.from(JSON.stringify({ schemaVersion: 2, mediaType: indexMediaType, manifests: [] }));
  const otherWriter = two.observer(digestBytes(empty));
  await assert.rejects(reconcileLocalReferrerIndex({ ...recovery, observer: { ...observer, async read(reference) {
    const bytes = await observer.read(reference);
    await otherWriter.put(two.index.tag, { bytes: empty, mediaType: indexMediaType });
    return bytes;
  } } }), /index could not be verified/u);
  assert.deepEqual(await restarted.run(two.wire(5)), held);
  assert.equal((await restarted.run(two.wire(2))).reason, 'target_held');
  await registry.put(two.index.tag, { bytes: two.index.bytes, mediaType: indexMediaType });

  const db = new DatabaseSync(harness.paths.queuePath);
  try {
    db.prepare('ATTACH DATABASE ? AS witness').run(harness.paths.witnessPath);
    const heads = () => db.prepare('SELECT queue.head AS local, guard.head AS witness FROM control queue, witness.control guard').get();
    const original = heads();
    db.exec(`CREATE TRIGGER fail_reconciliation BEFORE UPDATE OF receipt ON single_target_jobs
      BEGIN SELECT RAISE(ABORT, 'Synthetic receipt failure'); END;`);
    await assert.rejects(reconcileLocalReferrerIndex(recovery), /Synthetic receipt failure/u);
    assert.deepEqual(heads(), original);
    assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'single_target_referrer_audits'").get(), undefined);
    assert.deepEqual(await restarted.run(two.wire(5)), held);
    db.exec('DROP TRIGGER fail_reconciliation');

    const secondConnection = open();
    const concurrentReading = Promise.withResolvers();
    const committed = Promise.withResolvers();
    const lostCommitReply = { ...reopened, reconcileReferrerWrite(audit) {
      assert.equal(reopened.readReferrerReconciliation(id).replay, null);
      reopened.reconcileReferrerWrite(audit);
      throw new Error('Synthetic loss of reconciliation commit reply');
    } };
    const delayedReader = { ...observer, async read(reference) {
      concurrentReading.resolve();
      await committed.promise;
      return observer.read(reference);
    } };
    const firstReader = { ...observer, async read(reference) {
      await concurrentReading.promise;
      return observer.read(reference);
    } };
    const [recovered, concurrent] = await Promise.all([
      reconcileLocalReferrerIndex({ ...recovery, store: lostCommitReply, observer: firstReader }).finally(committed.resolve),
      reconcileLocalReferrerIndex({ ...recovery, store: secondConnection, observer: delayedReader }).finally(concurrentReading.resolve),
    ]);
    assert.deepEqual(recovered, concurrent);
    assert.deepEqual([recovered.state, recovered.receipt.outcome], ['settled', 'reconciled_write']);
    const [{ job_id, audit }] = db.prepare('SELECT * FROM single_target_referrer_audits').all();
    assert.equal(job_id, held.id);
    assert.deepEqual(JSON.parse(audit).claim, drain);
    assert.equal(publisherHash(audit), recovered.receipt.reconciliationAudit);
    assert.notEqual(heads().local, original.local);
    assert.equal(heads().local, heads().witness);
    assert.deepEqual(two.writes, [version, two.layout.sourceProof.digest, two.index.tag]);
    assert.equal(await observer.read('latest'), null);

    const fresh = open();
    assert.deepEqual(await reconcileLocalReferrerIndex({ store: fresh, id }), recovered);
    await otherWriter.put(two.index.tag, { bytes: empty, mediaType: indexMediaType });
    assert.equal((await worker(fresh).run(two.wire(2))).reason, 'prerequisites');
    await registry.put(two.index.tag, { bytes: two.index.bytes, mediaType: indexMediaType });
    assert.equal((await worker(fresh).run(two.wire(2))).state, 'settled');
    assert.deepEqual(two.writes, [version, two.layout.sourceProof.digest, two.index.tag, 'latest']);
  } finally { db.close(); }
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
  assert.throws(() => store.readReferrerWrite(declined.id), /no active permit/u);
  assert.deepEqual(fallback.writes, [version, fallback.layout.sourceProof.digest]);
});

test('a registry reply lost before the supervisor can confirm it leaves a visible index held', async t => {
  const harness = await setupSingleTargetRegistry(t, { modes: ['tag', 'tag'] });
  const { scenarios: [legacy, source], store, worker, close } = harness;
  store.setPaused(false);
  for (const scenario of [source, legacy]) {
    for (const operation of [0, 1]) assert.equal((await worker(store).run(scenario.wire(operation))).state, 'settled');
  }
  legacy.dropReply(legacy.index.tag);
  const legacyHeld = await worker(store).run(legacy.wire(5));
  assert.deepEqual([legacyHeld.state, legacyHeld.attempted], ['held', true]);
  assert.throws(() => store.readReferrerReconciliation(legacyHeld.id), /no durable drain/u);

  source.dropReply(source.index.tag);
  const supervised = startReferrerWorker(harness, source);
  const held = await supervised.result();
  assert.deepEqual([held.state, held.attempted, held.receipt], ['held', true, null]);
  assert.throws(() => store.readReferrerReconciliation(held.id), /no durable drain/u);
  assert.deepEqual(await source.observer().referrers(source.layout.root.digest), { mode: 'tag', bytes: source.index.bytes });
  close(store);
  const [replayed, blocked] = await inspectHeldRegistryEffects(harness, [source.wire(5), source.wire(2)]);
  assert.deepEqual(replayed, held);
  assert.equal(blocked.reason, 'target_held');
  assert.equal(await source.observer().read('latest'), null);
  assert.deepEqual(source.writes, [version, source.layout.sourceProof.digest, source.index.tag]);
});
