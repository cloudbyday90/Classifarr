/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import api from '@/api'
import ContentsPlacementOverview from '@/components/command-center/ContentsPlacementOverview.vue'
import { failure } from '../fixtures/automaticPlacements'
import { inUse, notInUse, notPassing, placementEntry, placementList, placementTest } from '../fixtures/contentsPlacement'

vi.mock('@/api', () => ({ default: { getContentsPlacement: vi.fn(), enablePassingContentsPlacement: vi.fn() } }))

const TURN_ON = 'Turn on for every library that passes'
const attic = placementEntry(1, 'Fixture Attic'), barn = placementEntry(2, 'Fixture Barn', { test: placementTest({ testedTitles: 90, wouldPlace: 41, wouldPlaceRight: 41 }) })
const cellar = placementEntry(3, 'Fixture Cellar', notPassing('not_reliable'))
let wrapper
async function open(...entries) {
  if (entries.length) api.getContentsPlacement.mockResolvedValue(placementList(...entries))
  wrapper = mount(ContentsPlacementOverview, { attachTo: document.body, props: { check: { mediaTypes: [] } } })
  await flushPromises()
}
const button = (text, parent = document.body) => [...parent.querySelectorAll('button')].find(element => element.textContent.trim() === text)
const dialog = () => document.querySelector('dialog')
async function press(element) { element.click(); await flushPromises() }

beforeEach(() => { vi.clearAllMocks() })
afterEach(() => { wrapper?.unmount() })

it('lists each library that passes with its figures, turns on exactly those, and names the ones that were skipped', async () => {
  await open(attic, barn, cellar)
  await press(button(TURN_ON))
  expect([...dialog().querySelectorAll('li')].map(item => item.textContent.replace(/\s+/g, ' ').trim())).toEqual([
    'Fixture AtticOf 1,412 tested titles in this library, 1,128 would have been placed here without asking at your threshold (85). ' +
      '3 titles from other libraries would have been placed here too.',
    'Fixture BarnOf 90 tested titles in this library, 41 would have been placed here without asking at your threshold (85). ' +
      'No title from another library would have been placed here.'])
  expect(dialog().textContent).toContain('A library that passes later stays off until you turn it on.')

  api.enablePassingContentsPlacement.mockResolvedValue({ data: { enabled: [2], skipped: [{ libraryId: 1, reason: 'too_few_titles' }] } })
  api.getContentsPlacement.mockResolvedValue(placementList({ ...attic, ...notPassing('too_few_titles') }, { ...barn, ...inUse }, cellar))
  const confirm = button('Turn on for these 2 libraries', dialog())
  confirm.click()
  confirm.click()
  await flushPromises()
  expect(api.enablePassingContentsPlacement.mock.calls).toEqual([[[1, 2]]])
  const result = dialog().querySelector('[role="status"]')
  expect(result.textContent).toContain('Turned on for: Fixture Barn.')
  expect([...result.querySelectorAll('li')].map(item => item.textContent.trim())).toEqual(['Fixture Attic: Fewer than 30 titles, which is too few to judge by.'])
  expect(document.activeElement).toBe(result)
  await press(button('Close', dialog()))
  expect(wrapper.text()).toContain('On and in use: Fixture Barn.')
  expect(wrapper.text()).toContain('Off: 2 libraries.')
})

it('has no button when there is nothing to turn on', async () => {
  await open({ ...attic, ...inUse }, cellar, placementEntry(4, 'Fixture Den', notInUse('confirm_again')))
  expect(wrapper.find('button').exists()).toBe(false)
  expect(wrapper.text()).toContain('No other library can be turned on now.')
  wrapper.unmount()
  await open({ ...attic, ...inUse })
  expect(wrapper.find('button').exists()).toBe(false)
  expect(wrapper.text()).not.toContain('No other library')
})

it('says that nothing is known after a request that failed, and lets it be sent again', async () => {
  await open(attic)
  await press(button(TURN_ON))
  api.enablePassingContentsPlacement.mockRejectedValueOnce(failure(503)).mockResolvedValueOnce({ data: { enabled: [1], skipped: [] } })
  await press(button('Turn on for this library', dialog()))
  expect(document.activeElement.getAttribute('role')).toBe('alert')
  expect(document.activeElement.textContent).toContain("Classifarr didn't say whether this was saved.")
  await press(button('Turn on for this library', dialog()))
  expect(dialog().textContent).toContain('Turned on for: Fixture Attic.')
})

it('shows nothing to an account that may not read it, and says when it could not be loaded', async () => {
  api.getContentsPlacement.mockRejectedValue(failure(403))
  await open()
  expect(wrapper.text()).toBe('')
  wrapper.unmount()
  api.getContentsPlacement.mockRejectedValue(failure(503))
  await open()
  expect(wrapper.get('[role="alert"]').text()).toBe("Classifarr couldn't load whether placement from contents is on.")
  api.getContentsPlacement.mockResolvedValue(placementList(attic))
  await press(button('Try again'))
  expect(wrapper.text()).toContain('Off: 1 library. It can be turned on.')
})

it('reads the state again with the test, and not while the summary is paused', async () => {
  await open(attic)
  expect(api.getContentsPlacement).toHaveBeenCalledTimes(1)
  await wrapper.setProps({ check: { mediaTypes: [{}] } })
  await flushPromises()
  expect(api.getContentsPlacement).toHaveBeenCalledTimes(2)
})
