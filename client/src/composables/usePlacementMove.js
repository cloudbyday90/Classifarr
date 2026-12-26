/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { computed, ref } from 'vue'
import api from '@/api'
import { useToast } from '@/stores/toast'
import { libraryLabels } from '@/utils/libraryLabels'

const STOPPED_MOVE = 'move_classification_changed'
const FINISHED_LATER = 'move_dependency_unavailable'

/** Where the title is now, or null when that has to be asked: a stopped move may have left it in either library. */
const currentLibraryId = placement => (placement.move === 'stopped' ? null : (placement.corrected_to ?? placement.library).id)

/** Refused before anything happened, or null when it can't be known whether something did. */
function readRefusal(error) {
  const { status, data } = error?.response ?? {}
  if (!(status >= 400 && status < 500)) return null
  return { kind: 'refused', message: data?.message || data?.error || 'Classifarr refused it.',
    mayRecord: data?.record_only === true, stopped: data?.code === STOPPED_MOVE }
}

/**
 * Moving one placed title to another library, or only recording the right library when its files can't be moved.
 *
 * @param {{ onChanged: () => void }} options called whenever the title may have changed
 */
export function usePlacementMove({ onChanged }) {
  const placement = ref(null), target = ref(''), sending = ref(null), outcome = ref(null)
  const libraries = ref([]), librariesState = ref('loading')

  const isOpen = computed(() => placement.value !== null)
  const choices = computed(() => {
    if (!placement.value) return []
    const { media_type: mediaType } = placement.value, current = currentLibraryId(placement.value)
    const possible = libraries.value.filter(library => library.is_active !== false && (!mediaType || library.media_type === mediaType))
    const labels = libraryLabels(possible)
    return possible.filter(({ id }) => id !== current).map(({ id }) => ({ id, label: labels.get(String(id)) }))
  })
  const targetLabel = computed(() => choices.value.find(({ id }) => String(id) === target.value)?.label ?? '')

  async function loadLibraries() {
    librariesState.value = 'loading'
    try {
      const answer = await api.getLibraries()
      if (!Array.isArray(answer)) throw new Error('Invalid list of libraries')
      libraries.value = answer
      librariesState.value = 'ready'
    } catch { librariesState.value = 'failed' }
  }

  function open(chosen) {
    placement.value = chosen
    target.value = ''
    outcome.value = null
    void loadLibraries()
  }

  function close() {
    if (!sending.value) placement.value = null
  }

  function choose(value) {
    target.value = value
    // What was said about one library does not hold for another.
    outcome.value = null
  }

  /** One request at a time, whatever is pressed. The title stays open unless `request` succeeded. */
  async function send(kind, request, done, unknown) {
    if (sending.value || !target.value) return
    sending.value = kind
    const id = placement.value.classification_id, libraryId = Number(target.value), label = targetLabel.value
    outcome.value = null
    try {
      await request(id, libraryId)
      placement.value = null
      useToast().success(done(label))
    } catch (error) {
      const later = error?.response?.status === 503 && error.response.data?.code === FINISHED_LATER
      outcome.value = { action: kind, ...(later ? { kind: 'later' } : readRefusal(error) ?? { kind: 'unknown', message: unknown }) }
    } finally {
      sending.value = null
      onChanged()
    }
  }

  const move = () => send('move', api.moveToLibrary, label => `Moved to ${label} and recorded.`,
    "Classifarr didn't say whether the move worked. Check the list before you try again.")
  const record = () => send('record', api.recordCorrectionWithoutMoving, label => `Recorded. Classifarr remembers ${label} for this title.`,
    "Classifarr didn't say whether it was recorded. Check the list before you try again.")

  return { placement, isOpen, choices, target, targetLabel, librariesState, sending, outcome, open, close, choose, loadLibraries, move, record }
}
