/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount, RouterLinkStub } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import api from '@/api'
import Libraries from '@/views/Libraries.vue'
import { failure } from './fixtures/automaticPlacements'
import { inUse, notInUse, notPassing, placementEntry, placementList, placementTest } from './fixtures/contentsPlacement'
import { libraryContentsEntry, libraryContentsResponse, similarTitleData, withoutReport } from './fixtures/libraryContentsCheck'

vi.mock('@/api', () => ({ default: { getLibraries: vi.fn(), getSyncStatus: vi.fn(), getPlacementPauses: vi.fn(), getLibraryContentsCheck: vi.fn(),
  getContentsPlacement: vi.fn(), setContentsPlacement: vi.fn() } }))
vi.mock('@/composables/useServiceRequirements', async () => {
  const { ref } = await import('vue')
  return { useServiceRequirements: () => ({ canUseFeature: ref(true), lockdownTooltip: ref(''), firstUnavailableService: ref(null) }) }
})

const push = vi.fn()
const LIBRARIES = [{ id: 1, name: 'Fixture Attic', media_type: 'movie', priority: 1, is_active: true },
  { id: 2, name: 'Fixture Barn', media_type: 'movie', priority: 2, is_active: true }]
const barn = placementEntry(2, 'Fixture Barn', notPassing('too_few_titles'))
let wrapper
async function open(...entries) {
  if (entries.length) api.getContentsPlacement.mockResolvedValue(placementList(...entries))
  wrapper = mount(Libraries, { attachTo: document.body, global: { plugins: [createPinia()], mocks: { $router: { push } }, stubs: { RouterLink: RouterLinkStub,
    MappingWarningBanner: true, LibraryOverlapSummary: true, LibraryObservationHealth: true, LibrarySourceObservations: true,
    LibrarySourceRepairWorklist: true, LibraryObservationHistory: true, LibraryImportLink: true } } })
  await flushPromises()
}
const attic = (values = {}) => placementEntry(1, 'Fixture Attic', values)
const card = name => wrapper.findAll('h3').find(heading => heading.text() === name).element.closest('.cursor-pointer')
const switchOf = name => document.querySelector(`[role="switch"][aria-label="Placement from contents for ${name}"]`)
const stateOf = name => document.getElementById(switchOf(name).getAttribute('aria-describedby')).textContent.trim().replace(/\s+/g, ' ')
const dialog = () => document.querySelector('dialog')
const buttonIn = (parent, text) => [...parent.querySelectorAll('button')].find(button => button.textContent.trim() === text)
async function press(element) { element.click(); await flushPromises() }

beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
  api.getLibraries.mockResolvedValue(LIBRARIES)
  api.getSyncStatus.mockResolvedValue({ isRunning: false })
  api.getPlacementPauses.mockRejectedValue(failure(403))
  api.getLibraryContentsCheck.mockResolvedValue(libraryContentsResponse())
  api.setContentsPlacement.mockResolvedValue({ data: attic(inUse) })
})
afterEach(() => { wrapper?.unmount(); wrapper = null })

it('turns one library on only after its figures were confirmed, without opening the library', async () => {
  await open(attic({ recent: { requests: 40, wouldPlace: 22, elsewhereThanPlaced: 1 } }), barn)
  expect([switchOf('Fixture Attic').getAttribute('aria-checked'), stateOf('Fixture Attic')]).toEqual(['false', 'Off. You can turn it on.'])
  await press(switchOf('Fixture Attic'))
  expect(api.setContentsPlacement).not.toHaveBeenCalled()
  expect(switchOf('Fixture Attic').getAttribute('aria-checked')).toBe('false')
  expect(document.getElementById(dialog().getAttribute('aria-labelledby')).textContent.trim()).toBe('Turn on placement from contents for "Fixture Attic"?')
  expect(dialog().textContent).toContain('Of 1,412 tested titles in this library, 1,128 would have been placed here without asking at your threshold (85). ' +
    '3 titles from other libraries would have been placed here too.')
  expect(dialog().textContent).toContain('Of the last 40 requests that pointed to this library, 22 would have been placed without asking; 1 of them ended in another library.')

  expect(wrapper.text()).toContain('Placement from contents: where you turn it on, Classifarr places a requested title without asking')

  const confirm = buttonIn(dialog(), 'Turn on')
  confirm.click()
  confirm.click()
  await flushPromises()
  expect(api.setContentsPlacement.mock.calls).toEqual([[1, true]])
  expect(dialog()).toBeNull()
  expect([switchOf('Fixture Attic').getAttribute('aria-checked'), stateOf('Fixture Attic')]).toEqual(['true', 'On and in use.'])
  expect(push).not.toHaveBeenCalled()
})

it('changes nothing when the question is cancelled', async () => {
  await open(attic(), barn)
  await press(switchOf('Fixture Attic'))
  await press(buttonIn(dialog(), 'Cancel'))
  expect(dialog()).toBeNull()
  expect(api.setContentsPlacement).not.toHaveBeenCalled()
  expect(stateOf('Fixture Attic')).toBe('Off. You can turn it on.')
})

it('turns it off at once, with one request for a double click', async () => {
  api.setContentsPlacement.mockResolvedValue({ data: attic(notPassing('not_tested', { test: null })) })
  await open(attic(notInUse('not_tested', { test: null })), barn)
  expect(stateOf('Fixture Attic')).toBe('On, but not in use: waiting for a new test.')
  const control = switchOf('Fixture Attic')
  control.click()
  control.click()
  await flushPromises()
  expect(api.setContentsPlacement.mock.calls).toEqual([[1, false]])
  expect(dialog()).toBeNull()
  expect(stateOf('Fixture Attic')).toBe('Off. Not tested yet. The test runs by itself.')
  // It can't be turned on again now, so the keyboard continues at the reason.
  expect(switchOf('Fixture Attic').disabled).toBe(true)
  expect(document.activeElement.textContent).toContain('Not tested yet.')
})

it('has a switch that can not be used where the library does not pass, with the reason and the way to a rule', async () => {
  await open(attic(notPassing('not_separable', { notSeparableFrom: [{ libraryId: 2, name: 'Fixture Barn' }] })), barn)
  expect([switchOf('Fixture Attic').disabled, switchOf('Fixture Barn').disabled]).toEqual([true, true])
  expect(stateOf('Fixture Attic')).toBe("Off. Its contents can't be told apart from Fixture Barn. Set a rule for libraries with the same contents")
  const links = wrapper.findAllComponents(RouterLinkStub).filter(link => link.text().startsWith('Set a rule'))
  expect(links.map(link => link.props('to'))).toEqual([{ path: '/settings', query: { tab: 'libraries' } }])
  // The line about the test would say the same again.
  expect(card('Fixture Attic').textContent).not.toContain('Library contents:')
  await press(switchOf('Fixture Attic'))
  expect(dialog()).toBeNull()
})

it('asks for the confirmation of a new test after the scoring changed', async () => {
  await open(attic(notInUse('confirm_again', { test: placementTest({ testedTitles: 2000, wouldPlace: 1500, wouldPlaceRight: 1500 }) })), barn)
  expect(stateOf('Fixture Attic')).toBe('On, but not in use: the scoring changed with an update. Check the new test result and confirm.')
  await press(document.querySelector('[aria-label="Confirm placement from contents for Fixture Attic"]'))
  expect(dialog().textContent).toContain('Of 2,000 tested titles in this library, 1,500 would have been placed here without asking')
  expect(dialog().textContent).toContain('No title from another library would have been placed here.')
  await press(buttonIn(dialog(), 'Confirm'))
  expect(api.setContentsPlacement.mock.calls).toEqual([[1, true]])
  expect(stateOf('Fixture Attic')).toBe('On and in use.')
})

it('needs no test for the only library of its kind', async () => {
  await open(attic({ onlyOfItsKind: true, test: null }))
  await press(switchOf('Fixture Attic'))
  expect(dialog().textContent).toContain('Fixture Attic is your only movie library. Every movie request will be placed here without asking')
})

it('shows why the server refused it, and does not offer to try the same again', async () => {
  await open(attic(), barn)
  await press(switchOf('Fixture Attic'))
  api.setContentsPlacement.mockRejectedValue(failure(409, { error: 'library_not_passing', reason: 'not_reliable' }))
  api.getContentsPlacement.mockResolvedValue(placementList(attic(notPassing('not_reliable')), barn))
  await press(buttonIn(dialog(), 'Turn on'))
  const alert = dialog().querySelector('[role="alert"]')
  expect(alert.textContent.trim()).toBe('It was not turned on. Not reliable enough yet: the test did not find a score at which placements were right often enough.')
  expect(document.activeElement).toBe(alert)
  expect(buttonIn(dialog(), 'Turn on')).toBeUndefined()
  await press(buttonIn(dialog(), 'Close'))
  expect(switchOf('Fixture Attic').disabled).toBe(true)
})

it('shows what holds after a change that nobody confirmed', async () => {
  await open(attic(inUse), barn)
  api.setContentsPlacement.mockRejectedValue(failure(503))
  api.getContentsPlacement.mockResolvedValue(placementList(attic(), barn))
  await press(switchOf('Fixture Attic'))
  expect(stateOf('Fixture Attic')).toBe('Off. You can turn it on.')
  expect(card('Fixture Attic').querySelector('[role="alert"]').textContent).toContain("Classifarr didn't say whether this was saved.")
})

it('shows no switch and no message to an account that may not read it', async () => {
  api.getContentsPlacement.mockRejectedValue(failure(403))
  await open()
  expect(card('Fixture Attic').textContent).toContain('Priority:')
  expect(document.querySelector('[role="switch"]')).toBeNull()
  expect(wrapper.text()).not.toContain('lacement from contents')
  expect(document.querySelector('[role="alert"]')).toBeNull()
})

it('shows no state at all while it could not be loaded, and loads it again', async () => {
  api.getContentsPlacement.mockRejectedValue(failure(503))
  await open()
  expect(document.querySelector('[role="switch"]')).toBeNull()
  expect(document.querySelector('[role="alert"]').textContent).toContain("Classifarr couldn't load whether placement from contents is on.")
  api.getContentsPlacement.mockResolvedValue(placementList(attic(inUse), barn))
  await press(buttonIn(document.body, 'Try again'))
  expect(stateOf('Fixture Attic')).toBe('On and in use.')
  expect(document.querySelector('[role="alert"]')).toBeNull()
})

it('says how far the data is that a library waits for', async () => {
  api.getLibraryContentsCheck.mockResolvedValue({ ...libraryContentsResponse(withoutReport('running', null, { progress: { tested: 250, total: 900 } })),
    similarTitleData: similarTitleData(41200, 97300) })
  await open(attic(notPassing('no_similar_titles')), placementEntry(2, 'Fixture Barn', notPassing('not_tested', { test: null })))
  expect(card('Fixture Attic').textContent).toContain('Similar-title data: 41,200 of 97,300 descriptions prepared.')
  expect(card('Fixture Barn').textContent).not.toContain('Similar-title data')
  expect(card('Fixture Barn').textContent).toContain('Testing now (250 of 900 titles)')
})

it('reads it again when a new test result arrives', async () => {
  vi.useFakeTimers()
  try {
    api.getLibraryContentsCheck.mockResolvedValueOnce(libraryContentsResponse(withoutReport('running')))
    await open(attic(notPassing('not_tested', { test: null })), barn)
    const reads = api.getContentsPlacement.mock.calls.length
    api.getLibraryContentsCheck.mockResolvedValue(libraryContentsResponse(libraryContentsEntry()))
    api.getContentsPlacement.mockResolvedValue(placementList(attic(), barn))
    await vi.advanceTimersByTimeAsync(300_000)
    expect(api.getContentsPlacement.mock.calls.length).toBeGreaterThan(reads)
    expect(stateOf('Fixture Attic')).toBe('Off. You can turn it on.')
  } finally { vi.useRealTimers() }
})
