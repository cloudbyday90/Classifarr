/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { flushPromises, mount } from '@vue/test-utils'
import { expect, it, vi } from 'vitest'
import api from '@/api'
import LibraryProfilePanel from '@/components/history/LibraryProfilePanel.vue'

vi.mock('@/api', () => ({
  default: { getClassificationProfile: vi.fn() },
}))

it.each([42, '9007199254740993'])('loads and renders a profile for History ID %p', async classificationId => {
  api.getClassificationProfile.mockResolvedValueOnce({ totalItems: 12 })
  const warnHandler = vi.fn()
  const wrapper = mount(LibraryProfilePanel, {
    props: { classificationId },
    global: { config: { warnHandler } },
  })

  await flushPromises()
  expect(api.getClassificationProfile).toHaveBeenLastCalledWith(classificationId)
  expect(wrapper.get('.stats-summary').text()).toContain('12')
  expect(warnHandler).not.toHaveBeenCalled()
  wrapper.unmount()
})
