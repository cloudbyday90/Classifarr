<!-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 -->
<template>
  <div
    v-if="restore"
    class="space-y-3"
  >
    <div
      v-if="running"
      class="space-y-2"
      data-test="restore-running"
    >
      <p>{{ running }}</p>
      <button
        v-if="canCancel && restore.running?.cancel"
        type="button"
        :class="restore.running.cancel === 'stop_and_roll_back' ? DANGER_BUTTON : BUTTON"
        :aria-disabled="busy"
        data-test="restore-cancel-running"
        @click="act('cancel_restore', { workKey: restore.running.workKey, revision: request?.revision ?? 0 })"
      >
        {{ restore.running.cancel === 'stop_and_roll_back' ? 'Stop and roll back' : 'Cancel restore' }}
      </button>
    </div>

    <div
      v-if="result"
      class="rounded-lg bg-gray-900 px-4 py-3 space-y-2"
      data-test="restore-result"
    >
      <p class="font-medium">
        {{ result.status }}
      </p>
      <p
        v-if="result.guidance"
        class="text-sm text-gray-300"
        data-test="restore-guidance"
      >
        {{ result.guidance }}
      </p>
      <button
        v-if="canRetryRecords"
        type="button"
        :class="BUTTON"
        :aria-disabled="busy"
        data-test="restore-retry-records"
        @click="act('retry_restore_records', { workKey: restore.result.dumpId, revision: request?.revision ?? 0 })"
      >
        {{ restore.result.outcome === 'unknown' ? 'Check again' : 'Save the restore records again' }}
      </button>
    </div>

    <div
      v-if="requestView && !running && !result"
      class="space-y-1"
      data-test="restore-request"
    >
      <p>{{ requestView.status }}. {{ requestView.requested }}</p>
      <p
        v-if="requestView.reason"
        class="text-amber-200"
        data-test="restore-request-reason"
      >
        {{ requestView.reason }}
      </p>
      <button
        v-if="canCancel && ['pending', 'failed'].includes(request.status)"
        type="button"
        :class="BUTTON"
        :aria-disabled="busy"
        data-test="restore-cancel-request"
        @click="act('cancel_restore', { workKey: request.workKey, revision: request.revision })"
      >
        Cancel the restore request
      </button>
    </div>

    <p
      v-if="unavailable"
      class="text-amber-200"
      data-test="restore-unavailable"
    >
      {{ unavailable }}
    </p>

    <ul
      v-if="candidates.length && !running"
      class="space-y-3"
    >
      <li
        v-for="candidate in candidates"
        :key="candidate.dumpId"
        class="rounded-lg bg-gray-900 px-4 py-3 space-y-2"
        :data-dump="candidate.dumpId"
      >
        <p>{{ candidate.summary }}</p>
        <p class="text-sm text-gray-300">
          {{ candidate.target }}
        </p>
        <p
          v-if="candidate.space"
          class="text-sm text-amber-200"
          data-test="restore-space"
        >
          {{ candidate.space }}
        </p>
        <button
          v-if="canStart && confirming !== candidate.dumpId"
          type="button"
          :class="BUTTON"
          :aria-disabled="busy"
          data-test="restore-open"
          @click="open(candidate.dumpId)"
        >
          Restore this backup
        </button>
        <form
          v-if="canStart && confirming === candidate.dumpId"
          class="space-y-2"
          data-test="restore-confirm"
          @submit.prevent="start(candidate)"
        >
          <p class="text-sm text-amber-200">
            {{ candidate.loss }}
          </p>
          <label
            :for="`restore-confirmation-${candidate.shortId}`"
            class="block text-sm"
          >
            To confirm, type the backup's short id <span class="font-mono">{{ candidate.shortId }}</span>
          </label>
          <input
            :id="`restore-confirmation-${candidate.shortId}`"
            v-model="confirmation"
            type="text"
            autocomplete="off"
            spellcheck="false"
            maxlength="64"
            class="w-full max-w-xs rounded border border-gray-600 bg-gray-800 px-3 py-1 font-mono"
            data-test="restore-confirmation"
          >
          <div class="flex flex-wrap gap-2">
            <button
              type="submit"
              :class="DANGER_BUTTON"
              :aria-disabled="busy || !matches(candidate)"
              data-test="restore-start"
            >
              Replace the database with this backup
            </button>
            <button
              type="button"
              :class="BUTTON"
              data-test="restore-keep"
              @click="close"
            >
              Keep the current database
            </button>
          </div>
        </form>
      </li>
    </ul>
    <p
      v-if="restore.location"
      class="text-sm text-gray-400"
    >
      Backups are kept in {{ restore.location }}.
    </p>
  </div>
</template>

<script setup>
import { computed, ref, watch } from 'vue'
import {
  describeRestoreCandidate,
  describeRestoreRequest,
  describeRestoreResult,
  describeRestoreRunning,
  describeUpgradeRestoreReason,
} from '@/utils/upgradeRestorePresentation'

const BUTTON = 'px-3 py-1 rounded border border-gray-500 text-sm hover:bg-gray-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-300 aria-disabled:opacity-60'
const DANGER_BUTTON = 'px-3 py-1 rounded border border-red-400 text-sm text-red-200 hover:bg-red-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-300 aria-disabled:opacity-60'

const props = defineProps({
  restore: { type: Object, default: null },
  busy: { type: Boolean, default: false },
})
const emit = defineEmits(['action'])

const confirming = ref(null)
const confirmation = ref('')

const available = id => (props.restore?.actions ?? []).some(action => action?.id === id && action.available === true)
const canStart = computed(() => available('start_restore'))
const canCancel = computed(() => available('cancel_restore'))
const canRetryRecords = computed(() => available('retry_restore_records'))
const request = computed(() => props.restore?.request ?? null)
const requestView = computed(() => describeRestoreRequest(request.value))
const running = computed(() => describeRestoreRunning(props.restore?.running))
const result = computed(() => describeRestoreResult(props.restore?.result))
const unavailable = computed(() => (props.restore && props.restore.available === false
  ? describeUpgradeRestoreReason(props.restore.unavailableReason) : ''))
const candidates = computed(() => (Array.isArray(props.restore?.candidates) ? props.restore.candidates : [])
  .map(describeRestoreCandidate).filter(Boolean))

// A different request (or none) resets the typed confirmation.
watch(() => request.value?.revision, close)

function open(dumpId) {
  confirming.value = dumpId
  confirmation.value = ''
}

function close() {
  confirming.value = null
  confirmation.value = ''
}

const matches = candidate => confirmation.value.trim().toLowerCase() === candidate.shortId

function act(action, target) {
  if (props.busy) return
  emit('action', { action, ...target })
}

function start(candidate) {
  if (!matches(candidate)) return
  act('start_restore', { workKey: candidate.dumpId, revision: candidate.revision, confirmation: confirmation.value })
  close()
}
</script>
