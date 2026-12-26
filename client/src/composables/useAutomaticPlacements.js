/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { computed, ref, watch } from 'vue'
import api from '@/api'
import { useBoundedVisiblePageRefresh } from '@/composables/useBoundedVisiblePageRefresh'

const PER_PAGE = 20
/** The most that the server gives for one request. */
const MOST_PER_REQUEST = 100
/** Not every account may read it. Then there is nothing to show. */
const NOT_OFFERED = [403, 404]
const HTTP_CONFLICT = 409

/**
 * What Classifarr placed on its own: the list, its filter and its pages, and marking a title right. The list is read
 * again now and then while the page is visible, with as many titles as are shown.
 *
 * @param {{ paused?: import('vue').Ref<boolean> }} [options] `paused` keeps the list as it is, while a dialog is open
 */
export function useAutomaticPlacements({ paused = ref(false) } = {}) {
  const offered = ref(typeof api.getAutomaticPlacements === 'function')
  const placements = ref([]), counts = ref(null), next = ref(null), state = ref('')
  const loaded = ref(false), loading = ref(false), failed = ref(false)
  const loadingMore = ref(false), moreFailed = ref(false)
  const marking = ref({}), problems = ref({})
  /** A read that was on its way while a title was marked right still has the old state of it. */
  const markedRight = new Set()
  let turn = 0

  const withMarks = rows => rows.map(row => (markedRight.has(row.classification_id) && ['unreviewed', 'aged'].includes(row.state)
    ? { ...row, state: 'right', days_left: null } : row))

  async function requestPage(before, limit) {
    const answer = await api.getAutomaticPlacements({ limit, ...(state.value && { state: state.value }), ...(before && { before }) })
    if (!Array.isArray(answer?.items)) throw new Error('Invalid list of automatic placements')
    return answer
  }

  async function refresh() {
    if (!offered.value) return false
    const own = ++turn, wanted = Math.max(PER_PAGE, placements.value.length), rows = []
    loading.value = true
    loadingMore.value = false
    try {
      let answer
      do {
        answer = await requestPage(answer?.next, Math.min(MOST_PER_REQUEST, wanted - rows.length))
        if (own !== turn) return false
        rows.push(...answer.items)
      } while (answer.next && answer.items.length && rows.length < wanted)
      placements.value = withMarks(rows)
      counts.value = answer.counts ?? null
      next.value = answer.next ?? null
      loaded.value = true
      failed.value = false
      moreFailed.value = false
      return true
    } catch (error) {
      if (own !== turn) return false
      if (NOT_OFFERED.includes(error?.response?.status)) offered.value = false
      else failed.value = true
      return false
    } finally {
      if (own === turn) loading.value = false
    }
  }

  async function showMore() {
    if (loading.value || loadingMore.value || !next.value) return
    const own = ++turn
    loadingMore.value = true
    moreFailed.value = false
    try {
      const answer = await requestPage(next.value, PER_PAGE)
      if (own !== turn) return
      placements.value = [...placements.value, ...withMarks(answer.items)]
      next.value = answer.next ?? null
    } catch {
      if (own === turn) moreFailed.value = true
    } finally {
      if (own === turn) loadingMore.value = false
    }
  }

  watch(state, () => {
    placements.value = []
    next.value = null
    loaded.value = false
    failed.value = false
    problems.value = {}
    void refresh()
  })

  function showAsRight(placement) {
    markedRight.add(placement.classification_id)
    placements.value = withMarks(placements.value)
    if (counts.value?.[placement.state] > 0) {
      counts.value = { ...counts.value, [placement.state]: counts.value[placement.state] - 1, right: (counts.value.right ?? 0) + 1 }
    }
  }

  /** @returns {Promise<boolean>} whether it is marked right now */
  async function markRight(placement) {
    const id = placement.classification_id
    if (marking.value[id]) return false
    marking.value = { ...marking.value, [id]: true }
    problems.value = { ...problems.value, [id]: null }
    try {
      await api.markPlacementRight(id)
      showAsRight(placement)
      return true
    } catch (error) {
      const refused = error?.response?.status === HTTP_CONFLICT && error.response.data?.message
      problems.value = { ...problems.value, [id]: refused || "Couldn't save it. Try again." }
      // The title is not what the list says. The reason stays beside it until the next press.
      if (refused) void refresh()
      return false
    } finally {
      marking.value = { ...marking.value, [id]: false }
    }
  }

  useBoundedVisiblePageRefresh({
    refresh: () => (loading.value || loadingMore.value ? false : refresh()),
    autoRefreshEnabled: computed(() => offered.value && !paused.value),
  })

  return { offered, placements, counts, next, state, loaded, loading, failed, loadingMore, moreFailed, marking, problems,
    refresh, showMore, markRight }
}
