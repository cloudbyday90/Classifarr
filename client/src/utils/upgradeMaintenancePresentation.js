/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { getPostgresVersionPresentation } from './postgresVersionPresentation'

/**
 * Fixed copy per held-update reason. Identical to the server's reason copy; a server
 * test compares the two. No commands, versions, paths or row values.
 */
export const UPGRADE_REASON_COPY = Object.freeze({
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
})

const UNKNOWN_REASON = 'Classifarr is waiting for a condition this page does not recognize. Reload the page to load the current version.'

const STEP_LABELS = Object.freeze({
  reconcile: 'Prepare existing records',
  backup: 'Back up the database',
  verify: 'Verify the backup',
  apply: 'Apply the update',
})

const STEP_STATUS_LABELS = Object.freeze({
  pending: 'Not started',
  running: 'Running',
  paused: 'Paused',
  complete: 'Done',
  failed: 'Failed',
  cancelled: 'Cancelled',
})

const ACTION_LABELS = Object.freeze({
  cancel: 'Cancel backup',
  retry: 'Retry',
  delete_oldest: 'Delete oldest upgrade backup',
  attest: 'Confirm a backup taken by other means',
  cancel_apply: 'Cancel applying the update',
  retry_apply: 'Retry the update',
})

const ACTION_UNAVAILABLE_COPY = Object.freeze({
  nothing_running: 'Nothing is running that can be cancelled.',
  nothing_to_retry: 'Nothing has failed that can be retried.',
  storage_not_full: 'Upgrade backup storage is not full.',
  backup_possible: 'Classifarr can create its own backup on this installation.',
  apply_not_waiting: 'The update is not waiting to be applied automatically.',
  apply_nothing_to_retry: 'The update has not failed and was not cancelled.',
})

const RERUN_COPY = Object.freeze({
  supervisor: 'When nothing holds the update any more, Classifarr applies it and then starts normally on its own.',
  restart: 'When nothing holds the update any more, Classifarr stops so the update can continue at its next start. If your setup does not restart Classifarr automatically, start it again.',
})

/** Signed-out and signed-in views both use the fixed copy; only a signed-in view passes server detail. */
export function describeUpgradeReason(reason) {
  const id = typeof reason === 'string' ? reason : reason?.id
  if (id === 'postgres_version_unsupported' && typeof reason === 'object') {
    const version = getPostgresVersionPresentation(reason.postgres)
    if (version.known && version.unsupported) return version.message
  }
  return Object.hasOwn(UPGRADE_REASON_COPY, id) ? UPGRADE_REASON_COPY[id] : UNKNOWN_REASON
}

export function describeUpgradeStep(step) {
  const done = Number.isSafeInteger(step?.progress?.done) ? step.progress.done : null
  const total = Number.isSafeInteger(step?.progress?.total) ? step.progress.total : null
  return {
    id: step?.id,
    label: STEP_LABELS[step?.id] ?? 'Upgrade step',
    status: STEP_STATUS_LABELS[step?.status] ?? 'Unknown',
    progress: done !== null && total !== null && total > 0 ? `${done} of ${total}` : '',
  }
}

export function describeUpgradeAction(action) {
  return {
    id: action?.id,
    label: ACTION_LABELS[action?.id] ?? 'Action',
    available: action?.available === true,
    explanation: ACTION_UNAVAILABLE_COPY[action?.unavailableReason] ?? 'This action is not available right now.',
  }
}

export function describeUpgradeRerun(rerun) {
  return RERUN_COPY[rerun] ?? RERUN_COPY.restart
}
