/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { ChildProcess } from 'node:child_process';
import { requireReceipt } from '../../lib/classifarrReleaseReceiptWire.mjs';

const stoppedCheckpoints = new WeakSet();

/** Authenticate the observation within the disposable writer's local supervisor. */
export function observeLegacyWriterCheckpoint(child, sourceId) {
  requireReceipt(child instanceof ChildProcess && child.connected, 'Expected the supervised legacy writer.');
  let candidate;
  const exited = new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal })));
  const captured = new Promise((resolve, reject) => {
    child.once('message', message => {
      if (message?.sourceId !== sourceId) {
        reject(new Error('Legacy writer reported a different snapshot identity.'));
        return;
      }
      candidate = { sourceId, dispatch: message.dispatch, receipt: message.receipt, archive: message.archive };
      resolve();
    });
    child.once('error', reject);
  });
  const ready = Promise.race([captured, exited.then(() => {
    throw new Error('Legacy writer exited before sending the source fingerprints.');
  })]);
  return { ready, async confirmExit() {
    await ready;
    const { code, signal } = await exited;
    requireReceipt(code === 0 && signal === null, 'Expected an observed clean legacy writer exit.');
    const checkpoint = Object.freeze(candidate);
    stoppedCheckpoints.add(checkpoint);
    return checkpoint;
  } };
}

export function requireStoppedCheckpoint(checkpoint) {
  requireReceipt(stoppedCheckpoints.has(checkpoint), 'Expected the supervisor checkpoint after a clean writer exit.');
}
