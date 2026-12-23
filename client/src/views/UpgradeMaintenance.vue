<!-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 -->
<template>
  <main class="mx-auto max-w-4xl p-6 space-y-6">
    <div>
      <h1 class="text-2xl font-semibold">
        Classifarr upgrade maintenance
      </h1>
      <p class="text-gray-400 text-sm">
        A database update is waiting to be applied. Normal features are off until it is applied.
      </p>
    </div>

    <div
      id="upgrade-page-status"
      role="status"
      aria-atomic="true"
      class="rounded-lg border border-gray-600 p-4"
    >
      <p>{{ statusMessage }}</p>
      <router-link
        v-if="showSignIn"
        :to="{ name: 'Login', query: { redirect: '/upgrade' } }"
        class="mt-2 inline-block text-blue-400 underline"
      >
        Sign in
      </router-link>
    </div>

    <section
      aria-labelledby="upgrade-reasons-heading"
      class="bg-gray-800 border border-gray-700 rounded-lg p-6"
    >
      <h2
        id="upgrade-reasons-heading"
        class="text-lg font-medium mb-4"
      >
        Why the update is waiting
      </h2>
      <ul
        v-if="reasonLines.length"
        class="list-disc pl-5 space-y-2"
      >
        <li
          v-for="line in reasonLines"
          :key="line.id"
          :data-reason="line.id"
        >
          {{ line.text }}
        </li>
      </ul>
      <p
        v-else
        class="text-gray-400"
      >
        No reason is reported right now.
      </p>
    </section>

    <template v-if="access === 'admin' && status">
      <section
        aria-labelledby="upgrade-steps-heading"
        class="bg-gray-800 border border-gray-700 rounded-lg p-6"
      >
        <h2
          id="upgrade-steps-heading"
          class="text-lg font-medium mb-2"
        >
          Steps
        </h2>
        <p class="text-gray-400 text-sm mb-4">
          {{ progressText }} The steps this update needs run automatically once nothing above holds it.
        </p>
        <ol class="space-y-2">
          <li
            v-for="step in stepLines"
            :key="step.id"
            :data-step="step.id"
            class="flex flex-wrap justify-between gap-2 bg-gray-900 rounded-lg px-4 py-2"
          >
            <span>{{ step.label }}</span>
            <span class="text-gray-400">{{ step.status }}<template v-if="step.progress"> · {{ step.progress }}</template></span>
          </li>
        </ol>
        <p
          v-if="lastErrorText"
          class="mt-4 text-red-300"
          data-test="last-error"
        >
          {{ lastErrorText }}
        </p>
      </section>

      <section
        v-if="workRows.length"
        aria-labelledby="upgrade-work-heading"
        class="bg-gray-800 border border-gray-700 rounded-lg p-6"
      >
        <h2
          id="upgrade-work-heading"
          class="text-lg font-medium mb-2"
        >
          Preparing existing records
        </h2>
        <p class="text-gray-400 text-sm mb-4">
          Classifarr prepares existing records in small batches. A paused item holds the update until it is resumed.
        </p>
        <UpgradeWorkList
          :work="workRows"
          :busy="acting"
          @action="actOnWork"
        />
        <p
          role="status"
          aria-atomic="true"
          class="mt-3 text-sm"
          :class="workMessage.error ? 'text-red-300' : 'text-gray-300'"
          data-test="work-message"
        >
          {{ workMessage.text }}
        </p>
      </section>

      <section
        v-if="status.backup"
        aria-labelledby="upgrade-backup-heading"
        class="bg-gray-800 border border-gray-700 rounded-lg p-6"
      >
        <h2
          id="upgrade-backup-heading"
          class="text-lg font-medium mb-2"
        >
          Database backup for this update
        </h2>
        <p class="text-gray-400 text-sm mb-4">
          Classifarr backs up the whole database and verifies the backup before this update changes existing data.
        </p>
        <UpgradeBackupPanel
          :backup="status.backup"
          :actions="status.actions ?? []"
          :busy="acting"
          @action="actOnBackup"
        />
        <p
          role="status"
          aria-atomic="true"
          class="mt-3 text-sm"
          :class="backupMessage.error ? 'text-red-300' : 'text-gray-300'"
          data-test="backup-message"
        >
          {{ backupMessage.text }}
        </p>
      </section>

      <section
        v-if="status.apply"
        aria-labelledby="upgrade-apply-heading"
        class="bg-gray-800 border border-gray-700 rounded-lg p-6"
      >
        <h2
          id="upgrade-apply-heading"
          class="text-lg font-medium mb-2"
        >
          Applying the update
        </h2>
        <p class="text-gray-400 text-sm mb-4">
          Classifarr applies this update in one step that is rolled back completely if it does not finish.
        </p>
        <UpgradeApplyPanel
          :apply="status.apply"
          :actions="status.actions ?? []"
          :busy="acting"
          @action="actOnApply"
        />
        <p
          role="status"
          aria-atomic="true"
          class="mt-3 text-sm"
          :class="applyMessage.error ? 'text-red-300' : 'text-gray-300'"
          data-test="apply-message"
        >
          {{ applyMessage.text }}
        </p>
      </section>

      <section
        v-if="status.restore"
        aria-labelledby="upgrade-restore-heading"
        class="bg-gray-800 border border-gray-700 rounded-lg p-6"
      >
        <h2
          id="upgrade-restore-heading"
          class="text-lg font-medium mb-2"
        >
          Restore the backup taken before this update
        </h2>
        <p class="text-gray-400 text-sm mb-4">
          Replaces the whole database with a kept backup in one step. If anything goes wrong, the step is rolled back and the database stays as it is.
        </p>
        <UpgradeRestorePanel
          :restore="status.restore"
          :busy="acting"
          @action="actOnRestore"
        />
        <p
          role="status"
          aria-atomic="true"
          class="mt-3 text-sm"
          :class="restoreMessage.error ? 'text-red-300' : 'text-gray-300'"
          data-test="restore-message"
        >
          {{ restoreMessage.text }}
        </p>
      </section>

      <section
        v-if="actionLines.length"
        aria-labelledby="upgrade-actions-heading"
        class="bg-gray-800 border border-gray-700 rounded-lg p-6"
      >
        <h2
          id="upgrade-actions-heading"
          class="text-lg font-medium mb-4"
        >
          Actions
        </h2>
        <div class="space-y-3">
          <div
            v-for="action in actionLines"
            :key="action.id"
          >
            <button
              type="button"
              disabled
              :aria-describedby="`upgrade-action-${action.id}-help`"
              class="px-4 py-2 bg-gray-700 rounded-lg font-medium disabled:opacity-50"
            >
              {{ action.label }}
            </button>
            <p
              :id="`upgrade-action-${action.id}-help`"
              class="text-xs text-gray-400 mt-1"
            >
              {{ action.explanation }}
            </p>
          </div>
        </div>
      </section>

      <section
        aria-labelledby="upgrade-next-heading"
        class="bg-gray-800 border border-gray-700 rounded-lg p-6"
      >
        <h2
          id="upgrade-next-heading"
          class="text-lg font-medium mb-4"
        >
          What happens next
        </h2>
        <p>{{ rerunText }}</p>
        <p class="text-gray-400 text-sm mt-2">
          {{ checkText }}
        </p>
      </section>
    </template>
  </main>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import {
  getUpgradeModeSummary,
  getUpgradeStatus,
  resumeUpgradeSession,
  runUpgradeApplyAction,
  runUpgradeBackupAction,
  runUpgradeRestoreAction,
  setUpgradeWorkPaused,
} from '@/api/upgradeApi'
import UpgradeApplyPanel from '@/components/system/UpgradeApplyPanel.vue'
import UpgradeBackupPanel from '@/components/system/UpgradeBackupPanel.vue'
import UpgradeRestorePanel from '@/components/system/UpgradeRestorePanel.vue'
import UpgradeWorkList from '@/components/system/UpgradeWorkList.vue'
import {
  describeUpgradeBackupActionError,
  describeUpgradeBackupActionResult,
  describeUpgradeLastError,
} from '@/utils/upgradeBackupPresentation'
import { describeUpgradeApplyActionError, describeUpgradeApplyActionResult } from '@/utils/upgradeApplyPresentation'
import {
  describeUpgradeAction,
  describeUpgradeReason,
  describeUpgradeRerun,
  describeUpgradeStep,
} from '@/utils/upgradeMaintenancePresentation'
import {
  describeRestoreActionError,
  describeRestoreActionResult,
  UPGRADE_RESTORE_ACTION_IDS,
} from '@/utils/upgradeRestorePresentation'
import { describeUpgradeWorkActionError } from '@/utils/upgradeWorkPresentation'

// Pause and resume act on one work row each; the work list carries them.
const ROW_ACTIONS = new Set(['pause', 'resume'])
const APPLY_ACTIONS = new Set(['cancel_apply', 'retry_apply'])
// The restore section operates and explains its own actions.
const RESTORE_ACTIONS = new Set(UPGRADE_RESTORE_ACTION_IDS)

const POLL_MS = 10_000
const MAX_POLL_MS = 60_000

const router = useRouter()
/** checking | admin | signed_out | not_admin | sign_in_unavailable | restoring */
const access = ref('checking')
const publicReasons = ref([])
const status = ref(null)
const statusError = ref(false)
const connectionLost = ref(false)
const leaving = ref(false)

let disposed = false
let timer = null
let controller = null
let failures = 0
let resumeTried = false

const ready = computed(() => status.value?.state === 'ready')
const showSignIn = computed(() => access.value === 'signed_out' || access.value === 'not_admin')

const statusMessage = computed(() => {
  if (leaving.value) return 'The update is no longer held. Opening Classifarr…'
  if (connectionLost.value && ready.value) return 'Classifarr is applying the update and restarting. This page continues when it is back.'
  if (connectionLost.value) return 'Classifarr is not answering right now. This page keeps trying.'
  if (ready.value) return 'Nothing holds the update any more. Classifarr is applying it now.'
  switch (access.value) {
    case 'admin': return statusError.value
      ? 'Progress could not be refreshed. The details below are the last received. This page keeps trying.'
      : 'The update is held. This page refreshes on its own.'
    case 'signed_out': return 'Sign in as an administrator to see upgrade progress.'
    case 'not_admin': return 'Your account cannot view upgrade progress. Sign in with an administrator account to see it.'
    case 'restoring': return 'A database backup is being restored. Sign-in returns when it finishes; this page keeps checking.'
    case 'sign_in_unavailable': return 'Sign-in is not available until the update is applied, because this database does not have an administrator account yet. This page refreshes on its own.'
    default: return statusError.value ? 'Upgrade progress could not be loaded. This page keeps trying.' : 'Checking upgrade progress…'
  }
})

// Signed in: the status route's reasons carry install detail such as the server version.
// Otherwise only the fixed copy for the public reason ids is shown.
const reasonLines = computed(() => {
  const reasons = access.value === 'admin' && Array.isArray(status.value?.reasons) ? status.value.reasons : publicReasons.value
  return reasons.map(reason => ({ id: typeof reason === 'string' ? reason : reason?.id, text: describeUpgradeReason(reason) }))
})
const stepLines = computed(() => (Array.isArray(status.value?.steps) ? status.value.steps : []).map(describeUpgradeStep))
// Available backup and apply actions are operated in their sections; the rest explain why not.
// Apply actions mean nothing when the held update has no apply step, so they are left out then.
function listedUnderActions(action) {
  if (ROW_ACTIONS.has(action?.id) || RESTORE_ACTIONS.has(action?.id)) return false
  if (APPLY_ACTIONS.has(action?.id)) return Boolean(status.value?.apply) && action.available !== true
  return !(status.value?.backup && action?.available === true)
}
const actionLines = computed(() => (Array.isArray(status.value?.actions) ? status.value.actions : [])
  .filter(listedUnderActions)
  .map(describeUpgradeAction))
const workRows = computed(() => (Array.isArray(status.value?.work) ? status.value.work : []))
const acting = ref(false)
const workMessage = ref({ text: '', error: false })
const backupMessage = ref({ text: '', error: false })
const applyMessage = ref({ text: '', error: false })
const restoreMessage = ref({ text: '', error: false })
const progressText = computed(() => {
  const { stepsComplete, stepsTotal } = status.value?.progress ?? {}
  return Number.isSafeInteger(stepsComplete) && Number.isSafeInteger(stepsTotal) ? `${stepsComplete} of ${stepsTotal} steps done.` : ''
})
const lastErrorText = computed(() => {
  const error = status.value?.lastError
  if (!error?.reasonId) return ''
  const at = formatTime(error.at)
  return `Last problem${at ? ` (${at})` : ''}: ${describeUpgradeLastError(error)}`
})
const rerunText = computed(() => `${describeUpgradeRerun(status.value?.rerun)} This page continues when Classifarr is back.`)
const checkText = computed(() => {
  const check = status.value?.check ?? {}
  const seconds = Number.isSafeInteger(check.intervalMs) ? Math.round(check.intervalMs / 1000) : 30
  if (check.failure) return `The last check could not finish. The update stays held, and Classifarr checks again every ${seconds} seconds.`
  const at = formatTime(check.lastCheckedAt)
  return `Classifarr checks again every ${seconds} seconds.${at ? ` Last checked at ${at}.` : ''}`
})

function formatTime(value) {
  const date = typeof value === 'string' ? new Date(value) : null
  return date && !Number.isNaN(date.getTime()) ? date.toLocaleTimeString() : ''
}

const isRestoreRunning = error => error?.response?.status === 503 && error.response.data?.code === 'UPGRADE_RESTORE_RUNNING'

async function loadStatus(signal) {
  try {
    const next = await getUpgradeStatus({ signal })
    if (disposed) return true
    status.value = next
    access.value = 'admin'
    statusError.value = false
    return true
  } catch (error) {
    if (disposed || signal.aborted) return true
    const code = error?.response?.status
    if (code === 401 && !resumeTried) {
      resumeTried = true
      try {
        await resumeUpgradeSession()
        return loadStatus(signal)
      } catch (resumeError) {
        // While a backup is restored, sign-in waits; the session is renewed once it finishes.
        if (isRestoreRunning(resumeError)) {
          resumeTried = false
          access.value = 'restoring'
          return true
        }
        access.value = 'signed_out'
        return true
      }
    }
    if (code === 401) access.value = 'signed_out'
    else if (code === 403) access.value = 'not_admin'
    else if (code === 503 && error.response.data?.code === 'UPGRADE_SIGN_IN_UNAVAILABLE') access.value = 'sign_in_unavailable'
    else {
      statusError.value = true
      return false
    }
    status.value = null
    return true
  }
}

async function actOnWork({ action, ...target }) {
  if (acting.value || disposed) return
  acting.value = true
  try {
    const result = await setUpgradeWorkPaused(action, target)
    if (disposed) return
    let text = 'Nothing changed: the work was already in that state.'
    if (result?.changed) text = action === 'pause' ? 'Paused. The update stays held until this is resumed.' : 'Resumed.'
    workMessage.value = { text, error: false }
  } catch (error) {
    if (!disposed) workMessage.value = { text: describeUpgradeWorkActionError(error), error: true }
  } finally {
    if (!disposed) acting.value = false
  }
  await refresh()
}

async function actOnBackup({ action, ...target }) {
  if (acting.value || disposed) return
  acting.value = true
  try {
    const result = await runUpgradeBackupAction(action, target)
    if (disposed) return
    backupMessage.value = { text: describeUpgradeBackupActionResult(action, result), error: false }
  } catch (error) {
    if (!disposed) backupMessage.value = { text: describeUpgradeBackupActionError(error), error: true }
  } finally {
    if (!disposed) acting.value = false
  }
  await refresh()
}

async function actOnApply({ action, ...target }) {
  if (acting.value || disposed) return
  acting.value = true
  try {
    const result = await runUpgradeApplyAction(action, target)
    if (disposed) return
    applyMessage.value = { text: describeUpgradeApplyActionResult(action, result), error: false }
  } catch (error) {
    if (!disposed) applyMessage.value = { text: describeUpgradeApplyActionError(error), error: true }
  } finally {
    if (!disposed) acting.value = false
  }
  await refresh()
}

async function actOnRestore({ action, ...target }) {
  if (acting.value || disposed) return
  acting.value = true
  try {
    const result = await runUpgradeRestoreAction(action, target)
    if (disposed) return
    restoreMessage.value = { text: describeRestoreActionResult(action, result), error: false }
  } catch (error) {
    if (!disposed) restoreMessage.value = { text: describeRestoreActionError(error), error: true }
  } finally {
    if (!disposed) acting.value = false
  }
  await refresh()
}

async function refresh() {
  if (disposed || leaving.value) return
  clearTimer()
  controller?.abort()
  controller = new AbortController()
  const { signal } = controller
  let healthy = true
  try {
    const summary = await getUpgradeModeSummary({ signal })
    if (disposed || signal.aborted) return
    connectionLost.value = false
    if (summary?.operatingMode !== 'upgrade') {
      leaving.value = true
      await router.replace('/')
      return
    }
    publicReasons.value = Array.isArray(summary.upgradeReasons) ? summary.upgradeReasons : []
  } catch {
    if (disposed || signal.aborted) return
    connectionLost.value = true
    healthy = false
  }
  // Signed out, without admin rights or without sign-in, the public summary is all there is.
  if (healthy && ['checking', 'admin', 'restoring'].includes(access.value)) healthy = await loadStatus(signal)
  if (!disposed && !signal.aborted) schedule(healthy)
}

function clearTimer() {
  if (timer) clearTimeout(timer)
  timer = null
}

function schedule(healthy) {
  clearTimer()
  failures = healthy ? 0 : failures + 1
  if (disposed || leaving.value || document.visibilityState === 'hidden') return
  timer = setTimeout(refresh, Math.min(POLL_MS * 2 ** failures, MAX_POLL_MS))
}

function onVisibilityChange() {
  if (document.visibilityState === 'hidden') {
    clearTimer()
    controller?.abort()
  } else {
    refresh()
  }
}

onMounted(() => {
  document.addEventListener('visibilitychange', onVisibilityChange)
  refresh()
})

onBeforeUnmount(() => {
  disposed = true
  clearTimer()
  controller?.abort()
  document.removeEventListener('visibilitychange', onVisibilityChange)
})
</script>
