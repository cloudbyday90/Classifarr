<!--
  Classifarr - AI-powered media classification for the *arr ecosystem
  Copyright (C) 2024-2026 Classifarr Contributors
  
  This program is free software: licensed under GPL-3.0
  See LICENSE file for details.
-->

<template>
  <div
    v-bind="layoutAttrs()"
    class="flex items-center gap-3"
  >
    <button
      v-bind="controlAttrs()"
      type="button"
      role="switch"
      :aria-checked="modelValue"
      :disabled="disabled"
      class="group/switch inline-flex shrink-0 items-center justify-center focus:outline-hidden! disabled:opacity-50 disabled:cursor-not-allowed"
      :onClick="handleClick"
    >
      <!-- On a phone every button is at least 44 px high, so the track that is seen is a part of its own. -->
      <span
        class="inline-flex h-6 w-11 items-center rounded-full transition-colors group-focus/switch:ring-2 group-focus/switch:ring-primary group-focus/switch:ring-offset-2 group-focus/switch:ring-offset-background"
        :class="modelValue ? 'bg-primary' : 'bg-gray-600'"
      >
        <span
          class="inline-block h-4 w-4 transform rounded-full bg-white transition-transform"
          :class="modelValue ? 'translate-x-6' : 'translate-x-1'"
        />
      </span>
    </button>
    <label
      v-if="label"
      :for="controlId()"
      class="text-sm font-medium"
      :class="disabled ? 'text-gray-500' : 'text-gray-200'"
    >
      {{ label }}
    </label>
  </div>
</template>

<script setup>
import { useFormControlAttrs } from '@/composables/useFormControlAttrs.js'

defineOptions({ inheritAttrs: false })
const { controlId, controlAttrs, layoutAttrs } = useFormControlAttrs()

const props = defineProps({
  modelValue: { type: Boolean, default: false },
  label: { type: String, default: '' },
  disabled: { type: Boolean, default: false }
})
const emit = defineEmits({
  'update:modelValue': /** @param {boolean} value */ (value) => typeof value === 'boolean',
})

function handleClick() {
  if (!props.disabled) emit('update:modelValue', !props.modelValue)
}
</script>
