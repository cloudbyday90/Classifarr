/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { receiptPhases } from '../lib/classifarrReleaseReceiptWire.mjs';
import { acquireReleaseAliasAdmission, releaseAliasClaim } from '../lib/releaseAliasAdmission.mjs';
import { openAliasReceiptScratchStore } from './fixtures/aliasReceiptScratchStore.mjs';
import { openReleaseReceiptCustodyScratchStore } from './fixtures/releaseReceiptCustodyStore.mjs';
import { custodyEnrollment, signedCustodyFixture } from './fixtures/releaseReceiptCustodySynthetic.mjs';

const release = '9007199254740992';
const neighbor = '9007199254740993';
const max = '18446744073709551615';
const noEffect = () => assert.fail('Replay or refusal must do no work');

function setup(t) {
  const folder = mkdtempSync(join(tmpdir(), 'classifarr-receipt-custody-'));
  const path = join(folder, 'custody.sqlite');
  const stores = [];
  const using = store => { stores.push(store); return store; };
  const legacy = using(openAliasReceiptScratchStore(path));
  const open = (enrollment = custodyEnrollment()) => using(openReleaseReceiptCustodyScratchStore(path, enrollment));
  const inspect = () => using(new DatabaseSync(path));
  t.after(() => {
    for (const store of stores.reverse()) store.close();
    rmSync(folder, { recursive: true, force: true });
  });
  return { path, legacy, open, inspect };
}

function seedLegacy(legacy, fixture, phases, { terminal = false, ownerId = fixture.attemptId } = {}) {
  const claim = releaseAliasClaim(fixture.binding, ownerId);
  assert.equal(legacy.admission.acquire(claim), true);
  [fixture.intent, fixture.started, fixture.result].slice(0, phases).forEach((record, index) => {
    assert.equal(legacy.create(fixture.operationId, receiptPhases[index], record), true);
  });
  if (terminal) assert.equal(legacy.admission.settle(claim, fixture.resultHash), true);
  return claim;
}

function worker(path, version, { releaseId = release, crash = '', outcome = 'verified' } = {}) {
  const child = fork(new URL('./fixtures/releaseReceiptCustodyWorker.mjs', import.meta.url),
    [path, version, releaseId, crash, outcome], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'], timeout: 8000 });
  let status;
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => { stderr += chunk; });
  const ready = new Promise((resolve, reject) => {
    child.on('message', message => { if (message === 'ready') resolve(); else status = message; });
    child.once('error', reject);
    child.once('close', code => reject(new Error(`Worker closed before the barrier (${code}) ${stderr}`)));
  });
  const closed = new Promise(resolve => child.once('close', code => resolve({ code, status, stderr })));
  return { ready, closed, start: () => child.send('start') };
}

test('two processes and both versions share one exact operation, even after an old binary reopens', async t => {
  const { path, legacy, open, inspect } = setup(t);
  const gate = open();
  assert.equal(gate.activate(), 'active');
  const jobs = ['v1', 'v2'].map(version => worker(path, version));
  await Promise.all(jobs.map(job => job.ready));
  jobs.forEach(job => job.start());
  const outcomes = await Promise.all(jobs.map(job => job.closed));
  for (const outcome of outcomes) assert.equal(outcome.code, 0, outcome.stderr);
  assert.deepEqual(outcomes.map(outcome => outcome.status).sort(), ['conflict', 'settled']);
  const winner = outcomes[0].status === 'settled' ? 'v1' : 'v2';
  assert.deepEqual(legacy.effects(), [`${winner}:${release}`]);

  const fixture = signedCustodyFixture(winner);
  const reopened = open();
  assert.equal(reopened.activate(), 'active');
  assert.equal(reopened.rehearse({ ...fixture, effect: noEffect }), 'settled');
  const db = inspect();
  const bytes = db.prepare('SELECT envelope FROM custody_receipt WHERE phase = ?');
  assert.deepEqual(receiptPhases.map(phase => Buffer.from(bytes.get(phase).envelope)),
    [fixture.intent, fixture.started, fixture.result]);
  const competing = signedCustodyFixture(winner, { beforeDigest: `sha256:${'b'.repeat(64)}` });
  assert.equal(reopened.rehearse({ ...competing, effect: noEffect }), 'conflict');
  for (const options of [{ attempt: '2' }, { source: 'b' }]) {
    assert.equal(reopened.rehearse({ ...signedCustodyFixture(winner, options), effect: noEffect }), 'conflict');
  }

  const oldBinary = openAliasReceiptScratchStore(path);
  try {
    assert.throws(() => acquireReleaseAliasAdmission(signedCustodyFixture('v1', { releaseId: neighbor }).binding,
      oldBinary.admission), /held or the operation/u);
    const next = signedCustodyFixture('v2', { releaseId: neighbor });
    assert.equal(reopened.rehearse({ ...next, effect() { legacy.recordEffect('next'); return next.result; } }), 'settled');
    assert.deepEqual(legacy.effects(), [`${winner}:${release}`, 'next']);
    assert.throws(() => acquireReleaseAliasAdmission(signedCustodyFixture('v1', { releaseId: max }).binding,
      oldBinary.admission), /held or the operation/u);
    const unrelated = signedCustodyFixture('v1', { releaseId: max, overrides: {
      target: { registry: 'docker.io', repository: 'fixtures/other', tag: 'latest' },
    } });
    assert.doesNotThrow(() => acquireReleaseAliasAdmission(unrelated.binding, oldBinary.admission));
  } finally {
    oldBinary.close();
  }
});

test('an authenticated historical terminal claim is spent while its original bytes remain intact', t => {
  const { legacy, open } = setup(t);
  const prior = signedCustodyFixture('v1', { releaseId: max });
  const claim = seedLegacy(legacy, prior, 3, { terminal: true });
  const gate = open();
  assert.equal(gate.activate([prior.trust.v1]), 'active');
  assert.equal(gate.rehearse({ ...prior, effect: noEffect }), 'settled');
  assert.equal(gate.rehearse({ ...signedCustodyFixture('v2', { releaseId: max }), effect: noEffect }), 'conflict');
  assert.deepEqual(legacy.admission.readClaim(claim.ownerId), { ...claim, resultHash: prior.resultHash, reconciliation: null });
  assert.deepEqual(receiptPhases.map(phase => legacy.read(claim.operationId, phase)), [prior.intent, prior.started, prior.result]);
  assert.deepEqual(legacy.effects(), []);
});

for (const phases of [1, 2, 3]) {
  test(`a legacy active claim with ${phases} authenticated phase(s) holds the exact target`, t => {
    const { legacy, open } = setup(t);
    const prior = signedCustodyFixture('v1');
    seedLegacy(legacy, prior, phases);
    const gate = open();
    assert.equal(gate.activate([prior.trust.v1]), 'active');
    assert.equal(gate.rehearse({ ...prior, effect: noEffect }), phases === 1 ? 'held' : 'started');
    assert.equal(gate.rehearse({ ...signedCustodyFixture('v2', { releaseId: neighbor }), effect: noEffect }), 'target_held');
    assert.deepEqual(legacy.effects(), []);
  });
}

for (const fault of ['missing', 'owner', 'hash', 'duplicate trust', 'unqualified reconciliation', 'missing trust']) {
  test(`legacy ${fault} holds the entire target and fences the old path after restart`, t => {
    const { legacy, open, inspect } = setup(t);
    const prior = signedCustodyFixture('v1');
    const claim = seedLegacy(legacy, prior, fault === 'missing' ? 0 : 3, {
      terminal: !['missing', 'unqualified reconciliation'].includes(fault),
      ownerId: fault === 'owner' ? signedCustodyFixture('v1', { attempt: '2' }).attemptId : prior.attemptId,
    });
    if (fault === 'hash') inspect().prepare('UPDATE alias_admission SET resultHash = ? WHERE ownerId = ?')
      .run(`sha256:${'7'.repeat(64)}`, claim.ownerId);
    if (fault === 'unqualified reconciliation') assert.equal(legacy.admission.reconcile(claim, '{}'), true);
    const baseline = legacy.claims();
    const trusts = fault === 'missing trust' ? [] : Array(fault === 'duplicate trust' ? 2 : 1).fill(prior.trust.v1);
    assert.equal(open().activate(trusts), 'scope_held');
    const gate = open();
    assert.equal(gate.activate([prior.trust.v1]), 'scope_held');
    assert.throws(() => acquireReleaseAliasAdmission(signedCustodyFixture('v1', { releaseId: neighbor }).binding,
      legacy.admission), /held or the operation/u);
    assert.equal(gate.rehearse({ ...signedCustodyFixture('v2', { releaseId: neighbor }), effect: noEffect }), 'scope_held');
    assert.deepEqual(legacy.claims(), baseline);
  });
}

test('verification uses the independent key, instance, authority and purpose pins on every attempt', t => {
  const { open } = setup(t);
  const gate = open();
  assert.equal(gate.activate(), 'active');
  const { current } = custodyEnrollment();
  const { publisher, target } = current.enrollment;
  const alternatives = [
    signedCustodyFixture('v1', { keyLabel: 'alternate' }),
    signedCustodyFixture('v2', { keyLabel: 'alternate' }),
    signedCustodyFixture('v2', { overrides: { publisher: { ...publisher, instance: 'other-instance' } } }),
    signedCustodyFixture('v2', { overrides: { target: { ...target, authority: 'other.example.test' } } }),
    signedCustodyFixture('v2', { overrides: { purpose: 'other-purpose' } }),
    signedCustodyFixture('v2', { releaseId: `0${release}` }),
  ];
  for (const fixture of alternatives) {
    assert.throws(() => gate.rehearse({ ...fixture, effect: noEffect }), /outside the enrolled custody scope/u);
  }
  const changed = custodyEnrollment();
  changed.current.enrollment.target.authority = 'other.example.test';
  assert.throws(() => open(changed).activate(), /enrollment differs/u);
  const valid = signedCustodyFixture('v2');
  assert.throws(() => gate.rehearse({ ...valid, started: signedCustodyFixture('v1').started, effect: noEffect }));
  assert.equal(gate.rehearse({ ...valid, effect: () => valid.result }), 'settled');
});

test('cutover rolls back both legacy import and the old-writer fence on a database failure', t => {
  const { legacy, open, inspect } = setup(t);
  const previous = signedCustodyFixture('v1');
  seedLegacy(legacy, previous, 3, { terminal: true });
  const gate = open();
  const db = inspect();
  db.exec(`CREATE TRIGGER fail_import BEFORE INSERT ON custody_receipt
    WHEN NEW.phase = 'result' BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END;`);
  assert.throws(() => gate.activate([previous.trust.v1]), /synthetic failure/u);
  for (const table of ['custody_scope', 'custody_operation', 'custody_receipt']) {
    assert.equal(db.prepare(`SELECT count(*) AS count FROM ${table}`).get().count, 0);
  }
  assert.deepEqual(legacy.read(previous.operationId, 'result'), previous.result);
  assert.equal(gate.rehearse({ ...signedCustodyFixture('v2'), effect: noEffect }), 'scope_held');
  assert.doesNotThrow(() => acquireReleaseAliasAdmission(signedCustodyFixture('v1', { releaseId: neighbor }).binding,
    legacy.admission));
});

for (const [stage, state, effects] of [
  ['held', 'held', []], ['started', 'started', []], ['effect', 'started', [`v2:${release}`]],
  ['settled', 'settled', [`v2:${release}`]],
]) {
  test(`a process loss after ${stage} never dispatches a replay`, async t => {
    const { path, legacy, open } = setup(t);
    assert.equal(open().activate(), 'active');
    const job = worker(path, 'v2', { crash: stage });
    await job.ready;
    job.start();
    const result = await job.closed;
    assert.equal(result.code, 73, result.stderr);
    const reopened = open();
    assert.equal(reopened.rehearse({ ...signedCustodyFixture('v2'), effect: noEffect }), state);
    assert.equal(reopened.rehearse({ ...signedCustodyFixture('v1'), effect: noEffect }), 'conflict');
    if (state !== 'settled') {
      assert.equal(reopened.rehearse({ ...signedCustodyFixture('v1', { releaseId: neighbor }), effect: noEffect }), 'target_held');
    }
    assert.deepEqual(legacy.effects(), effects);
  });
}

test('an unconfirmed result cannot settle the start or allow a second dispatch', t => {
  const { legacy, open, inspect } = setup(t);
  const gate = open();
  assert.equal(gate.activate(), 'active');
  const fixture = signedCustodyFixture('v1', { outcome: 'unconfirmed' });
  assert.equal(gate.rehearse({ ...fixture, effect() { legacy.recordEffect('unconfirmed'); return fixture.result; } }), 'started');
  const reopened = open();
  assert.equal(reopened.rehearse({ ...signedCustodyFixture('v1'), effect: noEffect }), 'started');
  assert.equal(reopened.rehearse({ ...signedCustodyFixture('v2', { releaseId: neighbor }), effect: noEffect }), 'target_held');
  const saved = inspect().prepare("SELECT hash, envelope FROM custody_receipt WHERE phase = 'result'").get();
  assert.equal(saved.hash, fixture.resultHash);
  assert.deepEqual(Buffer.from(saved.envelope), fixture.result);
  assert.deepEqual(legacy.effects(), ['unconfirmed']);
});

test('a signed result for a different start cannot settle the original owner', t => {
  const { legacy, open } = setup(t);
  const gate = open();
  assert.equal(gate.activate(), 'active');
  const fixture = signedCustodyFixture('v2');
  const neighborStart = signedCustodyFixture('v2', { beforeDigest: `sha256:${'b'.repeat(64)}` });
  assert.throws(() => gate.rehearse({ ...fixture, effect() {
    legacy.recordEffect('mismatched');
    return neighborStart.result;
  } }), /predecessor/u);
  assert.equal(gate.rehearse({ ...fixture, effect: noEffect }), 'started');
  assert.deepEqual(legacy.effects(), ['mismatched']);
});

for (const fault of ['orphan signed prefix', 'unclassifiable receipt', 'out-of-scope claim', 'coverage overflow']) {
  test(`cutover holds on ${fault}`, t => {
    const { legacy, open, inspect } = setup(t);
    const fixture = signedCustodyFixture('v1');
    if (fault === 'orphan signed prefix') {
      [fixture.intent, fixture.started, fixture.result].forEach((record, index) => {
        assert.equal(legacy.create(fixture.operationId, receiptPhases[index], record), true);
      });
    } else if (fault === 'unclassifiable receipt') {
      assert.equal(legacy.create('opaque', 'result', Buffer.from('unknown')), true);
    } else if (fault === 'out-of-scope claim') {
      const claim = releaseAliasClaim(fixture.binding, fixture.attemptId);
      assert.equal(legacy.admission.acquire({ ...claim, target: 'docker.io/fixtures/other:latest' }), true);
      assert.equal(legacy.create(fixture.operationId, 'intent', fixture.intent), true);
    } else {
      const claim = seedLegacy(legacy, fixture, 1);
      inspect().prepare(`WITH RECURSIVE rows(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM rows WHERE n < 3000)
        INSERT INTO receipt SELECT ?, 'synthetic-' || n, x'00' FROM rows`).run(claim.operationId);
    }
    const gate = open();
    assert.equal(gate.activate([fixture.trust.v1]), 'scope_held');
    assert.equal(gate.rehearse({ ...signedCustodyFixture('v2'), effect: noEffect }), 'scope_held');
    assert.deepEqual(legacy.effects(), []);
  });
}
