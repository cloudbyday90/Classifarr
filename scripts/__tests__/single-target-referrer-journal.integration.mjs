/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import test from 'node:test';
import { openSingleTargetPublisherStore } from '../lib/singleTargetPublisherStore.mjs';
import { writeReferrerWorkerInput } from './fixtures/singleTargetReferrerSupervisor.mjs';
import { setupSingleTargetRegistry } from './fixtures/singleTargetRegistryRehearsal.mjs';

async function runSupervisor(handoff, source, mode) {
  const child = fork(new URL('./fixtures/singleTargetReferrerSupervisorProcess.mjs', import.meta.url),
    [handoff, source.origin, mode], { env: {}, execArgv: [], stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
      timeout: 15_000, windowsHide: true });
  const closed = once(child, 'close');
  try {
    const [report] = await Promise.race([once(child, 'message'),
      closed.then(() => assert.fail('The supervisor closed before reporting its boundary.'))]);
    if (mode === 'recover') {
      assert.deepEqual(await closed, [0, null]);
      return report;
    }
    assert.deepEqual(report, { boundary: mode });
    assert.ok(child.kill('SIGKILL'));
    assert.deepEqual(await closed, [null, 'SIGKILL']);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await closed;
  }
}

async function prepareWrite(harness, source) {
  for (const operation of [0, 1]) {
    assert.equal((await harness.worker(harness.store).run(source.wire(operation))).state, 'settled');
  }
  return { handoff: writeReferrerWorkerInput(harness, source), putCount: await harness.indexPutCount(source) };
}

test('a restarted supervisor trusts only a completed acknowledgement commit', async t => {
  const harness = await setupSingleTargetRegistry(t, { modes: ['tag', 'tag'], observeWrites: true });
  harness.store.setPaused(false);
  for (const [index, mode] of ['before-commit', 'after-commit'].entries()) {
    const source = harness.scenarios[index];
    const { handoff, putCount } = await prepareWrite(harness, source);
    await runSupervisor(handoff, source, mode);
    assert.equal(await harness.indexPutCount(source), putCount + 1);
    assert.deepEqual(await source.observer().read(source.index.tag), source.index.bytes);
    const held = harness.store.admit(source.wire(5));
    assert.deepEqual([held.state, held.attempted, held.receipt], ['held', true, null]);
    const openPreCommitQueue = () => openSingleTargetPublisherStore({ ...harness.paths,
      queuePath: `${handoff}.pre-ack.sqlite`, enrollments: harness.enrollments });
    if (mode === 'before-commit') openPreCommitQueue().close();
    else assert.throws(openPreCommitQueue, /witness or enrollment differs/u);
    assert.equal((await harness.worker(harness.store).run(source.wire(2))).reason, 'target_held');

    const recovered = await runSupervisor(handoff, source, 'recover');
    if (mode === 'before-commit') {
      assert.deepEqual(recovered, { state: 'held', outcome: 'no_durable_acknowledgement' });
      assert.equal((await harness.worker(harness.store).run(source.wire(2))).reason, 'target_held');
    } else {
      assert.deepEqual(recovered, { state: 'settled', outcome: 'reconciled_write' });
      assert.deepEqual(await runSupervisor(handoff, source, 'recover'), recovered);
      assert.equal((await harness.worker(harness.store).run(source.wire(2))).state, 'settled');
    }
    assert.equal(await harness.indexPutCount(source), putCount + 1);
  }
});

test('supervisor loss before the worker reply leaves the registry slot occupied', async t => {
  const harness = await setupSingleTargetRegistry(t, { modes: ['tag', 'tag'], observeWrites: true });
  const source = harness.scenarios[1];
  harness.store.setPaused(false);
  const { handoff, putCount } = await prepareWrite(harness, source);
  await runSupervisor(handoff, source, 'before-worker-reply');

  const recovered = await runSupervisor(handoff, source, 'recover');
  // The operating system may also stop the worker before it can persist a hold.
  assert.ok(['held', 'write_started'].includes(recovered.state));
  assert.equal(recovered.outcome, 'no_durable_acknowledgement');
  assert.equal((await harness.worker(harness.store).run(source.wire(2))).reason, 'target_held');
  assert.equal(await harness.indexPutCount(source), putCount + 1);
});
