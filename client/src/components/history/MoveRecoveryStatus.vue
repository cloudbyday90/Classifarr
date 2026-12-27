<!-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 -->
<template>
  <div
    v-if="label"
    class="text-sm space-y-1"
  >
    <p class="font-medium">
      {{ label }}
    </p>
    <p v-if="!compact">
      {{ explanation }}
    </p>
    <template v-if="observation && !compact">
      <p>When it was given up:</p>
      <ul class="list-disc pl-5">
        <li
          v-for="line in observation"
          :key="line"
        >
          {{ line }}
        </li>
      </ul>
    </template>
    <details v-if="recovery?.operationId && !compact">
      <summary>Move recovery reference</summary>
      <p class="break-all">
        {{ recovery.operationId }}
      </p>
      <p v-if="recovery.reasonCode">
        Reason: {{ recovery.reasonCode }}
      </p>
    </details>
  </div>
</template>

<script setup>
import { computed } from 'vue'
import { describeObservation } from '@/utils/unfinishedMoves'

const props = defineProps({
  recovery: { type: Object, default: null },
  reconciled: { type: Boolean, default: false },
  compact: { type: Boolean, default: false },
})
/** The journal keeps a move that was given up as completed. It must never look like one that worked. */
const state = computed(() => (props.recovery?.state === 'completed' && props.recovery.reasonCode === 'move_given_up'
  ? 'given_up' : props.recovery?.state || (props.reconciled ? 'completed' : null)))
const label = computed(() => ({
  moving: 'Move verification pending',
  files_verified: 'Finalizing verified move',
  needs_attention: 'Move needs attention',
  completed: 'Move completed and verified',
  given_up: 'Move given up',
}[state.value] || ''))
const givenUp = computed(() => (state.value === 'given_up' ? props.recovery.givenUp : null))
const observation = computed(() => (givenUp.value?.observed ? describeObservation(givenUp.value.observed) : null))
const explanation = computed(() => {
  if (state.value === 'completed') return 'File placement and Radarr/Sonarr state were verified. This is not a new classification confidence score.'
  if (state.value === 'needs_attention') {
    return 'Automatic recovery is stopped. Review the move error and library mappings, inspect both folders without deleting either, then retry the original destination after resolving the reported issue, or give the move up in Command Center under Unfinished moves.'
  }
  if (state.value === 'given_up') {
    return `An administrator gave up this move. ${givenUp.value?.stateBefore === 'files_verified'
      ? 'Classifarr had found all files in the new folder and Radarr/Sonarr pointing to it, but did not record the move.'
      : 'Classifarr did not finish it and did not confirm where the files are.'} The move did not change the library that is recorded for this title.`
  }
  return 'Classifarr will retry verification automatically. Do not move or delete either folder while recovery is pending. No additional approval is needed.'
})
</script>
