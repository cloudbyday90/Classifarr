<!-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 -->
<template>
  <section
    v-if="summary"
    class="mt-3 border-t border-gray-700 pt-3 text-sm"
    aria-label="Re-run result check status"
  >
    <p class="text-gray-300">
      {{ summary }}
    </p>
  </section>
</template>

<script setup>
import { computed } from 'vue'

const props = defineProps({ status: { type: Object, default: null } })

const OUTCOME_IDS = new Set(['completed', 'no_candidates', 'more_remaining', 'partial_failure', 'failed'])
const COUNTS = ['selected', 'linked', 'no_record', 'not_linked', 'reopened', 'deferred']
const count = value => Number.isSafeInteger(value) && value >= 0

function validRun(run) {
  if (!run || typeof run !== 'object' || !OUTCOME_IDS.has(run.outcome_id)) return null
  if (!COUNTS.every(key => count(run[key]))) return null
  if (run.linked + run.no_record + run.not_linked + run.reopened + run.deferred > run.selected) return null
  const time = typeof run.last_run_at === 'string' ? new Date(run.last_run_at) : null
  if (!time || Number.isNaN(time.getTime())) return null
  return { ...run, time: time.toLocaleString() }
}

// Fixed sentences only; malformed status renders nothing rather than a guess.
const summary = computed(() => {
  const status = props.status
  if (!status || typeof status !== 'object') return ''
  // Only an explicit null means no check has run; the server sends a null status for an unreadable row.
  if (status.last_run === null) {
    return 'Finished re-runs are matched to their new records daily. No check has been recorded yet.'
  }
  const run = validRun(status.last_run)
  if (!run) return ''
  if (run.outcome_id === 'failed') {
    return `The last re-run result check at ${run.time} could not finish. It runs again at the next scheduled time.`
  }
  if (run.outcome_id === 'no_candidates') {
    return `Last re-run result check ${run.time}: no finished re-runs needed matching.`
  }
  const counts = `Last re-run result check ${run.time}: ${run.linked} linked to a new record, ` +
    `${run.no_record} found nothing to record, ${run.not_linked} not linked, ${run.reopened} reopened for retry.`
  const busy = run.deferred === 1 ? ' 1 was busy and is checked again on the next run.'
    : run.deferred > 1 ? ` ${run.deferred} were busy and are checked again on the next run.` : ''
  const tail = run.outcome_id === 'more_remaining' ? ' More finished re-runs are checked on the next run.'
    : run.outcome_id === 'partial_failure' ? ' The check stopped early and runs again at the next scheduled time.' : ''
  return counts + busy + tail
})
</script>
