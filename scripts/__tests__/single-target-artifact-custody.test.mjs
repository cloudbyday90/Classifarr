/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { copyFileSync, readdirSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { digestBytes } from '../lib/localStagingRegistry.mjs';
import { openSingleTargetArtifactCustody } from '../lib/singleTargetArtifactCustody.mjs';
import { createSingleTargetPublisher } from '../lib/singleTargetPublisher.mjs';
import { openSingleTargetPublisherStore } from '../lib/singleTargetPublisherStore.mjs';
import { createSingleTargetScenario } from './fixtures/singleTargetPublisherScenario.mjs';

function transportBundle({ layout }, incomplete = false) {
  const directory = join(layout.staged, 'blobs', 'sha256');
  const blobs = readdirSync(directory)
    .filter(file => !incomplete || `sha256:${file}` !== layout.root.digest)
    .map(file => ({ digest: `sha256:${file}`, bytes: readFileSync(join(directory, file)).toString('base64') }));
  return Buffer.from(JSON.stringify({ schema: 'classifarr.synthetic-oci-bundle.v1', blobs }));
}

async function setup(t, { incomplete = false } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'classifarr-artifact-custody-'));
  const handles = new Set();
  t.after(async () => {
    for (const handle of handles) handle.close();
    await rm(directory, { recursive: true, force: true });
  });
  const scenarios = ['one', 'two'].map((owner, index) => {
    const trial = createSingleTargetScenario(join(directory, owner), owner);
    const { build, request } = trial.approvals[0];
    const bytes = transportBundle(trial, incomplete && index === 0);
    const locator = { source: request.source, buildAttemptId: request.subject.buildAttemptId, runId: String(index + 101),
      runAttempt: '1', artifactId: `artifact-${owner}`, transportDigest: digestBytes(bytes) };
    const { root, sourceProof, sourceKey } = trial.staged;
    return { ...trial, bytes, pin: { locator, build, root, sourceProof, sourceKey }, refs: new Map(), calls: [] };
  });
  const sourceReads = [];
  const provider = {
    async read(locator) {
      sourceReads.push(locator.artifactId);
      const source = scenarios.find(entry => entry.pin.locator.artifactId === locator.artifactId);
      assert.ok(source);
      assert.deepEqual(locator, source.pin.locator);
      const result = { locator: structuredClone(source.pin.locator), bytes: source.bytes };
      return source.reply ? source.reply(result) : result;
    },
  };
  const queue = { queuePath: join(directory, 'queue.sqlite'), witnessPath: join(directory, 'queue-witness.sqlite'),
    enrollments: scenarios.map(({ publicKey, approvals }) => ({ publicKey, approvals: approvals.slice(0, 1) })) };
  const artifacts = { path: join(directory, 'artifacts.sqlite'), witnessPath: join(directory, 'artifact-witness.sqlite'),
    pins: scenarios.map(({ pin }) => pin), provider };
  const registries = new Map(scenarios.map(({ name, calls, refs }) => [name, {
    name,
    async read(reference) {
      calls.push('GET');
      return refs.get(reference) ?? null;
    },
    async put(reference, { bytes }) {
      calls.push('PUT');
      refs.set(reference, Buffer.from(bytes));
    },
  }]));
  const keep = handle => { handles.add(handle); return handle; };
  const open = (initialize = false) => {
    const store = keep(openSingleTargetPublisherStore({ ...queue, initialize }));
    const custody = keep(openSingleTargetArtifactCustody({ ...artifacts, initialize }));
    return { store, custody, worker: createSingleTargetPublisher({ store, stagedArtifacts: custody, registries }) };
  };
  function close({ store, custody }) {
    for (const handle of [store, custody]) { handles.delete(handle); handle.close(); }
  }
  return { directory, scenarios, sourceReads, artifacts, initial: open(true), close, open };
}

function inspectArtifact(path) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const { bundles, holds } = db.prepare('SELECT count(bundle) AS bundles, count(reason) AS holds FROM staged').get();
    return { bundles, holds };
  } finally {
    db.close();
  }
}

test('a paused request stages durable bytes and publishes once after upstream expiry and restart', async t => {
  const { scenarios: [one, two], initial, close, open, sourceReads, artifacts } = await setup(t);
  const wire = one.wire(0);
  const recorded = await initial.worker.run(wire);
  assert.equal(recorded.reason, 'paused');
  assert.deepEqual(inspectArtifact(artifacts.path), { bundles: 0, holds: 0 });
  assert.deepEqual(sourceReads, []);
  const staged = await initial.worker.stage(wire);
  assert.deepEqual([staged.id, staged.state, staged.artifact], [recorded.id, 'queued', 'verified']);
  assert.deepEqual(inspectArtifact(artifacts.path), { bundles: 1, holds: 0 });
  assert.deepEqual(one.calls, []);
  close(initial);

  one.reply = () => null;
  const restarted = open();
  assert.equal((await restarted.worker.run(wire)).reason, 'paused');
  restarted.store.setPaused(false);
  const result = await restarted.worker.run(wire);
  assert.deepEqual([result.id, result.state, result.receipt?.observedDigest], [recorded.id, 'settled', one.layout.root.digest]);
  assert.deepEqual(await restarted.worker.run(wire), result);
  assert.deepEqual(sourceReads, ['artifact-one']);
  assert.deepEqual(one.calls, ['GET', 'PUT', 'GET']);
  assert.deepEqual(two.calls, []);
  assert.doesNotMatch(JSON.stringify(result.receipt), /artifact-one|transportDigest/u);
  assert.equal((await restarted.worker.stage(two.wire(0))).artifact, 'verified');
  assert.equal((await restarted.worker.run(two.wire(0))).receipt?.observedDigest, two.layout.root.digest);
  assert.deepEqual(two.calls, ['GET', 'PUT', 'GET']);
  assert.deepEqual(sourceReads, ['artifact-one', 'artifact-two']);
});

test('source loss, wrong immutable identity and corrupt transport hold without a registry call', async t => {
  const cases = [
    ['expired', () => null, 'artifact_unavailable'],
    ['wrong run', result => ({ ...result, locator: { ...result.locator, runId: '999' } }), 'artifact_unverified'],
    ['wrong repository', result => ({ ...result, locator: { ...result.locator,
      source: { ...result.locator.source, repositoryId: '9007199254740993' } } }), 'artifact_unverified'],
    ['corrupt transport', result => ({ ...result, bytes: Buffer.concat([result.bytes, Buffer.from('x')]) }), 'artifact_unverified'],
  ];
  for (const [label, reply, reason] of cases) {
    await t.test(label, async current => {
      const { scenarios: [one], initial, close, open, artifacts, sourceReads } = await setup(current);
      one.reply = reply;
      await assert.rejects(initial.worker.stage(one.wire(0)), { code: reason });
      assert.deepEqual(inspectArtifact(artifacts.path), { bundles: 0, holds: 1 });
      close(initial);
      const restarted = open();
      restarted.store.setPaused(false);
      const held = await restarted.worker.run(one.wire(0));
      assert.deepEqual([held.state, held.attempted, held.receipt, held.reason], ['held', false, null, reason]);
      assert.deepEqual(await restarted.worker.run(one.wire(0)), held);
      assert.deepEqual(one.calls, []);
      assert.deepEqual(sourceReads, ['artifact-one']);
    });
  }
});

test('a valid transport digest cannot stage incomplete OCI bytes', async t => {
  const { scenarios: [one], initial, artifacts } = await setup(t, { incomplete: true });
  await assert.rejects(initial.worker.stage(one.wire(0)), { code: 'artifact_unverified' });
  assert.deepEqual(inspectArtifact(artifacts.path), { bundles: 0, holds: 1 });
  assert.deepEqual(one.calls, []);
});

test('stale or changed local custody cannot authorize a write or fetch a substitute', async t => {
  const { directory, scenarios: [one], initial, close, open, artifacts, sourceReads } = await setup(t);
  const backup = join(directory, 'incomplete.sqlite');
  copyFileSync(artifacts.path, backup);
  await initial.worker.stage(one.wire(0));
  close(initial);
  assert.throws(() => openSingleTargetArtifactCustody({ ...artifacts, path: backup }), /witness or enrollment differs/u);
  const admin = new DatabaseSync(artifacts.path);
  try { admin.exec("UPDATE staged SET bundle = x'00'"); }
  finally { admin.close(); }
  const restarted = open();
  restarted.store.setPaused(false);
  const held = await restarted.worker.run(one.wire(0));
  assert.deepEqual([held.state, held.attempted, held.receipt, held.reason], ['held', false, null, 'artifact_unverified']);
  assert.deepEqual(one.calls, []);
  assert.deepEqual(sourceReads, ['artifact-one']);
});
