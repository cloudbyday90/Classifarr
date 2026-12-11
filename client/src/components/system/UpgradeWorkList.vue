<!-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 -->
<template>
  <ul class="space-y-2">
    <li
      v-for="line in lines"
      :key="line.key"
      :data-work="line.key"
      class="rounded-lg bg-gray-900 px-4 py-3 space-y-1"
    >
      <div class="flex flex-wrap items-center justify-between gap-2">
        <span class="font-medium">{{ line.label }}</span>
        <span
          class="text-sm"
          :class="line.failed ? 'text-red-300' : 'text-gray-300'"
        >{{ line.status }}<template v-if="line.progress"> · {{ line.progress }}</template></span>
      </div>
      <p
        v-if="line.unresolved"
        class="text-sm text-amber-200"
      >
        {{ line.unresolved }}
      </p>
      <p
        v-if="line.reason"
        class="text-sm text-gray-400"
      >
        {{ line.reason }}
      </p>
      <div
        v-if="line.canPause || line.canResume"
        class="pt-1"
      >
        <button
          v-if="line.canPause"
          type="button"
          class="px-3 py-1 rounded border border-gray-500 text-sm hover:bg-gray-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-300 aria-disabled:opacity-60"
          :aria-disabled="busy"
          :aria-label="`Pause ${line.label}`"
          data-test="pause-work"
          @click="act('pause', line.row)"
        >
          Pause
        </button>
        <button
          v-if="line.canResume"
          type="button"
          class="px-3 py-1 rounded border border-gray-500 text-sm hover:bg-gray-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-300 aria-disabled:opacity-60"
          :aria-disabled="busy"
          :aria-label="`Resume ${line.label}`"
          data-test="resume-work"
          @click="act('resume', line.row)"
        >
          Resume
        </button>
      </div>
    </li>
  </ul>
</template>

<script setup>
import { computed } from 'vue'
import { describeUpgradeWork } from '@/utils/upgradeWorkPresentation'

const props = defineProps({
  work: { type: Array, required: true },
  busy: { type: Boolean, default: false },
})
const emit = defineEmits(['action'])

const lines = computed(() => props.work.map(row => ({ ...describeUpgradeWork(row), row })))

function act(action, row) {
  if (props.busy) return
  emit('action', { action, workKind: row.workKind, workKey: row.workKey, revision: row.revision })
}
</script>
