/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 */

import { apiClient, getDataRequest, unwrapResponseData } from './core'

/** Raw readiness/status fields plus per-service freshness/effectiveStatus and freshnessPolicy.
 * Receiving this response does not mean its cached provider observations are fresh.
 * Unknown configuration reads carry a safe error plus failure { code, stage }.
 */
export function getSystemHealth() {
  return getDataRequest('/system/health')
}

/** Detailed observations with active, inactive and unknown summary counts.
 * Unlike /system/health's database readiness status, overall summarizes returned services.
 * Includes unknown Arr groups when configuration lookup cannot determine membership.
 */
export function getSystemServicesHealth() {
  return getDataRequest('/system/health/services')
}

/** Unwrapped status; pgvector.selection carries validated, scoped startup evidence.
 * postgres is { versionNum, major, minimumMajor, supported } for the connected server, or null when unreadable.
 */
export function getSystemStatus() {
  return getDataRequest('/system/status')
}

export function getImageIndexProgress() {
  return getDataRequest('/stats/image-index-progress')
}

/** Administrator access session only: `{ work, step }`, saved upgrade preparation work. */
export function getUpgradeWork() {
  return getDataRequest('/system/upgrade-work')
}

/**
 * Pause one work row. The body names the row and the revision shown; an older revision
 * answers 409 with the current row.
 * @param {{ workKind: string, workKey: string, revision: number }} work
 */
export function pauseUpgradeWork({ workKind, workKey, revision }) {
  return apiClient.post('/system/upgrade-work/pause', { workKind, workKey, revision }).then(unwrapResponseData)
}

/** @param {{ workKind: string, workKey: string, revision: number }} work */
export function resumeUpgradeWork({ workKind, workKey, revision }) {
  return apiClient.post('/system/upgrade-work/resume', { workKind, workKey, revision }).then(unwrapResponseData)
}

/** Administrator access session only: the upgrade readiness checks, blockers and backup rehearsal. */
export function getSchemaUpgradeReadiness() {
  return getDataRequest('/system/upgrade-readiness')
}

/**
 * Start a backup rehearsal. The body names the rehearsal and the revision shown (0 when none
 * was ever run); a repeated request while one is waiting or running changes nothing.
 * @param {{ workKind: string, workKey: string, revision: number }} rehearsal
 */
export function startUpgradeBackupRehearsal({ workKind, workKey, revision }) {
  return apiClient.post('/system/upgrade-readiness/rehearsal/start', { workKind, workKey, revision }).then(unwrapResponseData)
}

/** @param {{ workKind: string, workKey: string, revision: number }} rehearsal */
export function cancelUpgradeBackupRehearsal({ workKind, workKey, revision }) {
  return apiClient.post('/system/upgrade-readiness/rehearsal/cancel', { workKind, workKey, revision }).then(unwrapResponseData)
}

/**
 * Administrator access session only: kept backups of updates applied in the last 14 days that
 * can be restored, the saved restore request and its actions.
 */
export function getUpgradeRestore() {
  return getDataRequest('/system/upgrade-restore')
}

/**
 * Ask to restore a kept backup. The body names the backup, the revision of its saved request
 * (0 when there is none) and the typed short id; Classifarr restores it after a restart.
 * @param {{ workKey: string, revision: number, confirmation: string }} restore
 */
export function requestUpgradeRestore({ workKey, revision, confirmation }) {
  return apiClient.post('/system/upgrade-restore/request', { workKind: 'pre_contract_restore', workKey, revision, confirmation })
    .then(unwrapResponseData)
}

/**
 * Restart Classifarr to run the requested restore; answers `{ restart: { exitCode } }` before it stops.
 * @param {{ workKey: string, revision: number }} restore
 */
export function restartForUpgradeRestore({ workKey, revision }) {
  return apiClient.post('/system/upgrade-restore/restart', { workKind: 'pre_contract_restore', workKey, revision })
    .then(unwrapResponseData)
}

/** @param {{ workKey: string, revision: number }} restore */
export function cancelUpgradeRestore({ workKey, revision }) {
  return apiClient.post('/system/upgrade-restore/cancel', { workKind: 'pre_contract_restore', workKey, revision })
    .then(unwrapResponseData)
}
export function refreshSystemHealth() {
  return apiClient.post('/system/health/refresh')
}

export function resetOmdbCircuitBreaker() {
  return apiClient.post('/settings/omdb/circuit-breaker/reset')
}

export function browseFolders(path) {
  return getDataRequest(`/system/browse-folders?path=${encodeURIComponent(path)}`)
}

const systemHealthApi = {
  getSystemServicesHealth,
  getSystemHealth,
  getSystemStatus,
  getImageIndexProgress,
  getUpgradeWork,
  pauseUpgradeWork,
  resumeUpgradeWork,
  getSchemaUpgradeReadiness,
  startUpgradeBackupRehearsal,
  cancelUpgradeBackupRehearsal,
  getUpgradeRestore,
  requestUpgradeRestore,
  restartForUpgradeRestore,
  cancelUpgradeRestore,
  refreshSystemHealth,
  resetOmdbCircuitBreaker,
  browseFolders,
}

export default systemHealthApi
