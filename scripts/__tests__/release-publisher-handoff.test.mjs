/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createPublicKey, generateKeyPairSync } from 'node:crypto';
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { canonicalV2 } from '../lib/classifarrReleaseReceiptV2Contract.mjs';
import { openPublisherQueue } from '../lib/releasePublisherQueue.mjs';
import { createPublisherRequestVerifier, encodePublisherRequest, publisherOperations, publisherRequestSchema } from '../lib/releasePublisherRequest.mjs';
import { createLocalPublisherWorker } from '../lib/releasePublisherWorker.mjs';
import { writeStagingCopyLayouts } from './fixtures/stagingCopyOciLayout.mjs';

const execute = promisify(execFile);
const digest = character => `sha256:${character.repeat(64)}`;
const alias = { kind: 'alias', reference: 'latest' };

function syntheticRegistry() {
  const records = new Map();
  const writes = [];
  const adapter = {
    records, writes,
    read: async address => records.get(canonicalV2(address)) ?? null,
    async write(address, value) {
      records.set(canonicalV2(address), value);
      writes.push({ ...address, value });
      await adapter.afterWrite?.(address);
    },
  };
  return adapter;
}

function producer(directory, name, repositoryId) {
  const keys = generateKeyPairSync('ed25519');
  const stagingName = `stage.registry.test/fixtures/${name}`;
  const { staged, root, sourceProof, sourceKey, sourceRevision } = writeStagingCopyLayouts(directory, {
    stagingName, publicName: `hub.registry.test/fixtures/${name}`, version: name,
  });
  const blob = reference => readFileSync(join(staged, 'blobs', 'sha256', reference.slice(7)));
  const requested = { index: root.digest };
  for (const entry of JSON.parse(blob(root.digest)).manifests) {
    if (entry.platform.os === 'linux') requested[entry.platform.architecture] = entry.digest;
  }
  const build = {
    workflow: '.github/workflows/ci.yml', workflowRevision: 'b'.repeat(40), sourceRevision,
    runId: '9007199254740993', runAttempt: '1', tagObject: 'c'.repeat(40),
    stagingRepository: stagingName, versionTag: 'v1.0.0-fixture', requested, attestationDigest: sourceProof.digest,
  };
  const destinations = Object.fromEntries(['hub', 'ghcr'].map(slot =>
    [slot, { authority: `${slot}.registry.test`, repository: `fixtures/${name}` }]));
  const common = { schema: publisherRequestSchema, publisher: { instance: 'synthetic', repositoryId }, destinations, build };
  const requests = publisherOperations.map(operation => ({
    ...common, operation, releaseId: operation === 'promote_alias' ? '9007199254740995' : null,
    previousLatest: operation === 'promote_alias' ? { hub: digest('d'), ghcr: null } : null,
  }));
  const competing = { ...requests[0], build: { ...build, runAttempt: '2' } };
  const attestationForOtherRun = { ...requests[1], build: { ...build, runAttempt: '2' } };
  const nextVersion = { ...requests[0], build: { ...build, versionTag: 'v1.1.0-fixture', tagObject: 'e'.repeat(40) } };
  const fixture = {
    root, sourceProof, sourceKey,
    registry: { name: stagingName, manifest: async reference => ({ bytes: blob(reference) }),
      blob: async descriptor => blob(descriptor.digest), referrers: async () => [sourceProof] },
  };
  return { ...keys, requests: [...requests, competing, attestationForOtherRun, nextVersion], fixture,
    registryNames: Object.values(destinations).map(({ authority, repository }) => `${authority}/${repository}`),
    wire: index => encodePublisherRequest([...requests, competing, attestationForOtherRun, nextVersion][index], keys.privateKey) };
}

async function setup(t) {
  const directory = await mkdtemp(join(tmpdir(), 'classifarr-publisher-'));
  const one = producer(join(directory, 'one'), 'one', '9007199254740992');
  const two = producer(join(directory, 'two'), 'two', '9007199254740993');
  const stagedArtifacts = new Map([one, two].map(({ fixture }) => [fixture.root.digest, fixture]));
  const registries = new Map([one, two].flatMap(({ registryNames }) =>
    registryNames.map(name => [name, syntheticRegistry()])));
  const enrollments = [one, two].map(({ publicKey, requests }) => ({ publicKey, requests }));
  const paths = { queuePath: join(directory, 'queue.sqlite'), witnessPath: join(directory, 'witness.sqlite') };
  const connections = new Set();
  const open = (initialize = false, overrides = {}) => {
    const queue = openPublisherQueue({ ...paths, enrollments, initialize, ...overrides });
    connections.add(queue);
    return queue;
  };
  const close = queue => {
    connections.delete(queue);
    queue.close();
  };
  t.after(async () => {
    for (const queue of connections) queue.close();
    await rm(directory, { recursive: true, force: true });
  });
  const queue = open(true);
  return { directory, one, two, queue, open, close, paths, enrollments, registries, stagedArtifacts,
    worker: current => createLocalPublisherWorker({ queue: current, stagedArtifacts, registries }) };
}

test('two isolated producers use one queue for version, attestation and latest', async t => {
  const { one, two, queue, registries, worker, paths } = await setup(t);
  const expectedWires = new Map();
  queue.setPaused(false);
  for (const source of [one, two]) {
    const [hub, ghcr] = source.registryNames.map(name => registries.get(name));
    hub.records.set(canonicalV2(alias), digest('d'));
    for (const registry of [hub, ghcr]) registry.afterWrite = address => {
      const index = ['version', 'attestation', 'alias'].indexOf(address.kind);
      const { id } = queue.admit(source.wire(index));
      assert.equal(queue.inspect(id)[registry === hub ? 'hub' : 'ghcr'], 'started');
    };
    const admission = [0, 1, 2].map(index => queue.admit(source.wire(index)));
    const publisher = worker(queue);
    assert.equal((await publisher.run(admission[2].id)).reason, 'prerequisites');
    assert.equal((await publisher.run(admission[1].id)).reason, 'prerequisites');
    for (const [index, { id }] of admission.entries()) {
      assert.equal((await publisher.run(id)).state, 'settled');
      assert.equal((await publisher.run(id)).state, 'settled');
      expectedWires.set(id, source.wire(index));
    }
    for (const adapter of [hub, ghcr]) {
      assert.deepEqual(adapter.writes.map(entry => entry.kind), ['version', 'attestation', 'alias']);
    }
    assert.deepEqual(queue.admit(source.wire(2)), { replayed: true, ...queue.inspect(admission[2].id) });
    assert.equal(admission[2].state, 'queued');
  }
  assert.notEqual(one.fixture.root.digest, two.fixture.root.digest);
  const observer = new DatabaseSync(paths.queuePath, { readOnly: true });
  try {
    const receipt = observer.prepare('SELECT wire, state, hub, ghcr FROM jobs WHERE id = ?');
    for (const [id, expected] of expectedWires) {
      const saved = receipt.get(id);
      assert.deepEqual(Buffer.from(saved.wire), expected);
      assert.deepEqual([saved.state, saved.hub, saved.ghcr], ['settled', 'verified', 'verified']);
    }
  } finally {
    observer.close();
  }
});

test('intake refuses wrong signatures, noncanonical envelopes and overlapping target pairs', async t => {
  const { one, two, queue, enrollments, open } = await setup(t);
  assert.throws(() => queue.admit(encodePublisherRequest(two.requests[0], one.privateKey)), /Untrusted/u);
  assert.throws(() => queue.admit(Buffer.concat([one.wire(0), Buffer.from(' ')])), /Noncanonical/u);
  const foreign = { ...two.requests[0], destinations: { ...two.requests[0].destinations, hub: one.requests[0].destinations.hub } };
  assert.throws(() => open(false, { enrollments: [enrollments[0], { publicKey: two.publicKey, requests: [foreign] }] }),
    /overlap/u);
  assert.throws(() => open(false, { enrollments: [enrollments[0]] }), /witness or enrollment differs/u);
  assert.equal(queue.admit(one.wire(0)).replayed, false);
  assert.throws(() => queue.admit(one.wire(3)), /conflicts/u);
});

test('both cross-repository routes and unpinned producer or artifact evidence fail before durable admission', async t => {
  const { one, two, queue, paths, registries, stagedArtifacts } = await setup(t);
  queue.setPaused(false);
  for (const adapter of registries.values()) {
    adapter.read = () => assert.fail('A refused request reached the destination registry.');
    adapter.write = () => assert.fail('A refused request reached a write adapter.');
  }
  for (const { registry } of stagedArtifacts.values()) {
    registry.manifest = () => assert.fail('A refused request reached the staging registry.');
  }
  for (const [origin, other] of [[one, two], [two, one]]) {
    const original = origin.requests[0];
    const { publisher, build } = original;
    const unpinned = [
      { ...original, destinations: other.requests[0].destinations },
      { ...original, publisher: { ...publisher, repositoryId: '9007199254740994' } },
      { ...original, build: { ...build, workflowRevision: '9'.repeat(40) } },
      { ...original, build: { ...build, requested: { ...build.requested, index: other.fixture.root.digest } } },
    ];
    for (const request of unpinned) {
      assert.throws(() => queue.admit(encodePublisherRequest(request, origin.privateKey)), /Untrusted/u);
    }
  }
  const observer = new DatabaseSync(paths.queuePath, { readOnly: true });
  try {
    assert.equal(observer.prepare('SELECT count(*) AS count FROM jobs').get().count, 0);
  } finally {
    observer.close();
  }
});

test('published enrollment examples load through the existing verifier', () => {
  const path = new URL('../fixtures/classifarr-publisher-enrollments.example.json', import.meta.url);
  const examples = JSON.parse(readFileSync(path, 'utf8'));
  const enrollments = examples.map(({ publicKeySpki, requests }) => ({
    publicKey: createPublicKey({ key: Buffer.from(publicKeySpki, 'base64url'), format: 'der', type: 'spki' }), requests,
  }));
  assert.equal(enrollments.length, 2);
  assert.match(createPublisherRequestVerifier(enrollments).fingerprint, /^[a-f0-9]{64}$/u);
});

test('a staged proof for the same digest under a different name cannot authorize a write', async t => {
  const { one, open, registries, directory } = await setup(t);
  const wrongName = writeStagingCopyLayouts(join(directory, 'different'), {
    stagingName: 'stage.registry.test/fixtures/different', publicName: 'hub.registry.test/fixtures/one', version: 'one',
  });
  assert.equal(wrongName.root.digest, one.fixture.root.digest);
  const source = one.requests[0];
  const request = { ...source, build: { ...source.build, attestationDigest: wrongName.sourceProof.digest } };
  const queue = open(true, { queuePath: join(directory, 'bad-proof-queue.sqlite'),
    witnessPath: join(directory, 'bad-proof-witness.sqlite'), enrollments: [{ publicKey: one.publicKey, requests: [request] }] });
  queue.setPaused(false);
  const { id } = queue.admit(encodePublisherRequest(request, one.privateKey));
  const blob = reference => readFileSync(join(wrongName.staged, 'blobs', 'sha256', reference.slice(7)));
  const staged = { ...wrongName,
    registry: { name: source.build.stagingRepository, manifest: async reference => ({ bytes: blob(reference) }),
      blob: async descriptor => blob(descriptor.digest), referrers: async () => [wrongName.sourceProof] } };
  const publisher = createLocalPublisherWorker({ queue, registries, stagedArtifacts: new Map([[staged.root.digest, staged]]) });
  await assert.rejects(publisher.run(id), /signature does not bind/u);
  assert.equal(queue.inspect(id).state, 'queued');
  assert.equal([...registries.values()].flatMap(registry => registry.writes).length, 0);
});

test('pause survives restart and a gate closed before dispatch preserves the queued job', async t => {
  const { one, queue, worker, registries, close, open } = await setup(t);
  const { id } = queue.admit(one.wire(0));
  assert.equal((await worker(queue).run(id)).reason, 'paused');
  close(queue);
  const reopened = open();
  assert.equal((await worker(reopened).run(id)).reason, 'paused');
  reopened.setPaused(false);
  const [hub] = one.registryNames.map(name => registries.get(name));
  const originalRead = hub.read;
  hub.read = async address => {
    const result = await originalRead(address);
    reopened.setPaused(true);
    return result;
  };
  assert.equal((await worker(reopened).run(id)).state, 'queued');
  assert.deepEqual(hub.writes, []);
  hub.read = originalRead;
  reopened.setPaused(false);
  assert.equal((await worker(reopened).run(id)).state, 'settled');
});

test('lost GHCR reply holds that target with its verified Hub result across owners and restart', async t => {
  const { one, two, queue, registries, worker, close, open } = await setup(t);
  const [hub, ghcr] = one.registryNames.map(name => registries.get(name));
  ghcr.afterWrite = () => { throw new Error('Synthetic acknowledgement lost'); };
  queue.setPaused(false);
  const { id } = queue.admit(one.wire(0));
  assert.deepEqual(await worker(queue).run(id), { id, operation: 'publish_version_tag',
    state: 'held', hub: 'verified', ghcr: 'uncertain' });
  assert.equal(await ghcr.read({ kind: 'version', reference: one.requests[0].build.versionTag }), one.fixture.root.digest);
  close(queue);
  const reopened = open();
  assert.equal(reopened.admit(one.wire(0)).state, 'held');
  assert.equal((await worker(reopened).run(id)).state, 'held');
  assert.equal((await worker(reopened).run(reopened.admit(one.wire(5)).id)).reason, 'target_held');
  assert.equal((await worker(reopened).run(reopened.admit(two.wire(0)).id)).state, 'settled');
  assert.deepEqual([hub.writes.length, ghcr.writes.length], [1, 1]);
});

test('a pause during a Hub write retains its verified outcome and prevents the GHCR permit', async t => {
  const { one, queue, registries, worker } = await setup(t);
  queue.setPaused(false);
  const [hub, ghcr] = one.registryNames.map(name => registries.get(name));
  hub.afterWrite = () => queue.setPaused(true);
  const { id } = queue.admit(one.wire(0));
  assert.deepEqual(await worker(queue).run(id), { id, operation: 'publish_version_tag',
    state: 'held', hub: 'verified', ghcr: 'pending' });
  assert.deepEqual(ghcr.writes, []);
});

test('a provider reply alone cannot confirm a write', async t => {
  const { one, queue, registries, worker } = await setup(t);
  queue.setPaused(false);
  const [hub, ghcr] = one.registryNames.map(name => registries.get(name));
  hub.afterWrite = () => hub.records.clear();
  const { id } = queue.admit(one.wire(0));
  assert.deepEqual(await worker(queue).run(id), { id, operation: 'publish_version_tag',
    state: 'held', hub: 'uncertain', ghcr: 'pending' });
  assert.deepEqual(ghcr.writes, []);
});

test('prerequisite evidence binds the build attempt and is checked again at the provider', async t => {
  const { one, two, queue, registries, worker } = await setup(t);
  queue.setPaused(false);
  assert.equal((await worker(queue).run(queue.admit(one.wire(0)).id)).state, 'settled');
  const { id } = queue.admit(one.wire(4));
  assert.equal((await worker(queue).run(id)).reason, 'prerequisites');
  assert.throws(() => queue.admit(one.wire(1)), /conflicts/u);
  assert.equal((await worker(queue).run(queue.admit(two.wire(0)).id)).state, 'settled');
  const [hub] = two.registryNames.map(name => registries.get(name));
  hub.records.clear();
  const next = queue.admit(two.wire(1));
  assert.equal((await worker(queue).run(next.id)).state, 'held');
  assert.equal(hub.writes.length, 1);
});

test('exact existing version is adopted and a changed alias baseline holds the operation', async t => {
  const { one, queue, registries, worker } = await setup(t);
  queue.setPaused(false);
  const [hub, ghcr] = one.registryNames.map(name => registries.get(name));
  const version = { kind: 'version', reference: one.requests[0].build.versionTag };
  hub.records.set(canonicalV2(version), one.fixture.root.digest);
  for (const index of [0, 1]) {
    assert.equal((await worker(queue).run(queue.admit(one.wire(index)).id)).state, 'settled');
  }
  hub.records.set(canonicalV2(alias), digest('e'));
  const { id } = queue.admit(one.wire(2));
  assert.deepEqual(await worker(queue).run(id), { id, operation: 'promote_alias',
    state: 'held', hub: 'pending', ghcr: 'pending' });
  assert.deepEqual(hub.writes.map(({ kind }) => kind), ['attestation']);
  assert.deepEqual(ghcr.writes.map(({ kind }) => kind), ['version', 'attestation']);
});

function subprocess({ enrollments, paths }, wire, phase) {
  const pins = enrollments.map(({ publicKey, requests }) =>
    ({ publicKey: publicKey.export({ type: 'spki', format: 'pem' }), requests }));
  const input = JSON.stringify({ ...paths, enrollments: pins, wire: wire.toString('base64'), phase });
  const script = `
    import { createPublicKey } from 'node:crypto';
    import { openPublisherQueue } from ${JSON.stringify(new URL('../lib/releasePublisherQueue.mjs', import.meta.url).href)};
    const input = JSON.parse(process.argv[1]);
    const enrollments = input.enrollments.map(pin => ({ ...pin, publicKey: createPublicKey(pin.publicKey) }));
    const queue = openPublisherQueue({ ...input, enrollments });
    const { id, replayed } = queue.admit(Buffer.from(input.wire, 'base64'));
    if (input.phase === "before") process.exit(75);
    if (input.phase === "after") {
      const { owner } = queue.start(id);
      if (!owner || !queue.beginProvider(id, owner, "hub")) process.exit(2);
      process.exit(75);
    }
    const { owner, reason } = queue.start(id);
    console.log(JSON.stringify({ replayed, claimed: Boolean(owner), reason }));
    queue.close();
  `;
  // Pass trust pins on stdin-independent argv without exporting either private key.
  return execute(process.execPath, ['--input-type=module', '--eval', script, input]);
}

test('two Node processes admit identical bytes and only one takes ownership', async t => {
  const harness = await setup(t);
  const { one, queue } = harness;
  queue.setPaused(false);
  const results = await Promise.all([subprocess(harness, one.wire(0), 'race'), subprocess(harness, one.wire(0), 'race')]);
  const observed = results.map(({ stdout }) => JSON.parse(stdout));
  assert.equal(observed.filter(result => result.claimed).length, 1);
  assert.equal(observed.filter(result => result.replayed).length, 1);
  assert.equal(observed.find(result => !result.claimed).reason, 'started');
});

test('a process exit before permission preserves work and an exit after permission blocks dispatch', async t => {
  const harness = await setup(t);
  const { one, two, queue, worker, registries } = harness;
  queue.setPaused(false);
  await assert.rejects(subprocess(harness, one.wire(0), 'before'), { code: 75 });
  const oneReplay = queue.admit(one.wire(0));
  assert.equal(oneReplay.state, 'queued');
  assert.equal((await worker(queue).run(oneReplay.id)).state, 'settled');
  await assert.rejects(subprocess(harness, two.wire(0), 'after'), { code: 75 });
  const twoReplay = queue.admit(two.wire(0));
  assert.deepEqual([twoReplay.state, twoReplay.hub, twoReplay.ghcr], ['started', 'started', 'pending']);
  assert.equal((await worker(queue).run(twoReplay.id)).state, 'started');
  assert.equal((await worker(queue).run(queue.admit(two.wire(5)).id)).reason, 'target_held');
  assert.equal(registries.get(two.registryNames[0]).writes.length, 0);
});

test('a missing witness, stale queue and equally advanced divergent queue are refused', async t => {
  const { directory, one, two, queue, paths, close, open } = await setup(t);
  close(queue);
  const branch = mkdtempSync(join(directory, 'branch-'));
  const branchPaths = { queuePath: join(branch, 'queue.sqlite'), witnessPath: join(branch, 'witness.sqlite') };
  copyFileSync(paths.queuePath, branchPaths.queuePath);
  copyFileSync(paths.witnessPath, branchPaths.witnessPath);
  const first = open();
  first.admit(one.wire(0));
  close(first);
  assert.throws(() => open(false, { queuePath: branchPaths.queuePath }), /witness or enrollment differs/u);
  const second = open(false, branchPaths);
  second.admit(two.wire(0));
  close(second);
  assert.throws(() => open(false, { queuePath: branchPaths.queuePath }), /witness or enrollment differs/u);
  rmSync(branchPaths.witnessPath);
  assert.throws(() => open(false, { witnessPath: branchPaths.witnessPath }), { code: 'ENOENT' });
});
