/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { receiptPhases, releaseReceiptOperationId } from '../lib/classifarrReleaseReceiptWire.mjs';
import { verifyReleaseReceiptSequence } from '../lib/classifarrReleaseReceiptSequence.mjs';
import { publishDockerHubAlias } from '../lib/dockerHubAliasReceiptPublisher.mjs';
import { promoteReleaseImages } from '../lib/releaseImagePromotion.mjs';
import { releaseAliasClaim } from '../lib/releaseAliasAdmission.mjs';
import { openAliasReceiptScratchStore } from './fixtures/aliasReceiptScratchStore.mjs';
import { binding, createSyntheticAliasRegistry, ghcr, hub, nextSubject, old, subject, time }
  from './fixtures/aliasPromotionSyntheticRegistry.mjs';

const operationId = releaseReceiptOperationId(binding);

function scratch(t) {
  const directory = mkdtempSync(join(tmpdir(), 'classifarr-alias-test-'));
  const path = join(directory, 'claims.sqlite');
  // Close any open SQLite handles before removing the scratch directory on Windows.
  const stores = [];
  const close = () => stores.splice(0).forEach(store => store.close());
  t.after(() => {
    close();
    rmSync(directory, { recursive: true, force: true });
  });
  return { path, open() {
    const store = openAliasReceiptScratchStore(path);
    stores.push(store);
    return store;
  }, close };
}

function setup(t, { same = false, fail = () => false, readPullCount } = {}) {
  const sandbox = scratch(t);
  const store = sandbox.open();
  const { privateKey: signingKey, publicKey } = generateKeyPairSync('ed25519');
  const { aliases, calls, command } = createSyntheticAliasRegistry({ same, fail });
  const records = [], observations = [];
  const evidence = { enabled: true, publisherRepositoryId: binding.publisherRepositoryId, store, signingKey, publicKey,
    admissionStore: store.admission,
    notBefore: time, notAfter: time, clock: () => time,
    readPullCount: () => {
      observations.push(aliases.get(hub));
      return readPullCount ? readPullCount(observations.length)
        : ['9007199254740992', '9007199254740993'][observations.length - 1];
    } };
  return { sandbox, store, aliases, calls, records, observations, evidence,
    run: ({ write = true, candidate = subject, options = evidence } = {}) => promoteReleaseImages({ subject: candidate,
      command, write, dockerHubEvidence: options, record: receipt => records.push(structuredClone(receipt)) }) };
}

const mutations = fixture => fixture.calls.filter(call => call.includes(' imagetools create '));
const stored = store => receiptPhases.map(phase => store.read(operationId, phase));
const inspect = (fixture, chain = stored(fixture.store)) => verifyReleaseReceiptSequence(chain, {
  ...fixture.evidence, expectedBinding: binding, now: time,
});

test('default, explicit disabled, and dry-run paths keep the existing command behavior', t => {
  const f = setup(t);
  assert.equal(f.run({ options: null }).status, 'passed');
  assert.equal(mutations(f).length, 2);
  assert.equal(f.run({ options: { ...f.evidence, enabled: false } }).status, 'passed');
  assert.equal(f.run({ options: { ...f.evidence, enabled: 'true' } }).status, 'passed');
  assert.deepEqual(stored(f.store), [null, null, null]);
  f.calls.length = 0;
  assert.equal(f.run({ write: false }).status, 'dry_run_passed');
  assert.equal(mutations(f).length, 0);
  assert.deepEqual(f.observations, []);
  assert.deepEqual(f.store.claims(), []);
});

test('a saved Hub result cannot release target admission after GHCR fails', t => {
  let ghcrUnavailable = true;
  const f = setup(t, { fail: call => {
    if (call.startsWith(`docker pull ${hub}`) || call.includes(`create --tag ${ghcr}`)) {
      assert.equal(inspect(f).disposition, 'measured_transition');
    }
    return ghcrUnavailable && call.includes(`create --tag ${ghcr}`);
  } });
  assert.throws(() => f.run(), /release_image_promotion_failed/u);
  assert.equal(f.records.at(-1).activeRepository, ghcr);
  const original = stored(f.store);
  assert.equal(JSON.parse(original[1]).payload.before.count, '9007199254740992');
  assert.equal(JSON.parse(original[2]).payload.after.count, '9007199254740993');
  assert.deepEqual(f.observations, [old, subject.digest]);
  assert.equal(f.aliases.get(hub), subject.digest);
  const reopened = f.sandbox.open();
  f.calls.length = 0;
  ghcrUnavailable = false;
  const reopenedOptions = { ...f.evidence, store: reopened, admissionStore: reopened.admission };
  assert.throws(() => f.run({ options: reopenedOptions }), /release_image_promotion_failed/u);
  assert.throws(() => f.run({ candidate: nextSubject, options: reopenedOptions }), /release_image_promotion_failed/u);
  assert.equal(f.records.at(-1).phase, 'alias_admission');
  assert.deepEqual(mutations(f), []);
  assert.equal(reopened.claims()[0].resultHash, null);
  assert.equal(reopened.claims().length, 1);
  assert.deepEqual(stored(reopened), original);
  assert.deepEqual(f.observations, [old, subject.digest]);
});

test('an unchanged Hub alias verifies without a write or pull count sample', t => {
  const f = setup(t, { same: true });
  assert.equal(f.run().status, 'passed');
  assert.equal(inspect(f).disposition, 'unchanged');
  assert.deepEqual(f.observations, []);
  assert.deepEqual(mutations(f), []);
  assert.equal(f.calls.filter(call => call.startsWith('docker pull ')).length, 2);
});

test('a missing original count is a signed gap and a later replay keeps the original evidence', t => {
  const f = setup(t, { readPullCount: count => {
    if (count === 1) throw new Error('synthetic count unavailable');
    return '18446744073709551615';
  } });
  assert.equal(f.run().status, 'passed');
  const original = stored(f.store);
  assert.equal(inspect(f, original).disposition, 'measurement_gap');
  assert.equal(JSON.parse(original[1]).payload.before, null);
  assert.equal(JSON.parse(original[2]).payload.after.count, '18446744073709551615');
  assert.throws(() => f.run(), /release_image_promotion_failed/u);
  assert.equal(publishDockerHubAlias({ ...f.evidence, binding, beforeDigest: subject.digest,
    verifyAlias: () => undefined,
    writeAlias: () => assert.fail('A saved result cannot write'),
    readPullCount: () => { f.observations.push('unexpected'); return null; },
  }).replayed, true);
  assert.deepEqual(stored(f.store), original);
  assert.equal(f.observations.length, 2);
});

test('an independent connection cannot admit a second release while the first is writing', t => {
  const f = setup(t);
  const contender = f.sandbox.open();
  const store = { ...f.store, create(id, phase, bytes) {
    if (phase === 'intent') assert.throws(() => f.run({ candidate: nextSubject,
      options: { ...f.evidence, store: contender, admissionStore: contender.admission },
    }), /release_image_promotion_failed/u);
    return f.store.create(id, phase, bytes);
  } };
  assert.equal(f.run({ options: { ...f.evidence, store } }).status, 'passed');
  assert.equal(mutations(f).length, 2);
  assert.deepEqual(f.observations, [old, subject.digest]);
  assert.equal(inspect(f).disposition, 'measured_transition');
  assert.equal(f.store.claims().length, 1);
});

test('a verified settlement frees the target and retains the old operation fence', t => {
  const f = setup(t);
  assert.equal(f.run().status, 'passed');
  const [first] = f.store.claims();
  assert.equal(first.target, `${hub}:latest`);
  assert.equal(first.operationId, operationId);
  assert.equal(first.digest, subject.digest);
  assert.equal(first.resultHash, inspect(f).hashes.at(-1));

  const admissionStore = { ...f.store.admission, acquire(claim) {
    const acquired = f.store.admission.acquire(claim);
    const oldClaim = releaseAliasClaim(binding, first.ownerId);
    assert.equal(f.store.admission.settle(oldClaim, `sha256:${'0'.repeat(64)}`), false);
    assert.deepEqual(f.store.admission.readClaim(claim.ownerId), { ...claim, resultHash: null, reconciliation: null });
    return acquired;
  } };
  assert.equal(f.run({ candidate: nextSubject, options: { ...f.evidence, admissionStore } }).status, 'passed');
  const [preserved, second] = f.store.claims();
  assert.deepEqual(preserved, first);
  assert.equal(second.digest, nextSubject.digest);
  assert.notEqual(second.ownerId, first.ownerId);
  assert.notEqual(second.operationId, first.operationId);
  assert.ok(second.resultHash);

  f.calls.length = 0;
  assert.throws(() => f.run(), /release_image_promotion_failed/u);
  assert.equal(f.records.at(-1).phase, 'alias_admission');
  assert.deepEqual(mutations(f), []);
  assert.deepEqual(f.store.claims(), [first, second]);
});

test('missing admission or mismatched claim readback cannot authorize any registry effect', t => {
  const f = setup(t);
  assert.throws(() => f.run({ options: { ...f.evidence, admissionStore: undefined } }), /release_image_promotion_failed/u);
  assert.deepEqual(f.store.claims(), []);
  const admissionStore = { ...f.store.admission, readClaim(ownerId) {
    return { ...f.store.admission.readClaim(ownerId), operationId: `sha256:${'0'.repeat(64)}` };
  } };
  assert.throws(() => f.run({ options: { ...f.evidence, admissionStore } }), /release_image_promotion_failed/u);
  assert.deepEqual(mutations(f), []);
  assert.deepEqual(stored(f.store), [null, null, null]);
  assert.deepEqual(f.observations, []);
});

test('an acquisition error before persistence authorizes nothing and leaves the target available', t => {
  const f = setup(t);
  const admissionStore = { ...f.store.admission, acquire() { throw new Error('synthetic pre-commit loss'); } };
  assert.throws(() => f.run({ options: { ...f.evidence, admissionStore } }), /release_image_promotion_failed/u);
  assert.deepEqual(f.store.claims(), []);
  assert.deepEqual(mutations(f), []);
  assert.deepEqual(f.observations, []);
  assert.equal(f.run({ candidate: nextSubject }).status, 'passed');
});

test('a saved Hub result alone cannot initiate GHCR on a fresh admission', t => {
  const f = setup(t);
  publishDockerHubAlias({ ...f.evidence, binding, beforeDigest: old,
    verifyAlias: () => undefined, writeAlias() { f.aliases.set(hub, subject.digest); },
  });
  assert.equal(inspect(f).disposition, 'measured_transition');
  assert.throws(() => f.run(), /release_image_promotion_failed/u);
  assert.equal(f.aliases.get(ghcr), old);
  assert.deepEqual(mutations(f), []);
  assert.equal(f.store.claims()[0].resultHash, null);
});

test('both aliases must still match at settlement after the native pulls', t => {
  const f = setup(t, { fail(call, aliases) {
    if (call === `docker pull ${ghcr}:latest`) aliases.set(hub, old);
    return false;
  } });
  assert.throws(() => f.run(), /release_image_promotion_failed/u);
  assert.equal(inspect(f).disposition, 'measured_transition');
  assert.equal(f.store.claims()[0].resultHash, null);
  assert.throws(() => f.run({ candidate: nextSubject }), /release_image_promotion_failed/u);
  assert.equal(mutations(f).length, 2);
});

for (const committed of [true, false]) {
  test(`lost settlement acknowledgement ${committed ? 'with' : 'without'} exact terminal readback`, t => {
    const f = setup(t);
    const admissionStore = { ...f.store.admission, settle(claim, resultHash) {
      if (committed) assert.equal(f.store.admission.settle(claim, resultHash), true);
      throw new Error('synthetic settlement acknowledgement lost');
    } };
    const run = () => f.run({ options: { ...f.evidence, admissionStore } });
    if (committed) assert.equal(run().status, 'passed');
    else assert.throws(run, /release_image_promotion_failed/u);
    const [claim] = f.store.claims();
    assert.equal(claim.resultHash, committed ? inspect(f).hashes.at(-1) : null);
    assert.equal(mutations(f).length, 2);
  });
}

for (const [stopAt, effects] of [
  ['claim', []], [hub, [hub]], ['hub_result', [hub]], [ghcr, [hub, ghcr]], ['settlement', [hub, ghcr]],
]) {
  test(`a replacement process sees durable target state after interruption at ${stopAt}`, t => {
    const f = setup(t);
    const worker = fileURLToPath(new URL('./fixtures/aliasAdmissionCrashWorker.mjs', import.meta.url));
    const privateDer = f.evidence.signingKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
    const child = spawnSync(process.execPath, [worker], { input: JSON.stringify({ path: f.sandbox.path,
      stopAt, privateDer }), encoding: 'utf8', windowsHide: true, timeout: 5000 });
    assert.equal(child.status, 73, child.stderr);
    f.sandbox.close();
    const reopened = f.sandbox.open();
    assert.deepEqual(reopened.effects(), effects);
    const [claim] = reopened.claims();
    assert.equal(claim.digest, subject.digest);
    if (['hub_result', ghcr, 'settlement'].includes(stopAt)) assert.equal(inspect(f, stored(reopened)).disposition, 'measured_transition');
    const options = { ...f.evidence, store: reopened, admissionStore: reopened.admission };
    for (const target of effects) f.aliases.set(target, subject.digest);
    if (stopAt === 'settlement') {
      assert.equal(claim.resultHash, inspect(f, stored(reopened)).hashes.at(-1));
      assert.equal(f.run({ candidate: nextSubject, options }).status, 'passed');
      assert.deepEqual(reopened.claims()[0], claim);
    } else {
      assert.equal(claim.resultHash, null);
      assert.throws(() => f.run({ options }), /release_image_promotion_failed/u);
      assert.throws(() => f.run({ candidate: nextSubject, options }), /release_image_promotion_failed/u);
      assert.deepEqual(reopened.claims(), [claim]);
      assert.deepEqual(mutations(f), []);
      assert.deepEqual(f.observations, []);
    }
  });
}

for (const phase of ['intent', 'write_started', 'result']) {
  test(`lost ${phase} acknowledgement preserves one effect boundary`, t => {
    const f = setup(t);
    const store = { ...f.store, create(id, next, bytes) {
      const created = f.store.create(id, next, bytes);
      if (phase === next) throw new Error('synthetic lost acknowledgement');
      return created;
    } };
    const run = () => f.run({ options: { ...f.evidence, store } });
    if (phase === 'result') {
      assert.equal(run().status, 'passed');
      assert.equal(inspect(f).disposition, 'measured_transition');
      assert.equal(mutations(f).length, 2);
    } else {
      assert.throws(run, /release_image_promotion_failed/u);
      assert.throws(() => f.run(), /release_image_promotion_failed/u);
      assert.ok(stored(f.store)[phase === 'intent' ? 0 : 1]);
      assert.deepEqual(mutations(f), []);
    }
  });
}

test('nonmatching start readback and competing alias changes both block registry writes', t => {
  const f = setup(t);
  const store = { ...f.store, read(id, phase) {
    const bytes = f.store.read(id, phase);
    return phase === 'write_started' && bytes ? Buffer.concat([bytes, Buffer.from(' ')]) : bytes;
  } };
  assert.throws(() => f.run({ options: { ...f.evidence, store } }), /release_image_promotion_failed/u);
  assert.deepEqual(mutations(f), []);
  const other = setup(t);
  const otherStore = { ...other.store, create(id, phase, bytes) {
    if (phase === 'write_started') other.aliases.set(hub, subject.digest);
    return other.store.create(id, phase, bytes);
  } };
  assert.throws(() => other.run({ options: { ...other.evidence, store: otherStore } }), /release_image_promotion_failed/u);
  assert.equal(inspect(other).disposition, 'unknown');
  assert.deepEqual(mutations(other), []);
});

test('an ambiguous Hub mutation stays unconfirmed across a retry that sees the desired tag', t => {
  const f = setup(t, { fail: (call, aliases) => {
    if (!call.includes(`create --tag ${hub}`)) return false;
    aliases.set(hub, subject.digest);
    return true;
  } });
  assert.throws(() => f.run(), /release_image_promotion_failed/u);
  assert.equal(inspect(f).disposition, 'unknown');
  assert.throws(() => f.run(), /release_image_promotion_failed/u);
  assert.equal(mutations(f).length, 1);
  assert.deepEqual(f.observations, [old]);
});

test('missing or wrong signed platform bindings hold before a claim', t => {
  const f = setup(t);
  const wrong = [{ ...subject.routingSubjects[0], configDigest: old }, subject.routingSubjects[1]];
  for (const routingSubjects of [undefined, wrong, [subject.routingSubjects[0], subject.routingSubjects[0]]]) {
    assert.throws(() => f.run({ candidate: { ...subject, routingSubjects } }), /release_image_promotion_failed/u);
  }
  assert.deepEqual(mutations(f), []);
  assert.deepEqual(stored(f.store), [null, null, null]);
});

test('an absent result readback holds even after the Hub update', t => {
  const f = setup(t);
  const store = { ...f.store, create(id, phase, bytes) {
    if (phase === 'result') throw new Error('synthetic store outage before result persistence');
    return f.store.create(id, phase, bytes);
  } };
  assert.throws(() => f.run({ options: { ...f.evidence, store } }), /release_image_promotion_failed/u);
  assert.equal(f.aliases.get(hub), subject.digest);
  assert.equal(stored(f.store)[2], null);
  assert.throws(() => f.run(), /release_image_promotion_failed/u);
  assert.equal(mutations(f).length, 1);
  assert.deepEqual(f.observations, [old, subject.digest]);
});

test('a valid saved result cannot resume GHCR after the Hub alias moves', t => {
  const f = setup(t);
  assert.equal(f.run().status, 'passed');
  const original = stored(f.store);
  f.aliases.set(hub, old);
  f.calls.length = 0;
  assert.throws(() => f.run(), /release_image_promotion_failed/u);
  assert.deepEqual(mutations(f), []);
  assert.deepEqual(stored(f.store), original);
  assert.deepEqual(f.observations, [old, subject.digest]);
});

test('a different candidate for the same operation cannot reuse or overwrite the signed chain', t => {
  const f = setup(t);
  assert.equal(f.run().status, 'passed');
  const original = stored(f.store);
  f.calls.length = 0;
  assert.throws(() => f.run({ candidate: { ...subject, sourceRevision: 'c'.repeat(40) } }), /release_image_promotion_failed/u);
  assert.deepEqual(stored(f.store), original);
  assert.deepEqual(mutations(f), []);
  assert.deepEqual(f.observations, [old, subject.digest]);
});

test('an asynchronous verification cannot produce a verified receipt', t => {
  const f = setup(t);
  assert.throws(() => publishDockerHubAlias({ ...f.evidence, binding, beforeDigest: old,
    writeAlias: () => undefined, verifyAlias: async () => undefined,
  }), /must complete synchronously/u);
  assert.equal(inspect(f).disposition, 'unknown');
});

for (const [stopAt, effects, resumable] of [
  ['intent', [], false], ['write_started', ['count'], false],
  ['registry', ['count', 'write'], false], ['result', ['count', 'write', 'verify', 'count'], true],
]) {
  test(`a killed publisher at ${stopAt} reopens only the saved evidence`, t => {
    const f = setup(t);
    const worker = fileURLToPath(new URL('./fixtures/aliasReceiptCrashWorker.mjs', import.meta.url));
    const privateDer = f.evidence.signingKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
    const child = spawnSync(process.execPath, [worker], { input: JSON.stringify({ path: f.sandbox.path,
      binding, beforeDigest: old, stopAt, time, privateDer }), encoding: 'utf8', windowsHide: true, timeout: 5000 });
    assert.equal(child.status, 73, child.stderr);
    f.sandbox.close();
    const reopened = f.sandbox.open();
    assert.deepEqual(reopened.effects(), effects);
    const previous = effects.includes('write') ? subject.digest : old;
    const resume = () => publishDockerHubAlias({ ...f.evidence, binding, beforeDigest: previous, store: reopened,
      writeAlias: () => assert.fail('A restarted attempt cannot write again'),
      readPullCount: () => { reopened.recordEffect('resample'); return null; },
      verifyAlias: () => reopened.recordEffect('recheck'),
    });
    if (resumable) {
      resume();
      assert.deepEqual(reopened.effects(), [...effects, 'recheck']);
      assert.equal(inspect(f, stored(reopened)).disposition, 'measured_transition');
    } else {
      assert.throws(resume, /requires reconciliation/u);
      assert.deepEqual(reopened.effects(), effects);
    }
  });
}
