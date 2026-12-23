<!-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 -->
<template>
  <section
    v-if="visible"
    class="rounded-lg border border-gray-700 bg-background-light p-5 space-y-4"
    aria-labelledby="upgrade-restore-card-heading"
  >
    <h2
      id="upgrade-restore-card-heading"
      class="text-xl font-semibold"
    >
      Restore the pre-update backup
    </h2>
    <p class="text-gray-200">
      Classifarr keeps the backup it took before an update changed existing data. For {{ status.offerDays ?? 14 }} days after such an
      update, an administrator can put that backup back. Classifarr restarts to do it, replaces the whole database in one step,
      and then stays in upgrade maintenance so you can choose the version to run.
    </p>
    <p
      v-if="unavailable"
      class="rounded border border-amber-500/60 bg-amber-950/40 p-3 text-amber-100"
      data-test="restore-unavailable"
    >
      {{ unavailable }}
    </p>

    <div
      v-if="requestView"
      class="rounded border border-gray-700 p-4 space-y-3"
      data-test="restore-request"
    >
      <p class="font-medium">
        {{ requestView.status }}. {{ requestView.requested }}
      </p>
      <p
        v-if="requestView.reason"
        class="text-sm text-amber-200"
      >
        {{ requestView.reason }}
      </p>
      <template v-if="status.request.status === 'pending'">
        <p class="text-sm text-gray-300">
          The restore runs when Classifarr starts again. Until then nothing changes; the next start runs it in any case.
        </p>
        <div
          v-if="!confirmingRestart"
          class="flex flex-wrap gap-2"
        >
          <button
            v-if="canRestart"
            type="button"
            :class="DANGER_BUTTON"
            :aria-disabled="acting"
            data-test="restore-restart"
            @click="confirmingRestart = true"
          >
            Restart Classifarr to restore
          </button>
          <button
            v-if="canCancel"
            type="button"
            :class="BUTTON"
            :aria-disabled="acting"
            data-test="restore-cancel"
            @click="cancel"
          >
            Cancel the restore request
          </button>
        </div>
        <div
          v-else
          class="space-y-2"
          data-test="restore-restart-confirm"
        >
          <p class="text-sm text-amber-200">
            Classifarr stops now and starts again in upgrade maintenance. Every page signs out, normal features stay off
            while the backup is restored, and the restore can still be cancelled there until it starts writing.
          </p>
          <div class="flex flex-wrap gap-2">
            <button
              type="button"
              :class="DANGER_BUTTON"
              :aria-disabled="acting"
              data-test="restore-restart-confirmed"
              @click="restart"
            >
              Restart now
            </button>
            <button
              type="button"
              :class="BUTTON"
              data-test="restore-restart-keep"
              @click="confirmingRestart = false"
            >
              Not now
            </button>
          </div>
        </div>
      </template>
      <button
        v-else-if="canCancel"
        type="button"
        :class="BUTTON"
        :aria-disabled="acting"
        data-test="restore-cancel"
        @click="cancel"
      >
        Cancel the restore request
      </button>
    </div>

    <ul
      v-if="!status.request && candidates.length"
      class="space-y-3"
    >
      <li
        v-for="candidate in candidates"
        :key="candidate.dumpId"
        class="rounded border border-gray-700 p-4 space-y-2"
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
          v-if="canRequest && confirming !== candidate.dumpId"
          type="button"
          :class="BUTTON"
          :aria-disabled="acting"
          data-test="restore-open"
          @click="open(candidate.dumpId)"
        >
          Restore this backup
        </button>
        <form
          v-if="canRequest && confirming === candidate.dumpId"
          class="space-y-2"
          data-test="restore-confirm"
          @submit.prevent="request(candidate)"
        >
          <p class="text-sm text-amber-200">
            {{ candidate.loss }}
          </p>
          <label
            :for="`system-restore-confirmation-${candidate.shortId}`"
            class="block text-sm"
          >
            To confirm, type the backup's short id <span class="font-mono">{{ candidate.shortId }}</span>
          </label>
          <input
            :id="`system-restore-confirmation-${candidate.shortId}`"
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
              :aria-disabled="acting || !matches(candidate)"
              data-test="restore-request-submit"
            >
              Request the restore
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
      v-if="status.location"
      class="text-sm text-gray-400"
    >
      Backups are kept in {{ status.location }}.
    </p>
    <p
      role="status"
      aria-atomic="true"
      class="text-sm"
      :class="message.error ? 'text-red-300' : 'text-gray-300'"
      data-test="restore-message"
    >
      {{ message.text }}
    </p>
  </section>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { cancelUpgradeRestore, getUpgradeRestore, requestUpgradeRestore, restartForUpgradeRestore } from '@/api/systemHealthApi'
import {
  describeRestoreActionError,
  describeRestoreActionResult,
  describeRestoreCandidate,
  describeRestoreRequest,
  describeUpgradeRestoreReason,
} from '@/utils/upgradeRestorePresentation'

const BUTTON = 'px-3 py-2 rounded border border-gray-500 text-sm hover:bg-gray-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-300 aria-disabled:opacity-60'
const DANGER_BUTTON = 'px-3 py-2 rounded border border-red-400 text-sm text-red-200 hover:bg-red-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-300 aria-disabled:opacity-60'

// Hidden without administrator access, and while there is nothing to restore.
const status = ref(null)
const acting = ref(false)
const confirming = ref(null)
const confirmation = ref('')
const confirmingRestart = ref(false)
const message = ref({ text: '', error: false })
let disposed = false

const available = id => (status.value?.actions ?? []).some(action => action?.id === id && action.available === true)
const canRequest = computed(() => available('request_restore'))
const canRestart = computed(() => available('restart_to_restore'))
const canCancel = computed(() => available('cancel_restore'))
const candidates = computed(() => (Array.isArray(status.value?.candidates) ? status.value.candidates : [])
  .map(describeRestoreCandidate).filter(Boolean))
const requestView = computed(() => describeRestoreRequest(status.value?.request))
const unavailable = computed(() => (status.value?.available === false ? describeUpgradeRestoreReason(status.value.unavailableReason) : ''))
const visible = computed(() => Boolean(status.value) && (candidates.value.length > 0 || Boolean(status.value.request)
  || status.value.restarting === true))

async function refresh() {
  try {
    const result = await getUpgradeRestore()
    if (!disposed) status.value = result && Array.isArray(result.candidates) ? result : null
  } catch (error) {
    if (disposed) return
    const code = error?.response?.status
    if (code === 401 || code === 403) status.value = null
  }
}

function open(dumpId) {
  confirming.value = dumpId
  confirmation.value = ''
}

function close() {
  confirming.value = null
  confirmation.value = ''
}

const matches = candidate => confirmation.value.trim().toLowerCase() === candidate.shortId

async function run(action, call) {
  if (acting.value || disposed) return
  acting.value = true
  try {
    const result = await call()
    if (disposed) return
    message.value = { text: describeRestoreActionResult(action, result), error: false }
  } catch (error) {
    if (!disposed) message.value = { text: describeRestoreActionError(error), error: true }
  } finally {
    if (!disposed) acting.value = false
  }
  if (action !== 'restart_to_restore') await refresh()
}

function request(candidate) {
  if (!matches(candidate)) return
  const body = { workKey: candidate.dumpId, revision: candidate.revision, confirmation: confirmation.value }
  close()
  return run('request_restore', () => requestUpgradeRestore(body))
}

function restart() {
  const target = status.value?.request
  if (!target) return
  confirmingRestart.value = false
  return run('restart_to_restore', () => restartForUpgradeRestore({ workKey: target.workKey, revision: target.revision }))
}

function cancel() {
  const target = status.value?.request
  if (!target) return
  return run('cancel_restore', () => cancelUpgradeRestore({ workKey: target.workKey, revision: target.revision }))
}

onMounted(refresh)
onBeforeUnmount(() => { disposed = true })
</script>
