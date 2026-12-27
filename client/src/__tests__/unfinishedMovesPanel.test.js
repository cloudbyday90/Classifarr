/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import UnfinishedMovesPanel from '@/components/command-center/UnfinishedMovesPanel.vue'
import { failure } from './fixtures/automaticPlacements'
import { givenUp, moveId, moveList, unfinishedMove, waitingMove } from './fixtures/unfinishedMoves'

const { api, toast } = vi.hoisted(() => ({
  api: { getUnfinishedMoves: vi.fn(), checkMoveAgain: vi.fn(), giveUpMove: vi.fn() },
  toast: { success: vi.fn(), info: vi.fn() },
}))
vi.mock('@/api', () => ({ default: api }))
vi.mock('@/stores/toast', () => ({ useToast: () => toast }))

const MINUTE = 60_000
let wrapper
async function open(items = [unfinishedMove(1)], total) {
  if (items) api.getUnfinishedMoves.mockResolvedValue(moveList(items, total))
  wrapper = mount(UnfinishedMovesPanel, { attachTo: document.body })
  await flushPromises()
}
const panel = () => wrapper.find('#unfinished-moves')
const heading = () => wrapper.find('h2').element
const rows = () => wrapper.findAll('.move')
const buttons = scope => scope.findAll('button').map(button => button.text())
const button = (scope, text) => scope.findAll('button').find(entry => entry.text() === text)
const press = async (scope, text) => {
  const { element } = button(scope, text)
  element.focus()
  element.click()
  await flushPromises()
}
const alertOf = scope => scope.find('[role=alert]')
/** The dialog is drawn at the end of the page. */
const dialog = () => document.querySelector('dialog')
const dialogButton = text => [...dialog().querySelectorAll('button')].find(entry => entry.textContent.trim() === text)
const pressInDialog = async (text) => { dialogButton(text).click(); await flushPromises() }

beforeEach(() => { vi.resetAllMocks() })
afterEach(() => { wrapper?.unmount(); vi.useRealTimers() })

describe('the list of unfinished moves', () => {
  it('is not there without one, before it was loaded, and for an account that may not read it', async () => {
    await open([])
    expect(panel().exists()).toBe(false)
    for (const status of [401, 403, 500, undefined]) {
      wrapper.unmount()
      api.getUnfinishedMoves.mockRejectedValue(failure(status))
      await open(null)
      expect(panel().exists()).toBe(false)
    }
  })

  it.each([
    ['move_source_remains', /^The old folder still exists\./],
    ['move_destination_missing', /^The new folder is missing\./],
    ['move_content_changed', /^The files in the new folder are not the ones Classifarr started with\./],
    ['move_remote_identity_changed', /^Radarr\/Sonarr no longer has this title/],
    ['move_remote_path_changed', /neither the old nor the new one\.$/],
    ['move_mapping_changed', /settings of one of the two libraries changed/],
    ['move_mapping_invalid', /settings of one of the two libraries changed/],
    ['move_root_changed', /no longer inside a root folder/],
    ['move_config_missing', /connection of this move was removed or switched off/],
    ['move_library_changed', /^One of the two libraries was removed or switched off\./],
    ['move_files_arrived', /^Files arrived for this title before it was moved\./],
    ['move_files_left_behind', /files arrived in the old one\./],
    ['move_dependency_unavailable', /^Classifarr could not reach Radarr\/Sonarr, the folders or its database\.$/],
    ['move_something_new', /^Classifarr could not confirm this move\. Reason: move_something_new\.$/],
  ])('says what %s means, and offers both actions', async (reason, text) => {
    await open([unfinishedMove(1, { reason_code: reason })])
    const [row] = rows()
    expect(row.find('h3').text().replace(/\s+/g, ' ')).toBe('Invented title 1 (2024) · from Movies → to Movies 4K')
    expect(row.find('.move-reason').text()).toMatch(text)
    expect(row.text()).not.toContain('checks again by itself')
    expect(buttons(row)).toEqual(['Check again', 'Give up…'])
    expect(row.findAll('button').map(entry => entry.attributes('aria-label'))).toEqual(['Check again: Invented title 1', 'Give up…: Invented title 1'])
    // Folders are shown only where they are needed.
    expect(row.text()).not.toContain('/media')
  })

  it('does not offer to check a move that can never be finished', async () => {
    await open([unfinishedMove(1, { reason_code: 'move_classification_changed' })])
    expect(rows()[0].text()).toContain('This move cannot be finished.')
    expect(buttons(rows()[0])).toEqual(['Give up…'])
  })

  it.each(['moving', 'files_verified'])('offers nothing for a move that no check failed for yet: %s', async (state) => {
    await open([waitingMove(1, { state, reason_code: null })])
    expect(rows()[0].find('.move-reason').text()).toBe('Being moved or checked.')
    expect(rows()[0].text()).not.toContain('checks again by itself')
    expect(buttons(rows()[0])).toEqual([])
  })

  it.each(['moving', 'files_verified'])('says when Classifarr checks again by itself: %s', async (state) => {
    await open([waitingMove(1, { state })])
    expect(rows()[0].text().replace(/\s+/g, ' ')).toContain(`Classifarr checks again by itself after ${new Date('2026-03-02T13:00:00Z').toLocaleString().replace(/\s+/g, ' ')}.`)
    expect(rows()[0].find('time').attributes('datetime')).toBe('2026-03-02T13:00:00Z')
    expect(buttons(rows()[0])).toEqual(['Check again', 'Give up…'])
  })

  it('names what is gone, and shows markup as text', async () => {
    await open([unfinishedMove(1, { title: null, year: null, target_library: null }), unfinishedMove(2, { title: '<b>Bold</b>', year: null, source_library: null })])
    const headings = rows().map(row => row.find('h3').text().replace(/\s+/g, ' '))
    expect(headings).toEqual(['A title that is no longer in History · from Movies → to a library that no longer exists',
      '<b>Bold</b> · from a library that no longer exists → to Movies 4K'])
    expect(wrapper.find('b').exists()).toBe(false)
  })

  it('says how many more there are', async () => {
    await open([unfinishedMove(1), unfinishedMove(2)], 14)
    expect(panel().text()).toContain('and 12 more')
    api.giveUpMove.mockResolvedValue({ data: givenUp() })
    api.getUnfinishedMoves.mockRejectedValue(failure())
    await press(rows()[0], 'Give up…')
    await pressInDialog('Give up the move')
    expect(panel().text()).toContain('and 12 more')
  })

  it('reads the list every minute, keeps it when that fails, and reads it again on request', async () => {
    vi.useFakeTimers()
    await open()
    api.getUnfinishedMoves.mockRejectedValue(failure(500))
    await vi.advanceTimersByTimeAsync(MINUTE)
    expect(api.getUnfinishedMoves).toHaveBeenCalledTimes(2)
    expect(rows()).toHaveLength(1)
    expect(alertOf(wrapper).text()).toBe('The list could not be refreshed, so it may be out of date.')
    api.getUnfinishedMoves.mockResolvedValue(moveList([unfinishedMove(1), unfinishedMove(2)]))
    await press(wrapper, 'Try again')
    expect(rows()).toHaveLength(2)
    expect(alertOf(wrapper).exists()).toBe(false)
    expect(document.activeElement).toBe(heading())
  })

  it('goes away when the account may no longer read it, and does not ask again', async () => {
    vi.useFakeTimers()
    await open()
    api.getUnfinishedMoves.mockRejectedValue(failure(403))
    await vi.advanceTimersByTimeAsync(3 * MINUTE)
    expect(panel().exists()).toBe(false)
    expect(api.getUnfinishedMoves).toHaveBeenCalledTimes(2)
  })

  it('keeps the keyboard in the panel when a refresh takes the row away or moves it', async () => {
    vi.useFakeTimers()
    await open([unfinishedMove(1), unfinishedMove(2)])
    const held = button(rows()[1], 'Give up…').element
    held.focus()
    api.getUnfinishedMoves.mockResolvedValue(moveList([unfinishedMove(2), unfinishedMove(1)]))
    await vi.advanceTimersByTimeAsync(MINUTE)
    expect(rows()[0].find('h3').text()).toContain('Invented title 2')
    expect(document.activeElement).toBe(held)
    api.getUnfinishedMoves.mockResolvedValue(moveList([]))
    await vi.advanceTimersByTimeAsync(MINUTE)
    expect(panel().text()).toContain('There are no unfinished moves.')
    expect(document.activeElement).toBe(heading())
  })

  it('leaves the keyboard alone when it is somewhere else', async () => {
    vi.useFakeTimers()
    const elsewhere = document.body.appendChild(document.createElement('button'))
    await open()
    elsewhere.focus()
    api.getUnfinishedMoves.mockResolvedValue(moveList([]))
    await vi.advanceTimersByTimeAsync(MINUTE)
    expect(rows()).toHaveLength(0)
    expect(document.activeElement).toBe(elsewhere)
    elsewhere.remove()
  })
})

describe('"Check again"', () => {
  it('is sent once for a double click, and the finished move goes', async () => {
    await open([unfinishedMove(1), unfinishedMove(2)])
    let answer
    api.checkMoveAgain.mockReturnValue(new Promise((resolve) => { answer = resolve }))
    const { element } = button(rows()[0], 'Check again')
    element.focus()
    element.click()
    element.click()
    await flushPromises()
    expect(api.checkMoveAgain.mock.calls).toEqual([[moveId(1)]])
    expect(rows()[0].find('[role=status]').text()).toBe('Checking the move. This can take a while.')
    expect(rows()[0].findAll('button').every(entry => entry.element.disabled)).toBe(true)
    expect(rows()[1].findAll('button').some(entry => entry.element.disabled)).toBe(false)
    api.getUnfinishedMoves.mockResolvedValue(moveList([unfinishedMove(2)]))
    answer({ data: { status: 'completed' } })
    await flushPromises()
    expect(rows()).toHaveLength(1)
    expect(toast.success).toHaveBeenCalledExactlyOnceWith('The move is finished and recorded.')
    expect(document.activeElement).toBe(heading())
  })

  it('does not say that a move finished which someone gave up', async () => {
    await open()
    api.checkMoveAgain.mockResolvedValue({ data: { status: 'given_up' } })
    api.getUnfinishedMoves.mockResolvedValue(moveList([]))
    await press(rows()[0], 'Check again')
    expect(toast.success).not.toHaveBeenCalled()
    expect(toast.info).toHaveBeenCalledExactlyOnceWith('This move was given up in the meantime.')
    expect(panel().text()).toContain('There are no unfinished moves.')
  })

  const NO_ANSWER = "Classifarr didn't say whether the check worked. The list shows the current state."
  it.each([
    ['why it still cannot be finished', 409, { code: 'move_source_remains', message: 'The source folder still exists.' }, {}, 'The source folder still exists.'],
    ['that another move is in the way', 409, { code: 'move_busy', message: 'Another media move is active.' }, {}, 'Classifarr is working on a move right now. Try again in a moment.'],
    ['that nothing could be reached, for a move that is checked again', 503, { code: 'move_dependency_unavailable', message: 'No.' }, { state: 'moving', next_attempt_at: '2026-03-02T13:00:00Z' },
      'Classifarr could not reach Radarr/Sonarr or the folders. It tries again by itself.'],
    ['that nothing could be reached, for a move that nobody checks', 503, { code: 'move_dependency_unavailable', message: 'No.' }, {},
      'Classifarr could not reach Radarr/Sonarr or the folders. Check again later.'],
    ['nothing after no answer', undefined, {}, {}, NO_ANSWER],
    ['nothing after an error', 500, {}, {}, NO_ANSWER],
    ['nothing when the database was too slow', 503, { code: 'DATABASE_STATEMENT_TIMEOUT' }, {}, NO_ANSWER],
  ])('says %s, reads the list again, and can be repeated', async (_, status, data, change, text) => {
    await open([unfinishedMove(1, change)])
    api.checkMoveAgain.mockRejectedValueOnce(failure(status, data))
    await press(rows()[0], 'Check again')
    expect(alertOf(rows()[0]).text()).toBe(text)
    expect(document.activeElement).toBe(rows()[0].find('.move-reason').element)
    expect(api.getUnfinishedMoves).toHaveBeenCalledTimes(2)
    expect(toast.success).not.toHaveBeenCalled()
    api.checkMoveAgain.mockResolvedValue({ data: { status: 'completed' } })
    api.getUnfinishedMoves.mockResolvedValue(moveList([]))
    await press(rows()[0], 'Check again')
    expect(rows()).toHaveLength(0)
    expect(toast.success).toHaveBeenCalledTimes(1)
  })

  it('still says what happened when the row is gone', async () => {
    await open()
    api.checkMoveAgain.mockRejectedValue(failure())
    api.getUnfinishedMoves.mockResolvedValue(moveList([]))
    await press(rows()[0], 'Check again')
    expect(toast.info).toHaveBeenCalledExactlyOnceWith(NO_ANSWER)
    expect(document.activeElement).toBe(heading())
  })

  it('does not call the operator back from somewhere else', async () => {
    const elsewhere = document.body.appendChild(document.createElement('button'))
    await open()
    let answer
    api.checkMoveAgain.mockReturnValue(new Promise((_, reject) => { answer = reject }))
    await press(rows()[0], 'Check again')
    elsewhere.focus()
    answer(failure(409, { message: 'No.' }))
    await flushPromises()
    expect(alertOf(rows()[0]).text()).toBe('No.')
    expect(document.activeElement).toBe(elsewhere)
    elsewhere.remove()
  })

  it('does not bring the finished move back with an answer that was on its way', async () => {
    vi.useFakeTimers()
    await open()
    let late
    api.getUnfinishedMoves.mockReturnValueOnce(new Promise((resolve) => { late = resolve }))
    await vi.advanceTimersByTimeAsync(MINUTE)
    api.checkMoveAgain.mockResolvedValue({ data: { status: 'completed' } })
    api.getUnfinishedMoves.mockResolvedValue(moveList([]))
    await press(rows()[0], 'Check again')
    late(moveList([unfinishedMove(1)]))
    await flushPromises()
    expect(rows()).toHaveLength(0)
  })
})

describe('"Give up…"', () => {
  it('asks first, gives up once, shows what was seen and ends at the heading', async () => {
    await open()
    await press(rows()[0], 'Give up…')
    expect(dialog().textContent).toContain('the move of Invented title 1 from Movies to Movies 4K.')
    expect(api.giveUpMove).not.toHaveBeenCalled()
    let answer
    api.giveUpMove.mockReturnValue(new Promise((resolve) => { answer = resolve }))
    const confirm = dialogButton('Give up the move')
    confirm.click()
    confirm.click()
    await flushPromises()
    expect(api.giveUpMove.mock.calls).toEqual([[moveId(1)]])
    // It cannot be closed while the answer is missing.
    dialog().dispatchEvent(new Event('cancel', { cancelable: true }))
    await flushPromises()
    expect(dialog()).not.toBeNull()
    api.getUnfinishedMoves.mockResolvedValue(moveList([]))
    answer({ data: givenUp() })
    await flushPromises()
    expect(dialog().querySelector('h3').textContent.trim()).toBe('The move was given up')
    expect(rows()).toHaveLength(0)
    await pressInDialog('Close')
    expect(dialog()).toBeNull()
    expect(panel().text()).toContain('There are no unfinished moves.')
    expect(document.activeElement).toBe(heading())
  })

  it('keeps the move, and the keyboard where it was', async () => {
    await open()
    await press(rows()[0], 'Give up…')
    await pressInDialog('Keep the move')
    expect(dialog()).toBeNull()
    expect(api.giveUpMove).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(button(rows()[0], 'Give up…').element)
  })

  it.each([
    ['it finished', 409, { code: 'move_already_completed', message: 'No.' }, 'This move finished in the meantime. Nothing was given up.'],
    ['it is not there', 404, { error: 'Move not found' }, 'Move not found'],
    ['no answer came', undefined, {}, "Classifarr didn't say whether the move was given up. The list shows the current state."],
    ['an error came', 503, { code: 'DATABASE_STATEMENT_TIMEOUT' }, "Classifarr didn't say whether the move was given up. The list shows the current state."],
    ['the answer is not readable', 200, {}, "Classifarr didn't say whether the move was given up. The list shows the current state."],
  ])('never claims that it was given up when %s', async (_, status, data, text) => {
    await open()
    if (status === 200) api.giveUpMove.mockResolvedValue({ data })
    else api.giveUpMove.mockRejectedValue(failure(status, data))
    await press(rows()[0], 'Give up…')
    await pressInDialog('Give up the move')
    const alert = dialog().querySelector('[role=alert]')
    expect(alert.textContent.trim()).toBe(text)
    expect(document.activeElement).toBe(alert)
    expect(dialog().textContent).not.toContain('The move was given up')
    expect([...dialog().querySelectorAll('button')].map(entry => entry.textContent.trim())).toEqual(['×', 'Close'])
    expect(api.getUnfinishedMoves).toHaveBeenCalledTimes(2)
  })

  it('can be tried again while Classifarr works on a move', async () => {
    await open()
    api.giveUpMove.mockRejectedValueOnce(failure(409, { code: 'move_busy', message: 'No.' }))
    await press(rows()[0], 'Give up…')
    await pressInDialog('Give up the move')
    expect(dialog().querySelector('[role=alert]').textContent.trim()).toBe('Classifarr is working on a move right now. Try again in a moment.')
    api.giveUpMove.mockResolvedValue({ data: givenUp() })
    await pressInDialog('Give up the move')
    expect(dialog().querySelector('h3').textContent.trim()).toBe('The move was given up')
  })

  it('shows the same when it was given up before, and asks about the next move without that answer', async () => {
    await open([unfinishedMove(1), unfinishedMove(2)])
    api.giveUpMove.mockResolvedValue({ data: givenUp({ oldFolder: 'absent', newFolder: 'present', arr: 'new_folder' }, { replayed: true }) })
    api.getUnfinishedMoves.mockResolvedValue(moveList([unfinishedMove(2)]))
    await press(rows()[0], 'Give up…')
    await pressInDialog('Give up the move')
    expect(dialog().querySelector('h3').textContent.trim()).toBe('The move was given up')
    expect(dialog().querySelector('li').textContent.trim()).toBe('The old folder is not there.')
    await pressInDialog('Close')
    await press(rows()[0], 'Give up…')
    expect(dialog().querySelector('h3').textContent.trim()).toBe('Give up this move?')
    expect(dialog().textContent).toContain('the move of Invented title 2')
  })
})
