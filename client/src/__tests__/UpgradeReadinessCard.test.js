/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import UpgradeReadinessCard from '../components/system/UpgradeReadinessCard.vue'
import { cancelUpgradeBackupRehearsal, getSchemaUpgradeReadiness, startUpgradeBackupRehearsal } from '../api/systemHealthApi'
import { describeReadinessItem, describeRehearsal, formatAge, formatBytes, READINESS_CHECK_COPY }
  from '../utils/upgradeReadinessPresentation'

vi.mock('../api/systemHealthApi', () => ({
  getSchemaUpgradeReadiness: vi.fn(), startUpgradeBackupRehearsal: vi.fn(), cancelUpgradeBackupRehearsal: vi.fn(),
}))

const GIB = 1024 ** 3
const rehearsal = (overrides = {}) => ({ workKind: 'upgrade_readiness', workKey: 'backup_rehearsal', revision: 0, status: null,
  reasonId: null, phase: null, bytesWritten: null, elapsedMs: null, timeLimitMs: null, canStart: true, canCancel: false, ...overrides })
const status = (overrides = {}) => ({
  checkedAt: new Date(Date.now() - 2 * 3_600_000).toISOString(),
  blockers: [],
  location: '/app/data/schema-upgrade-backups',
  items: [
    { id: 'postgres_version', state: 'ok', reasonId: null, details: { serverVersion: '18.4', minimumMajor: 18 } },
    { id: 'backup_tools', state: 'ok', reasonId: null, details: { pgDumpVersion: '18.4' } },
    { id: 'table_access', state: 'ok', reasonId: null, details: {} },
    { id: 'free_space', state: 'ok', reasonId: null, details: { availableBytes: 50 * GIB, neededBytes: 4 * GIB } },
    { id: 'reconcile', state: 'ok', reasonId: 'nothing_to_prepare', details: {} },
    { id: 'last_backup', state: 'info', reasonId: 'backup_never_taken', details: {} },
    { id: 'backup_rehearsal', state: 'info', reasonId: 'rehearsal_never_run', details: {} },
  ],
  rehearsal: rehearsal(),
  ...overrides,
})
const httpError = (code, data = {}) => Object.assign(new Error(`HTTP ${code}`), { response: { status: code, data } })
let wrapper

beforeEach(() => {
  vi.clearAllMocks()
  getSchemaUpgradeReadiness.mockResolvedValue(status())
})
afterEach(() => { wrapper?.unmount(); wrapper = null; vi.useRealTimers() })

describe('upgrade readiness card', () => {
  it('stays hidden without administrator access', async () => {
    getSchemaUpgradeReadiness.mockRejectedValueOnce(httpError(403))
    wrapper = mount(UpgradeReadinessCard); await flushPromises()
    expect(wrapper.find('section').exists()).toBe(false)
  })

  it('lists every check with fixed copy and no banner while nothing blocks', async () => {
    wrapper = mount(UpgradeReadinessCard); await flushPromises()
    const text = wrapper.text()
    for (const label of Object.values(READINESS_CHECK_COPY)) expect(text).toContain(label)
    expect(text).toContain('PostgreSQL 18.4 (18 or later needed)')
    expect(text).toContain('50.0 GiB free, about 4.0 GiB needed')
    expect(text).toContain('Nothing to prepare.')
    expect(text).toContain('Last checked 2 hours ago.')
    expect(text).not.toContain('would be held')
    expect(text).toContain('Never run')
  })

  it('marks a blocker and explains it without technical detail', async () => {
    getSchemaUpgradeReadiness.mockResolvedValueOnce(status({ blockers: ['pg_dump_older_than_server'], items: [
      { id: 'backup_tools', state: 'blocked', reasonId: 'pg_dump_older_than_server', details: { pgDumpVersion: '17.2' } }] }))
    wrapper = mount(UpgradeReadinessCard); await flushPromises()
    expect(wrapper.text()).toContain('A future update would be held until the problems marked below are fixed.')
    const row = wrapper.find('[data-check="backup_tools"]')
    expect(row.text()).toContain('Blocks updates')
    expect(row.text()).toContain('The backup tools are older than the database server')
  })

  it('starts a rehearsal naming the revision shown, then follows its progress until it finishes', async () => {
    vi.useFakeTimers()
    startUpgradeBackupRehearsal.mockResolvedValue({ accepted: true, changed: true, work: { revision: 0, status: 'pending' } })
    getSchemaUpgradeReadiness
      .mockResolvedValueOnce(status({ rehearsal: rehearsal({ revision: 3, status: 'complete', canStart: true }) }))
      .mockResolvedValueOnce(status({ rehearsal: rehearsal({ revision: 4, status: 'running', phase: 'dump', bytesWritten: GIB,
        elapsedMs: 60_000, timeLimitMs: 600_000, canStart: false, canCancel: true }) }))
      .mockResolvedValueOnce(status({ rehearsal: rehearsal({ revision: 5, status: 'complete', bytesWritten: 2 * GIB, durationMs: 90_000,
        tableDataEntries: 120, completedAt: new Date().toISOString(), canStart: true }) }))
    wrapper = mount(UpgradeReadinessCard); await flushPromises()
    await wrapper.find('button.bg-sky-700').trigger('click'); await flushPromises()
    expect(startUpgradeBackupRehearsal).toHaveBeenCalledWith({ workKind: 'upgrade_readiness', workKey: 'backup_rehearsal', revision: 3 })
    expect(wrapper.text()).toContain('Rehearsal started.')
    expect(wrapper.text()).toContain('Writing the backup · 1.0 GiB written · 1 of 10 minutes allowed')
    expect(wrapper.text()).toContain('Cancel rehearsal')
    await vi.advanceTimersByTimeAsync(5000); await flushPromises()
    expect(getSchemaUpgradeReadiness).toHaveBeenCalledTimes(3)
    expect(wrapper.text()).toContain('Last rehearsal verified')
    expect(wrapper.text()).toContain('120 tables read back')
    await vi.advanceTimersByTimeAsync(20_000)
    expect(getSchemaUpgradeReadiness).toHaveBeenCalledTimes(3)
  })

  it('cancels a running rehearsal and explains a stale request from its fixed code', async () => {
    const running = status({ rehearsal: rehearsal({ revision: 4, status: 'running', canStart: false, canCancel: true }) })
    getSchemaUpgradeReadiness.mockResolvedValue(running)
    cancelUpgradeBackupRehearsal.mockRejectedValueOnce(httpError(409, { code: 'UPGRADE_REHEARSAL_REVISION_CONFLICT', error: 'raw server text' }))
    wrapper = mount(UpgradeReadinessCard); await flushPromises()
    const cancel = wrapper.findAll('button').find(button => button.text() === 'Cancel rehearsal')
    await cancel.trigger('click'); await flushPromises()
    expect(cancelUpgradeBackupRehearsal).toHaveBeenCalledWith({ workKind: 'upgrade_readiness', workKey: 'backup_rehearsal', revision: 4 })
    expect(wrapper.text()).toContain('The rehearsal changed since it was shown.')
    expect(wrapper.text()).not.toContain('raw server text')
  })

  it('shows why the last rehearsal did not complete', async () => {
    getSchemaUpgradeReadiness.mockResolvedValueOnce(status({ rehearsal: rehearsal({ revision: 2, status: 'failed', reasonId: 'maintenance_active' }) }))
    wrapper = mount(UpgradeReadinessCard); await flushPromises()
    expect(wrapper.text()).toContain('Last rehearsal did not complete')
    expect(wrapper.text()).toContain('Database maintenance or a restore was running, so the rehearsal did not start.')
  })
})

describe('upgrade readiness presentation', () => {
  it('formats sizes and ages, and ignores unknown ids', () => {
    expect(formatBytes(512)).toBe('512 bytes')
    expect(formatBytes(1536)).toBe('1.5 KiB')
    expect(formatBytes(-1)).toBe('')
    const now = Date.parse('2026-12-12T12:00:00.000Z')
    expect(formatAge('2026-12-12T11:59:30.000Z', now)).toBe('just now')
    expect(formatAge('2026-12-12T11:00:00.000Z', now)).toBe('1 hour ago')
    expect(formatAge('2026-12-09T12:00:00.000Z', now)).toBe('3 days ago')
    expect(describeReadinessItem({ id: 'mystery', state: 'odd', reasonId: 'DROP TABLE' })).toMatchObject({ label: 'Check', state: 'unknown', reason: '' })
    expect(describeRehearsal({ status: 'failed', reasonId: 'unknown_reason' })).toMatchObject({ reason: '', canStart: false })
    expect(describeRehearsal(null)).toMatchObject({ status: 'Never run', running: false })
  })
})
