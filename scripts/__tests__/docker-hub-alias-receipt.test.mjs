/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { receiptPhases, releaseReceiptOperationId } from '../lib/classifarrReleaseReceiptWire.mjs';
import { verifyReleaseReceiptSequence } from '../lib/classifarrReleaseReceiptSequence.mjs';
import { publishDockerHubAlias } from '../lib/dockerHubAliasReceiptPublisher.mjs';
import { promoteReleaseImages } from '../lib/releaseImagePromotion.mjs';
import { openAliasReceiptScratchStore } from './fixtures/aliasReceiptScratchStore.mjs';

const time = '2026-12-02T14:00:00.000Z';
const hash = raw => `sha256:${createHash('sha256').update(raw).digest('hex')}`;
const hub = 'docker.io/cloudbyday90/classifarr';
const ghcr = 'ghcr.io/cloudbyday90/classifarr';
const childType = 'application/vnd.oci.image.manifest.v1+json';
const children = ['amd64', 'arm64', 'unknown'].map((arch, i) => {
  const configDigest = `sha256:${String(i).repeat(64)}`;
  const raw = JSON.stringify({ schemaVersion: 2, mediaType: childType, config: { digest: configDigest }, layers: [] });
  return { platform: i === 2 ? 'unknown/unknown' : `linux/${arch}`, manifestDigest: hash(raw), configDigest, raw };
});
const index = JSON.stringify({ schemaVersion: 2, mediaType: 'application/vnd.oci.image.index.v1+json',
  manifests: children.map(({ platform, manifestDigest }) => {
    const [os, architecture] = platform.split('/');
    return { mediaType: childType, digest: manifestDigest, platform: { os, architecture } };
  }) });
const previousIndex = index.replace('"schemaVersion":2', '"schemaVersion":2,"annotations":{"fixture":"old"}');
const old = hash(previousIndex);
const subject = { digest: hash(index), sourceRevision: 'a'.repeat(40), tag: 'v1.2.3', releaseId: 12,
  routingSubjects: children.slice(0, 2).map(({ platform, manifestDigest, configDigest }) =>
    ({ platform, manifestDigest, configDigest })) };
const binding = { publisherRepository: 'cloudbyday90/classifarr', publisherRepositoryId: '9007199254740993',
  sourceRevision: subject.sourceRevision, releaseId: String(subject.releaseId), operation: 'promote_alias',
  target: { registry: 'docker.io', repository: 'cloudbyday90/classifarr', tag: 'latest' },
  requested: { index: subject.digest, amd64: children[0].manifestDigest, arm64: children[1].manifestDigest } };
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
  const aliases = new Map([[hub, same ? subject.digest : old], [ghcr, same ? subject.digest : old]]);
  const calls = [], records = [], observations = [];
  const evidence = { enabled: true, publisherRepositoryId: binding.publisherRepositoryId, store, signingKey, publicKey,
    notBefore: time, notAfter: time, clock: () => time,
    readPullCount: () => {
      observations.push(aliases.get(hub));
      return readPullCount ? readPullCount(observations.length)
        : ['9007199254740992', '9007199254740993'][observations.length - 1];
    } };
  const manifests = new Map([[subject.digest, index], [old, previousIndex], ...children.map(child => [child.manifestDigest, child.raw])]);
  const command = (binary, args) => {
    const call = [binary, ...args].join(' ');
    calls.push(call);
    const ref = args.at(-1);
    const repository = ref.split(/[@:]/)[0];
    if (fail(call, aliases)) throw new Error('synthetic command failure');
    if (args.includes('create')) {
      aliases.set(args[4].replace(':latest', ''), ref.split('@')[1]);
      return '';
    }
    if (args.includes('{{json .Manifest}}')) return JSON.stringify({ digest: aliases.get(repository) });
    if (args.includes('{{json .Image}}')) return JSON.stringify({ config: { Labels: { 'org.opencontainers.image.revision': 'b'.repeat(40) } } });
    if (args.includes('--raw')) return manifests.get(ref.split('@')[1]);
    return '';
  };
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
});

test('persists original counts and result before native pull and a later GHCR failure', t => {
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
  assert.equal(f.run({ options: { ...f.evidence, store: reopened } }).status, 'passed');
  assert.deepEqual(mutations(f).map(call => call.includes(`create --tag ${ghcr}`)), [true]);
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
  assert.equal(f.run().status, 'passed');
  assert.deepEqual(stored(f.store), original);
  assert.equal(f.observations.length, 2);
});

test('a competing invocation has one atomic write claim', t => {
  const f = setup(t);
  const contender = f.sandbox.open();
  const store = { ...f.store, create(id, phase, bytes) {
    if (phase === 'intent') assert.equal(f.run({ options: { ...f.evidence, store: contender } }).status, 'passed');
    return f.store.create(id, phase, bytes);
  } };
  assert.throws(() => f.run({ options: { ...f.evidence, store } }), /release_image_promotion_failed/u);
  assert.equal(mutations(f).length, 2);
  assert.deepEqual(f.observations, [old, subject.digest]);
  assert.equal(inspect(f).disposition, 'measured_transition');
});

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
