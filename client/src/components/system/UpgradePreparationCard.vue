<!-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 -->
<template>
  <section
    v-if="work.length"
    class="rounded-lg border border-gray-700 bg-background-light p-5 space-y-4"
    aria-labelledby="upgrade-preparation-heading"
  >
    <div class="flex flex-wrap items-center justify-between gap-3">
      <h2
        id="upgrade-preparation-heading"
        class="text-xl font-semibold"
      >
        Upgrade preparation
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
      Classifarr prepares existing records in small batches in the background, so a later update can apply
      without a long wait. A paused item holds that update until it is resumed.
    </p>
    <UpgradeWorkList
      :work="work"
      :busy="acting"
      @action="act"
    />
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
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { getUpgradeWork, pauseUpgradeWork, resumeUpgradeWork } from '@/api/systemHealthApi'
import { describeUpgradeWorkActionError } from '@/utils/upgradeWorkPresentation'
import UpgradeWorkList from './UpgradeWorkList.vue'

// Hidden until there is saved work; hidden too without administrator access.
const work = ref([])
const loading = ref(false)
const acting = ref(false)
const message = ref({ text: '', error: false })
let disposed = false

async function refresh() {
  if (loading.value || disposed) return
  loading.value = true
  try {
    const result = await getUpgradeWork()
    if (!disposed) work.value = Array.isArray(result?.work) ? result.work : []
  } catch (error) {
    if (disposed) return
    const status = error?.response?.status
    if (status === 401 || status === 403) work.value = []
    else if (work.value.length) message.value = { text: 'Upgrade preparation could not be refreshed. The list shows the last received status.', error: true }
  } finally {
    if (!disposed) loading.value = false
  }
}

async function act({ action, ...target }) {
  if (acting.value || disposed) return
  acting.value = true
  try {
    const result = await (action === 'pause' ? pauseUpgradeWork(target) : resumeUpgradeWork(target))
    if (disposed) return
    let text = 'Nothing changed: the work was already in that state.'
    if (result?.changed) text = action === 'pause' ? 'Paused.' : 'Resumed. Classifarr continues on its next run.'
    message.value = { text, error: false }
  } catch (error) {
    if (!disposed) message.value = { text: describeUpgradeWorkActionError(error), error: true }
  } finally {
    if (!disposed) acting.value = false
  }
  await refresh()
}

onMounted(refresh)
onBeforeUnmount(() => { disposed = true })
</script>
