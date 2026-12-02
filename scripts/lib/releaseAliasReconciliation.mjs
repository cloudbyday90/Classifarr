/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { isDeepStrictEqual } from 'node:util';
import { receiptPhases, requireReceipt, verifyReleaseReceipt } from './classifarrReleaseReceiptWire.mjs';
import { verifyReleaseReceiptSequence } from './classifarrReleaseReceiptSequence.mjs';
import { EXPECTED_RELEASE_REPOSITORY, PUBLISHED_IMAGE_REPOSITORIES } from './publishedDigestConsumerSmoke.mjs';
import { releaseAliasClaim } from './releaseAliasAdmission.mjs';
import { observeReleaseAliasPair } from './releaseAliasReconciliationObservation.mjs';

const dockerHub = PUBLISHED_IMAGE_REPOSITORIES.find(repository => repository.startsWith('docker.io/'));

function instant(value) {
  requireReceipt(typeof value === 'string' && value.length === 24
    && /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$/u.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value,
  'Expected an exact reconciliation timestamp.');
  return value;
}

function verifyDrain(proof, claim, now) {
  requireReceipt(isDeepStrictEqual(proof?.claim, claim) && Array.isArray(proof.registries)
    && proof.registries.length === PUBLISHED_IMAGE_REPOSITORIES.length, 'Exact writer drain evidence is required.');
  return PUBLISHED_IMAGE_REPOSITORIES.map(repository => {
    const entry = proof.registries.find(observation => observation?.repository === repository);
    requireReceipt(entry?.dispatch === 'closed' && entry.pending === 0 && typeof entry.proofHash === 'string'
      && entry.proofHash.length === 71 && /^sha256:[a-f0-9]{64}$/u.test(entry.proofHash),
    'Both registries must confirm fenced and drained writer authority.');
    const verifiedAt = instant(entry.verifiedAt);
    requireReceipt(verifiedAt <= now, 'Writer drain evidence has a future timestamp.');
    return { repository, proofHash: entry.proofHash, verifiedAt };
  });
}

/** All evidence and authority adapters are synchronous and supplied by a trusted caller. */
export function reconcileReleaseAlias({ binding, ownerId, admissionStore, receiptStore, receiptTrust,
  authorize, readWriterDrain, routingSubjects, command, clock = () => new Date().toISOString() }) {
  const claim = releaseAliasClaim(binding, ownerId);
  requireReceipt(claim.target === `${dockerHub}:latest` && binding.publisherRepository === EXPECTED_RELEASE_REPOSITORY.toLowerCase(),
    'Expected the Classifarr release alias.');
  const actor = authorize(claim);
  requireReceipt(typeof actor === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/u.exec(actor)?.[0] === actor,
    'Alias reconciliation authority is required.');
  requireReceipt(typeof admissionStore?.readClaim === 'function' && typeof admissionStore.reconcile === 'function',
    'Durable alias reconciliation store is required.');
  const active = { ...claim, resultHash: null, reconciliation: null };
  requireReceipt(isDeepStrictEqual(admissionStore.readClaim(ownerId), active), 'Exact held alias claim is required.');

  const proof = readWriterDrain(claim);
  const startedAt = instant(clock());
  const drain = verifyDrain(proof, claim, startedAt);
  const trust = { ...receiptTrust, expectedBinding: binding, now: startedAt };
  const envelopes = receiptPhases.map(phase => receiptStore.read(claim.operationId, phase));
  requireReceipt(envelopes.every(Buffer.isBuffer), 'Original signed Hub result is required.');
  const { disposition, hashes } = verifyReleaseReceiptSequence(envelopes, trust);
  const result = verifyReleaseReceipt(envelopes.at(-1), trust).payload;
  requireReceipt(result.attemptId === claim.ownerId && disposition !== 'unknown' && disposition !== 'intent_only'
    && drain.every(entry => result.issuedAt <= entry.verifiedAt), 'Conclusive Hub result from the exact held writer is required.');

  const aliases = observeReleaseAliasPair(binding, routingSubjects, command);
  const verifiedAt = instant(clock());
  requireReceipt(startedAt <= verifiedAt, 'Reconciliation observation clock moved backwards.');
  const audit = JSON.stringify({ schema: 'classifarr.release.alias-reconciliation.v1', disposition: 'verified_complete',
    actor, claim, hubResultHash: hashes.at(-1), drain, startedAt, verifiedAt, aliases });
  try {
    admissionStore.reconcile(claim, audit);
  } catch {
    // Exact terminal readback is the only way to settle a lost acknowledgement.
  }
  requireReceipt(isDeepStrictEqual(admissionStore.readClaim(ownerId), { ...active, reconciliation: audit }),
    'Alias reconciliation settlement was not confirmed.');
  return JSON.parse(audit);
}
