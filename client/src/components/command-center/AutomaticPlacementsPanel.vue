<!-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 -->
<template>
  <section
    v-if="offered"
    id="placed-automatically"
    class="placements-panel"
    aria-labelledby="placed-automatically-heading"
  >
    <div class="placements-header">
      <h2
        id="placed-automatically-heading"
        ref="headingRef"
        tabindex="-1"
      >
        Placed automatically
      </h2>
      <select
        v-if="state || hasPlacements"
        v-model="state"
        aria-label="Show placed titles"
      >
        <option
          v-for="filter in placementFilters(counts)"
          :key="filter.value"
          :value="filter.value"
        >
          {{ filter.label }}
        </option>
      </select>
    </div>
    <div class="placements-content">
      <PlacementPauseNotice
        :paused="pauses.paused.value"
        :failed="pauses.failed.value"
        :may-resume="pauses.mayResume.value"
        :resuming="pauses.resuming.value"
        :problem="pauses.problem.value"
        :resumed="pauses.resumed.value"
        :resume-library="pauses.resume"
        @retry="pauses.refresh"
      />
      <div
        v-if="failed"
        class="placements-message"
      >
        <p role="alert">
          {{ loaded ? 'The list could not be refreshed, so it may be out of date.' : 'The titles that Classifarr placed on its own could not be loaded.' }}
        </p>
        <Button
          variant="secondary"
          size="sm"
          :loading="loading"
          @click="refresh"
        >
          Try again
        </Button>
      </div>
      <p
        v-else-if="!loaded"
        role="status"
      >
        Loading…
      </p>
      <p v-if="loaded && !placements.length">
        {{ state ? 'There are no such titles.' : 'Classifarr has not placed anything on its own in the last 90 days.' }}
      </p>
      <ul v-if="placements.length">
        <AutomaticPlacementRow
          v-for="placement in placements"
          :key="placement.classification_id"
          :ref="row => keepRow(placement.classification_id, row)"
          :placement="placement"
          :labels="labels.get(placement.media_type)"
          :marking="Boolean(marking[placement.classification_id])"
          :problem="problems[placement.classification_id] ?? ''"
          @right="markAsRight(placement)"
          @move="move.open(placement)"
        />
      </ul>
      <div
        v-if="next"
        class="placements-message"
      >
        <p
          v-if="moreFailed"
          role="alert"
        >
          More titles could not be loaded.
        </p>
        <Button
          variant="secondary"
          size="sm"
          :loading="loadingMore"
          @click="showMore"
        >
          {{ moreFailed ? 'Try again' : 'Show more' }}
        </Button>
      </div>
    </div>
    <MovePlacementDialog
      :open="moveIsOpen"
      :title="move.placement.value?.title"
      :libraries-state="move.librariesState.value"
      :choices="move.choices.value"
      :target="move.target.value"
      :target-label="move.targetLabel.value"
      :sending="move.sending.value"
      :outcome="move.outcome.value"
      :fallback-focus-target="() => headingRef"
      @close="move.close"
      @retry="move.loadLibraries"
      @choose="move.choose"
      @move="move.move"
      @record="move.record"
    />
  </section>
</template>

<script setup>
import { computed, nextTick, ref, toRef } from 'vue'
import { Button } from '@/components/common'
import PlacementPauseNotice from '@/components/library/PlacementPauseNotice.vue'
import AutomaticPlacementRow from './AutomaticPlacementRow.vue'
import MovePlacementDialog from './MovePlacementDialog.vue'
import { useAutomaticPlacements } from '@/composables/useAutomaticPlacements'
import { usePlacementMove } from '@/composables/usePlacementMove'
import { usePlacementPauses } from '@/composables/usePlacementPauses'
import { librariesOfPlacements, placementFilters } from '@/utils/automaticPlacements'
import { libraryLabels } from '@/utils/libraryLabels'

const props = defineProps({
  /** The active libraries, so that equal names can be told apart. */
  libraries: { type: Array, default: () => [] },
})

const headingRef = ref(null)
const rows = new Map()

const pauses = usePlacementPauses({ known: toRef(props, 'libraries') })
const move = usePlacementMove({ onChanged: () => { void refresh(); void pauses.refresh() } })
const moveIsOpen = move.isOpen
const { offered, placements, counts, next, state, loaded, loading, failed, loadingMore, moreFailed, marking, problems,
  refresh, showMore, markRight } = useAutomaticPlacements({ paused: moveIsOpen })
const hasPlacements = computed(() => Object.values(counts.value ?? {}).some(count => count > 0))
/** By media type, because a movie and a TV library may well have the same name and are never mixed up. */
const labels = computed(() => new Map([...new Set(placements.value.map(placement => placement.media_type))].map((type) => {
  const isOfType = entry => entry.media_type === type
  return [type, libraryLabels([...props.libraries.filter(isOfType), ...librariesOfPlacements(placements.value.filter(isOfType))])]
})))

function keepRow(id, row) {
  if (row) rows.set(id, row)
  else rows.delete(id)
}

/** "Looks right" goes away with the press, so the keyboard continues at what the row says now. */
async function markAsRight(placement) {
  if (!await markRight(placement)) return
  await nextTick()
  rows.get(placement.classification_id)?.focusState()
}
</script>

<style scoped>
.placements-panel { margin-bottom: 1.5rem; border: 1px solid #374151; border-radius: .75rem; background: #1f2937; overflow: hidden; }
.placements-header { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: .5rem 1rem; min-height: 3.25rem; padding: .5rem 1.25rem; border-bottom: 1px solid #374151; background: #111827; }
h2 { color: #9ca3af; font-size: .75rem; font-weight: 600; letter-spacing: .1em; text-transform: uppercase; }
h2:focus { outline: none; }
.placements-header select { max-width: 100%; padding: .375rem .625rem; border: 1px solid #4b5563; border-radius: .375rem; background: #1f2937; color: #e5e7eb; font-size: .75rem; }
.placements-content { display: grid; gap: 1rem; padding: 1.25rem; color: #cbd5e1; font-size: .875rem; }
.placements-content > * { min-width: 0; }
.placements-message { display: flex; flex-wrap: wrap; align-items: center; gap: .75rem; }
@media (max-width: 1023px) {
  .placements-header, .placements-content { padding-inline: 1rem; }
}
</style>
