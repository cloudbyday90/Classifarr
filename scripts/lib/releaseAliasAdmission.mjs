/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { releaseReceiptOperationId, requireReceipt } from './classifarrReleaseReceiptWire.mjs';

/**
 * Store operations are synchronous. Acquire atomically excludes a held target
 * and any recorded operation. Settle compares the exact claim and records its
 * terminal result in the same atomic change that frees the target.
 */
export function acquireReleaseAliasAdmission(binding, store) {
  const operationId = releaseReceiptOperationId(binding);
  const { registry, repository, tag } = binding.target;
  requireReceipt(binding.operation === 'promote_alias' && tag === 'latest', 'Expected the release alias.');
  requireReceipt(typeof store?.acquire === 'function' && typeof store.readClaim === 'function'
    && typeof store.settle === 'function', 'Durable release alias admission store is required.');
  const claim = Object.freeze({ target: `${registry}/${repository}:${tag}`, operationId, ownerId: randomUUID(),
    sourceRevision: binding.sourceRevision, digest: binding.requested.index });
  requireReceipt(store.acquire(claim) === true, 'Release alias is held or the operation was already recorded.');
  requireReceipt(isDeepStrictEqual(store.readClaim(claim.ownerId), { ...claim, resultHash: null }),
    'Release alias claim was not confirmed.');

  return ({ operationId: completedOperation, resultHash, replayed }) => {
    requireReceipt(replayed === false && completedOperation === operationId && typeof resultHash === 'string'
      && resultHash.length === 71 && /^sha256:[a-f0-9]{64}$/u.test(resultHash),
    'Expected the original signed Hub result for this claim.');
    try {
      store.settle(claim, resultHash);
    } catch {
      // A lost reply is recoverable only through exact terminal readback.
    }
    requireReceipt(isDeepStrictEqual(store.readClaim(claim.ownerId), { ...claim, resultHash }),
      'Release alias settlement was not confirmed.');
  };
}
