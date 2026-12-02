/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { acquireReleaseAliasAdmission, releaseAliasClaim } from '../lib/releaseAliasAdmission.mjs';
import { createReleaseAliasDispatchJournal } from '../lib/releaseAliasDispatchJournal.mjs';
import { publishDockerHubAlias } from '../lib/dockerHubAliasReceiptPublisher.mjs';
import { reconcileReleaseAlias } from '../lib/releaseAliasReconciliation.mjs';
import { openAliasReceiptScratchStore } from './fixtures/aliasReceiptScratchStore.mjs';
import { binding, createSyntheticAliasRegistry, ghcr, hub, nextSubject, old, subject, time } from './fixtures/aliasPromotionSyntheticRegistry.mjs';

const proofTime = '2026-12-02T14:02:00.000Z';

function setup(t, { enroll = true } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'classifarr-alias-dispatch-'));
  const path = join(directory, 'claim.sqlite');
  const first = openAliasReceiptScratchStore(path);
  const opened = [first];
  t.after(() => {
    opened.forEach(store => store.close());
    rmSync(directory, { recursive: true, force: true });
  });
  const admission = acquireReleaseAliasAdmission(binding, enroll ? { ...first.admission, acquire(claim) {
    return first.acquireWithJournal(claim, binding);
  } } : first.admission);
  const { ownerId } = admission;
  const claim = releaseAliasClaim(binding, ownerId);
  return { path, first, ownerId, claim, admission, reopen() {
    const store = openAliasReceiptScratchStore(path);
    opened.push(store);
    return store;
  }, journal: (storage = first.dispatchJournal) => createReleaseAliasDispatchJournal({ binding, ownerId,
    store: storage, clock: () => proofTime,
  }) };
}

async function registry(t, handler, signal) {
  const requests = [];
  const server = createServer((req, res) => {
    const received = { url: req.url, method: req.method, dispatchId: req.headers['x-fixture-dispatch-id'] };
    requests.push(received);
    req.resume();
    handler(received, res);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { requests, async send({ repository, tag, digest, requestId }) {
    assert.ok([hub, ghcr].includes(repository));
    assert.equal(tag, 'latest');
    assert.equal(digest, subject.digest);
    const response = await fetch(`${base}/v2/${repository}/manifests/${tag}`, { method: 'PUT',
      body: 'synthetic fixture', headers: { 'x-fixture-dispatch-id': requestId },
      redirect: 'error', signal: signal ?? AbortSignal.timeout(4000),
    });
    return { status: response.status, digest: response.headers.get('Docker-Content-Digest') };
  } };
}

function acknowledge(res, digest = subject.digest) {
  res.writeHead(201, { 'Docker-Content-Digest': digest }).end();
}

test('a durable reservation precedes each loopback PUT and a fenced journal supplies exact reconciliation evidence', async t => {
  const f = setup(t);
  const journal = f.journal();
  const readbacks = [];
  const remote = await registry(t, (received, res) => {
    const repository = received.url.includes(hub) ? hub : ghcr;
    const state = JSON.parse(f.first.dispatchJournal.read(f.ownerId));
    readbacks.push(state.slots[repository]);
    acknowledge(res);
  });
  await journal.dispatch(hub, remote.send);
  await journal.dispatch(ghcr, remote.send);
  assert.deepEqual(remote.requests.map(request => request.method), ['PUT', 'PUT']);
  assert.deepEqual(readbacks.map(slot => slot.requestId), remote.requests.map(request => request.dispatchId));
  assert.ok(readbacks.every(slot => slot.acknowledgedAt === null));
  assert.equal(await journal.readWriterDrain(f.claim), null);

  const replacement = f.journal(f.reopen().dispatchJournal);
  await replacement.fence();
  const proof = await replacement.readWriterDrain(f.claim);
  assert.deepEqual(proof.claim, f.claim);
  assert.deepEqual(proof.registries.map(entry => [entry.repository, entry.dispatch, entry.pending]),
    [[hub, 'closed', 0], [ghcr, 'closed', 0]]);
  assert.ok(proof.registries.every(entry => /^sha256:[a-f0-9]{64}$/u.test(entry.proofHash)));
  assert.equal(await replacement.readWriterDrain({ ...f.claim, digest: old }), null);
  await assert.rejects(replacement.dispatch(hub, remote.send), /fenced or already recorded/u);
  assert.equal(remote.requests.length, 2);

  const { privateKey: signingKey, publicKey } = generateKeyPairSync('ed25519');
  const receiptTrust = { publicKey, notBefore: time, notAfter: time };
  // The local qualification uses a simulated signed result and a read-only registry observer.
  publishDockerHubAlias({ binding, attemptId: f.ownerId, beforeDigest: old, store: f.first, signingKey,
    ...receiptTrust, clock: () => time, writeAlias() {}, verifyAlias() {},
  });
  const observer = createSyntheticAliasRegistry({ same: true });
  const audit = reconcileReleaseAlias({ binding, ownerId: f.ownerId, admissionStore: f.first.admission,
    receiptStore: { read: f.first.read }, receiptTrust, authorize: () => 'offline-reconciler',
    readWriterDrain: claim => { assert.deepEqual(claim, proof.claim); return proof; }, routingSubjects: subject.routingSubjects,
    command: observer.command, clock: () => proofTime,
  });
  assert.deepEqual(audit.drain.map(entry => entry.proofHash), proof.registries.map(entry => entry.proofHash));
  assert.ok(observer.calls.every(call => !call.includes('imagetools create')));
});

test('a fence waits for an admitted request with a delayed reply and blocks fresh dispatch', async t => {
  const f = setup(t);
  let revealReply;
  const received = new Promise(resolve => { revealReply = resolve; });
  const remote = await registry(t, (_, res) => revealReply(() => acknowledge(res)));
  const writer = f.journal();
  const other = f.journal(f.reopen().dispatchJournal);
  const pending = writer.dispatch(hub, remote.send);
  const reply = await received;
  try {
    await assert.rejects(other.dispatch(hub, remote.send), /already recorded/u);
    await other.fence();
    assert.equal(await other.readWriterDrain(f.claim), null);
    await assert.rejects(other.dispatch(ghcr, remote.send), /fenced/u);
  } finally { reply(); }
  await pending;
  assert.ok(await other.readWriterDrain(f.claim));
  assert.equal(remote.requests.length, 1);
});

test('the storage transaction holds admission until the old journal is fenced and drained', async t => {
  const f = setup(t);
  const second = f.reopen();
  const writer = f.journal();
  const other = f.journal(second.dispatchJournal);
  const successor = { ...binding, releaseId: String(nextSubject.releaseId), sourceRevision: nextSubject.sourceRevision,
    requested: { ...binding.requested, index: nextSubject.digest } };
  const result = { operationId: f.claim.operationId, resultHash: subject.digest, replayed: false };
  assert.throws(() => f.admission.settle(result), /settlement was not confirmed/u);
  let revealReply;
  const received = new Promise(resolve => { revealReply = resolve; });
  const remote = await registry(t, (_, res) => revealReply(() => acknowledge(res)));
  const pending = writer.dispatch(hub, remote.send);
  const reply = await Promise.race([received, pending.then(() => assert.fail('PUT never reached the listener'))]);
  try {
    await other.fence();
    assert.throws(() => f.admission.settle(result), /settlement was not confirmed/u);
    assert.equal(second.admission.reconcile(f.claim, '{}'), false);
    assert.throws(() => acquireReleaseAliasAdmission(successor, second.admission), /alias is held/u);
  } finally { reply(); }
  await pending;
  f.admission.settle(result);
  assert.ok(acquireReleaseAliasAdmission(successor, second.admission).ownerId);
  await assert.rejects(writer.dispatch(ghcr, remote.send), /fenced/u);
  assert.equal(remote.requests.length, 1);
});

test('a fence committed during acknowledgement preserves the valid reply without a second PUT', async t => {
  const f = setup(t);
  const other = f.journal(f.reopen().dispatchJournal);
  const storage = f.first.dispatchJournal;
  let conflicts = 0;
  const writer = f.journal({ ...storage, async compareAndSet(owner, before, after) {
    if (JSON.parse(after).slots[hub]?.acknowledgedAt && JSON.parse(before).fencedAt === null) {
      await other.fence();
      conflicts++;
      assert.equal(storage.compareAndSet(owner, before, after), false);
      return false;
    }
    return storage.compareAndSet(owner, before, after);
  } });
  const remote = await registry(t, (_, res) => acknowledge(res));
  await writer.dispatch(hub, remote.send);
  assert.equal(conflicts, 1);
  assert.equal(remote.requests.length, 1);
  assert.ok(await other.readWriterDrain(f.claim));
});

test('a dropped response after the listener accepts a PUT leaves durable uncertainty', async t => {
  const f = setup(t);
  const remote = await registry(t, (_, res) => res.destroy());
  await assert.rejects(f.journal().dispatch(hub, remote.send), /outcome is unresolved/u);
  const reopened = f.journal(f.reopen().dispatchJournal);
  await reopened.fence();
  assert.equal(await reopened.readWriterDrain(f.claim), null);
  await assert.rejects(reopened.dispatch(hub, remote.send), /already recorded/u);
  assert.equal(remote.requests.length, 1);
});

test('a transport deadline after dispatch keeps a late reply unresolved', async t => {
  const f = setup(t);
  const controller = new AbortController();
  let lateReply;
  const remote = await registry(t, (_, res) => {
    lateReply = () => acknowledge(res);
    setTimeout(() => controller.abort(new DOMException('Deadline elapsed', 'TimeoutError')), 25);
  }, AbortSignal.any([controller.signal, AbortSignal.timeout(4000)]));
  await assert.rejects(f.journal().dispatch(hub, remote.send), /outcome is unresolved/u);
  assert.equal(remote.requests.length, 1);
  lateReply();
  const reopened = f.journal(f.reopen().dispatchJournal);
  await reopened.fence();
  assert.equal(await reopened.readWriterDrain(f.claim), null);
});

test('a wrong digest or an unexpected HTTP status never acknowledges a reserved slot', async t => {
  for (const reply of [res => acknowledge(res, old), res => res.writeHead(202).end()]) {
    const f = setup(t);
    const remote = await registry(t, (_, res) => reply(res));
    const writer = f.journal();
    await assert.rejects(writer.dispatch(hub, remote.send), /outcome is unresolved/u);
    await writer.fence();
    assert.equal(await writer.readWriterDrain(f.claim), null);
    assert.equal(remote.requests.length, 1);
  }
});

test('losing the local reservation acknowledgement prevents the upstream call', async t => {
  const f = setup(t);
  const storage = f.first.dispatchJournal;
  const journal = f.journal({ ...storage, compareAndSet(...args) {
    assert.equal(storage.compareAndSet(...args), true);
    throw new Error('lost reservation reply');
  } });
  let sends = 0;
  await assert.rejects(journal.dispatch(hub, () => { sends++; }), /write was not confirmed/u);
  assert.equal(sends, 0);
  const other = f.journal(f.reopen().dispatchJournal);
  await other.fence();
  assert.equal(await other.readWriterDrain(f.claim), null);
});

test('a process exit after committing a reservation leaves it unresolved across replacement', async t => {
  const f = setup(t);
  const module = new URL('../lib/releaseAliasDispatchJournal.mjs', import.meta.url).href;
  const fixture = new URL('./fixtures/aliasReceiptScratchStore.mjs', import.meta.url).href;
  const code = `import { readFileSync } from 'node:fs';
    import { createReleaseAliasDispatchJournal } from ${JSON.stringify(module)};
    import { openAliasReceiptScratchStore } from ${JSON.stringify(fixture)};
    const input = JSON.parse(readFileSync(0, 'utf8'));
    const storage = openAliasReceiptScratchStore(input.path).dispatchJournal;
    const journal = createReleaseAliasDispatchJournal({ binding: input.binding, ownerId: input.ownerId,
      store: { ...storage, compareAndSet(...args) {
        if (storage.compareAndSet(...args)) process.exit(73);
        return false;
      } }, clock: () => input.time });
    await journal.dispatch(input.hub, () => process.exit(74));`;
  const child = spawnSync(process.execPath, ['--input-type=module', '--eval', code], {
    input: JSON.stringify({ path: f.path, binding, ownerId: f.ownerId, time: proofTime, hub }),
    encoding: 'utf8', windowsHide: true, timeout: 5000,
  });
  assert.equal(child.status, 73, child.stderr);
  const reopened = f.reopen();
  assert.equal(JSON.parse(reopened.dispatchJournal.read(f.ownerId)).slots[hub].acknowledgedAt, null);
  const journal = f.journal(reopened.dispatchJournal);
  await journal.fence();
  assert.equal(await journal.readWriterDrain(f.claim), null);
});

test('exact terminal readback settles a lost local acknowledgement without repeating PUT', async t => {
  const f = setup(t);
  const storage = f.first.dispatchJournal;
  const journal = f.journal({ ...storage, compareAndSet(owner, before, after) {
    const updated = storage.compareAndSet(owner, before, after);
    if (JSON.parse(after).slots[hub]?.acknowledgedAt) throw new Error('lost terminal reply');
    return updated;
  } });
  const remote = await registry(t, (_, res) => acknowledge(res));
  await journal.dispatch(hub, remote.send);
  await journal.fence();
  assert.ok(await journal.readWriterDrain(f.claim));
  assert.equal(remote.requests.length, 1);
});

test('a historic admission cannot be enrolled or fenced through the dispatch journal', async t => {
  const f = setup(t, { enroll: false });
  const journal = f.journal();
  assert.equal(await journal.readWriterDrain(f.claim), null);
  await assert.rejects(journal.fence(), /originally enrolled/u);
  await assert.rejects(journal.dispatch(hub, () => assert.fail('historic writer cannot dispatch')), /originally enrolled/u);
  assert.equal(f.first.acquireWithJournal(f.claim, binding), false);
  assert.equal(f.first.dispatchJournal.read(f.ownerId), null);
});

test('a malformed stored journal cannot supply drain evidence or dispatch', async t => {
  const f = setup(t);
  const storage = f.first.dispatchJournal;
  const raw = storage.read(f.ownerId);
  const corrupt = JSON.parse(raw);
  corrupt.fencedAt = proofTime;
  corrupt.slots[hub] = { requestId: '-'.repeat(36), startedAt: proofTime, acknowledgedAt: proofTime };
  assert.equal(storage.compareAndSet(f.ownerId, raw, JSON.stringify(corrupt)), true);
  const journal = f.journal();
  await assert.rejects(journal.readWriterDrain(f.claim), /Malformed alias dispatch journal/u);
  await assert.rejects(journal.dispatch(ghcr, () => assert.fail('invalid journal cannot dispatch')), /Malformed alias dispatch journal/u);
});
