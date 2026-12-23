/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import UpgradeRestoreCard from '../components/system/UpgradeRestoreCard.vue'
import { cancelUpgradeRestore, getUpgradeRestore, requestUpgradeRestore, restartForUpgradeRestore } from '../api/systemHealthApi'

vi.mock('../api/systemHealthApi', () => ({
  getUpgradeRestore: vi.fn(), requestUpgradeRestore: vi.fn(), restartForUpgradeRestore: vi.fn(), cancelUpgradeRestore: vi.fn(),
}))

const DUMP_ID = 'pcd-20261213T100000Z-0a1b2c3d'
const HELD = '20261213_000000_contract_fixture.sql'
const action = (id, available) => ({ id, available, unavailableReason: available ? null : 'x' })
const status = (overrides = {}) => ({
  available: true, unavailableReason: null, location: '/app/data/schema-upgrade-backups', offerDays: 14, shortIdLength: 8,
  candidates: [{ dumpId: DUMP_ID, shortId: '0a1b2c3d', createdAt: '2026-12-13T10:00:00.000Z', bytes: 2048, heldBefore: HELD,
    appliedAt: '2026-12-13T11:00:00.000Z', revision: 0,
    target: { mapAvailable: false, releases: [], release: null, heldBefore: HELD, buildRevision: 'abc1234' } }],
  request: null, restarting: false,
  actions: [action('request_restore', true), action('restart_to_restore', false), action('cancel_restore', false)],
  ...overrides,
})
const pending = () => status({ request: { workKind: 'pre_contract_restore', workKey: DUMP_ID, shortId: '0a1b2c3d', revision: 1,
  status: 'pending', reasonId: null, heldBefore: HELD, requestedBy: 'admin', requestedAt: '2026-12-13T12:00:00.000Z' },
actions: [action('request_restore', false), action('restart_to_restore', true), action('cancel_restore', true)] })
const httpError = (code, data = {}) => Object.assign(new Error(`HTTP ${code}`), { response: { status: code, data } })
let wrapper

beforeEach(() => {
  vi.resetAllMocks()
  getUpgradeRestore.mockResolvedValue(status())
})
afterEach(() => { wrapper?.unmount(); wrapper = null })

describe('restore the pre-update backup (System page)', () => {
  it('stays hidden without administrator access or anything to restore', async () => {
    getUpgradeRestore.mockRejectedValueOnce(httpError(403))
    wrapper = mount(UpgradeRestoreCard); await flushPromises()
    expect(wrapper.find('section').exists()).toBe(false)
    wrapper.unmount()
    getUpgradeRestore.mockResolvedValueOnce(status({ candidates: [] }))
    wrapper = mount(UpgradeRestoreCard); await flushPromises()
    expect(wrapper.find('section').exists()).toBe(false)
  })

  it('requests a restore only after the typed short id, then offers the restart', async () => {
    wrapper = mount(UpgradeRestoreCard); await flushPromises()
    expect(wrapper.text()).toContain('This build does not list its releases.')
    await wrapper.get('[data-test="restore-open"]').trigger('click')
    await wrapper.get('[data-test="restore-confirmation"]').setValue('wrong')
    await wrapper.get('form').trigger('submit')
    expect(requestUpgradeRestore).not.toHaveBeenCalled()
    requestUpgradeRestore.mockResolvedValueOnce({ accepted: true, changed: true })
    getUpgradeRestore.mockResolvedValueOnce(pending())
    await wrapper.get('[data-test="restore-confirmation"]').setValue('0a1b2c3d')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(requestUpgradeRestore).toHaveBeenCalledWith({ workKey: DUMP_ID, revision: 0, confirmation: '0a1b2c3d' })
    expect(wrapper.get('[data-test="restore-message"]').text()).toBe('The restore is requested. Restart Classifarr to run it.')
    expect(wrapper.get('[data-test="restore-request"]').text()).toMatch(/Restore requested\. admin asked for this restore/)
  })

  it('shows the free space a restore needs, and says so when the request is refused for it', async () => {
    const [candidate] = status().candidates
    getUpgradeRestore.mockResolvedValue(status({ candidates: [{ ...candidate, space: { neededBytes: 2 * 1024 ** 3, availableBytes: 1024 ** 3 } }] }))
    requestUpgradeRestore.mockRejectedValueOnce(httpError(409, { code: 'UPGRADE_RESTORE_SPACE_INSUFFICIENT' }))
    wrapper = mount(UpgradeRestoreCard); await flushPromises()
    expect(wrapper.get('[data-test="restore-space"]').text()).toMatch(/needs 2\.0 GiB/)
    await wrapper.get('[data-test="restore-open"]').trigger('click')
    await wrapper.get('[data-test="restore-confirmation"]').setValue('0a1b2c3d')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(wrapper.get('[data-test="restore-message"]').text()).toMatch(/not enough free disk space/)
  })

  it('the restart needs a second confirmation and names the saved request', async () => {
    getUpgradeRestore.mockResolvedValue(pending())
    restartForUpgradeRestore.mockResolvedValueOnce({ accepted: true, changed: true, restart: { exitCode: 84 } })
    wrapper = mount(UpgradeRestoreCard); await flushPromises()
    await wrapper.get('[data-test="restore-restart"]').trigger('click')
    expect(wrapper.get('[data-test="restore-restart-confirm"]').text()).toMatch(/stops now and starts again in upgrade maintenance/)
    await wrapper.get('[data-test="restore-restart-keep"]').trigger('click')
    expect(restartForUpgradeRestore).not.toHaveBeenCalled()
    await wrapper.get('[data-test="restore-restart"]').trigger('click')
    await wrapper.get('[data-test="restore-restart-confirmed"]').trigger('click')
    await flushPromises()
    expect(restartForUpgradeRestore).toHaveBeenCalledWith({ workKey: DUMP_ID, revision: 1 })
    expect(wrapper.get('[data-test="restore-message"]').text()).toMatch(/Classifarr is restarting to restore the backup/)
    // The process is going away: the card does not read the status again.
    expect(getUpgradeRestore).toHaveBeenCalledTimes(1)
  })

  it('cancels a waiting request, and shows refusals with fixed copy', async () => {
    getUpgradeRestore.mockResolvedValue(pending())
    cancelUpgradeRestore.mockRejectedValueOnce(httpError(409, { code: 'UPGRADE_WORK_REVISION_CONFLICT' }))
    wrapper = mount(UpgradeRestoreCard); await flushPromises()
    await wrapper.get('[data-test="restore-cancel"]').trigger('click')
    await flushPromises()
    expect(cancelUpgradeRestore).toHaveBeenCalledWith({ workKey: DUMP_ID, revision: 1 })
    expect(wrapper.get('[data-test="restore-message"]').text()).toMatch(/changed since it was shown/)
  })

  it('explains why a restore cannot run here, such as a separately managed database', async () => {
    getUpgradeRestore.mockResolvedValue(status({ available: false, unavailableReason: 'schema_maintenance_external',
      actions: [action('request_restore', false), action('restart_to_restore', false), action('cancel_restore', false)] }))
    wrapper = mount(UpgradeRestoreCard); await flushPromises()
    expect(wrapper.get('[data-test="restore-unavailable"]').text()).toMatch(/separate maintenance process/)
    expect(wrapper.find('[data-test="restore-open"]').exists()).toBe(false)
  })
})
