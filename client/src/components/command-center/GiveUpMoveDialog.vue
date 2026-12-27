<!-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 -->
<template>
  <Modal
    :model-value="move !== null"
    :title="observation ? 'The move was given up' : 'Give up this move?'"
    role="alertdialog"
    :aria-describedby="descriptionId"
    :close-disabled="sending"
    :initial-focus-target="() => keepRef?.$el ?? null"
    :fallback-focus-target="fallbackFocusTarget"
    class="wrap-anywhere"
    @update:model-value="$emit('close')"
  >
    <div class="give-up-move">
      <template v-if="observation">
        <p
          :id="descriptionId"
          ref="outcomeRef"
          tabindex="-1"
        >
          This is what Classifarr saw when the move was given up. It did not check whether the files in these folders are complete.
        </p>
        <p>
          Old folder: {{ move.old_folder }}<br>
          New folder: {{ move.new_folder }}
        </p>
        <ul>
          <li
            v-for="line in observation"
            :key="line"
          >
            {{ line }}
          </li>
        </ul>
      </template>
      <template v-else>
        <template v-if="outcome?.kind !== 'ended'">
          <p :id="descriptionId">
            Classifarr will stop trying to finish the move of {{ row.title }} from {{ row.source }} to {{ row.target }}.
          </p>
          <p>
            It moves, copies and deletes nothing. The files stay where they are now. That may be the old folder, the new folder, or partly both.
          </p>
          <p>
            Old folder: {{ move.old_folder }}<br>
            New folder: {{ move.new_folder }}
          </p>
          <p v-if="row.isInPlace">
            Classifarr had already found all files in the new folder and Radarr/Sonarr pointing to it. Only its own record was missing.
          </p>
          <p v-if="row.isWaiting">
            Classifarr is still checking this move by itself. Give up only if you know it cannot finish.
          </p>
          <p v-if="row.isInHistory">
            Giving up does not change the library that is recorded for this title. If the title is in {{ row.target }} now, record that
            afterwards with Move to… or in History.
          </p>
          <p>Classifarr cannot pick this move up again. You can start a new move.</p>
        </template>
        <p
          v-if="outcome"
          :id="isFinished ? descriptionId : undefined"
          ref="outcomeRef"
          role="alert"
          tabindex="-1"
        >
          {{ outcome.message }}
        </p>
      </template>
    </div>
    <template #footer>
      <Button
        v-if="isFinished"
        variant="secondary"
        @click="$emit('close')"
      >
        Close
      </Button>
      <template v-else>
        <Button
          ref="keepRef"
          variant="secondary"
          :disabled="sending"
          @click="$emit('close')"
        >
          Keep the move
        </Button>
        <Button
          variant="error"
          :loading="sending"
          @click="$emit('give-up')"
        >
          Give up the move
        </Button>
      </template>
    </template>
  </Modal>
</template>

<script setup>
import { computed, nextTick, ref, useId, watch } from 'vue'
import Button from '@/components/common/Button.vue'
import Modal from '@/components/common/Modal.vue'
import { describeObservation, describeUnfinishedMove } from '@/utils/unfinishedMoves'

const props = defineProps({
  /** The move to ask about, or null while nothing is asked. */
  move: { type: Object, default: null },
  sending: Boolean,
  outcome: { type: Object, default: null },
  fallbackFocusTarget: { type: Function, default: () => null },
})
defineEmits(['close', 'give-up'])

const descriptionId = `give-up-move-${useId()}`
const keepRef = ref(null)
const outcomeRef = ref(null)
const row = computed(() => describeUnfinishedMove(props.move))
const observation = computed(() => (props.outcome?.kind === 'given_up' ? describeObservation(props.outcome.observed) : null))
/** Nothing more can be done here: it was given up, or the list has to be looked at first. */
const isFinished = computed(() => ['given_up', 'ended'].includes(props.outcome?.kind))

// The button that was pressed was switched off meanwhile, so the keyboard would have to start over.
watch(() => props.outcome, async (outcome) => {
  if (!outcome) return
  await nextTick()
  outcomeRef.value?.focus()
})
</script>

<style scoped>
.give-up-move { display: grid; gap: .75rem; color: #e5e7eb; font-size: .875rem; line-height: 1.5; }
.give-up-move > * { min-width: 0; }
ul { list-style: disc; padding-left: 1.25rem; }
p:focus { outline: none; }
</style>
