/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { openSingleTargetPublisherStore } from '../../lib/singleTargetPublisherStore.mjs';
import { openCustodyFreshness } from '../../lib/singleTargetCustodyFreshness.mjs';
import { custodyAdmissionIntent, inspectCustodyAdmission, readCustodyCommitInput } from './singleTargetCustodyCommitEvidence.mjs';
import { assertFreshnessProtected, assertIdentity, coordinatorUid } from './singleTargetSupervisorIdentity.mjs';

async function admit({ paths, enrollments, wire }, action) {
  const store = openSingleTargetPublisherStore({ ...paths, enrollments });
  try {
    const result = store.admit(wire);
    if (action === 'replay') {
      process.send(result);
    } else {
      const disconnected = once(process, 'disconnect');
      // The ordinary admission has returned after COMMIT. Only the crash barrier is sent.
      process.send({ atCommitBarrier: true });
      await disconnected;
    }
  } finally { store.close(); }
}

try {
  const [{ action, handoff, promotionWire, freshness, pending }] = await once(process, 'message');
  assertIdentity(coordinatorUid);
  if (freshness) assertFreshnessProtected(freshness.path);
  const options = readCustodyCommitInput(handoff, promotionWire);
  if (action === 'inspect') process.send(inspectCustodyAdmission(options));
  else {
    assert.ok(action === 'commit' || action === 'replay', 'Unexpected custody commit fixture action.');
    if (freshness) {
      const checkpoint = openCustodyFreshness(freshness);
      try {
        assert.equal(pending.phase, 'pending');
        assert.deepEqual(checkpoint.read(), pending);
        assert.equal(custodyAdmissionIntent(options.wire, inspectCustodyAdmission(options)), pending.intent);
      } finally { checkpoint.close(); }
    }
    await admit(options, action);
  }
} finally {
  if (process.connected) process.disconnect();
}
