/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
// Fixed vocabulary of the upgrade readiness card. Imports nothing. The saved rows store only
// these ids; the System page has fixed copy for each, and a server test compares the sets.
// No SQL, tool output, path or error text is ever stored or sent.

/** Every check the card lists, in display order. */
export const UPGRADE_READINESS_CHECKS = Object.freeze([
  'postgres_version', 'backup_tools', 'table_access', 'free_space', 'reconcile', 'last_backup', 'backup_rehearsal',
]);

/** `blocked` stops a future update; `notice` needs a look; `info` is for reference; `unknown` is not checked yet. */
export const UPGRADE_READINESS_STATES = Object.freeze(['ok', 'blocked', 'notice', 'info', 'unknown']);

/** Conditions that would hold a future update: each raises the one Command Center alert. */
export const UPGRADE_READINESS_BLOCKERS = Object.freeze([
  'postgres_version_unsupported',
  'pg_dump_missing',
  'pg_dump_older_than_server',
  'role_cannot_read_all_tables',
  'space_insufficient',
]);

/** Shown on the card only. */
export const UPGRADE_READINESS_NOTICES = Object.freeze([
  'platform_unsupported',
  'connection_unsupported',
  'storage_unavailable',
  'nothing_to_prepare',
  'reconcile_complete',
  'reconcile_in_progress',
  'reconcile_needs_attention',
  'backup_never_taken',
  'rehearsal_never_run',
  'check_failed',
]);

/** Every reason a check may report. */
export const UPGRADE_READINESS_REASONS = Object.freeze([...UPGRADE_READINESS_BLOCKERS, ...UPGRADE_READINESS_NOTICES]);

/** Why a backup rehearsal did not complete. */
export const UPGRADE_REHEARSAL_REASONS = Object.freeze([
  'platform_unsupported',
  'pg_dump_missing',
  'pg_dump_older_than_server',
  'role_cannot_read_all_tables',
  'connection_unsupported',
  'storage_unavailable',
  'space_insufficient',
  'no_space_left',
  'dump_timeout',
  'dump_failed',
  'verify_list_failed',
  'verify_table_count_mismatch',
  'verify_read_failed',
  'storage_write_failed',
  'cancelled_by_administrator',
  'maintenance_active',
  'rehearsal_interrupted',
  'rehearsal_not_admitted',
  'rehearsal_check_failed',
]);

export const isReadinessReason = value => typeof value === 'string' && UPGRADE_READINESS_REASONS.includes(value);
export const isRehearsalReason = value => typeof value === 'string' && UPGRADE_REHEARSAL_REASONS.includes(value);
