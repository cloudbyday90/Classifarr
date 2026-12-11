/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { apiClient, getDataRequest } from './core'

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

/** One attempt to renew an expired access session from the sign-in cookie. */
export function resumeUpgradeSession() {
  return apiClient.post('/auth/refresh', {}, POLL_OPTIONS)
}
