<!-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 -->
<template>
  <!-- The card around it opens the library, and nothing in here should. -->
  <div
    class="cursor-default space-y-2 border-t border-gray-800 pt-3 text-sm wrap-anywhere"
    @click.stop
  >
    <Toggle
      label="Placement from contents"
      :model-value="entry.enabled"
      :disabled="!entry.enabled && !entry.canEnable"
      :aria-label="`Placement from contents for ${entry.label}`"
      :aria-describedby="stateId"
      :aria-busy="saving"
      @update:model-value="toggle"
    />
    <p
      :id="stateId"
      ref="stateRef"
      tabindex="-1"
      class="text-gray-300 focus:outline-none"
    >
      {{ saving ? 'Saving…' : state.text }}
      <RouterLink
        v-if="state.needsRule"
        :to="PAIR_RULES_LINK"
        class="text-blue-300 underline"
      >
        Set a rule for libraries with the same contents
      </RouterLink>
    </p>
    <p
      v-if="progress"
      class="text-gray-400"
    >
      {{ progress }}.
    </p>
    <Button
      v-if="needsConfirmation(entry)"
      variant="secondary"
      size="sm"
      :aria-label="`Confirm placement from contents for ${entry.label}`"
      @click="$emit('confirm')"
    >
      Confirm
    </Button>
    <p
      v-if="problem"
      role="alert"
      class="text-red-400"
    >
      {{ problem }}
    </p>
  </div>
</template>

<script setup>
import { computed, nextTick, ref, useId } from 'vue'
import Button from '@/components/common/Button.vue'
import Toggle from '@/components/common/Toggle.vue'
import { PAIR_RULES_LINK, describePlacementState, needsConfirmation } from '@/utils/contentsPlacement'

const props = defineProps({
  /** One library of useContentsPlacement. */
  entry: { type: Object, required: true },
  saving: Boolean,
  problem: { type: String, default: '' },
  /** How far the data that the library waits for is, when that is known. */
  progress: { type: String, default: null },
  /** Answers when it is turned off, or when that failed. */
  turnOff: { type: Function, required: true },
})
/** Turning it on is confirmed first; so is the test after an update that changed the scoring. */
const emit = defineEmits(['confirm'])

const stateId = `contents-placement-${useId()}`
const stateRef = ref(null)
const state = computed(() => describePlacementState(props.entry))

async function toggle(enabled) {
  if (enabled) {
    emit('confirm')
    return
  }
  await props.turnOff()
  await nextTick()
  // A library that does not pass can't be turned on again, so the keyboard continues at the reason.
  if (!props.entry.enabled && !props.entry.canEnable) stateRef.value?.focus()
}

defineExpose({ stateElement: stateRef })
</script>
