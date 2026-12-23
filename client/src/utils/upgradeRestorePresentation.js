/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { formatBytes } from './upgradeBackupPresentation'

/**
 * Fixed copy for each saved reason of the pre-update backup restore. The server stores only
 * these ids; a server test compares the id set. No tool output, paths or connection details.
 */
export const UPGRADE_RESTORE_REASON_COPY = Object.freeze({
  platform_unsupported: 'Classifarr can restore its own backup only when it runs from its Linux container image.',
  pg_dump_missing: 'The PostgreSQL tools needed for a restore are missing from this installation.',
  pg_dump_older_than_server: 'The PostgreSQL tools in this installation are older than the database server, so they cannot restore to it.',
  connection_unsupported: 'The database connection uses settings the restore tools cannot use, such as an encrypted connection.',
  role_cannot_replace_database: 'The database account Classifarr uses is not allowed to replace the whole database, as in installations with a separate, restricted runtime account. Restore the backup with your database administrator instead.',
  database_outside_public: 'The database holds objects outside the area Classifarr manages, so replacing it could leave them behind or break them.',
  schema_maintenance_external: 'Database updates on this installation are applied by a separate maintenance process, so Classifarr cannot restore the backup itself.',
  storage_unavailable: 'The backup folder cannot be read, or it is not private to Classifarr.',
  restore_check_failed: 'Classifarr could not check whether the backup can be restored. It checks again shortly.',
  manifest_invalid: 'The description saved with the backup is missing or damaged, so the backup cannot be restored.',
  unverified: 'The backup was never fully verified, so it cannot be restored.',
  file_missing: 'The backup file is missing.',
  length_mismatch: 'The backup file no longer has the size recorded when it was taken.',
  hash_mismatch: 'The backup file has changed since it was taken.',
  list_failed: 'The backup file could not be read back.',
  table_count_mismatch: 'The backup file does not contain every table it was taken with.',
  update_not_packaged: 'This version of Classifarr does not include the update this backup was taken for.',
  space_insufficient: 'There was not enough free disk space for the restore, so it did not start and the database is unchanged. Free disk space, then restore the backup again.',
  restore_failed: 'The restore stopped with an error and was rolled back, so the database is unchanged.',
  restore_timeout: 'The restore did not finish within its time limit and was rolled back, so the database is unchanged.',
  restore_interrupted: 'The restore was interrupted, for example by a restart, and was rolled back, so the database is unchanged.',
  restore_busy: 'Another restore or maintenance task was using the database. Try again shortly.',
  cancelled_by_administrator: 'An administrator cancelled the restore. The database is unchanged.',
  restore_outcome_unknown: 'The restore did not take effect, so the database is unchanged.',
  records_not_saved: 'The backup was restored, but its records could not be saved.',
})

export const describeUpgradeRestoreReason = id => (Object.hasOwn(UPGRADE_RESTORE_REASON_COPY, id) ? UPGRADE_RESTORE_REASON_COPY[id] : '')

/** The ids of the restore's actions, operated in the restore section rather than listed with the others. */
export const UPGRADE_RESTORE_ACTION_IDS = Object.freeze(['start_restore', 'cancel_restore', 'retry_restore_records',
  'request_restore', 'restart_to_restore'])

const RELEASE_TAG = /^v?\d{1,4}\.\d{1,4}\.\d{1,4}(?:-[0-9A-Za-z.-]{1,40})?$/
const MIGRATION = /^[0-9A-Za-z_.-]{1,120}\.sql$/
const REVISION = /^[0-9a-f]{7,40}$/

function formatTime(value) {
  const date = typeof value === 'string' ? new Date(value) : null
  return date && !Number.isNaN(date.getTime()) ? date.toLocaleString() : ''
}

function formatDuration(ms) {
  const seconds = Number.isSafeInteger(ms) && ms >= 0 ? Math.round(ms / 1000) : null
  if (seconds === null) return ''
  if (seconds < 60) return `${seconds} s`
  const minutes = Math.floor(seconds / 60)
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`
}

const updateName = value => (typeof value === 'string' && MIGRATION.test(value) ? value : 'the update')

/**
 * Which Classifarr version matches the database after the restore: the release whose packaged
 * updates end exactly where the backup was taken (the skipped release after a skip), or, when
 * this build has no release list, the update and image revision to look for.
 */
export function describeRestoreTarget(target, heldBefore) {
  const update = updateName(target?.heldBefore ?? heldBefore)
  const release = typeof target?.release === 'string' && RELEASE_TAG.test(target.release) ? target.release : ''
  if (release) return `Classifarr ${release} matches the restored database.`
  const revision = typeof target?.buildRevision === 'string' && REVISION.test(target.buildRevision)
    ? ` The backup was taken by the build with revision ${target.buildRevision.slice(0, 12)}.` : ''
  if (target?.mapAvailable === false) {
    return `This build does not list its releases. Use the Classifarr release that came before the one that added ${update}.${revision}`
  }
  return `No published release ends exactly where this backup was taken. Use the Classifarr release that came before the one that added ${update}.${revision}`
}

/** How much free space the restore needs, when there is too little or Classifarr cannot see it. */
function describeSpace(space) {
  const needed = formatBytes(space?.neededBytes)
  if (!needed) return ''
  if (space.availableBytes === null) {
    return `Classifarr cannot see the free disk space of this database server. Before you restore, make sure at least ${needed} is free there.`
  }
  if (!Number.isSafeInteger(space.availableBytes) || space.availableBytes >= space.neededBytes) return ''
  return `The restore needs ${needed} of free disk space for the database; ${formatBytes(space.availableBytes)} is free now. Free disk space first.`
}

/**
 * What the administrator confirms for one kept backup: when it was taken, its size, the update
 * it was taken before, what is lost, the version to run afterwards, and the space it needs.
 */
export function describeRestoreCandidate(candidate) {
  if (!candidate || typeof candidate.dumpId !== 'string') return null
  const taken = formatTime(candidate.createdAt)
  const size = formatBytes(candidate.bytes)
  const update = updateName(candidate.heldBefore)
  const applied = formatTime(candidate.appliedAt)
  return {
    dumpId: candidate.dumpId,
    shortId: typeof candidate.shortId === 'string' ? candidate.shortId : candidate.dumpId.slice(-8),
    revision: Number.isSafeInteger(candidate.revision) ? candidate.revision : 0,
    summary: `Backup taken${taken ? ` ${taken}` : ''}${size ? `, ${size}` : ''}, before ${update}${applied ? ` (applied ${applied})` : ''}.`,
    loss: `Everything Classifarr saved after this backup was taken${taken ? ` (${taken})` : ''} is replaced: classifications, `
      + 'history, settings and every other change since then. This cannot be undone.',
    target: describeRestoreTarget(candidate.target, candidate.heldBefore),
    space: describeSpace(candidate.space),
  }
}

const REQUEST_STATUS = Object.freeze({
  pending: 'Restore requested',
  running: 'Restoring',
  failed: 'The last restore attempt did not complete',
  cancelled: 'Cancelled',
  complete: 'Restored',
})

/** The saved request: its state, who asked, and why it stopped when it did. */
export function describeRestoreRequest(request) {
  if (!request || typeof request.workKey !== 'string') return null
  const who = typeof request.requestedBy === 'string' && request.requestedBy ? request.requestedBy : 'An administrator'
  const at = formatTime(request.requestedAt)
  return {
    status: REQUEST_STATUS[request.status] ?? REQUEST_STATUS.failed,
    requested: `${who} asked for this restore${at ? ` at ${at}` : ''}.`,
    reason: describeUpgradeRestoreReason(request.reasonId),
    unusable: request.unusable === true,
  }
}

/** The restore in progress: its step, time used and the limit. */
export function describeRestoreRunning(running) {
  if (!running) return ''
  const elapsed = formatDuration(running.elapsedMs)
  const limit = formatDuration(running.timeLimitMs)
  if (running.phase === 'verify') return `Checking the backup file again before anything is changed${elapsed ? ` (${elapsed})` : ''}.`
  if (running.phase === 'records') return 'The backup was restored. Saving its records.'
  return `Replacing the database with the backup in one step${elapsed ? `: running for ${elapsed}` : ''}.`
    + `${limit ? ` It is stopped and rolled back if it takes longer than ${limit}.` : ''}`
}

/** After a restore: what happened and what to do next. */
export function describeRestoreResult(result) {
  if (!result || typeof result.dumpId !== 'string') return null
  const update = updateName(result.heldBefore)
  if (result.outcome === 'unknown') {
    return {
      status: 'Classifarr could not confirm whether the restore finished. Select Check again; nothing else runs until it is confirmed.',
      guidance: '',
    }
  }
  const records = result.recordsSaved === false
    ? ' Its records could not be saved yet; select Save the restore records again.' : ''
  return {
    status: `The database was restored to how it was before ${update}.${records}`,
    guidance: `${describeRestoreTarget(result.target, result.heldBefore)} To run it, start that version of Classifarr instead of this one. `
      + `If you keep this version, ${update} stays held until an administrator selects Retry the update.`,
  }
}

/** Copy for a refused restore action, from the server's fixed code. */
export function describeRestoreActionError(error) {
  const status = error?.response?.status
  const code = error?.response?.data?.code
  if (code === 'UPGRADE_RESTORE_CONFIRMATION_REQUIRED') return 'Type the backup\'s short id exactly as shown.'
  if (code === 'UPGRADE_RESTORE_SPACE_INSUFFICIENT') return 'There is not enough free disk space to restore this backup. Free disk space, then try again.'
  if (code === 'UPGRADE_WORK_REVISION_CONFLICT') return 'The restore changed since it was shown. The page is refreshed; check it and try again.'
  if (code === 'UPGRADE_WORK_NOT_FOUND') return 'This backup cannot be restored here any more. The page is refreshed.'
  if (code === 'UPGRADE_WORK_ACTION_UNAVAILABLE') return 'This action is not available right now. The page is refreshed.'
  if (status === 403) return 'Administrator access is required to restore a backup.'
  if (status === 429) return 'Too many changes in a short time. Wait a minute and try again.'
  return 'The change could not be saved. Try again.'
}

const ACTION_DONE = Object.freeze({
  start_restore: 'The restore started. Sign-in is paused while it runs; this page shows its progress.',
  cancel_restore: 'Cancelled. The database is unchanged.',
  retry_restore_records: 'Checked again.',
  request_restore: 'The restore is requested. Restart Classifarr to run it.',
  restart_to_restore: 'Classifarr is restarting to restore the backup. This page cannot follow it; open Classifarr again in a minute to see the restore.',
})

/** Copy after an accepted restore action. */
export function describeRestoreActionResult(action, result) {
  if (result?.changed !== true) return 'Nothing changed: the restore was already in that state.'
  return ACTION_DONE[action] ?? 'Saved.'
}
