/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { computed, ref } from 'vue'
import api from '@/api'
import { useBoundedVisiblePageRefresh } from '@/composables/useBoundedVisiblePageRefresh'
import { libraryLabelsAcrossTypes } from '@/utils/libraryLabels'

/** Not every account may read it. Then there is nothing to show. */
const NOT_OFFERED = [403, 404]
const HTTP_FORBIDDEN = 403

/**
 * Libraries that receive no automatic placements for now, and letting them receive some again.
 *
 * @param {{ known?: import('vue').Ref<Array<object>> }} [options] `known` are the libraries of the page, so that equal
 *   names can be told apart: the server only lists the libraries that titles were placed into
 */
export function usePlacementPauses({ known = ref([]) } = {}) {
  const offered = ref(typeof api.getPlacementPauses === 'function')
  const libraries = ref([]), failed = ref(false), mayResume = ref(false)
  const resuming = ref({}), problem = ref(''), resumed = ref('')
  let turn = 0, roleIsKnown = false

  const paused = computed(() => {
    const labels = libraryLabelsAcrossTypes([...known.value, ...libraries.value])
    return libraries.value.filter(library => library.paused).map(library => ({ ...library, label: labels.get(String(library.library_id)) }))
  })
  const pausedIds = computed(() => new Set(paused.value.map(library => library.library_id)))

  /** Only an administrator may resume. When that can't be read, the server decides. */
  async function readRole() {
    if (roleIsKnown) return
    try {
      mayResume.value = (await api.getUserProfile()).role === 'admin'
      roleIsKnown = true
    } catch { mayResume.value = true }
  }

  async function refresh() {
    if (!offered.value) return false
    const own = ++turn
    try {
      const answer = await api.getPlacementPauses()
      if (own !== turn) return false
      if (!Array.isArray(answer?.libraries)) throw new Error('Invalid list of paused libraries')
      libraries.value = answer.libraries
      failed.value = false
    } catch (error) {
      if (own !== turn) return false
      if (NOT_OFFERED.includes(error?.response?.status)) offered.value = false
      else failed.value = true
      return false
    }
    if (paused.value.length) await readRole()
    return true
  }

  /** @returns {Promise<boolean>} whether the library receives automatic placements again */
  async function resume(library) {
    const id = library.library_id
    if (resuming.value[id]) return false
    resuming.value = { ...resuming.value, [id]: true }
    problem.value = ''
    resumed.value = ''
    try {
      const { data } = await api.resumeAutomaticPlacement(id)
      libraries.value = libraries.value.map(entry => (entry.library_id === id ? { ...entry, ...data } : entry))
      resumed.value = 'Resumed. Classifarr counts again from now.'
      await refresh()
      return true
    } catch (error) {
      problem.value = error?.response?.status === HTTP_FORBIDDEN ? 'Only an administrator can resume it.' : "Couldn't resume it. Try again."
      return false
    } finally {
      resuming.value = { ...resuming.value, [id]: false }
    }
  }

  useBoundedVisiblePageRefresh({ refresh, autoRefreshEnabled: offered })

  return { paused, pausedIds, failed, mayResume, resuming, problem, resumed, refresh, resume }
}
