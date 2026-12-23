<!-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 -->
<template>
  <section
    v-if="status"
    class="rounded-lg border border-gray-700 bg-background-light p-5 space-y-4"
    aria-labelledby="upgrade-readiness-heading"
  >
    <div class="flex flex-wrap items-center justify-between gap-3">
      <h2
        id="upgrade-readiness-heading"
        class="text-xl font-semibold"
      >
        Upgrade readiness
      </h2>
      <button
        type="button"
        class="px-3 py-2 rounded border border-gray-500 text-sm hover:bg-gray-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-300 aria-disabled:opacity-60"
        :aria-disabled="loading"
        @click="refresh"
      >
        {{ loading ? 'Checking…' : 'Refresh' }}
      </button>
    </div>
    <p class="text-gray-200">
      Classifarr checks every six hours that a future update could take its backup and apply.
      <span v-if="checkedAge">Last checked {{ checkedAge }}.</span>
      <span v-else>The first check runs a few minutes after Classifarr starts.</span>
    </p>
    <p
      v-if="blocked"
      class="rounded border border-red-500/60 bg-red-950/40 p-3 text-red-100"
    >
      A future update would be held until the problems marked below are fixed.
    </p>
    <ul
      class="divide-y divide-gray-700"
      aria-label="Upgrade readiness checks"
    >
      <li
        v-for="item in items"
        :key="item.id"
        class="py-3 flex flex-wrap items-start justify-between gap-2"
        :data-check="item.id"
      >
        <div class="min-w-0">
          <p class="font-medium">
            {{ item.label }}
          </p>
          <p
            v-if="item.detail"
            class="text-sm text-gray-300"
          >
            {{ item.detail }}
          </p>
          <p
            v-if="item.reason"
            class="text-sm"
            :class="item.state === 'blocked' ? 'text-red-200' : 'text-gray-300'"
          >
            {{ item.reason }}
          </p>
        </div>
        <span
          class="shrink-0 rounded px-2 py-1 text-xs font-semibold"
          :class="STATE_CLASSES[item.state]"
        >
          {{ item.stateLabel }}
        </span>
      </li>
    </ul>
    <div class="rounded border border-gray-700 p-4 space-y-3">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <h3 class="font-semibold">
          Rehearse the upgrade backup
        </h3>
        <div class="flex gap-2">
          <button
            v-if="rehearsal.canCancel"
            type="button"
            class="px-3 py-2 rounded border border-gray-500 text-sm hover:bg-gray-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-300 aria-disabled:opacity-60"
            :aria-disabled="acting"
            @click="act('cancel')"
          >
            Cancel rehearsal
          </button>
          <button
            v-else
            type="button"
            class="px-3 py-2 rounded bg-sky-700 text-sm hover:bg-sky-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-300 aria-disabled:opacity-60"
            :aria-disabled="acting || !rehearsal.canStart"
            @click="act('start')"
          >
            Rehearse upgrade backup now
          </button>
        </div>
      </div>
      <p class="text-sm text-gray-300">
        Takes a full backup of the database exactly as an update would, checks that it reads back, then deletes it.
        It never replaces the backup an update takes, may take several minutes on a large database and can be cancelled.
        <span v-if="status.location">Backups are written to {{ status.location }}.</span>
      </p>
      <p class="text-sm">
        <span class="font-medium">{{ rehearsal.status }}</span>
        <span v-if="rehearsal.progress"> · {{ rehearsal.progress }}</span>
        <span v-if="rehearsal.result"> · {{ rehearsal.result }}</span>
      </p>
      <p
        v-if="rehearsal.reason"
        class="text-sm text-gray-300"
      >
        {{ rehearsal.reason }}
      </p>
    </div>
    <p
      role="status"
      aria-atomic="true"
      class="text-sm"
      :class="message.error ? 'text-red-300' : 'text-gray-300'"
    >
      {{ message.text }}
    </p>
  </section>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { cancelUpgradeBackupRehearsal, getSchemaUpgradeReadiness, startUpgradeBackupRehearsal } from '@/api/systemHealthApi'
import { describeReadinessItem, describeRehearsal, describeRehearsalActionError, formatAge, hasReadinessBlocker }
  from '@/utils/upgradeReadinessPresentation'

const STATE_CLASSES = Object.freeze({
  ok: 'bg-emerald-900/60 text-emerald-100',
  blocked: 'bg-red-900/70 text-red-100',
  notice: 'bg-amber-900/60 text-amber-100',
  info: 'bg-gray-700 text-gray-100',
  unknown: 'bg-gray-700 text-gray-200',
})
const RUNNING_POLL_MS = 5000

// Hidden without administrator access.
const status = ref(null)
const loading = ref(false)
const acting = ref(false)
const message = ref({ text: '', error: false })
let disposed = false
let timer = null

const items = computed(() => (status.value?.items ?? []).map(item => describeReadinessItem(item)))
const rehearsal = computed(() => describeRehearsal(status.value?.rehearsal))
const blocked = computed(() => hasReadinessBlocker(status.value))
const checkedAge = computed(() => formatAge(status.value?.checkedAt))

function schedulePoll() {
  clearTimeout(timer)
  timer = null
  if (!disposed && rehearsal.value.running) timer = setTimeout(refresh, RUNNING_POLL_MS)
}

async function refresh() {
  if (loading.value || disposed) return
  loading.value = true
  try {
    const result = await getSchemaUpgradeReadiness()
    if (!disposed) status.value = result && Array.isArray(result.items) ? result : null
  } catch (error) {
    if (disposed) return
    const code = error?.response?.status
    if (code === 401 || code === 403) status.value = null
    else if (status.value) message.value = { text: 'Upgrade readiness could not be refreshed. The card shows the last received status.', error: true }
  } finally {
    if (!disposed) {
      loading.value = false
      schedulePoll()
    }
  }
}

async function act(action) {
  if (acting.value || disposed) return
  if (action === 'start' && !rehearsal.value.canStart) return
  const target = status.value?.rehearsal
  if (!target) return
  acting.value = true
  try {
    const body = { workKind: target.workKind, workKey: target.workKey, revision: target.revision }
    const result = await (action === 'start' ? startUpgradeBackupRehearsal(body) : cancelUpgradeBackupRehearsal(body))
    if (disposed) return
    let text = action === 'start' ? 'A rehearsal is already waiting or running.' : 'The rehearsal was already cancelled.'
    if (result?.changed) text = action === 'start' ? 'Rehearsal started.' : 'Rehearsal cancelled. Its file was removed.'
    message.value = { text, error: false }
  } catch (error) {
    if (!disposed) message.value = { text: describeRehearsalActionError(error), error: true }
  } finally {
    if (!disposed) acting.value = false
  }
  await refresh()
}

onMounted(refresh)
onBeforeUnmount(() => {
  disposed = true
  clearTimeout(timer)
})
</script>
