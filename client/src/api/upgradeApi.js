/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { apiClient, getDataRequest, unwrapResponseData } from './core'

// The upgrade page owns its polling cadence and its signed-out state, so these requests
// neither retry on their own nor send the browser to the sign-in page.
const POLL_OPTIONS = { skipAutomaticRetry: true, timeout: 10_000 }

/**
 * Public: the operating mode and the fixed reason ids.
 * @param {{ signal?: AbortSignal }} [options]
 */
export function getUpgradeModeSummary({ signal } = {}) {
  return getDataRequest('/setup/status', { ...POLL_OPTIONS, signal })
}

/**
 * Administrator access session only.
 * @param {{ signal?: AbortSignal }} [options]
 */
export function getUpgradeStatus({ signal } = {}) {
  return getDataRequest('/upgrade/status', { ...POLL_OPTIONS, signal })
}

/**
 * Administrator access session only: pause or resume one upgrade preparation work row.
 * The body names the row and the revision shown; an older revision answers 409.
 * @param {'pause' | 'resume'} action
 * @param {{ workKind: string, workKey: string, revision: number }} work
 */
export function setUpgradeWorkPaused(action, { workKind, workKey, revision }) {
  if (action !== 'pause' && action !== 'resume') throw new Error('upgrade_work_action_invalid')
  return apiClient.post(`/upgrade/work/${action}`, { workKind, workKey, revision }, POLL_OPTIONS).then(unwrapResponseData)
}

const BACKUP_ACTION_PATHS = Object.freeze({
  cancel: '/upgrade/backup/cancel',
  retry: '/upgrade/backup/retry',
  delete_oldest: '/upgrade/backup/delete-oldest',
  attest: '/upgrade/backup/attest',
})

/**
 * Administrator access session only: cancel, retry, delete the oldest upgrade backup, or
 * confirm a backup taken by other means. The body names the backup and the revision shown
 * (an older revision answers 409), plus `dumpId` for delete_oldest and `confirmation` for attest.
 * @param {'cancel' | 'retry' | 'delete_oldest' | 'attest'} action
 * @param {{ workKey: string, revision: number, dumpId?: string, confirmation?: string }} backup
 */
export function runUpgradeBackupAction(action, { workKey, revision, dumpId, confirmation }) {
  const path = BACKUP_ACTION_PATHS[action]
  if (!path) throw new Error('upgrade_backup_action_invalid')
  const body = { workKind: 'pre_contract_dump', workKey, revision }
  if (action === 'delete_oldest') body.dumpId = dumpId
  if (action === 'attest') body.confirmation = confirmation
  return apiClient.post(path, body, POLL_OPTIONS).then(unwrapResponseData)
}

const APPLY_ACTION_PATHS = Object.freeze({
  cancel_apply: '/upgrade/apply/cancel',
  retry_apply: '/upgrade/apply/retry',
})

/**
 * Administrator access session only: cancel applying the held update automatically, or apply
 * it again after it was cancelled or failed. The body names the update and the revision shown;
 * an older revision answers 409.
 * @param {'cancel_apply' | 'retry_apply'} action
 * @param {{ workKey: string, revision: number }} update
 */
export function runUpgradeApplyAction(action, { workKey, revision }) {
  const path = APPLY_ACTION_PATHS[action]
  if (!path) throw new Error('upgrade_apply_action_invalid')
  return apiClient.post(path, { workKind: 'contract_gate', workKey, revision }, POLL_OPTIONS).then(unwrapResponseData)
}

const RESTORE_ACTION_PATHS = Object.freeze({
  start_restore: '/upgrade/restore/start',
  cancel_restore: '/upgrade/restore/cancel',
  retry_restore_records: '/upgrade/restore/retry-records',
})

/**
 * Administrator access session only: restore a kept pre-update backup (with the typed short id),
 * cancel or stop and roll back a restore, or check and save a finished restore's records again.
 * The body names the backup and the revision of its saved request (0 when there is none); an
 * older revision answers 409.
 * @param {'start_restore' | 'cancel_restore' | 'retry_restore_records'} action
 * @param {{ workKey: string, revision: number, confirmation?: string }} restore
 */
export function runUpgradeRestoreAction(action, { workKey, revision, confirmation }) {
  const path = RESTORE_ACTION_PATHS[action]
  if (!path) throw new Error('upgrade_restore_action_invalid')
  const body = { workKind: 'pre_contract_restore', workKey, revision }
  if (action === 'start_restore') body.confirmation = confirmation
  return apiClient.post(path, body, POLL_OPTIONS).then(unwrapResponseData)
}
/** One attempt to renew an expired access session from the sign-in cookie. */
export function resumeUpgradeSession() {
  return apiClient.post('/auth/refresh', {}, POLL_OPTIONS)
}
