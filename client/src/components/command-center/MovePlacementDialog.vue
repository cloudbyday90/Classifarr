<!-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 -->
<template>
  <Modal
    :model-value="open"
    :title="`Move ${title} to`"
    :close-disabled="Boolean(sending)"
    :fallback-focus-target="fallbackFocusTarget"
    class="wrap-anywhere"
    @update:model-value="$emit('close')"
  >
    <div class="move-placement">
      <template v-if="!isFinished">
        <p
          v-if="librariesState === 'loading'"
          role="status"
        >
          Loading libraries…
        </p>
        <template v-else-if="librariesState === 'failed'">
          <p role="alert">
            The libraries could not be loaded.
          </p>
          <Button
            variant="secondary"
            size="sm"
            @click="$emit('retry')"
          >
            Try again
          </Button>
        </template>
        <p v-else-if="!choices.length">
          There is no other library for this title.
        </p>
        <template v-else>
          <label :for="selectId">Library</label>
          <select
            :id="selectId"
            :value="target"
            :disabled="Boolean(sending)"
            @change="$emit('choose', $event.target.value)"
          >
            <option value="">
              Choose library...
            </option>
            <option
              v-for="choice in choices"
              :key="choice.id"
              :value="String(choice.id)"
            >
              {{ choice.label }}
            </option>
          </select>
        </template>
      </template>
      <p
        v-if="sending"
        role="status"
      >
        {{ sending === 'move' ? 'Moving the files. This can take a while.' : 'Recording…' }}
      </p>
      <p
        v-if="outcomeText"
        ref="outcomeRef"
        role="alert"
        tabindex="-1"
      >
        {{ outcomeText }}
      </p>
      <template v-if="outcome?.mayRecord">
        <p v-if="!outcome.stopped">
          The files stay where they are. Classifarr remembers {{ targetLabel }} for this title.
        </p>
        <Button
          variant="secondary"
          size="sm"
          @click="$emit('record')"
        >
          Record it without moving
        </Button>
      </template>
    </div>
    <template #footer>
      <Button
        variant="secondary"
        :disabled="Boolean(sending)"
        @click="$emit('close')"
      >
        {{ isFinished ? 'Close' : 'Cancel' }}
      </Button>
      <Button
        v-if="!isFinished"
        :disabled="!target"
        :loading="sending === 'move'"
        @click="$emit('move')"
      >
        Move and remember
      </Button>
    </template>
  </Modal>
</template>

<script setup>
import { computed, nextTick, ref, useId, watch } from 'vue'
import Button from '@/components/common/Button.vue'
import Modal from '@/components/common/Modal.vue'

const props = defineProps({
  open: Boolean,
  title: { type: String, default: '' },
  librariesState: { type: String, default: 'loading' },
  choices: { type: Array, default: () => [] },
  target: { type: String, default: '' },
  targetLabel: { type: String, default: '' },
  sending: { type: String, default: null },
  outcome: { type: Object, default: null },
  fallbackFocusTarget: { type: Function, default: () => null },
})
defineEmits(['close', 'retry', 'choose', 'move', 'record'])

const selectId = `move-placement-${useId()}`
const outcomeRef = ref(null)
/** Nothing more can be done here: the move goes on without the operator, or its end is not known. */
const isFinished = computed(() => ['later', 'unknown'].includes(props.outcome?.kind))
const outcomeText = computed(() => {
  if (!props.outcome) return ''
  const { kind, action, message } = props.outcome
  if (kind === 'later') return 'The move is being finished. Classifarr records it when the files are in place.'
  if (kind === 'unknown') return message
  return `${action === 'record' ? "Couldn't record it" : "Couldn't move it"}: ${message}`
})

// The button that was pressed was switched off meanwhile, so the keyboard would have to start over.
watch(outcomeText, async (text) => {
  if (!text) return
  await nextTick()
  outcomeRef.value?.focus()
})
</script>

<style scoped>
.move-placement { display: grid; justify-items: start; gap: .75rem; color: #e5e7eb; font-size: .875rem; line-height: 1.5; }
label { font-weight: 600; }
select { width: 100%; padding: .5rem .75rem; border: 1px solid #4b5563; border-radius: .375rem; background: #111827; color: #e5e7eb; }
p:focus { outline: none; }
</style>
