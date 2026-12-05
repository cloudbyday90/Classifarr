/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { coordinatorUid, receive, runSupervisorActor, startSupervisorActor } from './singleTargetSupervisorIdentity.mjs';

const script = 'singleTargetCustodyCommitProcess.mjs';

export async function rehearseCustodyCommit({ handoff, promotionWire, checkpoint, held, freshness, pending }) {
  const input = { handoff, promotionWire, freshness, pending };
  const run = action => runSupervisorActor(script, [], coordinatorUid, { ...input, action });
  const before = await run('inspect');
  assert.deepEqual(before.heads, [checkpoint.head, checkpoint.head]);
  assert.equal(before.job, null);
  assert.deepEqual([before.held.id, before.held.state, before.held.attempted, before.held.receipt, before.dispatch.drained],
    [held.id, 'held', 1, null, 0]);

  const { child, exited } = startSupervisorActor(script, [], coordinatorUid);
  assert.deepEqual(await receive(child, { ...input, action: 'commit' }), { atCommitBarrier: true });
  assert.ok(child.kill('SIGKILL'));
  assert.deepEqual(await exited, [null, 'SIGKILL']);

  const committed = await run('inspect');
  assert.equal(committed.heads[0], committed.heads[1]);
  assert.notEqual(committed.heads[0], checkpoint.head);
  assert.ok(committed.job);
  const expected = { id: committed.job.id, state: 'queued', attempted: false, receipt: null };
  assert.deepEqual(committed.job, expected);
  assert.deepEqual([committed.held, committed.dispatch], [before.held, before.dispatch]);
  assert.deepEqual(await Promise.all([run('replay'), run('replay')]), [expected, expected]);
  return { head: committed.heads[0], async assertRetained() { assert.deepEqual(await run('inspect'), committed); } };
}
