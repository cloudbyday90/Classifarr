<!-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 -->
<template>
  <div
    v-if="view"
    class="space-y-3"
  >
    <p data-test="apply-status">
      {{ view.status }}
    </p>
    <p
      v-if="view.failure"
      class="text-amber-200"
      data-test="apply-failure"
    >
      {{ view.failure }}
    </p>
    <p
      v-if="view.precondition"
      class="text-sm text-gray-300"
      data-test="apply-precondition"
    >
      {{ view.precondition }}
    </p>
    <p
      v-if="view.code"
      class="text-sm text-gray-400"
      data-test="apply-code"
    >
      {{ view.code }}
    </p>
    <p
      v-if="view.attempts"
      class="text-sm text-gray-400"
      data-test="apply-attempts"
    >
      {{ view.attempts }}
    </p>

    <div
      v-if="canCancel || canRetry"
      class="flex flex-wrap gap-2"
    >
      <button
        v-if="canCancel"
        type="button"
        :class="BUTTON"
        :aria-disabled="busy"
        aria-describedby="upgrade-apply-cancel-help"
        data-test="apply-cancel"
        @click="act('cancel_apply')"
      >
        Cancel applying the update
      </button>
      <button
        v-if="canRetry"
        type="button"
        :class="BUTTON"
        :aria-disabled="busy"
        data-test="apply-retry"
        @click="act('retry_apply')"
      >
        Retry the update
      </button>
    </div>
    <p
      v-if="canCancel"
      id="upgrade-apply-cancel-help"
      class="text-xs text-gray-400"
    >
      Cancel keeps the update held and stops Classifarr from applying it on its own until an administrator selects Retry.
    </p>
  </div>
</template>

<script setup>
import { computed } from 'vue'
import { describeUpgradeApply } from '@/utils/upgradeApplyPresentation'

const BUTTON = 'px-3 py-1 rounded border border-gray-500 text-sm hover:bg-gray-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-300 aria-disabled:opacity-60'

const props = defineProps({
  apply: { type: Object, default: null },
  actions: { type: Array, default: () => [] },
  busy: { type: Boolean, default: false },
})
const emit = defineEmits(['action'])

const view = computed(() => describeUpgradeApply(props.apply))
const available = id => props.actions.some(action => action?.id === id && action.available === true)
const canCancel = computed(() => available('cancel_apply'))
const canRetry = computed(() => available('retry_apply'))

function act(action) {
  if (props.busy || !props.apply) return
  emit('action', { action, workKey: props.apply.workKey, revision: props.apply.revision })
}
</script>
