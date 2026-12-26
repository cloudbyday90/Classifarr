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

import { apiClient, getDataRequest } from './core'

/** Includes read-only ingestion_status recoveryMode/recoveryDiagnostic guidance; never starts recovery. */
export function getLibraries() {
  return getDataRequest('/libraries')
}

export function getLibraryOverlap() {
  return getDataRequest('/libraries/overlap')
}

export function getLibraryObservationHealth() {
  return getDataRequest('/libraries/observation-health')
}

export function getLibraryProfileRefreshStatus() {
  return getDataRequest('/libraries/profile-refresh-status')
}

export function getLibraryUpgradeReadiness() {
  return getDataRequest('/libraries/upgrade-readiness')
}

export function getLibraryEvidenceCoverage(id) {
  return getDataRequest(`/libraries/${encodeURIComponent(id)}/evidence-coverage`)
}

export function getLibrarySourceObservations() {
  return getDataRequest('/libraries/source-observations')
}

/** Includes optional, allowlisted providerFields diagnostics; GET never starts verification or recovery. */
export function getLibrarySourceIdentityIssues(offset = 0) {
  return getDataRequest('/libraries/source-identity-issues', { params: { offset } })
}

export function getLibrarySourceRepairWorklist() {
  return getDataRequest('/libraries/source-repair-worklist')
}

/** Reads complete/partial scans, retained diagnostics and legacy coverage without starting acquisition. */
export function getLibraryObservationHistory() {
  return getDataRequest('/libraries/observation-history')
}

/** Includes ingestion preflight, sourceRecovery, recoveryMode and recoveryDiagnostic; reads never start ingestion. */
export function getLibrary(id) {
  return getDataRequest(`/libraries/${id}`)
}

export function updateLibrary(id, data) {
  return apiClient.put(`/libraries/${id}`, data)
}

export function syncLibrary(id, options = {}) {
  return apiClient.post(`/libraries/${id}/sync`, options)
}

export function getSyncStatus() {
  return getDataRequest('/sync/status')
}

/**
 * Libraries that Classifarr placed titles into on its own, with whether that is paused:
 * { version, limit: { corrected, of }, libraries: [{ library_id, library_name, media_type, paused, corrected, placements, resumed_at }] }.
 */
export function getPlacementPauses() {
  return getDataRequest('/libraries/placement-pauses')
}

/** Administrators only. Answers with the library's entry; it changes nothing for a library that is not paused. */
export function resumeAutomaticPlacement(id) {
  return apiClient.post(`/libraries/${encodeURIComponent(id)}/placement-pause/resume`)
}

/**
 * Administrators only. For each active library whether it receives titles by what the libraries hold, whether that can
 * be turned on, and what the test of the library found: { libraries: [{ libraryId, name, mediaType, enabled, enabledAt,
 * state, notInUse, canEnable, cannotEnable, onlyOfItsKind, pair, test, notSeparableFrom, recent }] }.
 */
export function getContentsPlacement() {
  return getDataRequest('/libraries/contents-placement')
}

/**
 * Administrators only. Answers with the library's entry. Turning it on is refused with 409 and a `reason` when the
 * library does not pass its test; for one that is on, it confirms the test again after the scoring changed.
 */
export function setContentsPlacement(id, enabled) {
  return apiClient.put(`/libraries/${encodeURIComponent(id)}/contents-placement`, { enabled })
}

/** Administrators only. Turns it on for those of these libraries that pass now: { enabled: [id], skipped: [{ libraryId, reason }] }. */
export function enablePassingContentsPlacement(libraryIds) {
  return apiClient.post('/libraries/contents-placement/enable-passing', { libraryIds })
}

/**
 * Administrators only. The pairs of libraries that the test could not tell apart, and every other pair with a rule:
 * { pairs: [{ libraryIds, names, mediaType, notSeparable, pairLevel, rule: null | { id, rule, chosenLibraryId } }] }.
 */
export function getTieRules() {
  return getDataRequest('/libraries/tie-rules')
}

/** Administrators only. `rule` is 'always' or 'by_request_quality'; the chosen library then receives the 4K requests. */
export function setTieRule({ libraryIds, rule, chosenLibraryId }) {
  return apiClient.put('/libraries/tie-rules', { libraryIds, rule, chosenLibraryId })
}

/** Administrators only. From then on Classifarr asks which of the two libraries a title belongs to. */
export function removeTieRule(id) {
  return apiClient.delete(`/libraries/tie-rules/${encodeURIComponent(id)}`)
}

const libraryCatalogApi = {
  getLibraries,
  getLibraryOverlap,
  getLibraryObservationHealth,
  getLibraryProfileRefreshStatus,
  getLibraryUpgradeReadiness,
  getLibraryEvidenceCoverage,
  getLibrarySourceObservations,
  getLibrarySourceIdentityIssues,
  getLibrarySourceRepairWorklist,
  getLibraryObservationHistory,
  getLibrary,
  updateLibrary,
  syncLibrary,
  getSyncStatus,
  getPlacementPauses,
  resumeAutomaticPlacement,
  getContentsPlacement,
  setContentsPlacement,
  enablePassingContentsPlacement,
  getTieRules,
  setTieRule,
  removeTieRule,
}

export default libraryCatalogApi
