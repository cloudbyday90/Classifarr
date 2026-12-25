<!-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 -->
<template>
  <section
    v-if="evaluation !== undefined"
    class="library-evaluation"
    aria-labelledby="library-evaluation-heading"
  >
    <div class="heading-row">
      <h2 id="library-evaluation-heading">
        Library learning
      </h2>
      <button
        v-if="current"
        type="button"
        :aria-pressed="paused"
        @click="togglePause"
      >
        {{ paused ? 'Resume summary' : 'Pause summary' }}
      </button>
    </div>
    <p
      class="sr-only"
      role="status"
      aria-atomic="true"
    >
      {{ announcement }}
    </p>
    <p>
      Classifarr learns a profile of each library from its descriptions, then compares it with
      decisions already made. This is a check only; it never changes where a title goes.
    </p>
    <p v-if="!snapshot">
      Comparison results are unavailable right now. They will refresh automatically.
    </p>
    <template v-else>
      <p v-if="snapshot.compared">
        <strong>Background profiles:</strong> {{ formatCount(snapshot.compared) }} decisions compared;
        {{ formatCount(snapshot.differs) }} differed from the existing destination.
        Routing is unchanged.
      </p>
      <p v-else>
        No decisions have been compared yet. New classifications are checked automatically.
      </p>
      <p class="scope">
        {{ paused ? 'Summary paused · ' : '' }}Counts since service start, not accuracy.
      </p>
    </template>
    <details>
      <summary>How this is measured</summary>
      <p>
        Profiles compare descriptions for items not already in the current inventory, using query vectors
        classification already produced. No extra AI request is made. Agreement is not accuracy.
        Duplicate suppression lasts 30 minutes; counts reset when the service restarts.
      </p>
      <template v-if="snapshot">
        <p>
          Of {{ formatCount(snapshot.unseen) }} eligible unseen observations,
          {{ formatCount(snapshot.compared) }} were compared and
          {{ formatCount(snapshot.notCompared) }} could not be compared.
        </p>
        <dl v-if="snapshot.reasons.length">
          <div
            v-for="reason in snapshot.reasons"
            :key="reason.key"
          >
            <dt>{{ reason.label }}</dt><dd>{{ formatCount(reason.count) }}</dd>
          </div>
        </dl>
        <p v-if="snapshot.partialCompared">
          {{ formatCount(snapshot.partialCompared) }} of these comparisons used profiles with some descriptions still missing;
          {{ formatCount(snapshot.partialDiffers) }} differed. Each destination had at least 90% of its eligible descriptions available.
          Missing descriptions can bias a profile; these results do not establish accuracy or authorize routing.
        </p>
        <p>
          {{ formatCount(snapshot.pending) }} comparisons are waiting;
          {{ formatCount(snapshot.excluded) }} other observations were excluded or unavailable,
          including known items, duplicate attempts and changed evidence. These are not placement errors.
          Each unseen observation records its first stopping reason, not every possible issue.
        </p>
        <p v-if="snapshot.capped">
          A profile-comparison counter reached its limit; these counts are lower bounds.
        </p>
      </template>
      <slot />
    </details>
  </section>
</template>

<script setup>
import { computed, ref, watch } from 'vue'
import { normalizeLibraryEvaluationSummary } from '@/utils/libraryEvaluationSummary'

const props = defineProps({ evaluation: { type: Object, default: undefined } })
const current = computed(() => normalizeLibraryEvaluationSummary(props.evaluation))
const paused = ref(false)
const snapshot = ref(null)
watch(current, (value) => {
  // Failure or lost authorization must clear even a paused, previously valid snapshot.
  if (!value || !paused.value) snapshot.value = value
}, { immediate: true })
const announcement = computed(() => !snapshot.value
  ? 'Library evaluation status is unavailable.'
  : paused.value ? 'Library evaluation summary paused.' : 'Library evaluation summary updates automatically.')
function togglePause() {
  paused.value = !paused.value
  if (!paused.value) snapshot.value = current.value
}
function formatCount(count) { return count.toLocaleString() }
</script>

<style scoped>
.library-evaluation { margin-bottom: 1.5rem; padding: 1rem 1.25rem; border: 1px solid #374151; border-radius: 0.75rem; background: #1f2937; color: #e5e7eb; }
.heading-row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.5rem; }
h2 { margin: 0; color: #f9fafb; font-size: 1rem; font-weight: 700; }
p, dl { margin-top: 0.5rem; font-size: 0.875rem; line-height: 1.5; }
.scope { color: #d1d5db; font-size: 0.8125rem; }
button, summary { color: #bfdbfe; cursor: pointer; font-size: 0.875rem; min-height: 2rem; }
button { padding: 0.25rem 0.5rem; border: 1px solid #64748b; border-radius: 0.375rem; }
button:focus-visible, summary:focus-visible { outline: 2px solid #93c5fd; outline-offset: 3px; }
summary { margin-top: 0.5rem; }
dl > div { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 0.5rem; }
dd { font-variant-numeric: tabular-nums; }
</style>
