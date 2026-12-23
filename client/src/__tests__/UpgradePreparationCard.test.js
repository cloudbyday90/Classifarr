/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import UpgradePreparationCard from '../components/system/UpgradePreparationCard.vue'
import { getUpgradeWork, pauseUpgradeWork, resumeUpgradeWork } from '../api/systemHealthApi'

vi.mock('../api/systemHealthApi', () => ({ getUpgradeWork: vi.fn(), pauseUpgradeWork: vi.fn(), resumeUpgradeWork: vi.fn() }))

const row = (overrides = {}) => ({ workKind: 'key_backfill', workKey: 'media_items.id', status: 'running', rowsTotal: 10, rowsDone: 4,
  rowsUnresolved: 0, reasonId: null, revision: 2, actions: { pause: true, resume: false }, ...overrides })
const httpError = (status, data = {}) => Object.assign(new Error(`HTTP ${status}`), { response: { status, data } })
let wrapper

beforeEach(() => {
  vi.clearAllMocks()
  getUpgradeWork.mockResolvedValue({ work: [row()], step: { id: 'reconcile', status: 'running' } })
})
afterEach(() => { wrapper?.unmount(); wrapper = null })

describe('upgrade preparation card', () => {
  it('stays hidden without saved work, and without administrator access', async () => {
    getUpgradeWork.mockResolvedValueOnce({ work: [], step: { id: 'reconcile', status: 'pending' } })
    wrapper = mount(UpgradePreparationCard); await flushPromises()
    expect(wrapper.find('section').exists()).toBe(false)
    wrapper.unmount()
    getUpgradeWork.mockRejectedValueOnce(httpError(403))
    wrapper = mount(UpgradePreparationCard); await flushPromises()
    expect(wrapper.find('section').exists()).toBe(false)
  })

  it('lists the work with progress and a labelled pause button', async () => {
    wrapper = mount(UpgradePreparationCard); await flushPromises()
    expect(wrapper.get('h2').text()).toBe('Upgrade preparation')
    expect(wrapper.text()).toContain('New record keys for media_items')
    expect(wrapper.text()).toContain('Running · 4 of 10 records checked')
    expect(wrapper.get('[data-test="pause-work"]').attributes('aria-label')).toBe('Pause New record keys for media_items')
    expect(wrapper.find('[data-test="resume-work"]').exists()).toBe(false)
  })

  it('pause names the work and revision shown, then refreshes the list', async () => {
    pauseUpgradeWork.mockResolvedValue({ accepted: true, changed: true })
    wrapper = mount(UpgradePreparationCard); await flushPromises()
    getUpgradeWork.mockResolvedValueOnce({ work: [row({ status: 'paused', revision: 3, reasonId: 'paused_by_administrator',
      actions: { pause: false, resume: true } })] })
    await wrapper.get('[data-test="pause-work"]').trigger('click'); await flushPromises()
    expect(pauseUpgradeWork).toHaveBeenCalledExactlyOnceWith({ workKind: 'key_backfill', workKey: 'media_items.id', revision: 2 })
    expect(getUpgradeWork).toHaveBeenCalledTimes(2)
    expect(wrapper.get('[role="status"]').text()).toBe('Paused.')
    expect(wrapper.text()).toContain('An administrator paused this work.')
    resumeUpgradeWork.mockResolvedValue({ accepted: true, changed: false })
    await wrapper.get('[data-test="resume-work"]').trigger('click'); await flushPromises()
    expect(resumeUpgradeWork).toHaveBeenCalledExactlyOnceWith({ workKind: 'key_backfill', workKey: 'media_items.id', revision: 3 })
    expect(wrapper.get('[role="status"]').text()).toBe('Nothing changed: the work was already in that state.')
  })

  it('explains a refused change with fixed copy only', async () => {
    pauseUpgradeWork.mockRejectedValue(httpError(409, { code: 'UPGRADE_WORK_REVISION_CONFLICT', error: 'private detail' }))
    wrapper = mount(UpgradePreparationCard); await flushPromises()
    await wrapper.get('[data-test="pause-work"]').trigger('click'); await flushPromises()
    expect(wrapper.get('[role="status"]').text()).toBe('This work changed since it was shown. The list is refreshed; try again if it still applies.')
    expect(wrapper.text()).not.toContain('private detail')
  })

  it('a failed refresh keeps the last list and says so', async () => {
    wrapper = mount(UpgradePreparationCard); await flushPromises()
    getUpgradeWork.mockRejectedValueOnce(new Error('offline'))
    await wrapper.findAll('button')[0].trigger('click'); await flushPromises()
    expect(wrapper.text()).toContain('New record keys for media_items')
    expect(wrapper.get('[role="status"]').text()).toContain('could not be refreshed')
  })
})
