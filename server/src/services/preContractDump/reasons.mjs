/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
// Fixed reasons of the pre-contract backup and the hold each one produces. Imports nothing.
// The work row stores only these ids; the upgrade page has fixed copy for each, and a server
// test compares the two sets. No tool output, path or connection detail is ever stored.

/** The backup tools cannot run on this installation. The administrator may attest instead. */
export const DUMP_UNAVAILABLE_REASONS = Object.freeze([
  'platform_unsupported',
  'pg_dump_missing',
  'pg_dump_older_than_server',
  'role_cannot_read_all_tables',
  'connection_unsupported',
  'storage_unavailable',
]);

/** Conditions checked before every attempt and again on every check; clearing them resumes on its own. */
export const DUMP_PRECONDITION_REASONS = Object.freeze([
  ...DUMP_UNAVAILABLE_REASONS,
  'space_insufficient',
  'storage_full',
]);

/** Failed attempts retried automatically, at most three times, with backoff. */
export const DUMP_TRANSIENT_REASONS = Object.freeze([
  'dump_failed',
  'dump_interrupted',
  'verify_list_failed',
  'verify_table_count_mismatch',
  'verify_read_failed',
  'storage_write_failed',
]);

/**
 * A backup saved as `failed` with one of these may be replaced by the administrator's own: the
 * tools cannot run here, it did not finish in time, or it still failed after the automatic
 * retries (a transient reason is only saved as `failed` once they are used up).
 */
const DUMP_ATTESTABLE_REASONS = new Set([...DUMP_UNAVAILABLE_REASONS, 'dump_timeout', ...DUMP_TRANSIENT_REASONS]);

const VERIFY_REASONS = new Set(['verify_list_failed', 'verify_table_count_mismatch', 'verify_read_failed']);

/** Every reason a `pre_contract_dump` work row may carry. */
export const PRE_CONTRACT_DUMP_REASONS = Object.freeze([
  ...DUMP_PRECONDITION_REASONS,
  'no_space_left',
  'dump_timeout',
  ...DUMP_TRANSIENT_REASONS,
  'cancelled_by_administrator',
]);

/** Attempts in a row before the work waits for an administrator: the first plus three retries. */
export const MAX_DUMP_ATTEMPTS = 4;
/** Wait before automatic retry n (1-based). */
export const DUMP_RETRY_BACKOFF_MS = Object.freeze([60_000, 120_000, 240_000]);

export const isDumpReason = value => typeof value === 'string' && PRE_CONTRACT_DUMP_REASONS.includes(value);
export const isDumpUnavailableReason = value => DUMP_UNAVAILABLE_REASONS.includes(value);
export const isDumpPreconditionReason = value => DUMP_PRECONDITION_REASONS.includes(value);
export const isDumpAttestableReason = value => DUMP_ATTESTABLE_REASONS.has(value);
export const isDumpTransientReason = value => DUMP_TRANSIENT_REASONS.includes(value);

/** Hold reasons that belong to the backup. While only these hold an update, the backup may run. */
export const DUMP_HOLD_REASONS = Object.freeze([
  'dump_required', 'dump_unverified', 'dump_stale', 'dump_unavailable', 'dump_space_insufficient',
  'dump_storage_full', 'dump_timeout', 'dump_failed', 'dump_cancelled',
]);

/** A failure that a work row or job reports by fixed id only. */
export class PreContractDumpError extends Error {
  constructor(reasonId, details = {}) {
    super(reasonId);
    this.name = 'PreContractDumpError';
    this.reasonId = isDumpReason(reasonId) ? reasonId : 'dump_failed';
    this.details = Object.freeze({ ...details });
  }
}

/**
 * The one hold reason for a pending update that needs a backup, from the evidence on disk
 * (authoritative) and the saved work row (explanation only). `row` is a presented work row
 * for the same identity, or null. Valid evidence never holds.
 */
export function dumpHoldReason({ evidenceStatus, row }) {
  if (evidenceStatus === 'valid') return null;
  const reason = row?.reasonId ?? null;
  if (row?.status === 'cancelled') return 'dump_cancelled';
  if (row?.status === 'failed') {
    if (isDumpUnavailableReason(reason)) return 'dump_unavailable';
    if (reason === 'space_insufficient' || reason === 'no_space_left') return 'dump_space_insufficient';
    if (reason === 'storage_full') return 'dump_storage_full';
    if (reason === 'dump_timeout') return 'dump_timeout';
    if (VERIFY_REASONS.has(reason)) return 'dump_unverified';
    return 'dump_failed';
  }
  // Pending (possibly waiting to retry) or running.
  if (row?.status === 'pending' && VERIFY_REASONS.has(reason)) return 'dump_unverified';
  return evidenceStatus === 'stale' ? 'dump_stale' : 'dump_required';
}
