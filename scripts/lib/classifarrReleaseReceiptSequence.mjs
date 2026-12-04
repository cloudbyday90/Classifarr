/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { receiptPhases, requireReceipt, verifyReleaseReceipt } from './classifarrReleaseReceiptWire.mjs';

function withinPhase(observation, previous, current) {
  return observation === null || (previous.issuedAt <= observation.observedAt
    && observation.observedAt <= current.issuedAt);
}

export function verifyReleaseReceiptSequence(envelopes, trust) {
  return verifyReleaseReceiptPhaseChain(envelopes, raw => verifyReleaseReceipt(raw, trust));
}

export function verifyReleaseReceiptPhaseChain(envelopes, verifyReceipt) {
  requireReceipt(Array.isArray(envelopes) && envelopes.length > 0 && envelopes.length <= receiptPhases.length,
    'Expected an ordered receipt prefix.');
  const records = [];
  for (const [index, envelope] of envelopes.entries()) {
    const record = verifyReceipt(envelope);
    const { payload } = record;
    requireReceipt(payload.phase === receiptPhases[index], 'Unexpected receipt phase.');
    if (index > 0) {
      const previous = records[index - 1];
      requireReceipt(payload.attemptId === previous.payload.attemptId
        && payload.predecessor === previous.hash && payload.issuedAt >= previous.payload.issuedAt,
      'Wrong receipt predecessor, attempt, or phase timestamp.');
    }
    records.push(record);
  }

  const [intent, started, result] = records.map(record => record.payload);
  if (started) {
    requireReceipt(withinPhase(started.before, intent, started), 'Invalid before timestamp.');
  }
  let disposition = started ? 'unknown' : 'intent_only';
  if (result && result.outcome !== 'unconfirmed') {
    requireReceipt(withinPhase(result.after, started, result), 'Invalid after timestamp.');
    const changed = started.beforeDigest !== result.observedDigest;
    requireReceipt(changed === (result.outcome === 'verified'), 'Result disagrees with the digest transition.');
    if (!changed) disposition = 'unchanged';
    else disposition = started.before && result.after ? 'measured_transition' : 'measurement_gap';
  }
  return { operationId: intent.operationId, hashes: records.map(record => record.hash), disposition };
}
