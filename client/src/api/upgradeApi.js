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

/** One attempt to renew an expired access session from the sign-in cookie. */
export function resumeUpgradeSession() {
  return apiClient.post('/auth/refresh', {}, POLL_OPTIONS)
}
