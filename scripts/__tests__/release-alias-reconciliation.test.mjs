/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { receiptPhases, verifyReleaseReceipt } from '../lib/classifarrReleaseReceiptWire.mjs';
import { publishDockerHubAlias } from '../lib/dockerHubAliasReceiptPublisher.mjs';
import { acquireReleaseAliasAdmission, releaseAliasClaim } from '../lib/releaseAliasAdmission.mjs';
import { reconcileReleaseAlias } from '../lib/releaseAliasReconciliation.mjs';
import { promoteReleaseImages } from '../lib/releaseImagePromotion.mjs';
import { binding, createSyntheticAliasRegistry, ghcr, hub, nextSubject, old, subject, time }
  from './fixtures/aliasPromotionSyntheticRegistry.mjs';
import { openAliasReceiptScratchStore } from './fixtures/aliasReceiptScratchStore.mjs';
import { openReconciliationRegistry } from './fixtures/aliasReconciliationRegistryStore.mjs';

const drainedAt = '2026-12-02T14:01:00.000Z';
const observedAt = '2026-12-02T14:02:00.000Z';

function setup(t) {
  const directory = mkdtempSync(join(tmpdir(), 'classifarr-alias-reconcile-'));
  const path = join(directory, 'claim.sqlite');
  const registryPath = join(directory, 'registry.sqlite');
  const { privateKey: signingKey, publicKey } = generateKeyPairSync('ed25519');
  const receiptTrust = { publicKey, notBefore: time, notAfter: time };
  let store, registry;
  const open = () => { store = openAliasReceiptScratchStore(path); registry = openReconciliationRegistry(registryPath); };
  const close = () => { store.close(); registry.close(); };
  open();
  t.after(() => { close(); rmSync(directory, { recursive: true, force: true }); });

  function promote(candidate = subject, fail) {
    let ownerId;
    const admissionStore = { ...store.admission, acquire(claim) {
      const acquired = store.admission.acquire(claim);
      if (acquired) ownerId = claim.ownerId;
      return acquired;
    } };
    const { command } = createSyntheticAliasRegistry({ fail, aliasState: { get: registry.read, set(repository, digest) {
      registry.finish(registry.accept(ownerId, repository, digest));
    } } });
    return promoteReleaseImages({ subject: candidate, command, write: true, dockerHubEvidence: { enabled: true,
      store, admissionStore, publisherRepositoryId: binding.publisherRepositoryId,
      signingKey, ...receiptTrust, clock: () => time, readPullCount: () => '9007199254740993',
    } });
  }

  const held = () => releaseAliasClaim(binding, store.claims()[0].ownerId);
  const fenceBoth = () => [hub, ghcr].forEach(repository => registry.fence(held().ownerId, repository));
  const observations = [];
  function reconcile(overrides = {}) {
    const { command } = createSyntheticAliasRegistry({ aliasState: {
      get: registry.read, set() { assert.fail('Reconciliation must have no writer'); },
    } });
    return reconcileReleaseAlias({ binding, ownerId: held().ownerId, admissionStore: store.admission,
      receiptStore: { read: store.read }, receiptTrust, authorize: () => 'offline-reconciler',
      readWriterDrain: claim => registry.drain(claim, drainedAt), routingSubjects: subject.routingSubjects,
      command(binary, args, timeout) { observations.push([binary, ...args]); return command(binary, args, timeout); },
      clock: () => observedAt, ...overrides,
    });
  }
  function crashBeforeSettlement(withPending = false) {
    const worker = fileURLToPath(new URL('./fixtures/aliasReconciliationCrashWorker.mjs', import.meta.url));
    const privateDer = signingKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
    const child = spawnSync(process.execPath, [worker], { input: JSON.stringify({ path, registryPath, privateDer, withPending }),
      encoding: 'utf8', windowsHide: true, timeout: 5000 });
    assert.equal(child.status, 73, child.stderr);
    close();
    open();
  }

  return { get store() { return store; }, get registry() { return registry; }, receiptTrust, signingKey,
    promote, held, fenceBoth, observations, reconcile, crashBeforeSettlement };
}

test('a killed writer stays held until both dispatch fences drain every accepted request', t => {
  const f = setup(t);
  f.crashBeforeSettlement(true);
  const claim = f.held();
  assert.equal(f.registry.read(hub), subject.digest);
  assert.equal(f.registry.read(ghcr), subject.digest);
  const original = receiptPhases.map(phase => f.store.read(claim.operationId, phase));
  const result = verifyReleaseReceipt(original.at(-1), { ...f.receiptTrust, expectedBinding: binding, now: time });
  assert.equal(result.payload.attemptId, claim.ownerId);
  assert.equal(f.store.claims()[0].resultHash, null);
  assert.throws(() => f.reconcile(), /fenced and drained/u);

  const pending = f.registry.pending(claim.ownerId, ghcr);
  assert.equal(pending.length, 1);
  f.registry.fence(claim.ownerId, hub);
  assert.throws(() => f.reconcile(), /fenced and drained/u);
  f.registry.fence(claim.ownerId, ghcr);
  assert.throws(() => f.registry.accept(claim.ownerId, hub, subject.digest), /fenced/u);
  assert.throws(() => f.registry.accept(claim.ownerId, ghcr, subject.digest), /fenced/u);
  assert.throws(() => f.reconcile(), /fenced and drained/u);
  assert.deepEqual(f.observations, []);
  assert.throws(() => f.promote(nextSubject), /release_image_promotion_failed/u);
  f.registry.finish(pending[0]);

  const audit = f.reconcile();
  assert.equal(audit.disposition, 'verified_complete');
  assert.equal(audit.actor, 'offline-reconciler');
  assert.deepEqual(audit.claim, claim);
  assert.equal(audit.hubResultHash, result.hash);
  assert.deepEqual(audit.aliases, [hub, ghcr].map(repository => ({ repository, digest: subject.digest })));
  assert.deepEqual(f.observations.filter(call => call[1] === 'pull').map(call => call[2]),
    [hub, ghcr].map(repository => `${repository}@${subject.digest}`));
  assert.equal(f.observations.filter(call => call[0] === 'gh' && call.includes(subject.sourceRevision)).length, 2);
  assert.equal(f.observations.filter(call => call.includes('{{json .Manifest}}')).length, 4);
  assert.ok(f.observations.every(call => !call.includes('create')));
  assert.equal(f.store.claims()[0].resultHash, null);
  assert.deepEqual(JSON.parse(f.store.claims()[0].reconciliation), audit);
  assert.equal(f.store.admission.settle(claim, result.hash), false);
  assert.deepEqual(receiptPhases.map(phase => f.store.read(claim.operationId, phase)), original);
  assert.throws(() => f.reconcile(), /exact held alias claim/i);
  assert.throws(() => f.promote(), /release_image_promotion_failed/u);
  assert.equal(f.promote(nextSubject, call => {
    if (call.includes(`create --tag ${hub}`)) {
      for (const repository of [hub, ghcr]) {
        assert.throws(() => f.registry.accept(claim.ownerId, repository, subject.digest), /fenced/u);
      }
    }
    return false;
  }).status, 'passed');
  assert.deepEqual(JSON.parse(f.store.claims()[0].reconciliation), audit);
});

test('a fenced partial promotion stays held even with the original signed Hub result', t => {
  const f = setup(t);
  assert.throws(() => f.promote(subject, call => call.includes(`create --tag ${ghcr}`)), /release_image_promotion_failed/u);
  f.fenceBoth();
  assert.equal(f.registry.read(hub), subject.digest);
  assert.equal(f.registry.read(ghcr), old);
  assert.throws(() => f.reconcile(), /could not be independently verified/u);
  assert.ok(f.observations.every(call => !call.includes('create') && !call.includes('pull')));
  assert.equal(f.store.claims()[0].reconciliation, null);
});

test('pre-start, inconclusive and different-owner Hub evidence stay held', t => {
  const before = setup(t);
  acquireReleaseAliasAdmission(binding, before.store.admission);
  before.fenceBoth();
  assert.throws(() => before.reconcile(), /original signed Hub result/i);
  assert.deepEqual(before.observations, []);

  const uncertain = setup(t);
  assert.throws(() => uncertain.promote(subject, call => call.includes(`create --tag ${hub}`)), /release_image_promotion_failed/u);
  uncertain.fenceBoth();
  assert.throws(() => uncertain.reconcile(), /conclusive Hub result/i);
  assert.deepEqual(uncertain.observations, []);

  const legacy = setup(t);
  acquireReleaseAliasAdmission(binding, legacy.store.admission);
  publishDockerHubAlias({ binding, beforeDigest: old, store: legacy.store, signingKey: legacy.signingKey,
    ...legacy.receiptTrust, clock: () => time, writeAlias() {}, verifyAlias() {},
  });
  legacy.fenceBoth();
  assert.throws(() => legacy.reconcile(), /exact held writer/i);
  assert.deepEqual(legacy.observations, []);
});

test('untrusted authorization and malformed drain evidence fail before alias verification', t => {
  const f = setup(t);
  f.crashBeforeSettlement();
  f.fenceBoth();
  const proof = f.registry.drain(f.held(), drainedAt);
  const [hubProof, ghcrProof] = proof.registries;
  assert.throws(() => f.reconcile({ authorize: () => null }), /authority is required/u);
  for (const changed of [
    { ...proof, claim: { ...proof.claim, ownerId: 'another-writer' } },
    { ...proof, registries: [hubProof, hubProof] },
    { ...proof, registries: [hubProof, { ...ghcrProof, pending: 1 }] },
    { ...proof, registries: [hubProof, { ...ghcrProof, verifiedAt: '2026-12-02T14:03:00.000Z' }] },
    { ...proof, registries: [hubProof, { ...ghcrProof, verifiedAt: '2026-12-02T13:59:00.000Z' }] },
  ]) {
    assert.throws(() => f.reconcile({ readWriterDrain: () => changed }));
  }
  assert.deepEqual(f.observations, []);
  assert.equal(f.store.claims()[0].reconciliation, null);
});

test('platform mismatch and final alias drift cannot settle the held claim', t => {
  const f = setup(t);
  f.crashBeforeSettlement();
  f.fenceBoth();
  const routingSubjects = [{ ...subject.routingSubjects[0], configDigest: old }, subject.routingSubjects[1]];
  assert.throws(() => f.reconcile({ routingSubjects }), /could not be independently verified/u);
  const observer = createSyntheticAliasRegistry({ aliasState: { get: f.registry.read } });
  assert.throws(() => f.reconcile({ command(binary, args) {
    return binary === 'gh' ? Promise.resolve('') : observer.command(binary, args);
  } }), /could not be independently verified/u);
  const { command } = createSyntheticAliasRegistry({ aliasState: { get: f.registry.read }, fail(call) {
    if (call === `docker pull ${ghcr}@${subject.digest}`) f.registry.observeExternalAlias(hub, old);
    return false;
  } });
  assert.throws(() => f.reconcile({ command }), /could not be independently verified/u);
  assert.equal(f.store.claims()[0].reconciliation, null);
});

for (const committed of [true, false]) {
  test(`lost reconciliation reply ${committed ? 'with' : 'without'} exact committed audit`, t => {
    const f = setup(t);
    f.crashBeforeSettlement();
    f.fenceBoth();
    const admissionStore = { ...f.store.admission, reconcile(claim, audit) {
      if (committed) assert.equal(f.store.admission.reconcile(claim, audit), true);
      throw new Error('synthetic lost acknowledgement');
    } };
    assert.equal(f.store.claims()[0].reconciliation, null);
    if (committed) assert.equal(f.reconcile({ admissionStore }).disposition, 'verified_complete');
    else assert.throws(() => f.reconcile({ admissionStore }), /settlement was not confirmed/u);
    assert.equal(f.store.claims()[0].reconciliation !== null, committed);
  });
}

test('a competing decision cannot overwrite the first reconciler audit', t => {
  const f = setup(t);
  f.crashBeforeSettlement();
  f.fenceBoth();
  const admissionStore = { ...f.store.admission, reconcile(claim, audit) {
    assert.equal(f.reconcile({ authorize: () => 'other-reconciler' }).disposition, 'verified_complete');
    return f.store.admission.reconcile(claim, audit);
  } };
  assert.throws(() => f.reconcile({ admissionStore }), /settlement was not confirmed/u);
  assert.equal(JSON.parse(f.store.claims()[0].reconciliation).actor, 'other-reconciler');
});
