/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { initializeCustodyFreshness, openCustodyFreshness } from '../../lib/singleTargetCustodyFreshness.mjs';
import { custodyAdmissionIntent, inspectCustodyAdmission, readCustodyCommitInput } from './singleTargetCustodyCommitEvidence.mjs';
import { assertIdentity, freshnessUid, gatewayUid } from './singleTargetSupervisorIdentity.mjs';

function armCheckpoint({ freshness, handoff, promotionWire, expected }) {
  const checkpoint = openCustodyFreshness(freshness, { readOnly: false });
  try {
    const options = readCustodyCommitInput(handoff, promotionWire);
    const evidence = inspectCustodyAdmission(options);
    assert.deepEqual(evidence.scope, freshness.scope);
    const intent = custodyAdmissionIntent(options.wire, evidence);
    const saved = checkpoint.read();
    assert.deepEqual(evidence.heads, [saved.head, saved.head]);
    assert.equal(evidence.job, null);
    assert.deepEqual([evidence.held.state, evidence.held.attempted, evidence.held.receipt, evidence.dispatch.drained],
      ['held', 1, null, 0]);
    return checkpoint.arm(expected, intent);
  } finally { checkpoint.close(); }
}

try {
  const [input] = await once(process, 'message');
  assertIdentity(freshnessUid, gatewayUid);
  assert.ok(input.action === 'initialize' || input.action === 'arm');
  process.send(input.action === 'initialize' ? initializeCustodyFreshness(input.path, input.snapshot) : armCheckpoint(input));
} finally {
  if (process.connected) process.disconnect();
}
