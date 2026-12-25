/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import api from '@/api'
import PlacementConfirmationSetting from '@/components/settings/PlacementConfirmationSetting.vue'

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
vi.mock('@/stores/toast', () => ({ useToast: () => toast }))
vi.mock('@/api', () => ({ default: { getPlacementConfirmation: vi.fn(), updatePlacementConfirmation: vi.fn() } }))

const state = (enabled, count = 0) => ({ enabled, held_back_count: count, held_back_window_days: 30 })
const mountSetting = async () => {
  const wrapper = mount(PlacementConfirmationSetting)
  await flushPromises()
  return wrapper
}
const control = wrapper => wrapper.get('[role="switch"]')

describe('Ask me before every placement', () => {
  beforeEach(() => vi.clearAllMocks())

  it.each([
    [state(true, 12), 'true', 'On. Nothing is sent until you confirm it.', 'It held back 12 placements in the last 30 days.'],
    [state(true, 1), 'true', 'On.', 'It held back 1 placement in the last 30 days.'],
    [state(false), 'false', 'Off. Classifarr sends the titles it is sure about.', 'It has not held back any placement in the last 30 days.'],
  ])('shows the saved state and what it held back', async (saved, checked, stateText, countText) => {
    api.getPlacementConfirmation.mockResolvedValue(saved)
    const wrapper = await mountSetting()

    expect(control(wrapper).attributes('aria-checked')).toBe(checked)
    expect(wrapper.get(`label[for="${control(wrapper).attributes('id')}"]`).text()).toBe('Ask me before every placement')
    expect(wrapper.get(`#${control(wrapper).attributes('aria-describedby')}`).text()).toContain('asks you to confirm every title')
    expect(wrapper.get('[role="status"]').text()).toContain(stateText)
    expect(wrapper.text()).toContain(countText)
    expect(api.updatePlacementConfirmation).not.toHaveBeenCalled()
  })

  it('saves a change right away and shows what the server saved', async () => {
    api.getPlacementConfirmation.mockResolvedValue(state(false))
    let finish
    api.updatePlacementConfirmation.mockReturnValue(new Promise(resolve => { finish = resolve }))
    const wrapper = await mountSetting()

    await control(wrapper).trigger('click')
    expect(api.updatePlacementConfirmation).toHaveBeenCalledWith(true)
    expect(control(wrapper).attributes('disabled')).toBeDefined()
    expect(control(wrapper).attributes('aria-checked')).toBe('false')

    finish({ data: state(true, 3) })
    await flushPromises()
    expect(control(wrapper).attributes('aria-checked')).toBe('true')
    expect(control(wrapper).attributes('disabled')).toBeUndefined()
    expect(wrapper.text()).toContain('It held back 3 placements')
    expect(toast.success).toHaveBeenCalledTimes(1)
  })

  it('keeps the saved state and says so when a change fails', async () => {
    api.getPlacementConfirmation.mockResolvedValue(state(true, 2))
    api.updatePlacementConfirmation.mockRejectedValue({ response: { data: { error: 'Synthetic refusal' } } })
    const wrapper = await mountSetting()

    await control(wrapper).trigger('click')
    await flushPromises()

    expect(control(wrapper).attributes('aria-checked')).toBe('true')
    expect(toast.error).toHaveBeenCalledWith('The setting was not changed: Synthetic refusal')
  })

  it('never shows a guess when the setting cannot be read, and can try again', async () => {
    api.getPlacementConfirmation.mockRejectedValueOnce(new Error('Synthetic failure')).mockResolvedValueOnce({})
      .mockResolvedValueOnce(state(true))
    const wrapper = await mountSetting()

    for (let attempt = 0; attempt < 2; attempt += 1) {
      expect(wrapper.find('[role="switch"]').exists()).toBe(false)
      expect(wrapper.get('[role="alert"]').text()).toContain('could not be loaded')
      await wrapper.get('button').trigger('click')
      await flushPromises()
    }
    expect(control(wrapper).attributes('aria-checked')).toBe('true')
  })
})
