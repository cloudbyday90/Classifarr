/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import api from '@/api'
import { useContentsPlacement } from '@/composables/useContentsPlacement'
import { failure } from '../fixtures/automaticPlacements'
import { inUse, notPassing, placementEntry, placementList } from '../fixtures/contentsPlacement'

vi.mock('@/api', () => ({ default: { getContentsPlacement: vi.fn(), setContentsPlacement: vi.fn(), enablePassingContentsPlacement: vi.fn() } }))

const MINUTES = 60_000
const read = api.getContentsPlacement
const attic = (values = {}) => placementEntry(1, 'Fixture Attic', values), barn = placementEntry(2, 'Fixture Barn')
let wrapper, state
async function open(options) {
  wrapper = mount({ setup: () => { state = useContentsPlacement(options); return () => null } })
  await flushPromises()
}
const states = () => state.entries.value?.map(entry => entry.state) ?? null
const pending = () => { let settle; const promise = new Promise((resolve, reject) => { settle = { resolve, reject } }); return { promise, ...settle } }

beforeEach(() => {
  vi.useFakeTimers()
  api.getContentsPlacement = read
  read.mockReset().mockResolvedValue(placementList(attic(), barn))
  api.setContentsPlacement.mockReset().mockResolvedValue({ data: attic(inUse) })
  api.enablePassingContentsPlacement.mockReset()
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
})
afterEach(() => { wrapper?.unmount(); vi.useRealTimers(); vi.restoreAllMocks() })

describe('reading', () => {
  it('reads it on opening and while the page is left open, or only when it is told to', async () => {
    await open()
    expect(states()).toEqual(['off', 'off'])
    await vi.advanceTimersByTimeAsync(2 * MINUTES)
    expect(read).toHaveBeenCalledTimes(2)
    wrapper.unmount()
    await open({ keepRefreshing: false })
    await vi.advanceTimersByTimeAsync(30 * MINUTES)
    expect(read).toHaveBeenCalledTimes(3)
  })

  it.each([401, 403, 404])('has nothing to show and does not ask again after %i', async (status) => {
    read.mockRejectedValue(failure(status))
    await open()
    expect([state.offered.value, states(), state.failed.value]).toEqual([false, null, false])
    await vi.advanceTimersByTimeAsync(30 * MINUTES)
    expect(read).toHaveBeenCalledTimes(1)
  })

  it.each([['the server is busy', () => read.mockRejectedValue(failure(503))], ['nothing answers', () => read.mockRejectedValue(failure())],
    ['the answer is something else', () => read.mockResolvedValue({ libraries: [{ libraryId: 1 }] })]])(
    'shows no state at all when %s, instead of an old one', async (_name, fail) => {
      await open()
      fail()
      await state.refresh()
      expect([state.offered.value, states(), state.byId.value.size, state.failed.value]).toEqual([true, null, 0, true])
      read.mockResolvedValue(placementList(attic(inUse)))
      await state.refresh()
      expect([states(), state.failed.value]).toEqual([['in_use'], false])
    })

  it('has nothing to show where the request does not exist', async () => {
    delete api.getContentsPlacement
    await open()
    expect([state.offered.value, states(), state.failed.value]).toEqual([false, null, false])
  })
})

describe('one library', () => {
  it('sends one request however often it is pressed, and shows what the server answered', async () => {
    const answer = pending()
    api.setContentsPlacement.mockReturnValue(answer.promise)
    await open()
    const [first, second] = [state.change(1, true), state.change(1, true)]
    expect(state.saving.value[1]).toBe(true)
    expect(states()).toEqual(['off', 'off'])
    expect(await second).toBeNull()
    answer.resolve({ data: attic(inUse) })
    expect(await first).toEqual({ problem: '' })
    expect(api.setContentsPlacement.mock.calls).toEqual([[1, true]])
    expect([states(), state.saving.value[1]]).toEqual([['in_use', 'off'], false])
    expect(read).toHaveBeenCalledTimes(1)
  })

  it('says why the server refused it, by what the libraries are now', async () => {
    await open()
    api.setContentsPlacement.mockRejectedValue(failure(409, { error: 'library_not_passing', reason: 'not_separable' }))
    read.mockResolvedValue(placementList(attic(notPassing('not_separable', { notSeparableFrom: [{ libraryId: 2, name: 'Fixture Barn' }] })), barn))
    expect(await state.change(1, true)).toEqual({ refused: true, problem: "It was not turned on. Its contents can't be told apart from Fixture Barn." })
    expect(state.byId.value.get(1).canEnable).toBe(false)
  })

  it.each([
    [403, 'Only an administrator who is signed in can change this.'], [400, 'This was not changed. Try again.'],
    [503, "Classifarr didn't say whether this was saved. Check the state of the library before you try again."],
    [undefined, "Classifarr didn't say whether this was saved. Check the state of the library before you try again."],
  ])('reads the state again after %s, because it may have been saved', async (status, problem) => {
    await open()
    api.setContentsPlacement.mockRejectedValue(failure(status))
    read.mockResolvedValue(placementList(attic(inUse), barn))
    expect(await state.change(1, true)).toEqual({ problem })
    expect(states()).toEqual(['in_use', 'off'])
  })

  it('does not show what was read before the change was saved', async () => {
    await open()
    const old = pending()
    read.mockReturnValueOnce(old.promise).mockResolvedValue(placementList(attic(inUse), barn))
    const reading = state.refresh()
    await state.change(1, true)
    old.resolve(placementList(attic(), barn))
    await reading
    expect(states()).toEqual(['in_use', 'off'])
    expect(state.loading.value).toBe(false)
  })

  it('reads the state when the answer to a change can not be read', async () => {
    await open()
    api.setContentsPlacement.mockResolvedValue({ data: {} })
    read.mockResolvedValue(placementList(attic(inUse), barn))
    expect(await state.change(1, true)).toEqual({ problem: '' })
    expect(states()).toEqual(['in_use', 'off'])
  })
})

describe('all libraries that pass', () => {
  it('sends the listed ones once, answers with those that were skipped, and reads the state again', async () => {
    await open()
    const skipped = [{ libraryId: 2, reason: 'not_reliable' }]
    api.enablePassingContentsPlacement.mockResolvedValue({ data: { enabled: [1], skipped } })
    read.mockResolvedValue(placementList(attic(inUse), barn))
    const [first, second] = await Promise.all([state.enablePassing([1, 2]), state.enablePassing([1, 2])])
    expect([first, second]).toEqual([{ enabled: [1], skipped }, null])
    expect(api.enablePassingContentsPlacement.mock.calls).toEqual([[[1, 2]]])
    expect(states()).toEqual(['in_use', 'off'])
  })

  it.each([['an error', () => api.enablePassingContentsPlacement.mockRejectedValue(failure(503))],
    ['an answer that can not be read', () => api.enablePassingContentsPlacement.mockResolvedValue({ data: {} })]])('does not claim anything after %s', async (_name, fail) => {
    await open()
    fail()
    expect((await state.enablePassing([1, 2])).problem).toContain("Classifarr didn't say whether this was saved.")
    expect(read).toHaveBeenCalledTimes(2)
  })
})
