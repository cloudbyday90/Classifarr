<!-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 -->
<template>
  <section
    v-if="(offered && (failed || entries?.length)) || listed"
    class="contents-placement"
    aria-labelledby="contents-placement-heading"
  >
    <h4
      id="contents-placement-heading"
      ref="headingRef"
      tabindex="-1"
    >
      Placement from contents
    </h4>
    <template v-if="failed">
      <p role="alert">
        Classifarr couldn't load whether placement from contents is on.
      </p>
      <Button
        variant="secondary"
        size="sm"
        :loading="loading"
        @click="refresh"
      >
        Try again
      </Button>
    </template>
    <template v-else>
      <p
        v-for="line in summary.lines"
        :key="line"
      >
        {{ line }}
      </p>
      <Button
        v-if="summary.passing.length"
        variant="secondary"
        size="sm"
        @click="open"
      >
        Turn on for every library that passes
      </Button>
      <p v-else-if="summary.isAnyOff">
        No other library can be turned on now. Under Libraries you see why.
      </p>
    </template>

    <Modal
      :model-value="listed !== null"
      title="Turn on placement from contents"
      :close-disabled="Boolean(saving.all)"
      :fallback-focus-target="() => headingRef"
      class="wrap-anywhere"
      @update:model-value="close"
    >
      <div
        v-if="result"
        ref="resultRef"
        role="status"
        tabindex="-1"
        class="space-y-3 text-sm text-gray-200 focus:outline-none"
      >
        <p v-if="result.enabled.length">
          Turned on for: {{ result.enabled.join(', ') }}.
        </p>
        <p v-else>
          It was not turned on for any library.
        </p>
        <template v-if="result.skipped.length">
          <p>Not turned on, because these do not pass any more:</p>
          <ul class="list-disc space-y-1 pl-5">
            <li
              v-for="library in result.skipped"
              :key="library.libraryId"
            >
              {{ library.label }}: {{ library.reason }}
            </li>
          </ul>
        </template>
      </div>
      <div
        v-else
        class="space-y-3 text-sm text-gray-200"
      >
        <p>
          Classifarr then places a requested title without asking when it clearly belongs in one of these libraries by what is already in them.
          A library that passes later stays off until you turn it on.
        </p>
        <ul class="space-y-3">
          <li
            v-for="library in listed"
            :key="library.libraryId"
          >
            <strong>{{ library.label }}</strong>
            <p
              v-for="finding in describeFindings(library)"
              :key="finding"
            >
              {{ finding }}
            </p>
          </li>
        </ul>
        <p>{{ STILL_APPLIES }}</p>
        <p
          v-if="problem"
          ref="resultRef"
          role="alert"
          tabindex="-1"
          class="text-red-400 focus:outline-none"
        >
          {{ problem }}
        </p>
      </div>
      <template #footer>
        <Button
          variant="secondary"
          :disabled="Boolean(saving.all)"
          @click="close"
        >
          {{ result ? 'Close' : 'Cancel' }}
        </Button>
        <Button
          v-if="!result"
          :loading="Boolean(saving.all)"
          @click="turnOn"
        >
          {{ listed.length === 1 ? 'Turn on for this library' : `Turn on for these ${listed.length} libraries` }}
        </Button>
      </template>
    </Modal>
  </section>
</template>

<script setup>
import { computed, nextTick, ref, watch } from 'vue'
import Button from '@/components/common/Button.vue'
import Modal from '@/components/common/Modal.vue'
import { useContentsPlacement } from '@/composables/useContentsPlacement'
import { STILL_APPLIES, describeFindings, describeRefusal, summarizeContentsPlacement } from '@/utils/contentsPlacement'

const props = defineProps({
  /** The last test. When it was read again, the state of the libraries is as well, so a paused summary stays as it is. */
  check: { type: Object, default: null },
})

const { offered, entries, byId, failed, loading, saving, refresh, enablePassing } = useContentsPlacement({ keepRefreshing: false })
watch(() => props.check, (now, before) => { if (now && before) void refresh() })

const headingRef = ref(null), resultRef = ref(null)
const summary = computed(() => summarizeContentsPlacement(entries.value ?? []))
/** The libraries as they were when the list was opened: only these are turned on. */
const listed = ref(null), problem = ref(''), result = ref(null)

function open() {
  listed.value = summary.value.passing
  problem.value = ''
  result.value = null
}

function close() {
  listed.value = null
}

async function turnOn() {
  problem.value = ''
  const libraries = new Map(listed.value.map(library => [library.libraryId, library]))
  const outcome = await enablePassing([...libraries.keys()])
  if (!outcome) return
  if (outcome.problem) problem.value = outcome.problem
  else {
    result.value = {
      enabled: outcome.enabled.map(id => libraries.get(id)?.label ?? `Library #${id}`),
      skipped: outcome.skipped.map(({ libraryId, reason }) => ({ libraryId, label: libraries.get(libraryId)?.label ?? `Library #${libraryId}`,
        reason: describeRefusal(reason, byId.value.get(libraryId) ?? libraries.get(libraryId)) })),
    }
  }
  await nextTick()
  // The button that was pressed is gone, so the keyboard would have to start over.
  resultRef.value?.focus()
}
</script>

<style scoped>
.contents-placement { display: grid; justify-items: start; gap: .5rem; margin-top: .75rem; font-size: .875rem; line-height: 1.5; overflow-wrap: anywhere; }
h4 { font-weight: 600; }
h4:focus { outline: none; }
</style>
