<!-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 -->
<template>
  <section
    class="rounded-lg border border-gray-700 bg-background p-4 space-y-2"
    aria-label="Record status"
  >
    <div class="flex flex-wrap items-center justify-between gap-2">
      <span class="text-gray-400">Status</span>
      <Badge :variant="variant">
        {{ label }}
      </Badge>
    </div>
    <div
      v-if="reason"
      class="text-sm"
    >
      <span class="text-gray-400">Reason</span>
      <p class="mt-1 text-gray-300">
        {{ reason }}
      </p>
    </div>
    <div
      v-if="retryTaskId !== null"
      class="flex flex-wrap items-center justify-between gap-2 text-sm"
    >
      <span class="text-gray-300">Task #{{ retryTaskId }}</span>
      <RouterLink
        :to="{ path: '/', hash: '#processing' }"
        class="text-primary underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-primary"
      >
        Open the Command Center
      </RouterLink>
    </div>
    <div
      v-if="replacementId !== null"
      class="flex flex-wrap items-center justify-between gap-2 text-sm"
    >
      <span class="text-gray-300">A newer record replaced this one.</span>
      <Button
        variant="secondary"
        size="sm"
        @click="emit('open-record', replacementId)"
      >
        Open record #{{ replacementId }}
      </Button>
    </div>
  </section>
</template>

<script setup>
import { computed } from 'vue'
import { RouterLink } from 'vue-router'
import Badge from '@/components/common/Badge.vue'
import Button from '@/components/common/Button.vue'
import { normalizeClassificationHistoryId } from '@/utils/classificationHistoryId'
import {
  historyRecordStateId,
  historyStatusLabel,
  historyStatusVariant,
} from '@/utils/historyStatusPresentation'

const props = defineProps({ classification: { type: Object, required: true } })
const emit = defineEmits(['open-record'])

const stateId = computed(() => historyRecordStateId(props.classification))
const label = computed(() => historyStatusLabel(stateId.value))
const variant = computed(() => historyStatusVariant(stateId.value))
const reason = computed(() => {
  const value = props.classification.pending_reason
  return typeof value === 'string' ? value.trim() : ''
})
// IDs stay exact: safe numbers as numbers, larger BIGINT values as decimal strings.
const retryTaskId = computed(() =>
  normalizeClassificationHistoryId(props.classification.status_summary?.retry_task_id))
const replacementId = computed(() =>
  normalizeClassificationHistoryId(props.classification.status_summary?.replacement_classification_id))
</script>
