/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { createHash, KeyObject } from 'node:crypto';
import { isReleaseReceiptCount, receiptSchema, requireReceipt } from '../../lib/classifarrReleaseReceiptWire.mjs';
import { decodeReceiptEnvelope } from '../../lib/classifarrReleaseReceiptV2.mjs';
import { canonicalV2, hasV2Fields, validateV2Enrollment } from '../../lib/classifarrReleaseReceiptV2Contract.mjs';
import { verifyVersionedReleaseReceiptSequence } from '../../lib/classifarrReleaseReceiptVersioned.mjs';

const isSharedId = value => isReleaseReceiptCount(value) && value !== '0';

function keyFingerprint(key) {
  requireReceipt(key instanceof KeyObject && key.type === 'public' && key.asymmetricKeyType === 'ed25519',
    'Expected a pinned Ed25519 custody key.');
  return createHash('sha256').update(key.export({ type: 'spki', format: 'der' })).digest('hex');
}

export function qualifyCustodyScope({ legacy, current }) {
  const enrollment = structuredClone(current.enrollment);
  const legacyTarget = structuredClone(legacy.target);
  validateV2Enrollment(enrollment);
  const { publisher, target } = enrollment;
  requireReceipt(hasV2Fields(legacy.target, ['registry', 'repository', 'tag']) &&
    isSharedId(legacy.repositoryId) && legacy.repositoryId === publisher.repositoryId &&
    legacy.target.registry === 'docker.io' && legacy.target.tag === 'latest' && target.tag === 'latest' &&
    legacy.target.repository === target.repository &&
    target.repository.split('/').length === 2 && target.repository.split('/').every(part => part.length <= 100),
  'Custody scope requires the same repository and latest alias across versions.');

  const pinned = {
    legacy: { repositoryId: legacy.repositoryId, target: legacyTarget, key: keyFingerprint(legacy.publicKey) },
    current: { enrollment, key: keyFingerprint(current.publicKey) },
  };
  return {
    pins: canonicalV2(pinned),
    legacyTarget: `docker.io/${target.repository}:latest`,
    verify(records, trust) {
      const chain = verifyVersionedReleaseReceiptSequence(records, trust);
      const intent = decodeReceiptEnvelope(records[0]).payload;
      const version = intent.schema === receiptSchema ? 'v1' : 'v2';
      const inScope = version === 'v1'
        ? intent.publisherRepositoryId === pinned.legacy.repositoryId &&
          canonicalV2(intent.target) === canonicalV2(pinned.legacy.target) &&
          keyFingerprint(trust.v1.publicKey) === pinned.legacy.key
        : canonicalV2(trust.v2.enrollment) === canonicalV2(pinned.current.enrollment) &&
          keyFingerprint(trust.v2.publicKey) === pinned.current.key;
      requireReceipt(inScope && intent.operation === 'promote_alias' && isSharedId(intent.releaseId),
        'Receipt is outside the enrolled custody scope.');
      const identity = { publisher, target, operation: intent.operation, releaseId: intent.releaseId };
      const custodyId = createHash('sha256')
        .update('classifarr.release-receipt.custody.v1\0').update(canonicalV2(identity)).digest('hex');
      return {
        ...chain, custodyId, version, attemptId: intent.attemptId, intentHash: chain.hashes[0],
        sourceRevision: intent.sourceRevision, digest: intent.requested.index,
      };
    },
  };
}

export const hasConfirmedCustodyResult = ({ hashes, disposition }) =>
  hashes.length === 3 && ['measurement_gap', 'measured_transition', 'unchanged'].includes(disposition);
