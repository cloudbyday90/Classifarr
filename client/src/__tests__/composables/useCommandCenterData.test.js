/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { useCommandCenterData } from '@/composables/useCommandCenterData'
import api from '@/api'

const swr = vi.hoisted(() => ({ calls: [] }))
vi.mock('@/composables/useSWR', () => ({
  useSWR: (key, fetcher, options) => {
    const state = { data: ref(null), error: ref(null), isOffline: ref(false), isStale: ref(false), cacheTimestamp: ref(null), refresh: vi.fn() }
    swr.calls.push({ key, fetcher, options, state })
    return state
  },
}))
vi.mock('@/api', () => ({ default: { getLibraries: vi.fn(), getSystemStatus: vi.fn(), getUpgradeWork: vi.fn(), getSchemaUpgradeReadiness: vi.fn(), getLiveStats: vi.fn().mockResolvedValue({ libraryEvaluation: { status: 'available' } }) } }))

describe('Command Center evaluation SWR wiring', () => {
  it('reuses memory-only library polling and clears stale diagnoses on failure, offline and role loss', async () => {
    swr.calls.length = 0
    const result = useCommandCenterData({ router: { push: vi.fn() } })
    expect(swr.calls).toHaveLength(14)
    const libraries = swr.calls.find(call => call.key === 'command-center:libraries')
    expect(libraries.options).toMatchObject({ persist: false, pollOnlyWhenVisible: true })
    expect(result.libraryRecovery.value.state).toBe('loading')
    api.getLibraries.mockResolvedValue([{ id: 5, media_type: 'movie', ingestion_status: { state: 'legacy_owner_unknown', recoveryMode: 'review' } }])
    libraries.state.data.value = await libraries.fetcher()
    expect(result.libraryRecovery.value.attention).toBe(1)
    libraries.state.isStale.value = true
    expect(result.libraryRecovery.value.attention).toBe(1)
    libraries.state.error.value = { status: 403 }
    expect(result.libraryRecovery.value).toMatchObject({ state: 'unavailable', items: [] })
    libraries.state.error.value = null
    libraries.state.isOffline.value = true
    expect(result.libraryRecovery.value.state).toBe('unavailable')
    libraries.state.isOffline.value = false
    api.getLibraries.mockResolvedValue({ data: [] })
    await expect(libraries.fetcher()).rejects.toThrow('Invalid library status snapshot')
    let resolveRefresh
    libraries.state.refresh.mockImplementation(() => new Promise(resolve => { resolveRefresh = resolve }))
    const pending = result.refreshLibraryRecovery()
    expect(result.libraryStatusRefreshing.value).toBe(true)
    await result.refreshLibraryRecovery()
    expect(libraries.state.refresh).toHaveBeenCalledTimes(1)
    resolveRefresh()
    await pending
    expect(result.libraryStatusRefreshing.value).toBe(false)
    libraries.state.data.value = []
    expect(result.libraryRecovery.value).toMatchObject({ state: 'ready', items: [] })
  })
  it('reuses the existing memory-only live-stats request and reacts to role loss and failures', async () => {
    swr.calls.length = 0
    const result = useCommandCenterData({ router: { push: vi.fn() } })
    expect(swr.calls).toHaveLength(14)
    const live = swr.calls.find(call => call.key === 'command-center:live-stats')
    expect(live.options).toMatchObject({ persist: false, pollOnlyWhenVisible: true })
    expect(live.options.pollInterval()).toBeGreaterThan(0)
    live.state.data.value = await live.fetcher()
    expect(result.libraryEvaluation.value.status).toBe('available')
    live.state.error.value = { message: 'Offline' }
    expect(result.resourceStatusUnavailable.value).toBe(true)
    expect(result.libraryEvaluation.value).toBeNull()
    live.state.error.value = null
    expect(result.resourceStatusUnavailable.value).toBe(false)
    live.state.isStale.value = true
    expect(result.resourceStatusUnavailable.value).toBe(false)
    live.state.isStale.value = false
    live.state.isOffline.value = true
    expect(result.resourceStatusUnavailable.value).toBe(true)
    live.state.isOffline.value = false
    live.state.data.value = { queue: {} }
    expect(result.libraryEvaluation.value).toBeUndefined()
  })
  it('adds one alerts row linking to System only while the server reports an unsupported PostgreSQL version', async () => {
    swr.calls.length = 0
    const router = { push: vi.fn() }
    const result = useCommandCenterData({ router })
    const status = swr.calls.find(call => call.key === 'command-center:system-status')
    expect(status.options).toMatchObject({ persist: false, pollOnlyWhenVisible: true })
    expect(result.alerts.value).toEqual([])
    api.getSystemStatus.mockResolvedValue({ postgresVersion: '17.4', postgres: { versionNum: 170004, major: 17, minimumMajor: 18, supported: false } })
    status.state.data.value = await status.fetcher()
    const rows = result.alerts.value.filter(row => row.id === 'postgres-version')
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ message: 'PostgreSQL 18 or newer is required. This server reports 17.4.', actionLabel: 'View System' })
    expect(rows[0].message).not.toMatch(/docker|npm|psql|pg_upgrade|`/i)
    rows[0].action()
    expect(router.push).toHaveBeenCalledWith('/system')
    status.state.data.value = { postgresVersion: '18.7', postgres: { versionNum: 180007, major: 18, minimumMajor: 18, supported: true } }
    expect(result.alerts.value).toEqual([])
    status.state.data.value = { postgres: { supported: false } }
    expect(result.alerts.value).toEqual([])
    api.getSystemStatus.mockResolvedValue(null)
    await expect(status.fetcher()).resolves.toEqual({})
  })
  it('adds one alerts row linking to System while any upgrade preparation work has failed; other roles get nothing', async () => {
    swr.calls.length = 0
    const router = { push: vi.fn() }
    const result = useCommandCenterData({ router })
    const work = swr.calls.find(call => call.key === 'command-center:upgrade-work')
    expect(work.options).toMatchObject({ persist: false, pollOnlyWhenVisible: true })
    api.getUpgradeWork.mockResolvedValue({ work: [{ status: 'failed' }, { status: 'failed' }, { status: 'running' }] })
    work.state.data.value = await work.fetcher()
    const rows = result.alerts.value.filter(row => row.id === 'upgrade-work-failed')
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ message: 'Upgrade preparation has stopped on an error. A later update stays held until it completes.', actionLabel: 'View System' })
    rows[0].action()
    expect(router.push).toHaveBeenCalledWith('/system')
    work.state.data.value = { work: [{ status: 'paused' }] }
    expect(result.alerts.value).toEqual([])
    api.getUpgradeWork.mockRejectedValue({ response: { status: 403 } })
    await expect(work.fetcher()).resolves.toBeNull()
    api.getUpgradeWork.mockRejectedValue({ response: { status: 500 } })
    await expect(work.fetcher()).rejects.toEqual({ response: { status: 500 } })
  })
  it('adds exactly one alerts row while any upgrade readiness blocker exists; notices and other roles add nothing', async () => {
    swr.calls.length = 0
    const router = { push: vi.fn() }
    const result = useCommandCenterData({ router })
    const readiness = swr.calls.find(call => call.key === 'command-center:upgrade-readiness')
    expect(readiness.options).toMatchObject({ persist: false, pollOnlyWhenVisible: true })
    api.getSchemaUpgradeReadiness.mockResolvedValue({ blockers: ['pg_dump_missing', 'space_insufficient'], items: [] })
    readiness.state.data.value = await readiness.fetcher()
    const rows = result.alerts.value.filter(row => row.id === 'upgrade-readiness-blocked')
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ actionLabel: 'View System' })
    expect(rows[0].message).not.toMatch(/docker|npm|psql|pg_dump|`/i)
    rows[0].action()
    expect(router.push).toHaveBeenCalledWith('/system')
    readiness.state.data.value = { blockers: [], items: [{ id: 'last_backup', state: 'info' }] }
    expect(result.alerts.value).toEqual([])
    // A version-only blocker is already the PostgreSQL version alert.
    const status = swr.calls.find(call => call.key === 'command-center:system-status')
    status.state.data.value = { postgresVersion: '17.4', postgres: { versionNum: 170004, major: 17, minimumMajor: 18, supported: false } }
    readiness.state.data.value = { blockers: ['postgres_version_unsupported'] }
    expect(result.alerts.value.map(row => row.id)).toEqual(['postgres-version'])
    readiness.state.data.value = { blockers: ['postgres_version_unsupported', 'pg_dump_older_than_server'] }
    expect(result.alerts.value.map(row => row.id)).toEqual(['postgres-version', 'upgrade-readiness-blocked'])
    api.getSchemaUpgradeReadiness.mockRejectedValue({ response: { status: 403 } })
    await expect(readiness.fetcher()).resolves.toBeNull()
    api.getSchemaUpgradeReadiness.mockRejectedValue({ response: { status: 500 } })
    await expect(readiness.fetcher()).rejects.toEqual({ response: { status: 500 } })
  })
  it('does not report unavailable pending decisions as zero or persist them', () => {
    swr.calls.length = 0
    const result = useCommandCenterData({ router: { push: vi.fn() } })
    const pending = swr.calls.find(call => call.key === 'command-center:pending-classifications')
    expect(pending.options.persist).toBe(false)
    expect(result.pendingReadState.value).toBe('loading')
    expect(result.pendingDecisionCount.value).toBeNull()
    pending.state.data.value = { items: [{ id: 1 }] }
    expect(result.pendingDecisionCount.value).toBe(1)
    pending.state.error.value = { message: 'denied' }
    expect(result.pendingReadState.value).toBe('unavailable')
    expect(result.pendingDecisionCount.value).toBeNull()
    pending.state.data.value = { items: [] }
    pending.state.error.value = null
    expect(result.pendingReadState.value).toBe('ready')
    expect(result.pendingDecisionCount.value).toBe(0)
  })
  it('exposes the saved automatic re-run status from the pending snapshot', () => {
    swr.calls.length = 0
    const result = useCommandCenterData({ router: { push: vi.fn() } })
    const pending = swr.calls.find(call => call.key === 'command-center:pending-classifications')
    expect(result.automaticRerunStatus.value).toBeNull()
    const status = { threshold_days: 7, last_run: { last_run_at: '2026-12-19T03:00:00.000Z', outcome_id: 'completed',
      selected: 2, queued: 2, skipped: 0, failed: 0 } }
    pending.state.data.value = { items: [], automatic_rerun: status }
    expect(result.automaticRerunStatus.value).toEqual(status)
    for (const malformed of [undefined, null, 'completed', 7, [status]]) {
      pending.state.data.value = { items: [], automatic_rerun: malformed }
      expect(result.automaticRerunStatus.value).toBeNull()
    }
  })
  it('exposes the saved re-run result check status from the pending snapshot', () => {
    swr.calls.length = 0
    const result = useCommandCenterData({ router: { push: vi.fn() } })
    const pending = swr.calls.find(call => call.key === 'command-center:pending-classifications')
    expect(result.rerunResultCheckStatus.value).toBeNull()
    const status = { last_run: { last_run_at: '2026-12-19T03:15:00.000Z', outcome_id: 'completed', selected: 2,
      linked: 1, no_record: 0, not_linked: 1, reopened: 0, deferred: 0 } }
    pending.state.data.value = { items: [], rerun_result_check: status }
    expect(result.rerunResultCheckStatus.value).toEqual(status)
    pending.state.data.value = { items: [], rerun_result_check: { last_run: null } }
    expect(result.rerunResultCheckStatus.value).toEqual({ last_run: null })
    for (const malformed of [undefined, null, 'completed', 7, [status]]) {
      pending.state.data.value = { items: [], rerun_result_check: malformed }
      expect(result.rerunResultCheckStatus.value).toBeNull()
    }
  })
})
