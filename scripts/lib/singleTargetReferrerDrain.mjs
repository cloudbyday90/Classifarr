/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { requireReceipt } from './classifarrReleaseReceiptWire.mjs';
import { digestBytes, indexMediaType } from './localStagingRegistry.mjs';

const drained = new WeakSet();
const supervised = new WeakSet();
const maxEncodedBytes = Math.ceil(1024 * 1024 / 3) * 4;

/** The disposable worker's only write path is this one-shot parent IPC broker. */
export function superviseLocalReferrerWrite({ child, store, id, registry }) {
  requireReceipt(child instanceof ChildProcess && child.connected, 'Expected a supervised local referrer writer.');
  requireReceipt(!supervised.has(child), 'The local referrer writer is already supervised.');
  supervised.add(child);
  const dispatchId = randomUUID();
  let stopped = false;
  let phase = 'waiting';
  let claim;
  let proof;

  child.once('close', () => { stopped = true; });
  child.on('message', async message => {
    if (message?.type !== 'put-referrer-index' || stopped || phase !== 'waiting') return;
    phase = 'pending';
    try {
      claim = store.readReferrerWrite(id);
      requireReceipt(message.id === id && message.owner === claim.owner && message.reference === claim.reference &&
        registry.name === claim.registry && typeof message.bytes === 'string' && message.bytes.length <= maxEncodedBytes,
      'The dispatch differs from its durable referrer claim.');
      const bytes = Buffer.from(message.bytes, 'base64');
      requireReceipt(digestBytes(bytes) === claim.indexDigest, 'The dispatched index differs from its claim.');
      // The enrolled loopback adapter resolves only on the complete, exact upstream 201 response.
      await registry.put(claim.reference, { bytes, mediaType: indexMediaType });
      phase = 'acknowledged';
    } catch {
      phase = 'unknown';
    }
    // Reproduce loss of the worker acknowledgement without dropping the supervisor's evidence.
    if (child.connected) child.send({ type: 'referrer-write-unavailable' }, () => {});
  });

  return {
    proveDrain() {
      requireReceipt(stopped && phase === 'acknowledged', 'The original referrer writer and dispatch are not drained.');
      if (!proof) {
        proof = Object.freeze({ ...claim, dispatchId });
        drained.add(proof);
      }
      return proof;
    },
  };
}

export function requireReferrerDrain(proof) {
  requireReceipt(drained.has(proof), 'Verified referrer drain is required.');
  return proof;
}
