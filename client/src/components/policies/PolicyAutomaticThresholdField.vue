<!-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 -->
<template>
  <section class="space-y-2 rounded-lg border border-gray-700 p-4">
    <Input
      class="max-w-xs"
      type="number"
      label="Place without asking from (%)"
      :min="AUTOMATIC_THRESHOLD_MIN"
      :max="AUTOMATIC_THRESHOLD_MAX"
      step="5"
      :model-value="modelValue ?? ''"
      :error="problem"
      :aria-describedby="hintId"
      @update:model-value="change"
    />
    <div
      :id="hintId"
      class="space-y-1 text-sm text-gray-400"
    >
      <p>
        Classifarr places a title in this library without asking only when its score reaches this value and the threshold under Settings → Classification → Confidence.
      </p>
      <p
        v-if="savedNote"
        class="text-amber-200"
      >
        {{ savedNote }}
      </p>
    </div>
  </section>
</template>

<script setup>
import { computed, useId } from 'vue'
import Input from '@/components/common/Input.vue'
import {
  AUTOMATIC_THRESHOLD_MAX,
  AUTOMATIC_THRESHOLD_MIN,
  describeSavedAutomaticThreshold,
} from '@/utils/policyAutomaticThreshold'

const props = defineProps({
  modelValue: {
    type: Number,
    default: null,
  },
  saved: {
    type: Number,
    default: null,
  },
  problem: {
    type: String,
    default: '',
  },
})

const emit = defineEmits({
  'update:modelValue': value => value === null || typeof value === 'number',
})

const hintId = useId()
const savedNote = computed(() => (props.modelValue === props.saved ? describeSavedAutomaticThreshold(props.saved) : ''))

/** @param {string} value */
function change(value) {
  emit('update:modelValue', value === '' ? null : Number(value))
}
</script>
