/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

/**
 * Fixed copy for each saved upgrade preparation reason. The server stores only these ids;
 * a server test compares the id set. No SQL, table values or error text reach the page.
 */
export const UPGRADE_WORK_REASON_COPY = Object.freeze({
  database_busy: 'The database was busy, so the last batch was rolled back. Classifarr tries again automatically.',
  batch_timeout: 'The last batch took too long and was rolled back. Classifarr tries again automatically.',
  database_unavailable: 'The database connection was lost during the last batch. Classifarr tries again automatically.',
  uid_conflict: 'The last batch produced a duplicate key and was rolled back. Classifarr tries again automatically.',
  batch_failed: 'The last batch did not complete and was rolled back. Classifarr tries again automatically.',
  backfill_ceiling_missing: 'This work was not set up by its database update. Applying that update again sets it up.',
  unresolved_references: 'Some records link to records that no longer exist. The update stays held until they are resolved.',
  paused_by_administrator: 'An administrator paused this work.',
})

const STATUS_LABELS = Object.freeze({
  pending: 'Not started',
  running: 'Running',
  paused: 'Paused',
  complete: 'Done',
  failed: 'Failed',
  cancelled: 'Cancelled',
})

const KEY_PATTERN = /^([a-z_][a-z0-9_]*)\.([a-z_][a-z0-9_]*)$/

function workLabel(row) {
  const match = typeof row?.workKey === 'string' ? KEY_PATTERN.exec(row.workKey) : null
  if (!match) return 'Upgrade preparation'
  return row.workKind === 'key_backfill' ? `New record keys for ${match[1]}` : `Links from ${match[1]}.${match[2]}`
}

const count = value => (Number.isSafeInteger(value) && value >= 0 ? value : null)

/** One work row for the System card and the upgrade page. */
export function describeUpgradeWork(row) {
  const done = count(row?.rowsDone)
  const total = count(row?.rowsTotal)
  const unresolved = count(row?.rowsUnresolved) ?? 0
  const reason = row?.reasonId && Object.hasOwn(UPGRADE_WORK_REASON_COPY, row.reasonId)
    ? UPGRADE_WORK_REASON_COPY[row.reasonId] : ''
  return {
    key: `${row?.workKind}:${row?.workKey}`,
    label: workLabel(row),
    status: STATUS_LABELS[row?.status] ?? 'Unknown',
    failed: row?.status === 'failed',
    progress: done !== null && total !== null && total > 0 ? `${Math.min(done, total)} of ${total} records checked` : '',
    unresolved: unresolved > 0 ? `${unresolved} ${unresolved === 1 ? 'record links' : 'records link'} to a missing record` : '',
    reason,
    canPause: row?.actions?.pause === true,
    canResume: row?.actions?.resume === true,
  }
}

/** Copy for a refused pause or resume, from the server's fixed code. */
export function describeUpgradeWorkActionError(error) {
  const status = error?.response?.status
  const code = error?.response?.data?.code
  if (code === 'UPGRADE_WORK_REVISION_CONFLICT') return 'This work changed since it was shown. The list is refreshed; try again if it still applies.'
  if (code === 'UPGRADE_WORK_NOT_FOUND') return 'This work no longer exists. The list is refreshed.'
  if (status === 403) return 'Administrator access is required to change upgrade preparation.'
  if (status === 429) return 'Too many changes in a short time. Wait a minute and try again.'
  return 'The change could not be saved. Try again.'
}

export const hasFailedUpgradeWork = work => Array.isArray(work) && work.some(row => row?.status === 'failed')
