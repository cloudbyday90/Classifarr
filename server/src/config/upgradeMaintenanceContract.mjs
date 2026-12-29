/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

// Upgrade maintenance mode: the fixed vocabulary shared by the migration runner's held
// outcome, the supervisor, the upgrade server and saved migration diagnostics.
// This module imports nothing, so every boundary can load it before anything else.

/** Closed set of held-upgrade reasons. Fixed, non-sensitive strings. */
export const UPGRADE_HOLD_REASONS = Object.freeze([
  'postgres_version_unsupported',
  'reconcile_incomplete',
  'reconcile_paused',
  'dump_required',
  'dump_unverified',
  'dump_stale',
  'dump_unavailable',
  'dump_space_insufficient',
  'dump_storage_full',
  'dump_timeout',
  'dump_failed',
  'dump_cancelled',
  'contract_precondition_failed',
  'contract_attempt_failed',
  'operator_confirmation_required',
  'restore_requested',
]);

/** Fixed operator copy per reason. No commands, versions, paths or row values. */
export const UPGRADE_HOLD_REASON_COPY = Object.freeze({
  postgres_version_unsupported: 'PostgreSQL 18 or newer is required. Embedded installs upgrade automatically; for an external server, upgrade PostgreSQL and restart Classifarr.',
  reconcile_incomplete: 'Classifarr is still preparing existing records for this upgrade. This continues automatically.',
  reconcile_paused: 'An administrator paused the preparation of existing records. The update stays held until an administrator resumes it.',
  dump_required: 'A verified database backup is required before this upgrade continues. Classifarr creates it automatically.',
  dump_unverified: 'The database backup for this upgrade could not be verified. The upgrade waits until a verified backup exists.',
  dump_stale: 'The database backup for this upgrade is no longer current. A new backup is required before the upgrade continues.',
  dump_unavailable: 'Classifarr cannot create its own database backup on this installation. An administrator can confirm a backup taken by other means, or fix the cause shown on this page.',
  dump_space_insufficient: 'There is not enough free disk space for the database backup this upgrade needs. This page shows how much space to free and whether a retry is needed.',
  dump_storage_full: 'Classifarr already keeps two upgrade backups, and the oldest cannot be removed automatically yet. An administrator can delete it.',
  dump_timeout: 'The database backup for this upgrade did not finish within its time limit. An administrator can retry it, or confirm a current backup taken another way.',
  dump_failed: 'The database backup for this upgrade did not complete after repeated attempts. An administrator can retry it, or confirm a current backup taken another way.',
  dump_cancelled: 'An administrator cancelled the database backup. The update stays held until an administrator retries it.',
  contract_precondition_failed: 'A final check found records that still need preparation. Classifarr prepares them before trying again.',
  contract_attempt_failed: 'The upgrade step did not complete and was rolled back, so the database is unchanged. The saved migration report has details.',
  operator_confirmation_required: 'An administrator must confirm before this upgrade continues.',
  restore_requested: 'An administrator asked to restore the database backup taken before an update. Classifarr restores it here; normal features stay off until the restore finishes or is cancelled.',
});

/** Schema maintenance child: the upgrade is held. Distinct from 75 (busy) and 78 (restore verification). */
export const SCHEMA_MAINTENANCE_HELD_EXIT = 77;

/** Upgrade maintenance process: every held reason is cleared; run schema maintenance again. */
export const UPGRADE_READY_EXIT = 79;

/**
 * Normal runtime: an administrator saved a pre-update backup restore request and confirmed the
 * restart. The process ends with this code after a graceful shutdown. Supervised, the
 * supervisor ends the container non-zero, so that its restart policy starts it again, and leaves
 * no note about an unexpected stop; unsupervised, whatever started the process starts it again. On the
 * next start schema maintenance sees the open request and holds with `restore_requested`
 * (exit 77 or the in-process hold), so upgrade maintenance runs the restore before normal
 * bootstrap. Not used by any other process; distinct from 75-79 and the image index worker's 67-83.
 */
export const UPGRADE_RESTORE_RESTART_EXIT = 84;

export function isUpgradeHoldReason(value) {
  return typeof value === 'string' && UPGRADE_HOLD_REASONS.includes(value);
}

/**
 * Accepts a runner/maintenance result or an error carrying `outcome`. Returns a frozen
 * `{ status: 'held', heldBefore, reasons }` only for a well-formed hold, otherwise null.
 */
export function readHeldOutcome(value) {
  let outcome;
  try { outcome = value?.status === 'held' ? value : value?.outcome; } catch { return null; }
  if (outcome?.status !== 'held' || !Array.isArray(outcome.reasons) || outcome.reasons.length === 0
    || !outcome.reasons.every(isUpgradeHoldReason)
    || (outcome.heldBefore !== null && typeof outcome.heldBefore !== 'string')) return null;
  return Object.freeze({ status: 'held', heldBefore: outcome.heldBefore,
    reasons: Object.freeze([...new Set(outcome.reasons)]) });
}

/** Normal runtime must never start on a held schema. */
export class SchemaMaintenanceHeldError extends Error {
  constructor(outcome) {
    super('schema_maintenance_held');
    this.name = 'SchemaMaintenanceHeldError';
    this.outcome = outcome;
  }
}
