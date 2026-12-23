/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

/**
 * Fixed reason ids of the pre-update backup restore. Saved in the `pre_contract_restore` work
 * row and shown with fixed copy; no SQL text, tool output or path ever reaches the page.
 */

/** Why the restore cannot be offered on this installation right now. */
export const RESTORE_UNAVAILABLE_REASONS = Object.freeze([
  'platform_unsupported',
  'pg_dump_missing',
  'pg_dump_older_than_server',
  'connection_unsupported',
  'role_cannot_replace_database',
  'database_outside_public',
  'schema_maintenance_external',
  'storage_unavailable',
  'restore_check_failed',
]);

/** The backup itself is not a usable restore source. Retry does not help; the backup is marked unusable. */
export const RESTORE_UNUSABLE_REASONS = Object.freeze([
  'manifest_invalid',
  'unverified',
  'file_missing',
  'length_mismatch',
  'hash_mismatch',
  'list_failed',
  'table_count_mismatch',
  'update_not_packaged',
]);

/** The restore ran or was about to and did not complete; the database is unchanged and Retry is offered. */
export const RESTORE_RUN_REASONS = Object.freeze([
  'space_insufficient',
  'restore_failed',
  'restore_timeout',
  'restore_interrupted',
  'restore_busy',
  'cancelled_by_administrator',
  'restore_outcome_unknown',
  'records_not_saved',
]);

const ALL = new Set([...RESTORE_UNAVAILABLE_REASONS, ...RESTORE_UNUSABLE_REASONS, ...RESTORE_RUN_REASONS]);

export const isRestoreReason = value => typeof value === 'string' && ALL.has(value);
export const isRestoreUnusableReason = value => RESTORE_UNUSABLE_REASONS.includes(value);

/** A restore failure with a fixed reason id only. */
export class PreContractRestoreError extends Error {
  constructor(reasonId) {
    super(isRestoreReason(reasonId) ? reasonId : 'restore_failed');
    this.name = 'PreContractRestoreError';
    this.reasonId = isRestoreReason(reasonId) ? reasonId : 'restore_failed';
  }
}
