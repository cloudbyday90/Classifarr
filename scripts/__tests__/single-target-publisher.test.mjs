/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { copyFileSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { promisify } from 'node:util';
import { digestBytes } from '../lib/localStagingRegistry.mjs';
import { createSingleTargetPublisher, singleTargetStageKey } from '../lib/singleTargetPublisher.mjs';
import { createSingleTargetRequestVerifier, encodeSingleTargetPublisherRequest, singleTargetRequestSchema } from '../lib/singleTargetPublisherRequest.mjs';
import { openSingleTargetPublisherStore } from '../lib/singleTargetPublisherStore.mjs';
import { writeStagingCopyLayouts } from './fixtures/stagingCopyOciLayout.mjs';

const version = 'v1.0.0-fixture';
const priorAlias = Buffer.from('prior fixture manifest');

function producer(directory, owner) {
  const keys = generateKeyPairSync('ed25519');
  const stagingRepository = `staging.publisher.test/fixtures/${owner}`;
  const name = `registry.publisher.test/fixtures/${owner}`;
  const layout = writeStagingCopyLayouts(directory, { stagingName: stagingRepository, publicName: name });
  const { root, sourceProof, sourceRevision, sourceKey } = layout;
  const blob = digest => readFileSync(join(layout.staged, 'blobs', 'sha256', digest.slice(7)));
  const manifests = JSON.parse(blob(root.digest)).manifests.filter(entry => entry.platform.os === 'linux');
  const requested = { index: root.digest, ...Object.fromEntries(manifests.map(entry => [entry.platform.architecture, entry.digest])) };
  const build = { stagingRepository, sourceRevision, tagObjectId: 'a'.repeat(40), requested, attestationDigest: sourceProof.digest };
  const source = { providerInstance: 'https://source.publisher.test',
    repositoryId: owner === 'one' ? '9007199254740992' : '9007199254740993',
    revision: sourceRevision, workflowIdentity: 'fixture-build', workflowRef: `refs/tags/${version}` };
  const subject = { kind: 'version-build', tagObjectId: build.tagObjectId, buildAttemptId: 'attempt-01' };
  const artifact = { digest: root.digest, provenanceDigest: sourceProof.digest };
  const target = { registryAuthority: 'registry.publisher.test', repositoryPath: `fixtures/${owner}`, reference: version };
  const publish = { schema: singleTargetRequestSchema, source, subject, operation: 'publish-version', artifact, target };
  const attest = { ...publish, operation: 'publish-attestation', ociSubjectDigest: root.digest,
    artifact: { ...artifact, digest: sourceProof.digest }, target: { ...target, reference: sourceProof.digest } };
  const promote = { ...publish, operation: 'promote-alias', target: { ...target, reference: 'latest' },
    subject: { kind: 'release', releaseId: 'release-01', buildAttemptId: subject.buildAttemptId } };
  const retryBuild = { ...publish, subject: { ...subject, buildAttemptId: 'attempt-02' } };
  const nextRelease = { ...promote, subject: { ...promote.subject, releaseId: 'release-02' } };
  const approvals = [publish, attest, promote, retryBuild, nextRelease].map(request => ({ request, build,
    previousDigest: request.operation === 'promote-alias' ? digestBytes(priorAlias) : null }));
  const stageReads = [];
  const staged = { root, sourceProof, sourceKey, registry: {
    name: stagingRepository,
    manifest: async digest => {
      stageReads.push(digest);
      return { bytes: blob(digest) };
    },
    blob: async descriptor => blob(descriptor.digest),
    referrers: async () => [sourceProof],
  } };
  const manifestsByRef = new Map([['latest', priorAlias]]);
  const calls = [];
  const registry = {
    name,
    async read(reference) {
      calls.push(['read', reference]);
      if (registry.beforeRead) await registry.beforeRead(reference);
      return manifestsByRef.get(reference) ?? null;
    },
    async put(reference, { bytes, mediaType }) {
      calls.push(['put', reference, digestBytes(bytes), mediaType]);
      if (registry.beforePut) await registry.beforePut(reference);
      manifestsByRef.set(reference, Buffer.from(bytes));
      if (registry.afterPut) await registry.afterPut(reference);
    },
  };
  return { ...keys, name, approvals, registry, staged, stageReads, calls, manifestsByRef,
    wire: index => encodeSingleTargetPublisherRequest(approvals[index].request, keys.privateKey) };
}

async function setup(t) {
  const directory = await mkdtemp(join(tmpdir(), 'classifarr-single-target-'));
  const one = producer(join(directory, 'one'), 'one');
  const two = producer(join(directory, 'two'), 'two');
  const paths = { queuePath: join(directory, 'queue.sqlite'), witnessPath: join(directory, 'witness.sqlite') };
  const enrollments = [one, two].map(({ publicKey, approvals }) => ({ publicKey, approvals }));
  const stages = new Map([one, two].map(({ approvals, staged }) => [singleTargetStageKey(approvals[0].build), staged]));
  const registries = new Map([one, two].map(({ name, registry }) => [name, registry]));
  const stores = new Set();
  const open = (options = {}) => {
    const store = openSingleTargetPublisherStore({ ...paths, enrollments, ...options });
    stores.add(store);
    return store;
  };
  const close = store => { stores.delete(store); store.close(); };
  t.after(async () => {
    for (const store of stores) store.close();
    await rm(directory, { recursive: true, force: true });
  });
  return { directory, one, two, paths, enrollments, open, close, store: open({ initialize: true }),
    worker: store => createSingleTargetPublisher({ store, stagedArtifacts: stages, registries }) };
}

function counts(queuePath) {
  const db = new DatabaseSync(queuePath, { readOnly: true });
  try {
    const { effects, receipts } = db.prepare('SELECT count(*) AS effects, count(receipt) AS receipts FROM single_target_jobs').get();
    return { effects, receipts };
  } finally {
    db.close();
  }
}

const writes = source => source.calls.filter(([method]) => method === 'put').map(([, reference, digest]) => ({ reference, digest }));

test('the same worker writes three exact effects for each of two independently enrolled repositories', async t => {
  const { one, two, store, worker, paths, open, close, enrollments } = await setup(t);
  assert.equal(one.staged.root.digest, two.staged.root.digest);
  assert.notEqual(one.staged.sourceProof.digest, two.staged.sourceProof.digest);
  const service = worker(store);
  store.setPaused(false);
  for (const source of [one, two]) {
    assert.equal((await service.run(source.wire(2))).reason, 'prerequisites');
    assert.equal((await service.run(source.wire(1))).reason, 'prerequisites');
    source.registry.beforePut = reference => {
      const index = source.approvals.findIndex(({ request }) => request.target.reference === reference);
      assert.deepEqual(
        [store.admit(source.wire(index)).state, store.admit(source.wire(index)).receipt],
        ['write_started', null],
      );
    };
    for (const [index, { request }] of source.approvals.slice(0, 3).entries()) {
      const result = await service.run(source.wire(index));
      assert.equal(result.state, 'settled');
      assert.equal(result.receipt.outcome, 'verified_write');
      for (const field of ['source', 'subject', 'target', 'artifact', 'operation']) {
        assert.deepEqual(result.receipt[field], request[field]);
      }
      assert.equal(result.receipt.observedDigest, request.artifact.digest);
      assert.equal(result.receipt.ociSubjectDigest, request.ociSubjectDigest ?? null);
      assert.deepEqual(await service.run(source.wire(index)), result);
    }
    assert.deepEqual(writes(source), source.approvals.slice(0, 3).map(({ request }) =>
      ({ reference: request.target.reference, digest: request.artifact.digest })));
  }
  assert.deepEqual(counts(paths.queuePath), { effects: 6, receipts: 6 });
  const verifier = createSingleTargetRequestVerifier(enrollments);
  const firstAttempt = verifier.verify(one.wire(0));
  const anotherAttempt = verifier.verify(one.wire(3));
  assert.notEqual(firstAttempt.id, anotherAttempt.id);
  assert.equal(firstAttempt.effect, anotherAttempt.effect);
  await assert.rejects(service.run(one.wire(3)), /conflicts/u);
  const saved = store.admit(one.wire(0));
  close(store);
  const restarted = worker(open());
  assert.deepEqual(await restarted.run(one.wire(0)), saved);
  assert.equal(writes(one).length, 3);
  assert.equal(writes(two).length, 3);
});

test('signed cross-target requests, unknown sources, and changed artifact pins cause no reads or writes', async t => {
  const { one, two, store, worker, paths } = await setup(t);
  store.setPaused(false);
  const service = worker(store);
  for (const [origin, other] of [[one, two], [two, one]]) {
    const request = origin.approvals[0].request;
    const wrong = [
      { ...request, target: other.approvals[0].request.target },
      { ...request, source: { ...request.source, repositoryId: '9007199254740994' } },
      { ...request, source: { ...request.source, workflowIdentity: 'different-fixture' } },
      { ...request, artifact: { ...request.artifact, digest: digestBytes(Buffer.from('changed')) } },
    ];
    for (const denied of wrong) {
      await assert.rejects(service.run(encodeSingleTargetPublisherRequest(denied, origin.privateKey)), /Untrusted/u);
    }
    await assert.rejects(service.run(encodeSingleTargetPublisherRequest(request, other.privateKey)), /Untrusted/u);
    assert.deepEqual(origin.calls, []);
    assert.deepEqual(origin.stageReads, []);
  }
  assert.deepEqual(counts(paths.queuePath), { effects: 0, receipts: 0 });
});

test('a reply lost after a write holds that repository across restart', async t => {
  const { one, two, store, worker, paths, close, open } = await setup(t);
  store.setPaused(false);
  one.registry.afterPut = () => { throw new Error('Synthetic reply loss'); };
  const result = await worker(store).run(one.wire(0));
  assert.deepEqual([result.state, result.attempted, result.receipt], ['held', true, null]);
  assert.equal(digestBytes(one.manifestsByRef.get(version)), one.staged.root.digest);
  close(store);
  const restarted = worker(open());
  assert.deepEqual(await restarted.run(one.wire(0)), result);
  assert.equal((await restarted.run(one.wire(1))).reason, 'target_held');
  assert.equal((await restarted.run(two.wire(0))).state, 'settled');
  assert.equal(writes(one).length, 1);
  assert.deepEqual(counts(paths.queuePath), { effects: 3, receipts: 1 });
});

test('one connection owns the effect and a pause before dispatch leaves it queued', async t => {
  const { one, store, worker, open, paths } = await setup(t);
  const secondary = open();
  assert.equal((await worker(store).run(one.wire(0))).reason, 'paused');
  store.setPaused(false);
  one.registry.beforeRead = async () => {
    assert.equal((await worker(secondary).run(one.wire(0))).state, 'checking');
    assert.equal((await worker(secondary).run(one.wire(1))).reason, 'target_held');
    secondary.setPaused(true);
  };
  const paused = await worker(store).run(one.wire(0));
  assert.deepEqual([paused.state, paused.reason, paused.attempted], ['queued', 'paused', false]);
  assert.deepEqual(writes(one), []);
  assert.deepEqual(counts(paths.queuePath), { effects: 2, receipts: 0 });
  one.registry.beforeRead = undefined;
  secondary.setPaused(false);
  assert.equal((await worker(store).run(one.wire(0))).state, 'settled');
  assert.equal(writes(one).length, 1);
});

test('fresh readback is required even after a registry acknowledges the write', async t => {
  const { one, store, worker, paths } = await setup(t);
  store.setPaused(false);
  one.registry.afterPut = reference => one.manifestsByRef.set(reference, Buffer.from('wrong manifest'));
  const result = await worker(store).run(one.wire(0));
  assert.deepEqual([result.state, result.attempted, result.receipt], ['held', true, null]);
  assert.equal(writes(one).length, 1);
  assert.deepEqual(counts(paths.queuePath), { effects: 1, receipts: 0 });
});

test('a different alias baseline holds without writing, while exact existing bytes can be adopted', async t => {
  const { one, two, store, worker, paths } = await setup(t);
  store.setPaused(false);
  one.manifestsByRef.set(version, await one.staged.registry.manifest(one.staged.root.digest).then(({ bytes }) => bytes));
  const service = worker(store);
  const adopted = await service.run(one.wire(0));
  assert.deepEqual([adopted.state, adopted.attempted, adopted.receipt.outcome], ['settled', false, 'already_present']);
  assert.deepEqual(writes(one), []);
  await service.run(two.wire(0));
  await service.run(two.wire(1));
  two.manifestsByRef.set('latest', Buffer.from('a different current alias'));
  const result = await service.run(two.wire(2));
  assert.deepEqual([result.state, result.attempted, result.receipt], ['held', false, null]);
  assert.equal(writes(two).length, 2);
  assert.deepEqual(counts(paths.queuePath), { effects: 4, receipts: 3 });
});

test('preexisting registry bytes require settled receipts for the same build before promotion', async t => {
  const { one, store, worker, paths } = await setup(t);
  store.setPaused(false);
  const service = worker(store);
  for (const { request } of one.approvals.slice(0, 2)) {
    const { bytes } = await one.staged.registry.manifest(request.artifact.digest);
    one.manifestsByRef.set(request.target.reference, bytes);
  }
  assert.equal((await service.run(one.wire(2))).reason, 'prerequisites');
  assert.equal((await service.run(one.wire(1))).reason, 'prerequisites');
  assert.deepEqual(one.calls, []);
  assert.deepEqual(counts(paths.queuePath), { effects: 2, receipts: 0 });
  assert.equal((await service.run(one.wire(0))).receipt.outcome, 'already_present');
  assert.equal((await service.run(one.wire(1))).receipt.outcome, 'already_present');
  assert.equal((await service.run(one.wire(2))).receipt.outcome, 'verified_write');
  assert.deepEqual(writes(one), [{ reference: 'latest', digest: one.staged.root.digest }]);
});

test('a stale queue file cannot reopen with the current witness', async t => {
  const { one, store, open, close, paths, directory } = await setup(t);
  const oldQueue = join(directory, 'older.sqlite');
  copyFileSync(paths.queuePath, oldQueue);
  store.admit(one.wire(0));
  close(store);
  assert.throws(() => open({ queuePath: oldQueue }), /witness or enrollment differs/u);
});

test('an exited process cannot renew a committed write permit', async t => {
  const { one, two, store, paths, enrollments, open, close, worker } = await setup(t);
  store.setPaused(false);
  close(store);
  const input = {
    ...paths, wire: one.wire(0).toString('base64'),
    enrollments: enrollments.map(({ publicKey, approvals }) =>
      ({ publicKey: publicKey.export({ type: 'spki', format: 'pem' }), approvals })),
  };
  const script = `
    import { createPublicKey } from 'node:crypto';
    import { openSingleTargetPublisherStore } from ${JSON.stringify(new URL('../lib/singleTargetPublisherStore.mjs', import.meta.url).href)};
    const input = JSON.parse(process.argv[1]);
    const enrollments = input.enrollments.map(pin => ({ ...pin, publicKey: createPublicKey(pin.publicKey) }));
    const store = openSingleTargetPublisherStore({ ...input, enrollments });
    const { id } = store.admit(Buffer.from(input.wire, 'base64'));
    const { owner } = store.claim(id);
    if (!store.beginWrite(id, owner)) process.exit(2);
    process.exit(75);
  `;
  await assert.rejects(promisify(execFile)(process.execPath,
    ['--input-type=module', '--eval', script, JSON.stringify(input)], { timeout: 10_000 }), { code: 75 });
  const restarted = worker(open());
  const held = await restarted.run(one.wire(0));
  assert.deepEqual([held.state, held.attempted, held.receipt], ['write_started', true, null]);
  assert.equal((await restarted.run(one.wire(1))).reason, 'target_held');
  assert.equal((await restarted.run(two.wire(0))).state, 'settled');
  assert.deepEqual(writes(one), []);
});
