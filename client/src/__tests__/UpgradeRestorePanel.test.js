/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { afterEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import UpgradeRestorePanel from '../components/system/UpgradeRestorePanel.vue'

const DUMP_ID = 'pcd-20261213T100000Z-0a1b2c3d'
const HELD = '20261213_000000_contract_fixture.sql'
const action = (id, available = true) => ({ id, available, unavailableReason: available ? null : 'x' })
const restore = (overrides = {}) => ({
  available: true, unavailableReason: null, location: '/app/data/schema-upgrade-backups', shortIdLength: 8,
  candidates: [{ dumpId: DUMP_ID, shortId: '0a1b2c3d', createdAt: '2026-12-13T10:00:00.000Z', bytes: 2048, heldBefore: HELD, revision: 0,
    target: { mapAvailable: true, releases: ['v0.49.6-beta'], release: 'v0.49.6-beta', heldBefore: HELD, buildRevision: null } }],
  request: null, running: null, result: null,
  actions: [action('start_restore'), action('cancel_restore', false), action('retry_restore_records', false)],
  ...overrides,
})
let wrapper
afterEach(() => { wrapper?.unmount(); wrapper = null })

describe('upgrade restore panel', () => {
  it('starts only after the short id is typed, naming the backup and the revision shown', async () => {
    wrapper = mount(UpgradeRestorePanel, { props: { restore: restore() } })
    expect(wrapper.text()).toContain('Classifarr v0.49.6-beta matches the restored database.')
    await wrapper.get('[data-test="restore-open"]').trigger('click')
    expect(wrapper.get('[data-test="restore-confirm"]').text()).toMatch(/Everything Classifarr saved after this backup/)
    await wrapper.get('[data-test="restore-confirmation"]').setValue('pcd-2026')
    expect(wrapper.get('[data-test="restore-start"]').attributes('aria-disabled')).toBe('true')
    await wrapper.get('form').trigger('submit')
    expect(wrapper.emitted('action')).toBeUndefined()
    await wrapper.get('[data-test="restore-confirmation"]').setValue(' 0A1B2C3D ')
    await wrapper.get('form').trigger('submit')
    expect(wrapper.emitted('action')).toEqual([[{ action: 'start_restore', workKey: DUMP_ID, revision: 0, confirmation: ' 0A1B2C3D ' }]])
    expect(wrapper.find('[data-test="restore-confirm"]').exists()).toBe(false)
  })

  it('keeping the current database closes the confirmation; nothing is offered while it is unavailable', async () => {
    wrapper = mount(UpgradeRestorePanel, { props: { restore: restore() } })
    await wrapper.get('[data-test="restore-open"]').trigger('click')
    await wrapper.get('[data-test="restore-keep"]').trigger('click')
    expect(wrapper.find('[data-test="restore-confirm"]').exists()).toBe(false)
    await wrapper.setProps({ restore: restore({ available: false, unavailableReason: 'role_cannot_replace_database',
      actions: [action('start_restore', false)] }) })
    expect(wrapper.get('[data-test="restore-unavailable"]').text()).toMatch(/not allowed to replace the whole database/)
    expect(wrapper.find('[data-test="restore-open"]').exists()).toBe(false)
  })

  it('shows the free space a restore needs when there is too little', async () => {
    const [candidate] = restore().candidates
    const withSpace = availableBytes => restore({ candidates: [{ ...candidate, space: { neededBytes: 2 * 1024 ** 3, availableBytes } }] })
    wrapper = mount(UpgradeRestorePanel, { props: { restore: withSpace(1024 ** 3) } })
    expect(wrapper.get('[data-test="restore-space"]').text()).toMatch(/needs 2\.0 GiB of free disk space for the database; 1\.0 GiB is free now/)
    await wrapper.setProps({ restore: withSpace(null) })
    expect(wrapper.get('[data-test="restore-space"]').text()).toMatch(/cannot see the free disk space/)
    await wrapper.setProps({ restore: withSpace(3 * 1024 ** 3) })
    expect(wrapper.find('[data-test="restore-space"]').exists()).toBe(false)
  })

  it('while restoring: progress and Stop and roll back; the request revision is sent', async () => {
    wrapper = mount(UpgradeRestorePanel, { props: { restore: restore({
      request: { workKey: DUMP_ID, revision: 3, status: 'running', requestedBy: 'admin' },
      running: { workKey: DUMP_ID, phase: 'restore', elapsedMs: 5000, timeLimitMs: 600_000, cancel: 'stop_and_roll_back' },
      actions: [action('start_restore', false), action('cancel_restore'), action('retry_restore_records', false)] }) } })
    expect(wrapper.get('[data-test="restore-running"]').text()).toMatch(/Replacing the database with the backup in one step/)
    expect(wrapper.find('[data-test="restore-open"]').exists()).toBe(false)
    await wrapper.get('[data-test="restore-cancel-running"]').trigger('click')
    expect(wrapper.get('[data-test="restore-cancel-running"]').text()).toBe('Stop and roll back')
    expect(wrapper.emitted('action')).toEqual([[{ action: 'cancel_restore', workKey: DUMP_ID, revision: 3 }]])
  })

  it('after a restore: what happened, which version to run, and saving the records again when needed', async () => {
    wrapper = mount(UpgradeRestorePanel, { props: { restore: restore({
      result: { dumpId: DUMP_ID, heldBefore: HELD, outcome: 'restored', recordsSaved: false,
        target: { mapAvailable: true, releases: [], release: 'v0.49.6-beta', heldBefore: HELD } },
      actions: [action('start_restore', false), action('cancel_restore', false), action('retry_restore_records')] }) } })
    expect(wrapper.get('[data-test="restore-result"]').text()).toContain(`restored to how it was before ${HELD}`)
    expect(wrapper.get('[data-test="restore-guidance"]').text()).toContain('Classifarr v0.49.6-beta matches the restored database.')
    await wrapper.get('[data-test="restore-retry-records"]').trigger('click')
    expect(wrapper.emitted('action')[0][0]).toMatchObject({ action: 'retry_restore_records', workKey: DUMP_ID })
  })

  it('a failed request shows its fixed reason and can be cancelled', async () => {
    wrapper = mount(UpgradeRestorePanel, { props: { restore: restore({
      request: { workKey: DUMP_ID, revision: 4, status: 'failed', reasonId: 'restore_failed', requestedBy: 'admin' },
      actions: [action('start_restore'), action('cancel_restore'), action('retry_restore_records', false)] }) } })
    expect(wrapper.get('[data-test="restore-request-reason"]').text()).toBe('The restore stopped with an error and was rolled back, so the database is unchanged.')
    await wrapper.get('[data-test="restore-cancel-request"]').trigger('click')
    expect(wrapper.emitted('action')).toEqual([[{ action: 'cancel_restore', workKey: DUMP_ID, revision: 4 }]])
  })
})
