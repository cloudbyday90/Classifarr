<!-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 -->
<template>
  <section
    v-if="summary"
    class="mt-3 border-t border-gray-700 pt-3 text-sm"
    aria-label="Automatic re-run status"
  >
    <p class="text-gray-300">
      {{ summary }}
    </p>
    <p class="mt-1 text-xs text-gray-500">
      Each decision is re-run automatically at most once.
    </p>
  </section>
</template>

<script setup>
import { computed } from 'vue'

const props = defineProps({ status: { type: Object, default: null } })

const OUTCOME_IDS = new Set(['completed', 'no_candidates', 'partial_failure', 'failed'])
const count = value => Number.isSafeInteger(value) && value >= 0

function validRun(run) {
  if (!run || typeof run !== 'object' || !OUTCOME_IDS.has(run.outcome_id)) return null
  if (![run.selected, run.queued, run.skipped, run.failed].every(count)) return null
  if (run.queued + run.skipped + run.failed > run.selected) return null
  const time = typeof run.last_run_at === 'string' ? new Date(run.last_run_at) : null
  if (!time || Number.isNaN(time.getTime())) return null
  return { ...run, time: time.toLocaleString() }
}

// Fixed sentences only; malformed status renders nothing rather than a guess.
const summary = computed(() => {
  const status = props.status
  if (!status || typeof status !== 'object') return ''
  const days = status.threshold_days
  if (!Number.isSafeInteger(days) || days <= 0) return ''
  if (status.last_run === null || status.last_run === undefined) {
    return `Decisions waiting longer than ${days} ${days === 1 ? 'day' : 'days'} are re-run automatically once. ` +
      'No run has been recorded yet.'
  }
  const run = validRun(status.last_run)
  if (!run) return ''
  const skippedAgain = run.skipped === 1 ? ' The skipped decision is checked again on the next run.'
    : run.skipped > 1 ? ' Skipped decisions are checked again on the next run.' : ''
  switch (run.outcome_id) {
    case 'completed':
      return `Last automatic re-run ${run.time}: ${run.queued} re-run, ${run.skipped} skipped.${skippedAgain}`
    case 'no_candidates':
      return `Last automatic re-run check ${run.time}: no decisions were ready for an automatic re-run.`
    case 'partial_failure':
      return `Last automatic re-run ${run.time}: ${run.queued} re-run, ${run.skipped} skipped, ` +
        `${run.failed} could not be re-run. ` +
        (run.failed === 1 ? 'It stays here and is checked again on the next run.'
          : 'They stay here and are checked again on the next run.')
    default:
      return `The last automatic re-run check at ${run.time} could not finish. It runs again at the next scheduled time.`
  }
})
</script>
