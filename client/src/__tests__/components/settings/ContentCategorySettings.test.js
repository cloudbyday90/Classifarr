/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import api from '@/api'
import ContentCategorySettings from '@/components/settings/ContentCategorySettings.vue'
import { libraryContentsResponse, withoutReport } from '../../fixtures/libraryContentsCheck'

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
vi.mock('@/stores/toast', () => ({ useToast: () => toast }))
vi.mock('@/api', () => ({ default: {
  getContentCategorySettings: vi.fn(), updateContentCategorySettings: vi.fn(), getContentCategoryReport: vi.fn(),
  getLibraryContentsCheck: vi.fn() } }))

const DEFAULTS = { enabled: true, include_supporting: false, in_ai_prompts: false }
const AT = '2026-01-02T03:04:05.000Z'
const REPORT = {
  libraries: [
    { id: 1, name: 'Fixture A', media_type: 'movie', items: 12, evaluated: 10, failed: 2, categories: { holiday: 1, anime: 4 } },
    { id: 2, name: 'Fixture B', media_type: 'tv', items: 3, evaluated: 3, failed: 0, categories: {} },
  ],
  evidence: { evaluated: 13, genre_ids: 9, keywords: 8, original_language: 7, certificate_band: 6 },
  requests: { window_days: 30, evaluated: 20, with_categories: 5, failed: 0 },
  last_evaluation: { at: AT, status: 'completed' },
}
const EMPTY = { libraries: [], evidence: { evaluated: 0 }, requests: { window_days: 30, evaluated: 0, with_categories: 0, failed: 0 }, last_evaluation: null }

const mountCard = async () => {
  const wrapper = mount(ContentCategorySettings)
  await flushPromises()
  return wrapper
}
const control = (wrapper, field) => wrapper.get(`[role="switch"]#content-categories-${field}`)

describe('Content categories settings', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    api.getContentCategorySettings.mockResolvedValue({ ...DEFAULTS })
    api.getContentCategoryReport.mockResolvedValue(REPORT)
    api.getLibraryContentsCheck.mockRejectedValue({ response: { status: 404 } })
  })

  it('says whether categories help to tell libraries apart, with the numbers behind it', async () => {
    api.getLibraryContentsCheck.mockResolvedValue(libraryContentsResponse())
    expect((await mountCard()).text()).toContain('Categories help to tell your libraries apart. The last test of scoring from library contents had ' +
      '240 movies with a category: 228 (95%) got the right library with it, and 208 (87%) without it.')
    api.getLibraryContentsCheck.mockResolvedValue(libraryContentsResponse(withoutReport('never_run')))
    expect((await mountCard()).text()).toContain("It isn't known yet whether categories help to tell your libraries apart. Movies: Not tested yet.")
  })

  it.each([[403, null], [404, null], [503, 'Whether categories help to tell your libraries apart could not be loaded.']])(
    'keeps the rest of the card when that answers %i', async (status, text) => {
      api.getLibraryContentsCheck.mockRejectedValue({ response: { status } })
      const wrapper = await mountCard()
      expect(wrapper.findAll('[role="switch"]')).toHaveLength(3)
      expect(wrapper.find('[role="alert"]').exists()).toBe(false)
      expect(wrapper.findAll('tbody tr')).toHaveLength(2)
      if (text) expect(wrapper.text()).toContain(text)
      else expect(wrapper.text()).not.toContain('tell your libraries apart')
    })

  it('shows three labelled switches with their saved state, the AI one off', async () => {
    const wrapper = await mountCard()
    const switches = wrapper.findAll('[role="switch"]')
    expect(switches.map(item => item.attributes('aria-checked'))).toEqual(['true', 'false', 'false'])
    for (const item of switches) {
      expect(wrapper.get(`label[for="${item.attributes('id')}"]`).text()).not.toBe('')
      expect(wrapper.get(`#${item.attributes('aria-describedby')}`).text()).not.toBe('')
    }
    expect(wrapper.get('[role="status"]').text()).toBe('The AI is not told about categories.')
    expect(wrapper.text()).toContain('Earlier versions always sent it.')
    expect(wrapper.text()).toContain('They count in placing a title only when placement from contents is on for a library that could take it.')
    expect(wrapper.text()).not.toContain('do not decide')
    expect(wrapper.text()).not.toContain('%')
  })

  it('saves only the switch that was changed and reports the change', async () => {
    let finish
    api.updateContentCategorySettings.mockReturnValue(new Promise(resolve => { finish = resolve }))
    const wrapper = await mountCard()
    await control(wrapper, 'in_ai_prompts').trigger('click')
    expect(control(wrapper, 'enabled').attributes('disabled')).toBeDefined()
    finish({ data: { ...DEFAULTS, in_ai_prompts: true } })
    await flushPromises()

    expect(api.updateContentCategorySettings.mock.calls).toEqual([[{ in_ai_prompts: true }]])
    expect(control(wrapper, 'in_ai_prompts').attributes('aria-checked')).toBe('true')
    expect(wrapper.get('[role="status"]').text()).toBe('The AI is told about detected categories.')
    expect(wrapper.emitted('changed')).toHaveLength(1)
  })

  it('says that nothing reaches the AI while detection is off', async () => {
    api.getContentCategorySettings.mockResolvedValue({ enabled: false, include_supporting: false, in_ai_prompts: true })
    expect((await mountCard()).get('[role="status"]').text()).toContain('because they are not detected for new requests')
  })

  it('keeps the saved state and says so when a change fails', async () => {
    api.updateContentCategorySettings.mockRejectedValue({ response: { data: { error: 'Synthetic refusal' } } })
    const wrapper = await mountCard()
    await control(wrapper, 'enabled').trigger('click')
    await flushPromises()
    expect(control(wrapper, 'enabled').attributes('aria-checked')).toBe('true')
    expect(toast.error).toHaveBeenCalledWith('The setting was not changed: Synthetic refusal')
    expect(wrapper.emitted('changed')).toBeUndefined()
  })

  it('counts titles for each library, requests with a category and the data there was', async () => {
    const wrapper = await mountCard()
    const rows = wrapper.findAll('tbody tr').map(row => row.findAll('th, td').map(cell => cell.text()))
    expect(rows).toEqual([
      ['Fixture A', '10 of 12', '2', 'Anime: 4; Holiday (Christmas and Hanukkah): 1'],
      ['Fixture B', '3 of 3', '0', 'None'],
    ])
    expect(wrapper.text()).toContain('In the last 30 days, 5 of 20 checked requests had a category.')
    expect(wrapper.findAll('li').map(item => item.text())).toEqual(
      ['TMDB genres: 9', 'TMDB keywords: 8', 'Original language: 7', 'Known age rating: 6'])
    expect(wrapper.text()).toContain('The last check was completed')
  })

  it('shows a failed check as a failure', async () => {
    api.getContentCategoryReport.mockResolvedValue({ ...REPORT,
      requests: { ...REPORT.requests, failed: 3 }, last_evaluation: { at: AT, status: 'failed' } })
    const text = (await mountCard()).text()
    expect(text).toContain('The last check failed')
    expect(text).toContain('Categories found earlier were kept.')
    expect(text).toContain('3 could not be checked.')
  })

  it('says when nothing has been checked yet', async () => {
    api.getContentCategoryReport.mockResolvedValue(EMPTY)
    const wrapper = await mountCard()
    expect(wrapper.text()).toContain('Nothing has been checked yet.')
    expect(wrapper.text()).toContain('No request was checked in the last 30 days.')
    expect(wrapper.find('table').exists()).toBe(false)
  })

  it('never guesses the settings, keeps them usable without the counts, and can try both again', async () => {
    api.getContentCategorySettings.mockRejectedValueOnce(new Error('Synthetic failure'))
    api.getContentCategoryReport.mockResolvedValueOnce({})
    const wrapper = await mountCard()
    expect(wrapper.findAll('[role="alert"]')).toHaveLength(2)
    expect(wrapper.find('[role="switch"]').exists()).toBe(false)

    await wrapper.get('[role="alert"] button').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('[role="switch"]')).toHaveLength(3)
    expect(wrapper.get('[role="alert"]').text()).toContain('The settings above are not affected.')
    await wrapper.get('[role="alert"] button').trigger('click')
    await flushPromises()
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
  })
})