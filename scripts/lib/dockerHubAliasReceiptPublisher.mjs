/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { randomUUID } from 'node:crypto';
import {
  encodeReleaseReceipt, isReleaseReceiptCount, receiptPhases, receiptSchema,
  releaseReceiptOperationId, requireReceipt,
} from './classifarrReleaseReceiptWire.mjs';
import { verifyReleaseReceiptSequence } from './classifarrReleaseReceiptSequence.mjs';

// The adapter must provide atomic, durable create-only slots and exact reads.
// `true` means this invocation created the slot. `null` means definite absence on read.
function persistPhase(store, operationId, phase, bytes) {
  let won = false;
  try {
    won = store.create(operationId, phase, Buffer.from(bytes)) === true;
  } catch {
    // Only a terminal receipt can settle without a definitive create acknowledgement.
  }
  requireReceipt(won || phase === 'result', 'Alias receipt claim was not confirmed.');
  const stored = store.read(operationId, phase);
  requireReceipt(Buffer.isBuffer(stored) && bytes.equals(stored), 'Alias receipt readback differs.');
}

function observeCount(readPullCount, clock) {
  let count;
  try { count = readPullCount(); } catch { return null; }
  return isReleaseReceiptCount(count) ? { count, observedAt: clock() } : null;
}

function loadPriorChain(store, operationId) {
  const slots = receiptPhases.map(phase => store.read(operationId, phase));
  const length = slots.findIndex(value => value === null);
  if (length === -1) return slots;
  requireReceipt(slots.slice(length).every(value => value === null), 'Alias receipt chain has a missing phase.');
  return slots.slice(0, length);
}

function runRegistryStep(step) {
  requireReceipt(step() === undefined, 'Alias registry adapters must complete synchronously.');
}

/** Orchestrate one Docker Hub alias operation with synchronous trusted adapters. */
export function publishDockerHubAlias({ binding, beforeDigest, store, signingKey, publicKey, notBefore, notAfter,
  writeAlias, verifyAlias, readPullCount = () => null, clock = () => new Date().toISOString(), attemptId = randomUUID() }) {
  requireReceipt(binding.operation === 'promote_alias' && binding.target.tag === 'latest', 'Expected the latest alias.');
  const operationId = releaseReceiptOperationId(binding);
  const trust = () => ({ expectedBinding: binding, publicKey, notBefore, notAfter, now: clock() });
  const prior = loadPriorChain(store, operationId);
  if (prior.length > 0) {
    const { disposition, hashes } = verifyReleaseReceiptSequence(prior, trust());
    requireReceipt(prior.length === receiptPhases.length && disposition !== 'unknown'
      && beforeDigest === binding.requested.index, 'Saved alias operation requires reconciliation.');
    runRegistryStep(verifyAlias);
    return { operationId, resultHash: hashes.at(-1), replayed: true };
  }

  const common = { ...binding, schema: receiptSchema, operationId, attemptId };
  const envelopes = [];
  let predecessor = null;
  const append = (phase, fields = {}) => {
    const bytes = encodeReleaseReceipt({ ...common, ...fields, phase, predecessor, issuedAt: clock() }, signingKey);
    const checked = verifyReleaseReceiptSequence([...envelopes, bytes], trust());
    persistPhase(store, operationId, phase, bytes);
    envelopes.push(bytes);
    predecessor = checked.hashes.at(-1);
  };

  append('intent');
  const changed = beforeDigest !== binding.requested.index;
  const before = changed ? observeCount(readPullCount, clock) : null;
  append('write_started', { beforeDigest, before });
  try {
    if (changed) runRegistryStep(writeAlias);
    runRegistryStep(verifyAlias);
  } catch (error) {
    try {
      append('result', { outcome: 'unconfirmed', reason: 'verification_unavailable', observedDigest: null, after: null });
    } catch {
      // The durable start already prevents replay. Preserve the registry failure.
    }
    throw error;
  }

  const after = changed ? observeCount(readPullCount, clock) : null;
  append('result', { outcome: changed ? 'verified' : 'unchanged', reason: changed ? null : 'no_digest_change',
    observedDigest: binding.requested.index, after });
  return { operationId, resultHash: predecessor, replayed: false };
}
