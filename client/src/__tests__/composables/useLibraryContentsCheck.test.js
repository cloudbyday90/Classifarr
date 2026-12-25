/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { nextTick, ref } from 'vue'
import api from '@/api'
import { useLibraryContentsCheck } from '@/composables/useLibraryContentsCheck'
import { libraryContentsResponse, withoutReport } from '../fixtures/libraryContentsCheck'

vi.mock('@/api', () => ({ default: { getLibraryContentsCheck: vi.fn() } }))
const network = vi.hoisted(() => ({ online: null }))
vi.mock('@vueuse/core', () => ({ useOnline: () => network.online }))

const MINUTES = 60_000
const read = api.getLibraryContentsCheck
let wrapper, state
const open = async (options) => {
  wrapper = mount({ setup: () => { state = useLibraryContentsCheck(options); return () => null } })
  await flushPromises()
}
const hasResult = () => Boolean(state.check.value?.mediaTypes[0].report)

beforeEach(() => {
  vi.useFakeTimers()
  network.online = ref(true)
  api.getLibraryContentsCheck = read
  read.mockReset().mockResolvedValue(libraryContentsResponse())
  localStorage.clear()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
})
afterEach(() => { wrapper?.unmount(); vi.useRealTimers(); vi.restoreAllMocks() })

it('reads the result once and keeps nothing of it in the browser', async () => {
  await open()
  expect(hasResult()).toBe(true)
  expect(state.failed.value).toBe(false)
  await vi.advanceTimersByTimeAsync(30 * MINUTES)
  expect(read).toHaveBeenCalledTimes(1)
  expect(localStorage).toHaveLength(0)
})

it('reads it again every five minutes while a test is on its way, and then stops', async () => {
  read.mockResolvedValueOnce(libraryContentsResponse(withoutReport('running')))
  await open()
  await vi.advanceTimersByTimeAsync(4 * MINUTES)
  expect(read).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(1 * MINUTES)
  expect(read).toHaveBeenCalledTimes(2)
  expect(hasResult()).toBe(true)
  await vi.advanceTimersByTimeAsync(30 * MINUTES)
  expect(read).toHaveBeenCalledTimes(2)
})

it('keeps reading it for a page that is left open', async () => {
  await open({ keepRefreshing: true })
  await vi.advanceTimersByTimeAsync(10 * MINUTES)
  expect(read).toHaveBeenCalledTimes(3)
})

it.each([401, 403, 404])('has nothing to show and does not ask again after %i', async (status) => {
  read.mockRejectedValue({ response: { status } })
  await open({ keepRefreshing: true })
  expect([state.available.value, state.check.value, state.failed.value]).toEqual([false, null, false])
  await vi.advanceTimersByTimeAsync(30 * MINUTES)
  expect(read).toHaveBeenCalledTimes(1)
})

it.each([
  ['the server is busy', () => read.mockRejectedValue({ response: { status: 503, data: 'PRIVATE' } })],
  ['the response is something else', () => read.mockResolvedValue({ private: 'PRIVATE' })],
])('says that it failed and tries again when %s', async (_name, fail) => {
  await open({ keepRefreshing: true })
  fail()
  await vi.advanceTimersByTimeAsync(9 * MINUTES)
  expect([state.available.value, state.check.value, state.failed.value]).toEqual([true, null, true])
  expect(read).toHaveBeenCalledTimes(2)
  expect(JSON.stringify(console.error.mock.calls)).not.toContain('PRIVATE')
  read.mockResolvedValue(libraryContentsResponse())
  await vi.advanceTimersByTimeAsync(1 * MINUTES)
  expect([hasResult(), state.failed.value]).toEqual([true, false])
})

it('shows the same result while it is paused, but not after access is lost', async () => {
  const paused = ref(true)
  await open({ paused, keepRefreshing: true })
  expect(state.check.value).toBeNull()
  paused.value = false
  await nextTick()
  expect(hasResult()).toBe(true)

  paused.value = true
  read.mockResolvedValue(libraryContentsResponse(withoutReport('running')))
  await vi.advanceTimersByTimeAsync(5 * MINUTES)
  expect(hasResult()).toBe(true)
  read.mockRejectedValue({ response: { status: 403 } })
  await vi.advanceTimersByTimeAsync(5 * MINUTES)
  expect([state.available.value, state.check.value]).toEqual([false, null])
})

it('has nothing to show where the request does not exist', async () => {
  delete api.getLibraryContentsCheck
  await open({ keepRefreshing: true })
  expect([state.available.value, state.check.value, state.failed.value]).toEqual([false, null, false])
})
