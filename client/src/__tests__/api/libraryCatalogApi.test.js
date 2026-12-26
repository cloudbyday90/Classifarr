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

import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockGetDataRequest = vi.fn()
const mockPost = vi.fn()
const mockPut = vi.fn()
const mockDelete = vi.fn()

vi.mock('../../api/core', () => ({
  getDataRequest: (...args) => mockGetDataRequest(...args),
  apiClient: {
    post: (...args) => mockPost(...args),
    put: (...args) => mockPut(...args),
    delete: (...args) => mockDelete(...args),
  },
}))

import {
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
} from '../../api/libraryCatalogApi'

describe('libraryCatalogApi', () => {
  it('preserves read-only recovery diagnostics through the existing list and detail endpoints', async () => {
    const library = { id: 5, ingestion_status: { state: 'legacy_owner_unknown', recoveryMode: 'deployment_required',
      recoveryDiagnostic: { migration: '20261005_180000_ingestion_compatibility_fence.sql', migrationRecorded: true,
        protocolReady: true, checks: [{ table: 'media_server_items', trigger: 'ingestion_compatibility_rows', status: 'not_always_enabled' }] } } }
    mockGetDataRequest.mockResolvedValueOnce([library]).mockResolvedValueOnce(library)
    expect(await getLibraries()).toEqual([library])
    expect(await getLibrary(5)).toEqual(library)
    expect(mockPost).not.toHaveBeenCalled()
    expect(mockPut).not.toHaveBeenCalled()
  })
  it('preserves pending adoption status for populated legacy libraries', async () => {
    const library = { id: 19, item_count: 300, ingestion_status: { state: 'awaiting_import', needsReconciliation: false } }
    mockGetDataRequest.mockResolvedValueOnce([library])
    expect(await getLibraries()).toEqual([library])
    mockGetDataRequest.mockResolvedValueOnce(library)
    expect(await getLibrary(19)).toEqual(library)
  })
  it('preserves the sanitized ingestion status in the unwrapped library response', async () => {
    const result = { id: 1, ingestion_status: { state: 'retry_wait', pages: 2, items: 25, restarts: 1,
      sourceRecovery: { state: 'open', reason: 'provider_unavailable', attempts: 1, retryAt: '2026-09-28T20:00:00Z' },
      preflight: { phase: 'media', reason: 'unknown_source_total', message: 'Missing count.', nextStep: 'Check pagination.' } } }
    mockGetDataRequest.mockResolvedValueOnce(result)
    expect(await getLibrary(1)).toEqual(result)
    expect(mockGetDataRequest).toHaveBeenCalledWith('/libraries/1')
  })
  it('loads a matching source issue page through the central GET helper', async () => {
    const report = { items: [{ providerFields: ['tvdb_id'] }] }
    mockGetDataRequest.mockResolvedValueOnce(report)
    expect(await getLibrarySourceIdentityIssues(50)).toBe(report)
    expect(mockGetDataRequest).toHaveBeenCalledWith('/libraries/source-identity-issues', { params: { offset: 50 } })
    await getLibrarySourceIdentityIssues()
    expect(mockGetDataRequest).toHaveBeenLastCalledWith('/libraries/source-identity-issues', { params: { offset: 0 } })
  })
  it('loads source observations through the central GET helper', async () => {
    const result = { libraries: [] }
    mockGetDataRequest.mockResolvedValueOnce(result)
    expect(await getLibrarySourceObservations()).toBe(result)
    expect(mockGetDataRequest).toHaveBeenCalledWith('/libraries/source-observations')
  })
  it('loads the source repair worklist through the central GET helper', async () => {
    const result = { entries: [] }
    mockGetDataRequest.mockResolvedValueOnce(result)
    expect(await getLibrarySourceRepairWorklist()).toBe(result)
    expect(mockGetDataRequest).toHaveBeenCalledWith('/libraries/source-repair-worklist')
  })
  it('loads unwrapped observation history through the central GET helper', async () => {
    const report = { activity: [], samples: [{ libraryCoverage: [
      { libraryId: 7, comparison: 'population_changed', delta: null },
    ] }], librarySampling: { version: 'library.observation_sampling.v3', rowLimitPerVisit: 20000 },
    librarySamples: [{ libraryId: 19, status: 'in_progress', scannedRows: 20000, delta: null }],
    scanDiagnostics: { version: 'library.scan_diagnostics.v1', libraries: [{ libraryId: 19, repeatedResets: true }] } }
    mockGetDataRequest.mockResolvedValueOnce(report)
    expect(await getLibraryObservationHistory()).toBe(report)
    expect(mockGetDataRequest).toHaveBeenCalledWith('/libraries/observation-history')
  })
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('loads the unwrapped read-only overlap summary', async () => {
    const report = { status: 'available', pairs: [] }
    mockGetDataRequest.mockResolvedValueOnce(report)
    expect(await getLibraryOverlap()).toEqual(report)
    expect(mockGetDataRequest).toHaveBeenCalledWith('/libraries/overlap')
  })

  it('loads the unwrapped read-only observation health summary', async () => {
    const report = { status: 'available', libraries: [] }
    mockGetDataRequest.mockResolvedValueOnce(report)
    expect(await getLibraryObservationHealth()).toEqual(report)
    expect(mockGetDataRequest).toHaveBeenCalledWith('/libraries/observation-health')
  })

  it('loads the unwrapped read-only profile refresh status', async () => {
    const report = { version: 'library.profile_refresh_status.v1', libraries: [] }
    mockGetDataRequest.mockResolvedValueOnce(report)
    expect(await getLibraryProfileRefreshStatus()).toBe(report)
    expect(mockGetDataRequest).toHaveBeenCalledWith('/libraries/profile-refresh-status')
  })

  it('loads the unwrapped read-only upgrade readiness aggregate', async () => {
    const report = { version: 'library.upgrade_readiness.v1', libraryCount: 2 }
    mockGetDataRequest.mockResolvedValueOnce(report)
    expect(await getLibraryUpgradeReadiness()).toBe(report)
    expect(mockGetDataRequest).toHaveBeenCalledWith('/libraries/upgrade-readiness')
  })

  it('loads per-library evidence coverage through the central GET helper', async () => {
    const report = { version: 'library.evidence_coverage.v2', libraryId: 7 }
    mockGetDataRequest.mockResolvedValueOnce(report)
    expect(await getLibraryEvidenceCoverage(7)).toBe(report)
    expect(mockGetDataRequest).toHaveBeenCalledWith('/libraries/7/evidence-coverage')
  })

  it('getLibraries calls getDataRequest with /libraries', async () => {
    const libs = [{ id: 1, name: 'Movies' }, { id: 2, name: 'TV Shows' }]
    mockGetDataRequest.mockResolvedValueOnce(libs)
    const result = await getLibraries()
    expect(mockGetDataRequest).toHaveBeenCalledWith('/libraries')
    expect(result).toEqual(libs)
  })

  it('getLibrary calls getDataRequest with id in URL', async () => {
    const lib = { id: 5, name: 'Anime', mediaType: 'series' }
    mockGetDataRequest.mockResolvedValueOnce(lib)
    const result = await getLibrary(5)
    expect(mockGetDataRequest).toHaveBeenCalledWith('/libraries/5')
    expect(result).toEqual(lib)
  })

  it('updateLibrary calls PUT with id in URL and data', async () => {
    const data = { name: 'Updated Library', enabled: true }
    mockPut.mockResolvedValueOnce({ data: { updated: true } })
    const result = await updateLibrary(3, data)
    expect(mockPut).toHaveBeenCalledWith('/libraries/3', data)
    expect(result).toEqual({ data: { updated: true } })
  })

  it('syncLibrary calls POST with id in URL and empty default options', async () => {
    mockPost.mockResolvedValueOnce({ data: { syncing: true } })
    const result = await syncLibrary(7)
    expect(mockPost).toHaveBeenCalledWith('/libraries/7/sync', {})
    expect(result).toEqual({ data: { syncing: true } })
  })

  it('syncLibrary passes provided options', async () => {
    const options = { force: true, deepScan: true }
    mockPost.mockResolvedValueOnce({ data: { syncing: true } })
    await syncLibrary(7, options)
    expect(mockPost).toHaveBeenCalledWith('/libraries/7/sync', options)
  })

  it('reads paused libraries and resumes one', async () => {
    mockGetDataRequest.mockResolvedValueOnce({ libraries: [] })
    expect(await getPlacementPauses()).toEqual({ libraries: [] })
    expect(mockGetDataRequest).toHaveBeenCalledWith('/libraries/placement-pauses')
    await resumeAutomaticPlacement(7)
    expect(mockPost).toHaveBeenCalledWith('/libraries/7/placement-pause/resume')
  })

  it('reads placement from contents, and turns it on or off for one library or for the listed ones', async () => {
    mockGetDataRequest.mockResolvedValueOnce({ libraries: [] })
    expect(await getContentsPlacement()).toEqual({ libraries: [] })
    expect(mockGetDataRequest).toHaveBeenCalledWith('/libraries/contents-placement')
    await setContentsPlacement(7, false)
    expect(mockPut).toHaveBeenCalledWith('/libraries/7/contents-placement', { enabled: false })
    await enablePassingContentsPlacement([7, 9])
    expect(mockPost).toHaveBeenCalledWith('/libraries/contents-placement/enable-passing', { libraryIds: [7, 9] })
  })

  it('reads, sets and removes the rules for two libraries with the same contents', async () => {
    mockGetDataRequest.mockResolvedValueOnce({ pairs: [] })
    expect(await getTieRules()).toEqual({ pairs: [] })
    expect(mockGetDataRequest).toHaveBeenCalledWith('/libraries/tie-rules')
    await setTieRule({ libraryIds: [7, 9], rule: 'always', chosenLibraryId: 9 })
    expect(mockPut).toHaveBeenCalledWith('/libraries/tie-rules', { libraryIds: [7, 9], rule: 'always', chosenLibraryId: 9 })
    await removeTieRule('a/b')
    expect(mockDelete).toHaveBeenCalledWith('/libraries/tie-rules/a%2Fb')
  })

  it('getSyncStatus calls getDataRequest with /sync/status', async () => {
    const status = { isRunning: true, type: 'library_sync', progress: 50 }
    mockGetDataRequest.mockResolvedValueOnce(status)
    const result = await getSyncStatus()
    expect(mockGetDataRequest).toHaveBeenCalledWith('/sync/status')
    expect(result).toEqual(status)
  })
})
