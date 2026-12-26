<!-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 -->
<template>
  <li class="space-y-3 rounded-lg border border-gray-700 p-4 wrap-anywhere">
    <h3
      :id="titleId"
      class="font-semibold"
    >
      {{ pair.title }}
      <span class="font-normal text-sm text-gray-400">({{ pair.kind }})</span>
    </h3>
    <p
      v-if="pair.state"
      :id="stateId"
      class="text-sm text-amber-200"
    >
      {{ pair.state }}
    </p>
    <fieldset
      v-if="pair.isNeeded"
      :aria-labelledby="titleId"
      :aria-describedby="pair.state ? stateId : undefined"
      class="space-y-2"
    >
      <label
        v-for="option in pair.choices"
        :key="option.value"
        class="flex items-start gap-3 text-sm"
      >
        <input
          v-model="choice"
          type="radio"
          :name="titleId"
          :value="option.value"
          :disabled="saving"
          class="mt-0.5 h-4 w-4 shrink-0 bg-gray-800 border-gray-600 text-blue-500 focus:ring-blue-500 focus:ring-offset-gray-900"
        >
        <span class="min-w-0">{{ option.label }}</span>
      </label>
    </fieldset>
    <p
      ref="ruleRef"
      role="status"
      tabindex="-1"
      class="text-sm text-gray-300 focus:outline-none"
    >
      {{ pair.currentText }}
    </p>
    <Button
      v-if="pair.isNeeded"
      size="sm"
      :disabled="choice === pair.current"
      :loading="saving"
      :aria-label="`Save the rule for ${pair.title}`"
      @click="save(choice)"
    >
      Save
    </Button>
    <Button
      v-else
      size="sm"
      variant="secondary"
      :loading="saving"
      :aria-label="`Remove the rule for ${pair.title}`"
      @click="save(KEEP_ASKING)"
    >
      Remove rule
    </Button>
    <p
      v-if="problem"
      role="alert"
      class="text-sm text-red-400"
    >
      {{ problem }}
    </p>
  </li>
</template>

<script setup>
import { nextTick, ref, useId, watch } from 'vue'
import Button from '@/components/common/Button.vue'
import { KEEP_ASKING } from '@/utils/libraryPairRules'

const props = defineProps({
  /** One pair of useLibraryPairRules. */
  pair: { type: Object, required: true },
  saving: Boolean,
  problem: { type: String, default: '' },
  /** Takes the choice and answers when it is saved or was refused. */
  saveChoice: { type: Function, required: true },
})

const titleId = `library-pair-${useId()}`, stateId = `${titleId}-state`
const ruleRef = ref(null)
const choice = ref(props.pair.current)
watch(() => props.pair.current, (current) => { choice.value = current })

async function save(value) {
  await props.saveChoice(value)
  await nextTick()
  // The button is switched off after a change, so the keyboard continues at what holds now.
  ruleRef.value?.focus()
}
</script>
