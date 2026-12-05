/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { canonicalV2 } from './classifarrReleaseReceiptV2Contract.mjs';
import { requireReceipt } from './classifarrReleaseReceiptWire.mjs';
import { decodeCopyJson, digestBytes, manifestMediaType, verifyCopyDescriptor } from './localStagingRegistry.mjs';
import { includesExactReferrer } from './ociPublisherReferrers.mjs';
import { verifyStagedPublisherArtifact } from './releaseStagingCopy.mjs';
import { requireReferrerDrain } from './singleTargetReferrerDrain.mjs';

const verifiedAudits = new WeakSet();

async function verifyIndex(observer, claim, descriptor) {
  const { mode, bytes } = await observer.referrers(claim.subjectDigest);
  requireReceipt(mode === 'tag' && includesExactReferrer(bytes, descriptor) && digestBytes(bytes) === claim.indexDigest,
    'The held compatibility index could not be verified.');
}

export function requireVerifiedReferrerAudit(audit) {
  requireReceipt(verifiedAudits.has(audit), 'Verified referrer reconciliation evidence is required.');
  return audit;
}

/** Explicit, read-only registry recovery for the local compatibility index rehearsal. */
export async function reconcileLocalReferrerIndex({ store, drain, observer, staged }) {
  const claim = requireReferrerDrain(drain);
  const replay = store.readReferrerReconciliation(claim);
  if (replay) return replay;
  requireReceipt(observer?.name === claim.registry, 'The referrer observer differs from the claim.');
  requireReceipt(staged, 'Missing enrolled single-target staged artifact.');
  const { build } = store.readApproval(claim.id);
  await verifyStagedPublisherArtifact(build, staged);
  await verifyIndex(observer, claim, staged.sourceProof);
  const proof = await observer.read(claim.proofDigest);
  verifyCopyDescriptor(staged.sourceProof, proof, manifestMediaType);
  const subject = decodeCopyJson(proof).subject;
  requireReceipt(subject && canonicalV2(subject) === canonicalV2(staged.root), 'The observed proof has an inexact subject.');
  await verifyIndex(observer, claim, staged.sourceProof);

  const audit = Object.freeze({ schema: 'classifarr.local-referrer-reconciliation.v1', claim,
    outcome: 'verified_after_drain' });
  verifiedAudits.add(audit);
  try {
    return store.reconcileReferrerWrite(audit);
  } catch (error) {
    // If the commit reply was lost, only the matching durable decision can settle it.
    const confirmed = store.readReferrerReconciliation(claim);
    if (confirmed) return confirmed;
    throw error;
  }
}
