<!-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 -->
<template>
  <div
    ref="root"
    class="space-y-2 text-sm"
  >
    <template v-if="!editing">
      <p class="text-gray-300">
        Places without asking from: <span class="font-medium text-white">{{ ownValue }}</span>
      </p>
      <p
        v-if="note"
        class="text-gray-400"
      >
        {{ note }}
      </p>
      <button
        v-if="mayChange && threshold"
        type="button"
        class="rounded border border-gray-600 px-3 py-1.5 font-medium text-gray-100 hover:border-gray-400 hover:text-white focus:outline-none focus:ring-2 focus:ring-primary focus:ring-offset-2 focus:ring-offset-gray-950"
        :aria-label="`Change from which score ${libraryName} is placed without asking`"
        @click="edit"
      >
        Change
      </button>
    </template>
    <form
      v-else
      class="space-y-3"
      novalidate
      :aria-label="`From which score ${libraryName} is placed without asking`"
      @submit.prevent="submit"
    >
      <PolicyAutomaticThresholdField
        v-model="draft"
        :saved="threshold?.policy ?? null"
        :problem="problem"
      />
      <div class="flex flex-wrap gap-3">
        <button
          type="submit"
          class="rounded border border-primary bg-primary/10 px-4 py-2 font-medium text-white hover:bg-primary/20 focus:outline-none focus:ring-2 focus:ring-primary focus:ring-offset-2 focus:ring-offset-gray-950 disabled:cursor-not-allowed disabled:opacity-50"
          :disabled="!canSave"
        >
          {{ saving ? 'Saving…' : 'Save' }}
        </button>
        <button
          type="button"
          class="rounded border border-gray-600 px-4 py-2 font-medium text-gray-100 hover:border-gray-400 hover:text-white focus:outline-none focus:ring-2 focus:ring-primary focus:ring-offset-2 focus:ring-offset-gray-950 disabled:opacity-50"
          :disabled="saving"
          @click="close"
        >
          Cancel
        </button>
      </div>
    </form>
    <p
      v-if="failure"
      class="text-red-200"
      role="alert"
    >
      {{ failure }}
    </p>
    <p
      role="status"
      class="text-green-200"
    >
      {{ saved ? 'Saved.' : '' }}
    </p>
  </div>
</template>

<script setup>
import { computed, nextTick, ref } from 'vue'
import PolicyAutomaticThresholdField from '@/components/policies/PolicyAutomaticThresholdField.vue'
import { usePolicyAutomaticThresholdChange } from '@/composables/usePolicyAutomaticThresholdChange'
import { describeCountingThreshold, findAutomaticThresholdProblem } from '@/utils/policyAutomaticThreshold'

const props = defineProps({
  policyId: {
    type: Number,
    required: true,
  },
  libraryName: {
    type: String,
    required: true,
  },
  /** As the server gives it; null when it could not read it. */
  threshold: {
    type: Object,
    default: null,
  },
  mayChange: {
    type: Boolean,
    default: false,
  },
  /** Reads `threshold` again, after a change and when somebody else changed it. */
  reload: {
    type: Function,
    required: true,
  },
})

const { saving, save } = usePolicyAutomaticThresholdChange()
const root = ref(null), editing = ref(false), saved = ref(false), failure = ref('')
/** @type {import('vue').Ref<number | null>} */
const draft = ref(null)

const ownValue = computed(() => {
  if (!props.threshold) return 'not known'
  return props.threshold.policy === null ? 'not set' : `${props.threshold.policy}%`
})
const note = computed(() => describeCountingThreshold(props.threshold))
const problem = computed(() => findAutomaticThresholdProblem({
  value: draft.value,
  saved: props.threshold?.policy ?? null,
  confirmationThreshold: props.threshold?.confirmation ?? null,
}))
const canSave = computed(() => !saving.value && !problem.value && draft.value !== (props.threshold?.policy ?? null))

async function focusOn(selector) {
  await nextTick()
  root.value?.querySelector(selector)?.focus()
}

function edit() {
  draft.value = props.threshold.policy
  saved.value = false
  failure.value = ''
  editing.value = true
  return focusOn('input')
}

function close() {
  editing.value = false
  failure.value = ''
  return focusOn('button')
}

async function submit() {
  if (!canSave.value) return
  failure.value = ''
  const result = await save({ policyId: props.policyId, revision: props.threshold.revision, value: draft.value })
  if (result.problem && !result.changedElsewhere) {
    failure.value = result.problem
    return
  }
  await props.reload()
  await close()
  saved.value = !result.problem
  failure.value = result.problem ?? ''
}
</script>
