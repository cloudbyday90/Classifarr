/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

/**
 * Fixed copy for the upgrade readiness card. The server sends only check ids, states, reason
 * ids and numbers; a server test compares the id sets. No SQL, tool output or error text
 * reaches the page.
 */
export const READINESS_CHECK_COPY = Object.freeze({
  postgres_version: 'PostgreSQL version',
  backup_tools: 'Backup tools',
  table_access: 'Read access to every table',
  free_space: 'Free space for an upgrade backup',
  reconcile: 'Record preparation',
  last_backup: 'Last upgrade backup',
  backup_rehearsal: 'Backup rehearsal',
})

export const READINESS_REASON_COPY = Object.freeze({
  postgres_version_unsupported: 'This database server is older than PostgreSQL 18. Future updates need PostgreSQL 18 or later; upgrade the database server before updating Classifarr.',
  pg_dump_missing: 'The backup tools are missing from this installation, so Classifarr cannot take the backup a future update needs.',
  pg_dump_older_than_server: 'The backup tools are older than the database server, so they cannot back it up. Use a Classifarr image whose backup tools match the server.',
  role_cannot_read_all_tables: 'The database account Classifarr uses cannot read every table, so a backup would be incomplete. Give it read access to every table.',
  space_insufficient: 'There is not enough free space where upgrade backups are saved. Free some space or move that location to a larger disk.',
  platform_unsupported: 'Backups can only be checked inside the Classifarr container.',
  connection_unsupported: 'The database connection uses settings the backup tools cannot use, such as TLS options. A future update will ask you to confirm a backup taken another way.',
  storage_unavailable: 'The folder for upgrade backups cannot be used. Check that it exists, is private to Classifarr and is writable.',
  nothing_to_prepare: 'Nothing to prepare.',
  reconcile_complete: 'Every area is prepared.',
  reconcile_in_progress: 'Classifarr is preparing records in the background.',
  reconcile_needs_attention: 'Preparation is paused or failed in some areas. See Upgrade preparation on this page.',
  backup_never_taken: 'No upgrade backup has been taken yet. Classifarr takes one when an update needs it.',
  rehearsal_never_run: 'Never run.',
  check_failed: 'This check could not run. Classifarr tries again at the next check.',
})

export const REHEARSAL_REASON_COPY = Object.freeze({
  platform_unsupported: 'Backups can only run inside the Classifarr container.',
  pg_dump_missing: 'The backup tools are missing from this installation.',
  pg_dump_older_than_server: 'The backup tools are older than the database server.',
  role_cannot_read_all_tables: 'The database account Classifarr uses cannot read every table.',
  connection_unsupported: 'The database connection uses settings the backup tools cannot use.',
  storage_unavailable: 'The folder for upgrade backups cannot be used.',
  space_insufficient: 'There was not enough free space to start.',
  no_space_left: 'The disk filled up during the backup. The partial file was removed.',
  dump_timeout: 'The backup took longer than its time limit and was stopped.',
  dump_failed: 'The backup did not complete.',
  verify_list_failed: 'The backup file could not be read back.',
  verify_table_count_mismatch: 'The backup file did not contain every table.',
  verify_read_failed: 'The backup file could not be read to the end.',
  storage_write_failed: 'The backup file could not be written.',
  cancelled_by_administrator: 'An administrator cancelled the rehearsal.',
  maintenance_active: 'Database maintenance or a restore was running, so the rehearsal did not start.',
  rehearsal_interrupted: 'Classifarr stopped during the rehearsal. Its file was removed.',
  rehearsal_not_admitted: 'Classifarr was too busy to start the rehearsal. Try again later.',
  rehearsal_check_failed: 'The checks before the rehearsal could not run.',
})

const STATE_LABELS = Object.freeze({ ok: 'Ready', blocked: 'Blocks updates', notice: 'Check', info: 'For reference', unknown: 'Not checked yet' })
const count = value => (Number.isSafeInteger(value) && value >= 0 ? value : null)

/** Bytes as text in binary units, such as `3.2 GiB`. */
export function formatBytes(value) {
  const bytes = count(value)
  if (bytes === null) return ''
  const units = ['bytes', 'KiB', 'MiB', 'GiB', 'TiB']
  let size = bytes
  let unit = 0
  while (size >= 1024 && unit < units.length - 1) { size /= 1024; unit += 1 }
  return unit === 0 ? `${bytes} bytes` : `${size.toFixed(1)} ${units[unit]}`
}

/** How long ago, in whole minutes, hours or days. */
export function formatAge(iso, now = Date.now()) {
  const at = typeof iso === 'string' ? Date.parse(iso) : Number.NaN
  if (Number.isNaN(at)) return ''
  const minutes = Math.max(0, Math.floor((now - at) / 60_000))
  if (minutes < 60) return minutes <= 1 ? 'just now' : `${minutes} minutes ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 48) return `${hours} ${hours === 1 ? 'hour' : 'hours'} ago`
  return `${Math.floor(hours / 24)} days ago`
}

function detailText(item, now) {
  const details = item?.details ?? {}
  switch (item?.id) {
    case 'postgres_version':
      return details.serverVersion ? `PostgreSQL ${details.serverVersion} (${details.minimumMajor ?? 18} or later needed)` : ''
    case 'backup_tools':
      return details.pgDumpVersion ? `Version ${details.pgDumpVersion}` : ''
    case 'table_access':
      return count(details.relations) ? `${details.relations} not readable` : ''
    case 'free_space':
      return count(details.availableBytes) !== null && count(details.neededBytes) !== null
        ? `${formatBytes(details.availableBytes)} free, about ${formatBytes(details.neededBytes)} needed` : ''
    case 'reconcile':
      return count(details.domains) ? `${details.prepared ?? 0} of ${details.domains} areas prepared` : ''
    case 'last_backup':
    case 'backup_rehearsal':
      return details.createdAt ? formatAge(details.createdAt, now) : ''
    default:
      return ''
  }
}

/** One check row for the card. */
export function describeReadinessItem(item, now = Date.now()) {
  const reason = item?.reasonId && Object.hasOwn(READINESS_REASON_COPY, item.reasonId) ? READINESS_REASON_COPY[item.reasonId] : ''
  return {
    id: item?.id,
    label: READINESS_CHECK_COPY[item?.id] ?? 'Check',
    state: Object.hasOwn(STATE_LABELS, item?.state) ? item.state : 'unknown',
    stateLabel: STATE_LABELS[item?.state] ?? STATE_LABELS.unknown,
    detail: detailText(item, now),
    reason,
  }
}

const REHEARSAL_STATUS = Object.freeze({
  pending: 'Waiting to start',
  running: 'Running',
  complete: 'Last rehearsal verified',
  failed: 'Last rehearsal did not complete',
  cancelled: 'Last rehearsal cancelled',
})

/** The rehearsal's status line, progress and result. */
export function describeRehearsal(rehearsal, now = Date.now()) {
  const status = rehearsal?.status ?? null
  const phase = rehearsal?.phase === 'verify' ? 'Verifying the backup' : 'Writing the backup'
  const written = formatBytes(rehearsal?.bytesWritten)
  const elapsed = count(rehearsal?.elapsedMs)
  const limit = count(rehearsal?.timeLimitMs)
  let progress = ''
  if (status === 'running') {
    progress = [phase, written && `${written} written`, elapsed !== null && limit ? `${Math.round(elapsed / 60_000)} of ${Math.round(limit / 60_000)} minutes allowed` : '']
      .filter(Boolean).join(' · ')
  }
  let result = ''
  if (status === 'complete') {
    const seconds = count(rehearsal?.durationMs) !== null ? Math.max(1, Math.round(rehearsal.durationMs / 1000)) : null
    result = [formatAge(rehearsal?.completedAt, now), written && `${written}`, seconds !== null && `took ${seconds} s`,
      count(rehearsal?.tableDataEntries) !== null && `${rehearsal.tableDataEntries} tables read back`].filter(Boolean).join(' · ')
  }
  return {
    status: status ? REHEARSAL_STATUS[status] ?? 'Unknown' : 'Never run',
    progress,
    result,
    reason: rehearsal?.reasonId && Object.hasOwn(REHEARSAL_REASON_COPY, rehearsal.reasonId) ? REHEARSAL_REASON_COPY[rehearsal.reasonId] : '',
    running: status === 'pending' || status === 'running',
    canStart: rehearsal?.canStart === true,
    canCancel: rehearsal?.canCancel === true,
  }
}

/** Copy for a refused start or cancel, from the server's fixed code. */
export function describeRehearsalActionError(error) {
  const status = error?.response?.status
  const code = error?.response?.data?.code
  if (code === 'UPGRADE_REHEARSAL_REVISION_CONFLICT') return 'The rehearsal changed since it was shown. The card is refreshed; try again if it still applies.'
  if (code === 'UPGRADE_REHEARSAL_NOT_FOUND') return 'There is no rehearsal to cancel. The card is refreshed.'
  if (status === 403) return 'Administrator access is required to rehearse the upgrade backup.'
  if (status === 429) return 'Too many requests in a short time. Wait a minute and try again.'
  return 'The request could not be completed. Try again.'
}

/** True while a saved check would hold a future update. */
export const hasReadinessBlocker = status => Array.isArray(status?.blockers) && status.blockers.length > 0
