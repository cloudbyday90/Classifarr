/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { computed, onMounted, ref } from 'vue'
import api from '@/api'
import { describeLibraryPairs, pairKey, readChoice, readLibraryPairs } from '@/utils/libraryPairRules'

const HTTP_FORBIDDEN = 403
const HTTP_NOT_FOUND = 404
const ONLY_ADMINISTRATORS = 'Only an administrator who is signed in can change this.'

function describeProblem(error) {
  const { status, data } = error?.response ?? {}
  if (status === HTTP_FORBIDDEN) return ONLY_ADMINISTRATORS
  if (status >= 400 && status < 500) return `The rule was not changed: ${data?.error || 'the server refused it'}.`
  return "Classifarr didn't say whether this was saved. The rule shown above is read again; check it before you try again."
}

/** What administrators decided for two libraries that the test can't tell apart. */
export function useLibraryPairRules() {
  const saved = ref(null), loading = ref(true), refused = ref(false)
  const saving = ref({}), problems = ref({})

  const pairs = computed(() => saved.value && describeLibraryPairs(saved.value))

  async function load() {
    loading.value = true
    try {
      saved.value = readLibraryPairs(await api.getTieRules())
      refused.value = false
    } catch (error) {
      saved.value = null
      refused.value = error?.response?.status === HTTP_FORBIDDEN
    } finally {
      loading.value = false
    }
  }

  const isSame = (left, right) => pairKey(left) === pairKey(right)

  /** A rule that is gone by now is what was asked for. An automatic repetition of the request can also find it gone. */
  async function remove({ rule }) {
    try { await api.removeTieRule(rule.id) } catch (error) {
      if (error?.response?.status !== HTTP_NOT_FOUND) throw error
    }
  }

  function applyRule(pair, rule) {
    // A pair is listed because it needs a rule, or because it has one.
    const isListed = rule !== null || pair.notSeparable === true
    saved.value = saved.value.flatMap(other => (isSame(other, pair) ? (isListed ? [{ ...other, rule }] : []) : [other]))
  }

  /** One request at a time for each pair. @returns {Promise<boolean>} whether the choice is saved now */
  async function save(pair, choice) {
    if (saving.value[pair.key]) return false
    saving.value = { ...saving.value, [pair.key]: true }
    problems.value = { ...problems.value, [pair.key]: '' }
    try {
      const wanted = readChoice(choice)
      if (wanted) {
        const { data } = await api.setTieRule({ libraryIds: pair.libraryIds, ...wanted })
        applyRule(pair, { id: data.id, rule: data.rule, chosenLibraryId: data.chosenLibraryId })
      } else {
        if (pair.rule) await remove(pair)
        applyRule(pair, null)
      }
      return true
    } catch (error) {
      problems.value = { ...problems.value, [pair.key]: describeProblem(error) }
      await load()
      return false
    } finally {
      saving.value = { ...saving.value, [pair.key]: false }
    }
  }

  onMounted(load)

  return { pairs, loading, refused, saving, problems, load, save }
}
