/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { ATTESTATION_STATEMENT, buildAttestation, parseAttestation, PRE_CONTRACT_ATTESTATION_CONTRACT } from './manifest.mjs';
import { newEntryId } from './storage.mjs';

/**
 * An administrator's statement that a current backup of this database exists, taken by other
 * means, for installations where Classifarr cannot run its own backup, or where it does not
 * finish or keeps failing.
 *
 * Stored in the `pre_contract_dump` work row (status `complete`, evidence `attestation`), not
 * in the backup directory: the installations that need an attestation are often the ones
 * where that directory cannot be created, and upgrade maintenance keeps its logs off the
 * database, so the container log line is the log record and the row is the durable one. A
 * contract reads it from the row and checks it exactly as it checks a dump manifest (same
 * identity and freshness rules) through `attestationFromWorkRow` and
 * `isAttestationValidForContract`. It is bound to one contract: the pending file
 * (`heldBefore`, the row's key) and the ledger digest it was given for. A database restore
 * that removes the row also changes the ledger, so the attestation would no longer apply.
 */

/** What the administrator types to confirm. Compared exactly. */
export const ATTESTATION_CONFIRMATION = 'I HAVE A BACKUP';

export function isAttestationConfirmation(value) {
  return value === ATTESTATION_CONFIRMATION;
}

/** A new attestation record for `identity`. Throws when a field is out of contract. */
export function newPreContractAttestation({ identity, user, unavailableReason, buildRevision, now = () => new Date() }) {
  const at = now();
  return buildAttestation({
    attestationId: newEntryId('pca', at), createdAt: at.toISOString(), heldBefore: identity.heldBefore,
    ledgerDigest: identity.ledgerDigest, ledgerCount: identity.ledgerCount, buildRevision,
    attestedBy: { userId: String(user.userId).slice(0, 64), username: String(user.username ?? '').slice(0, 64) },
    unavailableReason,
  });
}

/** The fields an attestation keeps in the work row's `resume_after`. */
export function attestationRowFields(attestation) {
  return {
    evidence: 'attestation', attestationId: attestation.attestationId, attestedAt: attestation.createdAt,
    attestedBy: { userId: attestation.attestedBy.userId, username: attestation.attestedBy.username },
    unavailableReason: attestation.unavailableReason, buildRevision: attestation.buildRevision,
  };
}

/**
 * The attestation saved in a presented `pre_contract_dump` row, or null when the row holds
 * none or it does not parse. Check it with `isAttestationValidForContract`.
 */
export function attestationFromWorkRow(row) {
  if (!row || row.status !== 'complete' || row.evidence !== 'attestation' || !row.attestedBy) return null;
  return parseAttestation({
    contract: PRE_CONTRACT_ATTESTATION_CONTRACT, attestationId: row.attestationId, createdAt: row.attestedAt,
    heldBefore: row.workKey, ledgerDigest: row.ledgerDigest, ledgerCount: row.ledgerCount, buildRevision: row.buildRevision,
    attestedBy: { ...row.attestedBy }, unavailableReason: row.unavailableReason, statement: ATTESTATION_STATEMENT,
  });
}
