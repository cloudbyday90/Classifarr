/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
// Which pre-contract backups are kept. Pure; the caller reads manifests and the ledger.

/** At most this many verified backups are kept. */
export const MAX_KEPT_PRE_CONTRACT_DUMPS = 2;
/** A backup can be removed automatically once its update was applied this long ago. */
export const PRE_CONTRACT_DUMP_SOAK_DAYS = 14;

const sameIdentity = (dump, identity) => dump.heldBefore === identity.heldBefore && dump.ledgerDigest === identity.ledgerDigest;
const byAge = (a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt);

/**
 * Admission of a new backup for `identity`.
 *
 * - Older backups for the same update are not valid evidence (or no new backup would be
 *   taken). They are replaced once the new backup is verified and do not count.
 * - While two other backups are kept, the oldest is removed first, but only when its update
 *   has been applied and has run for the soak period (`soaked` holds those file names).
 *   Otherwise the backup is refused with `storage_full`, naming that oldest backup, and an
 *   administrator may delete it.
 *
 * A backup for the update about to run is never removed here, so the evidence a pending
 * contract needs is never deleted.
 */
export function planDumpRetention({ dumps, identity, soaked = new Set() }) {
  const superseded = dumps.filter(dump => sameIdentity(dump, identity));
  const others = dumps.filter(dump => !sameIdentity(dump, identity)).sort(byAge);
  const deleteBeforeStart = [];
  while (others.length >= MAX_KEPT_PRE_CONTRACT_DUMPS) {
    const oldest = others[0];
    if (!soaked.has(oldest.heldBefore)) {
      return Object.freeze({ admit: false, reason: 'storage_full', oldest, deleteBeforeStart: Object.freeze([]),
        supersededAfterSuccess: Object.freeze([]) });
    }
    deleteBeforeStart.push(others.shift());
  }
  return Object.freeze({ admit: true, reason: null, oldest: null, deleteBeforeStart: Object.freeze(deleteBeforeStart),
    supersededAfterSuccess: Object.freeze(superseded) });
}

/**
 * The backup an administrator's "Delete oldest upgrade backup" removes: the oldest one that
 * belongs to a different update than the one about to run. Never the pending update's own.
 */
export function oldestDeletableByAdministrator({ dumps, identity }) {
  return dumps.filter(dump => !sameIdentity(dump, identity)).sort(byAge)[0] ?? null;
}
