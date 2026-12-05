/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { ChildProcess } from 'node:child_process';
import { requireReceipt } from './classifarrReleaseReceiptWire.mjs';
import { digestBytes, indexMediaType } from './localStagingRegistry.mjs';

const observedDrains = new WeakSet();
const supervised = new WeakSet();
const maxEncodedBytes = Math.ceil(1024 * 1024 / 3) * 4;

/** The disposable worker's only write path is this one-shot parent IPC broker. */
export function superviseLocalReferrerWrite({ child, store, id, registry }) {
  requireReceipt(child instanceof ChildProcess && child.connected, 'Expected a supervised local referrer writer.');
  requireReceipt(!supervised.has(child), 'The local referrer writer is already supervised.');
  supervised.add(child);
  let started = false;
  let stopped = false;
  const finished = Promise.withResolvers();
  const closed = new Promise(resolve => child.once('close', () => {
    stopped = true;
    resolve();
    if (!started) finished.resolve();
  }));

  child.on('message', async message => {
    if (message?.type !== 'put-referrer-index' || stopped || started) return;
    started = true;
    let acknowledged;
    try {
      const claim = store.readReferrerWrite(id);
      requireReceipt(message.id === id && message.owner === claim.owner && message.reference === claim.reference &&
        registry.name === claim.registry && typeof message.bytes === 'string' && message.bytes.length <= maxEncodedBytes,
      'The dispatch differs from its durable referrer claim.');
      const bytes = Buffer.from(message.bytes, 'base64');
      requireReceipt(digestBytes(bytes) === claim.indexDigest, 'The dispatched index differs from its claim.');
      const dispatch = store.reserveReferrerDispatch(claim);
      // The enrolled loopback adapter resolves only on the complete, exact upstream 201 response.
      await registry.put(claim.reference, { bytes, mediaType: indexMediaType });
      acknowledged = dispatch;
    } catch { /* An unknown dispatch remains reserved and cannot be retried. */ }
    // Reproduce loss of the worker acknowledgement without dropping the supervisor's evidence.
    if (child.connected) child.send({ type: 'referrer-write-unavailable' }, () => {});
    await closed;
    try {
      if (acknowledged) {
        observedDrains.add(acknowledged);
        await store.confirmReferrerDrain(acknowledged);
      }
    } catch { /* Recovery reads the committed journal and holds when acknowledgement is unavailable. */ }
    finished.resolve();
  });

  return { finished: finished.promise };
}

export function requireObservedReferrerDrain(proof) {
  requireReceipt(observedDrains.has(proof), 'A verified supervisor acknowledgement is required.');
  return proof;
}
