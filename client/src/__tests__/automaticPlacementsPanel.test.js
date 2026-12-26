/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import AutomaticPlacementsPanel from '@/components/command-center/AutomaticPlacementsPanel.vue'
import { SHELVES, failure, pauseList, pausedLibrary, placedTitle, placementList } from './fixtures/automaticPlacements'

const { api, toast } = vi.hoisted(() => ({
  api: { getAutomaticPlacements: vi.fn(), markPlacementRight: vi.fn(), moveToLibrary: vi.fn(), recordCorrectionWithoutMoving: vi.fn(),
    getLibraries: vi.fn(), getPlacementPauses: vi.fn(), resumeAutomaticPlacement: vi.fn(), getUserProfile: vi.fn() },
  toast: { success: vi.fn() },
}))
vi.mock('@/api', () => ({ default: api }))
vi.mock('@/stores/toast', () => ({ useToast: () => toast }))

let wrapper
async function open(items = [placedTitle(1)], change, libraries = SHELVES) {
  if (items) api.getAutomaticPlacements.mockResolvedValue(placementList(items, change))
  wrapper = mount(AutomaticPlacementsPanel, { props: { libraries }, attachTo: document.body, global: { stubs: { RouterLink: { props: ['to'], template: '<a :data-to="JSON.stringify(to)"><slot /></a>' } } } })
  await flushPromises()
  return wrapper
}
const rows = () => wrapper.findAll('.placement')
const press = async (scope, text) => { await scope.findAll('button').find(button => button.text() === text).trigger('click'); await flushPromises() }
const has = (scope, text) => scope.findAll('button').some(button => button.text() === text)
/** The dialog is drawn at the end of the page. */
const dialog = () => document.querySelector('dialog')
const dialogButton = text => [...dialog().querySelectorAll('button')].find(button => button.textContent.trim() === text)
const pressInDialog = async (text) => { dialogButton(text).click(); await flushPromises() }
async function chooseTarget(id) {
  const select = dialog().querySelector('select')
  select.value = String(id)
  select.dispatchEvent(new Event('change'))
  await flushPromises()
}
const lastRequest = () => api.getAutomaticPlacements.mock.lastCall[0]

beforeEach(() => {
  vi.resetAllMocks()
  api.getLibraries.mockResolvedValue(SHELVES)
  api.getPlacementPauses.mockResolvedValue(pauseList([]))
  api.getUserProfile.mockResolvedValue({ role: 'admin' })
})
afterEach(() => { wrapper?.unmount(); vi.useRealTimers() })

describe('the list of what was placed automatically', () => {
  it.each([
    [{ days_left: 9 }, 'Not reviewed · used as an example in 9 days', ['Looks right', 'Move to…']],
    [{ days_left: 1 }, 'Not reviewed · used as an example in 1 day', ['Looks right', 'Move to…']],
    [{ state: 'right', days_left: null }, 'Marked right', ['Move to…']],
    [{ state: 'corrected', days_left: null, corrected_to: { id: 2, name: 'Fixture Cellar' } }, 'Moved to Fixture Cellar', ['Move to…']],
    [{ state: 'corrected', days_left: null }, 'Moved to another library', ['Move to…']],
    [{ state: 'aged', days_left: null }, 'Not reviewed · now used as an example', ['Looks right', 'Move to…']],
    [{ move: 'in_progress' }, 'Move in progress', []],
    [{ move: 'needs_attention' }, 'Move needs attention', []],
    [{ move: 'stopped' }, 'Not reviewed · used as an example in 9 days · An earlier move stopped', ['Looks right', 'Move to…']],
  ])('%j', async (change, text, buttons) => {
    await open([placedTitle(1, change)])
    const [row] = rows()
    expect(row.find('h3').text().replace(/\s+/g, ' ')).toBe('Invented title 1 (2024) → placed in Fixture Attic')
    expect(row.find('.placement-state').text()).toBe(text)
    expect(row.findAll('button').map(button => button.text())).toEqual(buttons)
  })

  it('names a library that was left out for a limit, tells equal names apart and shows markup as text', async () => {
    await open([placedTitle(1, { title: '<b>Bold</b>', unreadable_limit: [{ library_id: 7, library_name: 'Fixture Attic' }] })])
    expect(rows()[0].text()).toContain('Fixture Attic (#7) was not considered: a limit could not be checked.')
    expect(rows()[0].find('h3').text()).toContain('Fixture Attic (#1)')
    expect(rows()[0].find('h3').text()).toContain('<b>Bold</b>')
    expect(wrapper.find('b').exists()).toBe(false)
  })

  it('tells a library from another active one with its name, but not from one for the other kind of titles', async () => {
    const named = (id, media_type) => ({ id, name: 'Fixture Attic', media_type, is_active: true })
    await open([placedTitle(1)], {}, [named(1, 'movie'), named(6, 'tv')])
    expect(rows()[0].find('h3').text()).toMatch(/Fixture Attic$/)
    wrapper.unmount()
    await open([placedTitle(1)], {}, [named(1, 'movie'), named(6, 'movie')])
    expect(rows()[0].find('h3').text()).toMatch(/Fixture Attic \(#1\)$/)
  })

  it('opens History with the title whose move needs attention', async () => {
    await open([placedTitle(1, { move: 'needs_attention', title: 'Invented & title? 3' })])
    const link = rows()[0].find('a')
    expect(link.text()).toBe('See what to do in History')
    expect(JSON.parse(link.attributes('data-to'))).toEqual({ path: '/history', query: { search: 'Invented & title? 3' } })
  })

  it('says when there is nothing', async () => {
    await open([])
    expect(wrapper.text()).toContain('Classifarr has not placed anything on its own in the last 90 days.')
    expect(wrapper.find('select').exists()).toBe(false)
  })

  it('says that it could not be loaded, which never looks like nothing, and loads it again', async () => {
    api.getAutomaticPlacements.mockRejectedValue(failure(503))
    await open(null)
    expect(wrapper.find('[role=alert]').text()).toBe('The titles that Classifarr placed on its own could not be loaded.')
    expect(wrapper.text()).not.toContain('has not placed anything')
    api.getAutomaticPlacements.mockResolvedValue(placementList([placedTitle(1)]))
    await press(wrapper, 'Try again')
    expect(rows()).toHaveLength(1)
    expect(wrapper.find('[role=alert]').exists()).toBe(false)
  })

  it('keeps the list when it can only not be refreshed', async () => {
    vi.useFakeTimers()
    await open()
    api.getAutomaticPlacements.mockRejectedValue(failure())
    await vi.advanceTimersByTimeAsync(121_000)
    expect(rows()).toHaveLength(1)
    expect(wrapper.find('[role=alert]').text()).toBe('The list could not be refreshed, so it may be out of date.')
  })

  it('is not there for an account that may not read it', async () => {
    api.getAutomaticPlacements.mockRejectedValue(failure(403))
    await open(null)
    expect(wrapper.find('section').exists()).toBe(false)
  })

  it('reads page after page, and says when one could not be loaded', async () => {
    await open(Array.from({ length: 20 }, (_, index) => placedTitle(21 - index)), { next: '2' })
    api.getAutomaticPlacements.mockRejectedValueOnce(failure(500))
    await press(wrapper, 'Show more')
    expect(wrapper.text()).toContain('More titles could not be loaded.')
    expect(rows()).toHaveLength(20)
    api.getAutomaticPlacements.mockResolvedValue(placementList([placedTitle(1)]))
    await press(wrapper, 'Try again')
    expect(lastRequest()).toEqual({ limit: 20, before: '2' })
    expect(rows()).toHaveLength(21)
    expect(rows().at(-1).find('h3').text()).toContain('Invented title 1 (2024)')
    expect(has(wrapper, 'Show more')).toBe(false)
  })

  it('shows only the chosen state, with how many there are', async () => {
    await open([placedTitle(1), placedTitle(2, { state: 'right', days_left: null })])
    const filter = wrapper.find('select[aria-label="Show placed titles"]')
    expect(filter.findAll('option').map(option => option.text())).toEqual(['All (2)', 'Not reviewed (1)', 'Marked right (1)', 'Moved (0)', 'Now used as an example (0)'])
    api.getAutomaticPlacements.mockResolvedValue(placementList([]))
    await filter.setValue('corrected')
    await flushPromises()
    expect(lastRequest()).toEqual({ limit: 20, state: 'corrected' })
    expect(wrapper.text()).toContain('There are no such titles.')
  })
})

describe('"Looks right"', () => {
  it('is sent once for a double click, and the row says so', async () => {
    await open([placedTitle(1), placedTitle(2)])
    let answer
    api.markPlacementRight.mockReturnValue(new Promise((resolve) => { answer = resolve }))
    const button = rows()[0].findAll('button')[0]
    expect(button.attributes('aria-label')).toBe('Looks right: Invented title 1')
    button.element.click()
    button.element.click()
    await flushPromises()
    expect(api.markPlacementRight.mock.calls).toEqual([['1']])
    answer({ data: { classification_id: '1', state: 'right', changed: true } })
    await flushPromises()
    expect(rows()[0].find('.placement-state').text()).toBe('Marked right')
    expect(document.activeElement).toBe(rows()[0].find('.placement-state').element)
    expect(has(rows()[0], 'Looks right')).toBe(false)
    expect(wrapper.find('option[value=right]').text()).toBe('Marked right (1)')
    expect(has(rows()[1], 'Looks right')).toBe(true)
  })

  it.each([
    ['not_an_automatic_placement', 'Classifarr did not place this title on its own, or its library no longer exists.'],
    ['already_corrected', 'This title was moved to another library.'],
    ['move_in_progress', 'This title is being moved.'],
  ])('says why it is refused, and reads the list again: %s', async (code, message) => {
    await open()
    api.markPlacementRight.mockRejectedValue(failure(409, { error: message, code, message }))
    await press(rows()[0], 'Looks right')
    expect(rows()[0].find('[role=alert]').text()).toBe(message)
    expect(api.getAutomaticPlacements).toHaveBeenCalledTimes(2)
  })

  it('can be tried again after a failure', async () => {
    await open()
    api.markPlacementRight.mockRejectedValueOnce(failure(503))
    await press(rows()[0], 'Looks right')
    expect(rows()[0].find('[role=alert]').text()).toBe("Couldn't save it. Try again.")
    api.markPlacementRight.mockResolvedValue({ data: {} })
    await press(rows()[0], 'Looks right')
    expect(rows()[0].find('.placement-state').text()).toBe('Marked right')
    expect(rows()[0].find('[role=alert]').exists()).toBe(false)
  })
})

describe('"Move to…"', () => {
  const openDialog = async (item = placedTitle(1)) => { await open([item]); await press(rows()[0], 'Move to…') }
  const offered = () => [...dialog().querySelectorAll('option')].map(option => option.textContent.trim())

  it('offers the other active libraries for this kind of title', async () => {
    await openDialog()
    expect(dialog().querySelector('h3').textContent.trim()).toBe('Move Invented title 1 to')
    expect(offered()).toEqual(['Choose library...', 'Fixture Cellar', 'Fixture Den'])
    expect(dialogButton('Move and remember').disabled).toBe(true)
  })

  it.each([
    ['leaves out the library that it was moved to', { state: 'corrected', corrected_to: { id: 2, name: 'Fixture Cellar' } }, ['Fixture Attic', 'Fixture Den']],
    ['offers every library after a stopped move, because the files may be in either', { move: 'stopped' }, ['Fixture Attic', 'Fixture Cellar', 'Fixture Den']],
  ])('%s', async (_, change, names) => {
    await openDialog(placedTitle(1, change))
    expect(offered().slice(1)).toEqual(names)
  })

  it('works with one library, with many, and with equal names', async () => {
    api.getLibraries.mockResolvedValue([SHELVES[0]])
    await openDialog()
    expect(dialog().textContent).toContain('There is no other library for this title.')
    expect(dialogButton('Move and remember').disabled).toBe(true)
    await pressInDialog('Cancel')
    api.getLibraries.mockResolvedValue([SHELVES[0], ...Array.from({ length: 60 }, (_, index) => ({ id: index + 10, name: 'Fixture Shelf', media_type: 'movie' }))])
    await press(rows()[0], 'Move to…')
    expect(offered()).toHaveLength(61)
    expect(new Set(offered()).size).toBe(61)
  })

  it('says that the libraries could not be loaded', async () => {
    api.getLibraries.mockRejectedValueOnce(failure(500))
    await openDialog()
    expect(dialog().querySelector('[role=alert]').textContent.trim()).toBe('The libraries could not be loaded.')
    expect(dialog().textContent).not.toContain('There is no other library')
    await pressInDialog('Try again')
    expect(offered()).toHaveLength(3)
  })

  it('moves once for a double click, then closes, says so and reads the list again', async () => {
    await openDialog()
    let answer
    api.moveToLibrary.mockReturnValue(new Promise((resolve) => { answer = resolve }))
    await chooseTarget(2)
    dialogButton('Move and remember').click()
    dialogButton('Move and remember').click()
    await flushPromises()
    expect(api.moveToLibrary.mock.calls).toEqual([['1', 2]])
    expect(dialog().textContent).toContain('Moving the files. This can take a while.')
    // It cannot be closed while the answer is missing.
    dialog().querySelector('[aria-label^="Close"]').click()
    await flushPromises()
    expect(dialog()).not.toBeNull()
    api.getAutomaticPlacements.mockResolvedValue(placementList([placedTitle(1, { state: 'corrected', corrected_to: { id: 2, name: 'Fixture Cellar' } })]))
    answer({ data: { success: true } })
    await flushPromises()
    expect(dialog()).toBeNull()
    expect(toast.success).toHaveBeenCalledWith('Moved to Fixture Cellar and recorded.')
    expect(rows()[0].find('.placement-state').text()).toBe('Moved to Fixture Cellar')
    expect(api.getPlacementPauses).toHaveBeenCalledTimes(2)
  })

  it('offers to record it when the move cannot start, and records it once', async () => {
    await openDialog()
    api.moveToLibrary.mockRejectedValue(failure(409, { code: 'move_not_supported', message: 'The libraries use different servers.', record_only: true }))
    await chooseTarget(2)
    await pressInDialog('Move and remember')
    const alert = dialog().querySelector('[role=alert]')
    expect(alert.textContent.trim()).toBe("Couldn't move it: The libraries use different servers.")
    expect(document.activeElement).toBe(alert)
    expect(dialog().textContent).toContain('The files stay where they are. Classifarr remembers Fixture Cellar for this title.')
    let answer
    api.recordCorrectionWithoutMoving.mockReturnValue(new Promise((resolve) => { answer = resolve }))
    const record = dialogButton('Record it without moving')
    record.click()
    record.click()
    await flushPromises()
    expect(api.recordCorrectionWithoutMoving.mock.calls).toEqual([['1', 2]])
    answer({ data: {} })
    await flushPromises()
    expect(dialog()).toBeNull()
    expect(toast.success).toHaveBeenCalledWith('Recorded. Classifarr remembers Fixture Cellar for this title.')
  })

  it('takes the offer back when another library is chosen', async () => {
    await openDialog()
    api.moveToLibrary.mockRejectedValue(failure(409, { code: 'move_not_supported', message: 'No.', record_only: true }))
    await chooseTarget(2)
    await pressInDialog('Move and remember')
    await chooseTarget(3)
    expect(dialogButton('Record it without moving')).toBeUndefined()
    expect(dialog().querySelector('[role=alert]')).toBeNull()
    expect(dialogButton('Move and remember').disabled).toBe(false)
  })

  it.each([
    ['move_busy', 409, { message: 'Another media move is active. Retry shortly.', record_only: false }],
    ['move_target_conflict', 409, { message: 'This classification already has an unfinished move.', record_only: false }],
    [undefined, 400, { error: 'This item is already assigned to the destination library; no move was started.' }],
  ])('shows only the reason when nothing can be recorded: %s', async (code, status, data) => {
    await openDialog()
    api.moveToLibrary.mockRejectedValue(failure(status, { code, ...data }))
    await chooseTarget(2)
    await pressInDialog('Move and remember')
    expect(dialog().querySelector('[role=alert]').textContent.trim()).toBe(`Couldn't move it: ${data.message ?? data.error}`)
    expect(dialogButton('Record it without moving')).toBeUndefined()
    expect(api.getAutomaticPlacements).toHaveBeenCalledTimes(2)
  })

  it('does not promise that the files stayed when an earlier move stopped', async () => {
    await openDialog(placedTitle(1, { move: 'stopped' }))
    const message = 'An earlier move of this title stopped because the title changed. Its files may be in the old or the new folder.'
    api.moveToLibrary.mockRejectedValue(failure(409, { code: 'move_classification_changed', message, record_only: true }))
    await chooseTarget(1)
    await pressInDialog('Move and remember')
    expect(dialog().textContent).toContain(message)
    expect(dialog().textContent).not.toContain('The files stay where they are')
    expect(dialogButton('Record it without moving')).toBeDefined()
  })

  it('says when the move is finished in the background', async () => {
    await openDialog()
    api.moveToLibrary.mockRejectedValue(failure(503, { code: 'move_dependency_unavailable', message: 'Radarr is unavailable.' }))
    await chooseTarget(2)
    api.getAutomaticPlacements.mockResolvedValue(placementList([placedTitle(1, { move: 'in_progress' })]))
    await pressInDialog('Move and remember')
    expect(dialog().querySelector('[role=alert]').textContent.trim()).toBe('The move is being finished. Classifarr records it when the files are in place.')
    expect(dialogButton('Move and remember')).toBeUndefined()
    await pressInDialog('Close')
    expect(dialog()).toBeNull()
    expect(rows()[0].find('.placement-state').text()).toBe('Move in progress')
    // The button that opened it is gone, so the keyboard continues at the heading.
    expect(document.activeElement).toBe(wrapper.find('h2').element)
  })

  it.each([['no answer', undefined, {}], ['a database that is too slow', 503, { code: 'DATABASE_STATEMENT_TIMEOUT' }], ['an error', 500, {}]])(
    'does not claim anything after %s', async (_, status, data) => {
      await openDialog()
      api.moveToLibrary.mockRejectedValue(failure(status, data))
      await chooseTarget(2)
      await pressInDialog('Move and remember')
      expect(dialog().querySelector('[role=alert]').textContent.trim()).toBe("Classifarr didn't say whether the move worked. Check the list before you try again.")
      expect(dialogButton('Record it without moving')).toBeUndefined()
      expect(dialogButton('Move and remember')).toBeUndefined()
      expect(toast.success).not.toHaveBeenCalled()
    })

  it('says why recording is refused', async () => {
    await openDialog()
    api.moveToLibrary.mockRejectedValue(failure(409, { code: 'move_not_supported', message: 'No.', record_only: true }))
    api.recordCorrectionWithoutMoving.mockRejectedValue(failure(409, { code: 'move_in_progress', message: 'This title is being moved.', record_only: false }))
    await chooseTarget(2)
    await pressInDialog('Move and remember')
    await pressInDialog('Record it without moving')
    expect(dialog().querySelector('[role=alert]').textContent.trim()).toBe("Couldn't record it: This title is being moved.")
    expect(dialogButton('Record it without moving')).toBeUndefined()
  })
})

describe('a paused library', () => {
  const TEXT = 'Automatic placement into Fixture Attic is paused. 3 of its last 20 automatic placements were moved to another library.'
  const notice = () => wrapper.find('[aria-label="Paused automatic placement"]')
  beforeEach(() => { api.getPlacementPauses.mockResolvedValue(pauseList([pausedLibrary(1, 'Fixture Attic'), pausedLibrary(2, 'Fixture Cellar', { paused: false, corrected: 0 })])) })

  it('is resumed once for a double click, and read again', async () => {
    await open()
    expect(notice().text()).toContain(TEXT)
    expect(notice().text()).not.toContain('Fixture Cellar')
    const entry = pausedLibrary(1, 'Fixture Attic', { paused: false, corrected: 0, placements: 0, resumed_at: '2026-03-10T12:00:00Z' })
    api.resumeAutomaticPlacement.mockResolvedValue({ data: entry })
    api.getPlacementPauses.mockResolvedValue(pauseList([entry]))
    const button = notice().find('button')
    expect(button.attributes('aria-label')).toBe('Resume automatic placement into Fixture Attic')
    button.element.click()
    button.element.click()
    await flushPromises()
    expect(api.resumeAutomaticPlacement.mock.calls).toEqual([[1]])
    expect(api.getPlacementPauses).toHaveBeenCalledTimes(2)
    expect(notice().text()).toBe('Resumed. Classifarr counts again from now.')
    expect(document.activeElement).toBe(notice().find('[role=status]').element)
  })

  const attic = (id, media_type) => ({ id, name: 'Fixture Attic', media_type, is_active: true })
  it.each([
    ['one other for movies', [attic(1, 'movie'), attic(6, 'movie')], [], ['Fixture Attic (#1)']],
    ['one for TV that has no placements', [attic(1, 'movie'), attic(5, 'tv')], [], ['Fixture Attic (Movies)']],
    ['one for TV that is paused too', [], [pausedLibrary(5, 'Fixture Attic', { media_type: 'tv' })], ['Fixture Attic (Movies)', 'Fixture Attic (TV)']],
    ['others for both', [attic(6, 'movie')], [pausedLibrary(5, 'Fixture Attic', { media_type: 'tv' })], ['Fixture Attic (#1) (Movies)', 'Fixture Attic (TV)']],
    ['only itself, renamed since the page was opened', [{ ...attic(1, 'movie'), name: 'Fixture Barn' }, { ...attic(5, 'tv'), name: 'Fixture Barn' }], [], ['Fixture Attic']],
  ])('is told apart from another library with its name: %s', async (_name, known, morePauses, names) => {
    api.getPlacementPauses.mockResolvedValue(pauseList([pausedLibrary(1, 'Fixture Attic'), ...morePauses]))
    await open(undefined, {}, known)
    expect(notice().findAll('.placement-pause-library span:first-child').map(text => text.text().match(/into (.*) is paused/)?.[1]).filter(Boolean)).toEqual(names)
    expect(notice().findAll('button').map(button => button.attributes('aria-label'))).toEqual(names.map(name => `Resume automatic placement into ${name}`))
  })

  it('can only be resumed by an administrator', async () => {
    api.getUserProfile.mockResolvedValue({ role: 'user' })
    await open()
    expect(notice().text()).toBe(TEXT)
    expect(notice().find('button').exists()).toBe(false)
  })

  it.each([[403, 'Only an administrator can resume it.'], [503, "Couldn't resume it. Try again."]])('says when it could not be resumed: %i', async (status, text) => {
    api.getUserProfile.mockRejectedValue(failure(500))
    api.resumeAutomaticPlacement.mockRejectedValue(failure(status))
    await open()
    await press(notice(), 'Resume')
    expect(notice().find('[role=alert]').text()).toBe(text)
    expect(notice().text()).toContain(TEXT)
  })

  it('says that it is not known whether a library is paused', async () => {
    api.getPlacementPauses.mockRejectedValueOnce(failure(500))
    await open()
    expect(notice().find('[role=alert]').text()).toBe("Classifarr couldn't load whether automatic placement is paused.")
    await press(notice(), 'Try again')
    expect(notice().text()).toContain(TEXT)
    expect(notice().find('[role=alert]').exists()).toBe(false)
  })
})
