/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { decodeCopyJson, digestBytes } from '../lib/localStagingRegistry.mjs';
import { createSingleTargetPublisher, singleTargetStageKey } from '../lib/singleTargetPublisher.mjs';
import { encodeSingleTargetPublisherRequest } from '../lib/singleTargetPublisherRequest.mjs';
import { openSingleTargetPublisherStore } from '../lib/singleTargetPublisherStore.mjs';
import { createLoopbackPublisherRegistry, publisherFixtureRepository } from './fixtures/loopbackPublisherRegistry.mjs';
import { createSingleTargetScenario, publisherFixtureVersion as version } from './fixtures/singleTargetPublisherScenario.mjs';
import { openStagingCopyOras } from './fixtures/stagingCopyOras.mjs';
import { openStagingCopyRegistryPair } from './fixtures/stagingCopyRegistryPair.mjs';

async function seedDependencies(oras, { layout }, origin) {
  const target = `${new URL(origin).host}/${publisherFixtureRepository}`;
  const path = digest => join(layout.staged, 'blobs', 'sha256', digest.slice(7));
  const manifest = decodeCopyJson(readFileSync(path(layout.sourceProof.digest)));
  await oras.seed(layout.staged, layout.root.digest, `${target}@${layout.root.digest}`);
  for (const descriptor of [manifest.config, ...manifest.layers]) {
    await oras.seedBlob(path(descriptor.digest), target, descriptor);
  }
}

async function setup(t) {
  const directory = await mkdtemp(join(tmpdir(), 'classifarr-single-registry-'));
  const stores = new Set();
  t.after(async () => {
    for (const store of stores) store.close();
    await rm(directory, { recursive: true, force: true });
  });
  const oras = openStagingCopyOras(directory);
  const { stagingOrigin, publicOrigin } = await openStagingCopyRegistryPair(t);
  assert.notEqual(stagingOrigin, publicOrigin);
  const scenarios = ['one', 'two'].map((name, index) => {
    const origin = [stagingOrigin, publicOrigin][index];
    const scenario = createSingleTargetScenario(join(directory, name), name, { previousDigest: null });
    const { layout } = scenario;
    const observer = () => createLoopbackPublisherRegistry({ name: scenario.name, origin, version,
      imageDigest: layout.root.digest, proofDigest: layout.sourceProof.digest });
    const registry = observer();
    const calls = [];
    const writes = [];
    return { ...scenario, origin, observer, calls, writes, transport: {
      name: scenario.name,
      read(reference) {
        calls.push(['read', reference]);
        return registry.read(reference);
      },
      async put(reference, artifact) {
        calls.push(['write', reference]);
        await registry.put(reference, artifact);
        writes.push(reference);
        if (scenario.loseReply === reference) throw new Error('Synthetic acknowledgement loss after the real PUT.');
      },
    }, dropReply: ref => { scenario.loseReply = ref; } };
  });
  for (const scenario of scenarios) {
    await seedDependencies(oras, scenario, scenario.origin);
    const direct = scenario.observer();
    for (const reference of [version, scenario.layout.sourceProof.digest, 'latest']) {
      assert.equal(await direct.read(reference), null, 'Seeded dependencies must not include a reference under test.');
    }
  }
  const paths = { queuePath: join(directory, 'queue.sqlite'), witnessPath: join(directory, 'witness.sqlite') };
  const enrollments = scenarios.map(({ publicKey, approvals }) => ({ publicKey, approvals }));
  const stagedArtifacts = new Map(scenarios.map(({ approvals, staged }) => [singleTargetStageKey(approvals[0].build), staged]));
  const registries = new Map(scenarios.map(({ name, transport }) => [name, transport]));
  const open = (initialize = false) => {
    const store = openSingleTargetPublisherStore({ ...paths, enrollments, initialize });
    stores.add(store);
    return store;
  };
  return { scenarios, open, paths, enrollments, directory, store: open(true),
    close: store => { stores.delete(store); store.close(); },
    worker: store => createSingleTargetPublisher({ store, stagedArtifacts, registries }) };
}

async function inspectInFreshProcess({ paths, enrollments, directory }, [first, ...queued]) {
  const handoff = join(directory, 'restart-input.json');
  writeFileSync(handoff, JSON.stringify({ ...paths,
    enrollments: enrollments.map(({ publicKey, approvals }) =>
      ({ publicKey: publicKey.export({ type: 'spki', format: 'pem' }), approvals })),
    requests: [first, ...queued].map(wire => wire.toString('base64')),
  }));
  const script = `
    import { createPublicKey } from 'node:crypto';
    import { readFileSync } from 'node:fs';
    import { createSingleTargetPublisher } from ${JSON.stringify(new URL('../lib/singleTargetPublisher.mjs', import.meta.url).href)};
    import { openSingleTargetPublisherStore } from ${JSON.stringify(new URL('../lib/singleTargetPublisherStore.mjs', import.meta.url).href)};
    const input = JSON.parse(readFileSync(process.argv[1], 'utf8'));
    const enrollments = input.enrollments.map(entry => ({ ...entry, publicKey: createPublicKey(entry.publicKey) }));
    const store = openSingleTargetPublisherStore({ ...input, enrollments });
    try {
      let providerAccesses = 0;
      const denyAccess = { get() { providerAccesses++; throw new Error('A held effect accessed a provider.'); } };
      const worker = createSingleTargetPublisher({ store, stagedArtifacts: denyAccess, registries: denyAccess });
      const results = [];
      for (const wire of input.requests) results.push(await worker.run(Buffer.from(wire, 'base64')));
      if (providerAccesses !== 0) throw new Error('Restart accessed a provider for held work.');
      console.log(JSON.stringify(results));
    } finally { store.close(); }
  `;
  const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '--eval', script, handoff],
    { timeout: 10_000, maxBuffer: 8192, windowsHide: true });
  return JSON.parse(stdout);
}

test('two disposable distributions verify exact writes and preserve a lost acknowledgement across process restart', async t => {
  const harness = await setup(t);
  const { scenarios: [one, two], store, worker, open, close } = harness;
  store.setPaused(false);
  const publisher = worker(store);

  assert.equal(one.layout.root.digest, two.layout.root.digest);
  for (const [origin, other] of [[one, two], [two, one]]) {
    const wrong = { ...origin.approvals[0].request, target: other.approvals[0].request.target };
    await assert.rejects(publisher.run(encodeSingleTargetPublisherRequest(wrong, origin.privateKey)), /Untrusted/u);
    assert.deepEqual(origin.calls, []);
    assert.deepEqual(origin.stageReads, []);
  }
  for (const source of [one, two]) {
    for (const operation of [0, 1]) {
      const result = await publisher.run(source.wire(operation));
      const { request } = source.approvals[operation];
      const stored = await source.observer().read(request.target.reference);
      assert.equal(result.receipt?.outcome, 'verified_write');
      assert.equal(digestBytes(stored), result.receipt.observedDigest);
      assert.deepEqual(stored, (await source.staged.registry.manifest(request.artifact.digest)).bytes);
      if (operation === 1) {
        assert.deepEqual(decodeCopyJson(stored).subject, source.layout.root);
        assert.equal(result.receipt.ociSubjectDigest, source.layout.root.digest);
      }
    }
  }

  one.dropReply('latest');
  const held = await publisher.run(one.wire(2));
  assert.deepEqual([held.state, held.attempted, held.receipt], ['held', true, null]);
  assert.equal(digestBytes(await one.observer().read('latest')), one.layout.root.digest);
  assert.equal(await two.observer().read('latest'), null);
  assert.deepEqual(one.writes, [version, one.layout.sourceProof.digest, 'latest']);
  close(store);

  const [replayed, blocked] = await inspectInFreshProcess(harness, [one.wire(2), one.wire(4)]);
  assert.deepEqual(replayed, held);
  assert.equal(blocked.reason, 'target_held');
  const restarted = worker(open());
  assert.deepEqual(await restarted.run(one.wire(2)), held);
  const settled = await restarted.run(two.wire(2));
  assert.equal(settled.receipt?.outcome, 'verified_write');
  assert.equal(digestBytes(await two.observer().read('latest')), settled.receipt.observedDigest);
  assert.deepEqual(one.writes, [version, one.layout.sourceProof.digest, 'latest']);
  assert.deepEqual(two.writes, [version, two.layout.sourceProof.digest, 'latest']);
});
