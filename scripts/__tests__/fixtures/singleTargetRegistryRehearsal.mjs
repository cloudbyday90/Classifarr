/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { decodeCopyJson, digestBytes, indexMediaType } from '../../lib/localStagingRegistry.mjs';
import { buildReferrersIndex, referrersTag } from '../../lib/ociPublisherReferrers.mjs';
import { createSingleTargetPublisher, singleTargetStageKey } from '../../lib/singleTargetPublisher.mjs';
import { encodeSingleTargetPublisherRequest, referrerIndexOperation, referrerIndexRequestSchema } from '../../lib/singleTargetPublisherRequest.mjs';
import { openSingleTargetPublisherStore } from '../../lib/singleTargetPublisherStore.mjs';
import { createLoopbackPublisherRegistry, publisherFixtureRepository } from './loopbackPublisherRegistry.mjs';
import { createSingleTargetScenario, publisherFixtureVersion as version } from './singleTargetPublisherScenario.mjs';
import { openStagingCopyOras } from './stagingCopyOras.mjs';
import { openStagingCopyRegistryPair } from './stagingCopyRegistryPair.mjs';
import { writeStagingCopyLayouts } from './stagingCopyOciLayout.mjs';

async function seedDependencies(oras, { layout }, origin) {
  const target = `${new URL(origin).host}/${publisherFixtureRepository}`;
  const path = digest => join(layout.staged, 'blobs', 'sha256', digest.slice(7));
  const manifest = decodeCopyJson(readFileSync(path(layout.sourceProof.digest)));
  await oras.seed(layout.staged, layout.root.digest, `${target}@${layout.root.digest}`);
  for (const descriptor of [manifest.config, ...manifest.layers]) {
    await oras.seedBlob(path(descriptor.digest), target, descriptor);
  }
}

export function enrollDiscovery(scenario, mode, siblingLayout) {
  if (!mode) return scenario;
  const approvals = scenario.approvals.map(approval => ({ ...approval, referrers: mode }));
  let index;
  if (mode === 'tag') {
    const { layout } = scenario;
    const tag = referrersTag(layout.root.digest);
    let prior = null;
    let sibling;
    if (siblingLayout) {
      assert.equal(siblingLayout.root.digest, layout.root.digest);
      const descriptor = siblingLayout.sourceProof;
      sibling = { path: siblingLayout.staged, digest: descriptor.digest, descriptor };
      prior = buildReferrersIndex(null, sibling.descriptor);
    }
    const bytes = buildReferrersIndex(prior, layout.sourceProof);
    const { request, build } = approvals[1];
    index = { tag, bytes, prior, sibling, digest: digestBytes(bytes) };
    approvals.push({ build, referrers: 'tag', previousDigest: prior === null ? null : digestBytes(prior),
      request: { ...request, schema: referrerIndexRequestSchema, operation: referrerIndexOperation,
        artifact: { ...request.artifact, digest: index.digest }, target: { ...request.target, reference: tag } } });
  }
  return { ...scenario, mode, index, approvals,
    wire: operation => encodeSingleTargetPublisherRequest(approvals[operation].request, scenario.privateKey) };
}

export async function setupSingleTargetRegistry(t, { modes = [], observeWrites = false } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'classifarr-single-registry-'));
  const stores = new Set();
  t.after(async () => {
    for (const store of stores) store.close();
    await rm(directory, { recursive: true, force: true });
  });
  const oras = openStagingCopyOras(directory);
  let nativeConfig;
  if (modes[1] === 'native') {
    nativeConfig = join(directory, 'zot.json');
    writeFileSync(nativeConfig, JSON.stringify({
      distSpecVersion: '1.1.1',
      storage: { rootDirectory: '/tmp/classifarr-registry', gc: false },
      http: { address: '0.0.0.0', port: '5000' },
      log: { level: 'error' },
    }));
  }
  const { stagingOrigin, publicOrigin, manifestPutCount } = await openStagingCopyRegistryPair(t, { nativeConfig, observeWrites });
  assert.notEqual(stagingOrigin, publicOrigin);
  const scenarios = ['one', 'two'].map((name, position) => {
    const origin = [stagingOrigin, publicOrigin][position];
    const base = createSingleTargetScenario(join(directory, name), name, { previousDigest: null });
    const sibling = position === 0 && modes[position] === 'tag'
      ? writeStagingCopyLayouts(join(directory, 'sibling'),
        { stagingName: 'staging.publisher.test/fixtures/sibling', publicName: base.name })
      : null;
    const scenario = enrollDiscovery(base, modes[position], sibling);
    const { layout } = scenario;
    const observer = (referrerIndexDigest = scenario.index?.digest) => createLoopbackPublisherRegistry({
      name: scenario.name, origin, version, imageDigest: layout.root.digest, proofDigest: layout.sourceProof.digest, referrerIndexDigest,
    });
    const registry = observer();
    const calls = [];
    const writes = [];
    return { ...scenario, origin, observer, calls, writes, transport: {
      name: scenario.name,
      read(reference) {
        calls.push(['read', reference]);
        return registry.read(reference);
      },
      referrers(subject) {
        calls.push(['referrers', subject]);
        return registry.referrers(subject);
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
    if (scenario.index?.sibling) {
      const { tag, prior, sibling } = scenario.index;
      const target = `${new URL(scenario.origin).host}/${publisherFixtureRepository}`;
      await oras.seed(sibling.path, sibling.digest, `${target}@${sibling.digest}`);
      await scenario.observer(digestBytes(prior)).put(tag, { bytes: prior, mediaType: indexMediaType });
    }
    const direct = scenario.observer();
    for (const reference of [version, scenario.layout.sourceProof.digest, 'latest']) {
      assert.equal(await direct.read(reference), null, 'Seeded dependencies must not include a reference under test.');
    }
  }
  const paths = { queuePath: join(directory, 'queue.sqlite'), witnessPath: join(directory, 'witness.sqlite') };
  const enrollments = scenarios.map(({ publicKey, approvals }) => ({ publicKey, approvals }));
  const stagedArtifacts = new Map(scenarios.map(({ approvals, staged }) => [singleTargetStageKey(approvals[0].build), staged]));
  const registries = new Map(scenarios.map(({ name, transport }) => [name, transport]));
  const manifestOnlyRehearsal = modes.length === 0;
  const open = (initialize = false) => {
    const store = openSingleTargetPublisherStore({ ...paths, enrollments, initialize, manifestOnlyRehearsal });
    stores.add(store);
    return store;
  };
  return { scenarios, open, paths, enrollments, directory, manifestOnlyRehearsal, store: open(true),
    indexPutCount: source => manifestPutCount(source.origin, source.index.tag),
    close: store => { stores.delete(store); store.close(); },
    discover: source => oras.discover(`${new URL(source.origin).host}/${publisherFixtureRepository}@${source.layout.root.digest}`, source.mode),
    worker: store => createSingleTargetPublisher({ store, stagedArtifacts, registries }) };
}

export async function inspectHeldRegistryEffects({ paths, enrollments, directory, manifestOnlyRehearsal }, [first, ...queued]) {
  const handoff = join(directory, 'restart-input.json');
  writeFileSync(handoff, JSON.stringify({ ...paths, manifestOnlyRehearsal,
    enrollments: enrollments.map(({ publicKey, approvals }) =>
      ({ publicKey: publicKey.export({ type: 'spki', format: 'pem' }), approvals })),
    requests: [first, ...queued].map(wire => wire.toString('base64')),
  }));
  const script = `
    import { createPublicKey } from 'node:crypto';
    import { readFileSync } from 'node:fs';
    import { createSingleTargetPublisher } from ${JSON.stringify(new URL('../../lib/singleTargetPublisher.mjs', import.meta.url).href)};
    import { openSingleTargetPublisherStore } from ${JSON.stringify(new URL('../../lib/singleTargetPublisherStore.mjs', import.meta.url).href)};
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
