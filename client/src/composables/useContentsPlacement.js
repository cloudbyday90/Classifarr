/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { computed, ref } from 'vue'
import api from '@/api'
import { useBoundedVisiblePageRefresh } from '@/composables/useBoundedVisiblePageRefresh'
import { describeRefusal, labelContentsPlacement, readContentsPlacement, readContentsPlacementEntry } from '@/utils/contentsPlacement'

/** Only an administrator who is signed in may read it, and an older server does not have it. Then there is nothing to show. */
const NOT_OFFERED = [401, 403, 404]
const HTTP_CONFLICT = 409
const HTTP_FORBIDDEN = 403

function describeProblem(error) {
  const status = error?.response?.status
  if (status === HTTP_FORBIDDEN) return 'Only an administrator who is signed in can change this.'
  if (status >= 400 && status < 500) return 'This was not changed. Try again.'
  return "Classifarr didn't say whether this was saved. Check the state of the library before you try again."
}

/**
 * Whether libraries receive titles by what they hold, and turning that on or off. The server decides whether it can be
 * turned on. What is shown is always what the server said last: nothing is assumed after a request that failed.
 *
 * @param {{ keepRefreshing?: boolean }} [options] false for a page that says itself when to read it again
 */
export function useContentsPlacement({ keepRefreshing = true } = {}) {
  const offered = ref(typeof api.getContentsPlacement === 'function')
  const saved = ref(null), failed = ref(false), loading = ref(false), saving = ref({})
  /** What was read before a change was saved is older than the change. */
  let turn = 0, reading = 0

  const entries = computed(() => saved.value && labelContentsPlacement(saved.value))
  const byId = computed(() => new Map(entries.value?.map(entry => [entry.libraryId, entry])))

  async function refresh() {
    if (!offered.value) return false
    const own = ++turn
    reading++
    loading.value = true
    try {
      const answer = readContentsPlacement(await api.getContentsPlacement())
      if (own !== turn) return false
      if (!answer) throw new Error('Invalid list of libraries')
      saved.value = answer
      failed.value = false
      return true
    } catch (error) {
      if (own !== turn) return false
      saved.value = null
      if (NOT_OFFERED.includes(error?.response?.status)) offered.value = false
      else failed.value = true
      return false
    } finally {
      reading--
      loading.value = reading > 0
    }
  }

  /** One request at a time for each library, whatever is pressed. Null when nothing was sent. */
  async function send(key, request, apply) {
    if (saving.value[key]) return null
    saving.value = { ...saving.value, [key]: true }
    try {
      const { data } = await request()
      const isComplete = apply(data) && reading === 0
      turn++
      if (!isComplete) await refresh()
      return { data }
    } catch (error) {
      turn++
      await refresh()
      return { error }
    } finally {
      saving.value = { ...saving.value, [key]: false }
    }
  }

  function applyEntry(data, libraryId) {
    const entry = readContentsPlacementEntry(data)
    if (entry?.libraryId !== libraryId || !saved.value) return false
    saved.value = saved.value.map(other => (other.libraryId === libraryId ? entry : other))
    return true
  }

  /** @returns {Promise<{ problem: string, refused?: boolean } | null>} `problem` is empty when it was saved; `refused` when the library does not pass */
  async function change(libraryId, enabled) {
    const before = byId.value.get(libraryId)
    const outcome = await send(libraryId, () => api.setContentsPlacement(libraryId, enabled), data => applyEntry(data, libraryId))
    if (!outcome?.error) return outcome && { problem: '' }
    const { status, data } = outcome.error.response ?? {}
    if (status !== HTTP_CONFLICT) return { problem: describeProblem(outcome.error) }
    return { problem: `It was not turned on. ${describeRefusal(data?.reason, byId.value.get(libraryId) ?? before)}`, refused: true }
  }

  /** @returns {Promise<{ problem: string } | { enabled: number[], skipped: { libraryId: number, reason: string }[] } | null>} */
  async function enablePassing(libraryIds) {
    const outcome = await send('all', () => api.enablePassingContentsPlacement(libraryIds), () => false)
    if (!outcome) return null
    if (outcome.error) return { problem: describeProblem(outcome.error) }
    const { enabled, skipped } = outcome.data ?? {}
    return Array.isArray(enabled) && Array.isArray(skipped) ? { enabled, skipped } : { problem: describeProblem() }
  }

  useBoundedVisiblePageRefresh({ refresh, autoRefreshEnabled: computed(() => keepRefreshing && offered.value) })

  return { offered, entries, byId, failed, loading, saving, refresh, change, enablePassing }
}
