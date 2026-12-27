/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { ref } from 'vue'
import api from '@/api'
import { useBoundedVisiblePageRefresh } from '@/composables/useBoundedVisiblePageRefresh'
import { useToast } from '@/stores/toast'

const REFRESH_INTERVAL_MS = 60_000
/** Not every account may read the list. Then there is nothing to show. */
const NOT_OFFERED = [401, 403]
const NOT_REACHED = 'move_dependency_unavailable', BUSY = 'move_busy', ALREADY_COMPLETED = 'move_already_completed'
const BUSY_TEXT = 'Classifarr is working on a move right now. Try again in a moment.'

/** The server's reason when it refused, or null when it can't be known whether something happened. */
function readRefusal(error) {
  const { status, data } = error?.response ?? {}
  if (!(status >= 400 && status < 500)) return null
  return data?.code === BUSY ? BUSY_TEXT : data?.message || data?.error || 'Classifarr refused it.'
}

/** Moves to another library that did not finish: the list, checking one again, and giving one up. */
export function useUnfinishedMoves() {
  const offered = ref(typeof api.getUnfinishedMoves === 'function')
  const moves = ref([]), more = ref(0), failed = ref(false)
  /** There was something to show since the page was opened. */
  const hadMoves = ref(false)
  const checking = ref({}), problems = ref({})
  const chosen = ref(null), sending = ref(false), outcome = ref(null)
  let turn = 0

  async function refresh() {
    if (!offered.value) return false
    // An answer that was on its way while something was done still has the old state.
    const own = ++turn
    try {
      const answer = await api.getUnfinishedMoves()
      if (own !== turn) return false
      if (!Array.isArray(answer?.items)) throw new Error('Invalid list of unfinished moves')
      moves.value = answer.items
      if (answer.items.length) hadMoves.value = true
      more.value = Math.max(0, answer.total - answer.items.length)
      failed.value = false
      return true
    } catch (error) {
      if (own !== turn) return false
      if (NOT_OFFERED.includes(error?.response?.status)) offered.value = false
      else failed.value = true
      return false
    }
  }

  const listed = id => moves.value.find(move => move.id === id)
  const remove = (id) => { moves.value = moves.value.filter(move => move.id !== id) }

  function describeCheckProblem(error, id) {
    if (error?.response?.data?.code !== NOT_REACHED) {
      return readRefusal(error) ?? "Classifarr didn't say whether the check worked. The list shows the current state."
    }
    const isWaiting = ['moving', 'files_verified'].includes(listed(id)?.state)
    return `Classifarr could not reach Radarr/Sonarr or the folders. ${isWaiting ? 'It tries again by itself.' : 'Check again later.'}`
  }

  /** @returns {Promise<boolean>} false when this move is being checked already */
  async function checkAgain({ id }) {
    if (checking.value[id]) return false
    checking.value = { ...checking.value, [id]: true }
    problems.value = { ...problems.value, [id]: null }
    let failure = null
    try {
      const { data } = await api.checkMoveAgain(id)
      remove(id)
      if (data?.status === 'given_up') useToast().info('This move was given up in the meantime.')
      else useToast().success('The move is finished and recorded.')
    } catch (error) { failure = error }
    await refresh()
    if (failure) {
      const problem = describeCheckProblem(failure, id)
      if (listed(id)) problems.value = { ...problems.value, [id]: problem }
      else useToast().info(problem)
    }
    checking.value = { ...checking.value, [id]: false }
    return true
  }

  /** The question keeps what the list said when it was opened. */
  function choose(move) {
    chosen.value = move
    outcome.value = null
  }

  function close() {
    if (!sending.value) chosen.value = null
  }

  async function giveUp() {
    if (sending.value || !chosen.value) return
    const { id } = chosen.value
    sending.value = true
    outcome.value = null
    try {
      const { data } = await api.giveUpMove(id)
      outcome.value = { kind: 'given_up', observed: data.given_up.observed }
      remove(id)
    } catch (error) {
      const code = error?.response?.data?.code
      const message = code === ALREADY_COMPLETED ? 'This move finished in the meantime. Nothing was given up.'
        : readRefusal(error) ?? "Classifarr didn't say whether the move was given up. The list shows the current state."
      outcome.value = { kind: code === BUSY ? 'busy' : 'ended', message }
    } finally {
      sending.value = false
      void refresh()
    }
  }

  useBoundedVisiblePageRefresh({ refresh, autoRefreshEnabled: offered, refreshIntervalMs: REFRESH_INTERVAL_MS })

  return { offered, moves, more, failed, hadMoves, checking, problems, refresh, checkAgain,
    chosen, sending, outcome, choose, close, giveUp }
}
