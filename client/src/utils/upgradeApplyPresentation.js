/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

/**
 * Fixed copy for why an attempt to apply the held update did not complete. The server saves
 * only these ids; a server test compares the id set. No SQL, table data or commands.
 */
export const UPGRADE_APPLY_FAILURE_COPY = Object.freeze({
  precondition: 'A final check found records that still need preparation.',
  timeout: 'The update took longer than its time limit.',
  lock_timeout: 'The update waited too long for other database activity to finish.',
  database_busy: 'The database was busy with conflicting work.',
  connection_lost: 'The connection to the database was lost.',
  sql_error: 'The database reported an error while applying the update.',
  interrupted: 'The attempt was interrupted, for example by a restart.',
})

/** Fixed copy for what a final check counted. A server test compares the id set. */
export const UPGRADE_APPLY_CHECK_COPY = Object.freeze({
  uid_missing: 'records without their new identifier',
  reference_uid_missing: 'links whose new identifier is not filled in yet',
  reference_uid_mismatch: 'links whose new identifier does not match the record they point to',
  reference_orphaned: 'links to records that no longer exist',
})

const REFERENCE_ID = /^[a-z_][a-z0-9_]{0,62}\.[a-z_][a-z0-9_]{0,62}$/
const SQLSTATE = /^[0-9A-Z]{5}$/
const count = value => (Number.isSafeInteger(value) && value >= 0 ? value : null)

function formatTime(value) {
  const date = typeof value === 'string' ? new Date(value) : null
  return date && !Number.isNaN(date.getTime()) ? date.toLocaleString() : ''
}

/** The final check's finding, only when every part has the fixed form; otherwise empty. */
function preconditionLine(apply) {
  const found = count(apply.count)
  const check = Object.hasOwn(UPGRADE_APPLY_CHECK_COPY, apply.check) ? UPGRADE_APPLY_CHECK_COPY[apply.check] : null
  if (!found || !check || typeof apply.referenceId !== 'string' || !REFERENCE_ID.test(apply.referenceId)) return ''
  return `The final check found ${check} in ${apply.referenceId} (${found} in total). Classifarr prepares them again, then tries the update again.`
}

function statusLine(apply, attempts) {
  if (apply.status === 'complete') {
    const at = formatTime(apply.appliedAt)
    return `The update was applied${at ? ` at ${at}` : ''}.`
  }
  if (apply.status === 'cancelled') {
    return 'An administrator cancelled applying this update. It stays held until an administrator selects Retry.'
  }
  if (apply.status === 'failed') {
    const rolledBack = `${attempts} did not complete and was rolled back, so the database is unchanged.`
    if (apply.waitingForAdministrator) {
      return `${rolledBack} Classifarr does not try again on its own after ${count(apply.maxAttempts) ?? 3} failed attempts. Select Retry once the cause is resolved.`
    }
    if (apply.failure === 'precondition') return `${rolledBack} Classifarr tries again once the records are prepared.`
    const at = formatTime(apply.retryAt)
    return `${rolledBack} Classifarr tries again${at ? ` after ${at}` : ' shortly'} if nothing else holds the update.`
  }
  return 'The update is applied automatically once nothing above holds it.'
}

/**
 * Everything the upgrade page shows about applying the held update, or null when the held
 * update needs no confirmation step. `apply` is the status route's `apply` object.
 */
export function describeUpgradeApply(apply) {
  if (!apply || typeof apply !== 'object') return null
  const tried = count(apply.attempts) ?? 0
  const max = count(apply.maxAttempts) ?? 3
  const attempts = tried > 0 ? `Attempt ${tried} of ${max}` : 'The last attempt'
  const failed = apply.status === 'failed'
  return {
    status: statusLine(apply, attempts),
    attempts: tried > 0 && apply.status !== 'complete' ? `Attempts used: ${tried} of ${max}.` : '',
    failure: failed && Object.hasOwn(UPGRADE_APPLY_FAILURE_COPY, apply.failure) ? UPGRADE_APPLY_FAILURE_COPY[apply.failure] : '',
    precondition: failed && apply.failure === 'precondition' ? preconditionLine(apply) : '',
    code: failed && apply.failure !== 'precondition' && typeof apply.sqlstate === 'string' && SQLSTATE.test(apply.sqlstate)
      ? `Database error code: ${apply.sqlstate}. The saved migration report has the details.` : '',
  }
}

/** Copy for a refused apply action, from the server's fixed code. */
export function describeUpgradeApplyActionError(error) {
  const status = error?.response?.status
  const code = error?.response?.data?.code
  if (code === 'UPGRADE_WORK_REVISION_CONFLICT') return 'The update changed since it was shown. The page is refreshed; try again if it still applies.'
  if (code === 'UPGRADE_WORK_NOT_FOUND') return 'This update is no longer the one waiting. The page is refreshed.'
  if (code === 'UPGRADE_WORK_ACTION_UNAVAILABLE') return 'This action is not available right now. The page is refreshed.'
  if (status === 403) return 'Administrator access is required to change how the update is applied.'
  if (status === 429) return 'Too many changes in a short time. Wait a minute and try again.'
  return 'The change could not be saved. Try again.'
}

const ACTION_DONE = Object.freeze({
  cancel_apply: 'Cancelled. The update is not applied automatically and stays held until an administrator selects Retry.',
  retry_apply: 'The update is tried again as soon as nothing else holds it.',
})

/** Copy after an accepted apply action. */
export function describeUpgradeApplyActionResult(action, result) {
  if (result?.changed !== true) return 'Nothing changed: the update was already in that state.'
  return ACTION_DONE[action] ?? 'Saved.'
}
