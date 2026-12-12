<!-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 -->
<template>
  <div
    v-if="view"
    class="space-y-3"
  >
    <p
      v-if="view.progress"
      data-test="backup-progress"
    >
      {{ view.progress }}
    </p>
    <p
      v-if="view.reason"
      class="text-amber-200"
      data-test="backup-reason"
    >
      {{ view.reason }}
    </p>
    <p
      v-if="view.space"
      class="text-sm text-gray-300"
      data-test="backup-space"
    >
      {{ view.space }}
    </p>
    <p
      v-if="view.location"
      class="text-sm text-gray-400"
      data-test="backup-location"
    >
      {{ view.location }}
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
        data-test="backup-cancel"
        @click="act('cancel')"
      >
        Cancel backup
      </button>
      <button
        v-if="canRetry"
        type="button"
        :class="BUTTON"
        :aria-disabled="busy"
        data-test="backup-retry"
        @click="act('retry')"
      >
        Retry
      </button>
    </div>

    <div
      v-if="view.storageFull && canDeleteOldest"
      class="rounded-lg bg-gray-900 px-4 py-3 space-y-2"
      data-test="backup-storage-full"
    >
      <p>{{ view.storageFull.description }}</p>
      <p class="text-sm text-amber-200">
        {{ view.storageFull.consequence }}
      </p>
      <button
        v-if="!confirmingDelete"
        type="button"
        :class="BUTTON"
        :aria-disabled="busy"
        data-test="backup-delete-oldest"
        @click="confirmingDelete = true"
      >
        Delete oldest upgrade backup
      </button>
      <div
        v-else
        class="flex flex-wrap gap-2"
      >
        <button
          type="button"
          :class="DANGER_BUTTON"
          :aria-disabled="busy"
          data-test="backup-delete-oldest-confirm"
          @click="deleteOldest"
        >
          Delete it permanently
        </button>
        <button
          type="button"
          :class="BUTTON"
          data-test="backup-delete-oldest-keep"
          @click="confirmingDelete = false"
        >
          Keep it
        </button>
      </div>
    </div>

    <form
      v-if="view.unavailable && canAttest"
      class="rounded-lg bg-gray-900 px-4 py-3 space-y-2"
      data-test="backup-attest"
      @submit.prevent="attest"
    >
      <p class="text-sm text-gray-300">
        {{ view.unavailableHelp }}
      </p>
      <p class="font-medium">
        {{ view.attestationStatement }}
      </p>
      <label
        for="upgrade-backup-confirmation"
        class="block text-sm"
      >
        To confirm, type <span class="font-mono">{{ view.confirmationPhrase }}</span>
      </label>
      <input
        id="upgrade-backup-confirmation"
        v-model="confirmation"
        type="text"
        autocomplete="off"
        spellcheck="false"
        maxlength="64"
        aria-describedby="upgrade-backup-confirmation-note"
        class="w-full max-w-sm rounded border border-gray-600 bg-gray-800 px-3 py-1"
        data-test="backup-confirmation"
      >
      <p
        id="upgrade-backup-confirmation-note"
        class="text-xs text-gray-400"
      >
        {{ view.attestationNote }}
      </p>
      <button
        type="submit"
        :class="BUTTON"
        :aria-disabled="busy || !confirmationMatches"
        data-test="backup-attest-submit"
      >
        Confirm a backup taken by other means
      </button>
    </form>
  </div>
</template>

<script setup>
import { computed, ref, watch } from 'vue'
import { describeUpgradeBackup } from '@/utils/upgradeBackupPresentation'

const BUTTON = 'px-3 py-1 rounded border border-gray-500 text-sm hover:bg-gray-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-300 aria-disabled:opacity-60'
const DANGER_BUTTON = 'px-3 py-1 rounded border border-red-400 text-sm text-red-200 hover:bg-red-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-300 aria-disabled:opacity-60'

const props = defineProps({
  backup: { type: Object, default: null },
  actions: { type: Array, default: () => [] },
  busy: { type: Boolean, default: false },
})
const emit = defineEmits(['action'])

const confirmingDelete = ref(false)
const confirmation = ref('')

const view = computed(() => describeUpgradeBackup(props.backup))
const available = id => props.actions.some(action => action?.id === id && action.available === true)
const canCancel = computed(() => available('cancel'))
const canRetry = computed(() => available('retry'))
const canDeleteOldest = computed(() => available('delete_oldest'))
const canAttest = computed(() => available('attest'))
const confirmationMatches = computed(() => Boolean(view.value?.confirmationPhrase) && confirmation.value === view.value.confirmationPhrase)

// A different backup attempt resets the two-step delete and the typed confirmation.
watch(() => props.backup?.revision, () => {
  confirmingDelete.value = false
  confirmation.value = ''
})

function act(action, extra = {}) {
  if (props.busy || !props.backup) return
  emit('action', { action, workKey: props.backup.workKey, revision: props.backup.revision, ...extra })
}

function deleteOldest() {
  if (!view.value?.storageFull) return
  act('delete_oldest', { dumpId: view.value.storageFull.dumpId })
}

function attest() {
  if (!confirmationMatches.value) return
  act('attest', { confirmation: confirmation.value })
}
</script>
