<!-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 -->
<template>
  <Modal
    :model-value="confirmation !== null"
    :title="confirmation?.title"
    :close-disabled="saving"
    :fallback-focus-target="fallbackFocusTarget"
    class="wrap-anywhere"
    @update:model-value="$emit('close')"
  >
    <div class="space-y-3 text-sm text-gray-200">
      <p
        v-for="paragraph in confirmation.paragraphs"
        :key="paragraph"
      >
        {{ paragraph }}
      </p>
      <p
        v-if="problem"
        ref="problemRef"
        role="alert"
        tabindex="-1"
        class="text-red-400 focus:outline-none"
      >
        {{ problem }}
      </p>
    </div>
    <template #footer>
      <Button
        variant="secondary"
        :disabled="saving"
        @click="$emit('close')"
      >
        {{ refused ? 'Close' : 'Cancel' }}
      </Button>
      <Button
        v-if="!refused"
        :loading="saving"
        @click="$emit('confirm')"
      >
        {{ confirmation.action }}
      </Button>
    </template>
  </Modal>
</template>

<script setup>
import { computed, nextTick, ref, watch } from 'vue'
import Button from '@/components/common/Button.vue'
import Modal from '@/components/common/Modal.vue'
import { describeConfirmation } from '@/utils/contentsPlacement'

const props = defineProps({
  /** The library as it was when the question was opened, or null while nothing is asked. */
  entry: { type: Object, default: null },
  saving: Boolean,
  problem: { type: String, default: '' },
  /** The library does not pass its test any more, so asking again would not help. */
  refused: Boolean,
  fallbackFocusTarget: { type: Function, default: () => null },
})
defineEmits(['close', 'confirm'])

const problemRef = ref(null)
const confirmation = computed(() => props.entry && describeConfirmation(props.entry))

// The button that was pressed was switched off meanwhile, so the keyboard would have to start over.
watch(() => props.problem, async (text) => {
  if (!text) return
  await nextTick()
  problemRef.value?.focus()
})
</script>
