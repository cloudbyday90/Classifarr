/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { UPGRADE_REASON_COPY, describeUpgradeReason } from './upgradeMaintenancePresentation'

/**
 * Fixed copy for each saved reason of the upgrade backup. The server stores only these ids;
 * a server test compares the id set. No tool output, paths or connection details.
 */
export const UPGRADE_BACKUP_REASON_COPY = Object.freeze({
  platform_unsupported: 'Classifarr can take its own backup only when it runs from its Linux container image.',
  pg_dump_missing: 'The PostgreSQL backup tools are missing from this installation.',
  pg_dump_older_than_server: 'The PostgreSQL backup tools in this installation are older than the database server, so they cannot back it up.',
  role_cannot_read_all_tables: 'The database account Classifarr uses cannot read every table, so a complete backup is not possible.',
  connection_unsupported: 'The database connection uses settings the backup tools cannot use, such as an encrypted connection.',
  storage_unavailable: 'The backup folder cannot be created, or it is not private to Classifarr.',
  space_insufficient: 'There is not enough free disk space for the backup. It starts on its own once enough space is free.',
  storage_full: 'Two upgrade backups are already kept, and the oldest belongs to an update that has not yet run normally for 14 days.',
  no_space_left: 'The disk filled up while the backup was being written, and the partial backup was removed. Free disk space, then select Retry.',
  dump_timeout: 'The backup did not finish within its time limit. It was stopped and the partial backup was removed.',
  dump_failed: 'The backup tool stopped with an error.',
  dump_interrupted: 'The backup was interrupted, for example by a restart.',
  verify_list_failed: 'The finished backup could not be read back.',
  verify_table_count_mismatch: 'The finished backup does not contain every table.',
  verify_read_failed: 'The finished backup could not be read in full.',
  storage_write_failed: 'The backup could not be saved to the backup folder.',
  cancelled_by_administrator: 'An administrator cancelled the backup.',
})

const UNAVAILABLE_REASONS = new Set(['platform_unsupported', 'pg_dump_missing', 'pg_dump_older_than_server',
  'role_cannot_read_all_tables', 'connection_unsupported', 'storage_unavailable'])

const STANDARD_LOCATION = '/app/data/schema-upgrade-backups'
const ATTESTATION_STATEMENT = 'I have a current backup of this database taken by other means.'
const DELETE_CONSEQUENCE = 'After it is deleted, you can no longer restore the database to how it was before that earlier update.'

const UNITS = ['bytes', 'KiB', 'MiB', 'GiB', 'TiB']
const count = value => (Number.isSafeInteger(value) && value >= 0 ? value : null)

/** 1536 → "1.5 KiB". */
export function formatBytes(value) {
  let amount = count(value)
  if (amount === null) return ''
  let unit = 0
  while (amount >= 1024 && unit < UNITS.length - 1) { amount /= 1024; unit += 1 }
  return unit === 0 ? `${amount} bytes` : `${amount.toFixed(amount < 10 ? 1 : 0)} ${UNITS[unit]}`
}

function formatDuration(ms) {
  const seconds = count(ms) === null ? null : Math.round(ms / 1000)
  if (seconds === null) return ''
  if (seconds < 60) return `${seconds} s`
  const minutes = Math.floor(seconds / 60)
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`
}

function formatTime(value) {
  const date = typeof value === 'string' ? new Date(value) : null
  return date && !Number.isNaN(date.getTime()) ? date.toLocaleString() : ''
}

export const describeUpgradeBackupReason = id => (Object.hasOwn(UPGRADE_BACKUP_REASON_COPY, id) ? UPGRADE_BACKUP_REASON_COPY[id] : '')

function progressLine(backup) {
  const written = formatBytes(backup.bytesWritten)
  const size = formatBytes(backup.databaseBytes)
  if (backup.status === 'running' && backup.phase === 'verify') {
    return `Checking the finished backup${written ? ` (${written})` : ''}: its table of contents, a full read-through and its checksum.`
  }
  if (backup.status === 'running') {
    const elapsed = formatDuration(backup.elapsedMs)
    const limit = formatDuration(backup.timeLimitMs)
    const parts = [`Writing the backup: ${written || '0 bytes'} so far${size ? ` (the database uses ${size})` : ''}.`]
    if (elapsed) parts.push(`Running for ${elapsed}.`)
    if (limit) parts.push(`It is stopped if it takes longer than ${limit}.`)
    return parts.join(' ')
  }
  if (backup.status === 'pending' && backup.nextAttemptAt) {
    return `Attempt ${backup.attempts} of ${backup.maxAttempts} did not complete. Classifarr tries again at ${formatTime(backup.nextAttemptAt)}.`
  }
  if (backup.status === 'pending') return 'The backup starts automatically at the next check.'
  if (backup.status === 'complete' && backup.attestation) {
    const who = backup.attestation.username || 'An administrator'
    return `${who} confirmed a backup taken by other means at ${formatTime(backup.attestation.attestedAt)}. `
      + `This confirmation applies to this update only and expires after ${backup.freshnessMinutes} minutes.`
  }
  if (backup.status === 'complete' || backup.evidence) {
    return `A verified backup${written ? ` of ${written}` : ''} was saved${backup.evidence?.createdAt ? ` at ${formatTime(backup.evidence.createdAt)}` : ''}.`
  }
  return ''
}

/**
 * Everything the upgrade page shows about the backup, or null when no update needs one.
 * `backup` is the status route's `backup` object.
 */
export function describeUpgradeBackup(backup) {
  if (!backup || typeof backup !== 'object') return null
  const reasonId = typeof backup.reasonId === 'string' ? backup.reasonId : null
  const needed = formatBytes(backup.neededBytes)
  const available = formatBytes(backup.availableBytes)
  const location = typeof backup.location === 'string' ? backup.location : ''
  const oldest = backup.oldest && typeof backup.oldest === 'object' ? backup.oldest : null
  return {
    progress: progressLine(backup),
    reason: reasonId && backup.status !== 'complete' ? describeUpgradeBackupReason(reasonId) : '',
    space: reasonId === 'space_insufficient' && needed && available
      ? `The backup needs ${needed} of free disk space; ${available} is free now.` : '',
    location: location
      ? `Classifarr saves upgrade backups in ${location}.${location === STANDARD_LOCATION
        ? ' In the standard setup this is the schema-upgrade-backups folder inside the data folder you mapped for Classifarr.' : ''} Backups are not encrypted, so keep that folder private. Classifarr keeps at most two.`
      : '',
    attestationHelp: `${UNAVAILABLE_REASONS.has(reasonId) ? 'Fix the cause above and Classifarr checks again on its own' : 'Select Retry to try again'}, or confirm below that you have a current backup of this database taken another way.`,
    storageFull: backup.status === 'failed' && reasonId === 'storage_full' && oldest
      ? {
          dumpId: oldest.dumpId,
          description: `Oldest upgrade backup: saved ${formatTime(oldest.createdAt)}, before the update ${oldest.heldBefore}, ${formatBytes(oldest.bytes)}.`,
          consequence: DELETE_CONSEQUENCE,
        }
      : null,
    attestationStatement: ATTESTATION_STATEMENT,
    confirmationPhrase: typeof backup.confirmationPhrase === 'string' ? backup.confirmationPhrase : '',
    attestationNote: `Classifarr records your account and the time in its log. The confirmation applies to this update only and expires after ${count(backup.freshnessMinutes) ?? 60} minutes if the update has not run by then.`,
  }
}

/** The status route's `lastError`: a held-update reason or a backup reason. */
export function describeUpgradeLastError(error) {
  const id = error?.reasonId
  if (typeof id !== 'string') return ''
  if (Object.hasOwn(UPGRADE_REASON_COPY, id)) return describeUpgradeReason(id)
  return describeUpgradeBackupReason(id) || describeUpgradeReason(id)
}

/** Copy for a refused backup action, from the server's fixed code. */
export function describeUpgradeBackupActionError(error) {
  const status = error?.response?.status
  const code = error?.response?.data?.code
  if (code === 'UPGRADE_WORK_REVISION_CONFLICT') return 'The backup changed since it was shown. The page is refreshed; try again if it still applies.'
  if (code === 'UPGRADE_WORK_NOT_FOUND') return 'This backup is no longer needed. The page is refreshed.'
  if (code === 'UPGRADE_WORK_ACTION_UNAVAILABLE') return 'This action is not available right now. The page is refreshed.'
  if (code === 'UPGRADE_BACKUP_CONFIRMATION_REQUIRED') return 'Type the confirmation phrase exactly as shown.'
  if (status === 403) return 'Administrator access is required to change the upgrade backup.'
  if (status === 429) return 'Too many changes in a short time. Wait a minute and try again.'
  return 'The change could not be saved. Try again.'
}

const ACTION_DONE = Object.freeze({
  cancel: 'The backup was cancelled. The update stays held until an administrator selects Retry.',
  retry: 'The backup starts again now.',
  delete_oldest: 'The oldest upgrade backup was deleted. The new backup starts now.',
  attest: 'Your confirmation was saved. The update continues if nothing else holds it.',
})

/** Copy after an accepted backup action. */
export function describeUpgradeBackupActionResult(action, result) {
  if (result?.changed !== true) return 'Nothing changed: the backup was already in that state.'
  return ACTION_DONE[action] ?? 'Saved.'
}
