<!-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 -->
<template>
  <section
    v-if="offered && hadMoves"
    id="unfinished-moves"
    ref="panelRef"
    class="moves-panel"
    aria-labelledby="unfinished-moves-heading"
  >
    <div class="moves-header">
      <h2
        id="unfinished-moves-heading"
        ref="headingRef"
        tabindex="-1"
      >
        Unfinished moves
      </h2>
    </div>
    <div class="moves-content">
      <div
        v-if="failed"
        class="moves-message"
      >
        <p role="alert">
          The list could not be refreshed, so it may be out of date.
        </p>
        <Button
          variant="secondary"
          size="sm"
          @click="refresh"
        >
          Try again
        </Button>
      </div>
      <ul v-if="moves.length">
        <UnfinishedMoveRow
          v-for="move in moves"
          :key="move.id"
          :ref="row => keepRow(move.id, row)"
          :move="move"
          :checking="Boolean(checking[move.id])"
          :problem="problems[move.id] ?? ''"
          @check="check(move)"
          @give-up="choose(move)"
        />
      </ul>
      <p v-if="more">
        and {{ more }} more
      </p>
      <p v-else-if="!moves.length && !failed">
        There are no unfinished moves.
      </p>
    </div>
    <GiveUpMoveDialog
      :move="chosen"
      :sending="sending"
      :outcome="outcome"
      :fallback-focus-target="() => headingRef"
      @close="close"
      @give-up="giveUp"
    />
  </section>
</template>

<script setup>
import { nextTick, ref, watch } from 'vue'
import { Button } from '@/components/common'
import GiveUpMoveDialog from './GiveUpMoveDialog.vue'
import UnfinishedMoveRow from './UnfinishedMoveRow.vue'
import { useUnfinishedMoves } from '@/composables/useUnfinishedMoves'

const panelRef = ref(null)
const headingRef = ref(null)
const rows = new Map()

const { offered, moves, more, failed, hadMoves, checking, problems, refresh, checkAgain,
  chosen, sending, outcome, choose, close, giveUp } = useUnfinishedMoves()

function keepRow(id, row) {
  if (row) rows.set(id, row)
  else rows.delete(id)
}

/** The list changes by itself too. When that takes away what has the focus, the keyboard continues at the heading. */
watch([moves, failed], async () => {
  const held = document.activeElement
  if (!panelRef.value?.contains(held)) return
  await nextTick()
  if (document.activeElement === held) return
  // A row that only changed its place loses the focus too, and can have it back.
  held.focus()
  if (document.activeElement !== held) headingRef.value?.focus()
})

/** A check can take minutes. Whoever went on somewhere else meanwhile is not called back. */
async function check(move) {
  if (!await checkAgain(move)) return
  await nextTick()
  const active = document.activeElement, row = rows.get(move.id)
  if (active !== document.body && !row?.$el.contains(active)) return
  if (row) row.focusReason()
  else headingRef.value?.focus()
}
</script>

<style scoped>
.moves-panel { margin-bottom: 1.5rem; border: 1px solid #374151; border-radius: .75rem; background: #1f2937; overflow: hidden; }
.moves-header { display: flex; align-items: center; min-height: 3.25rem; padding: .5rem 1.25rem; border-bottom: 1px solid #374151; background: #111827; }
h2 { color: #9ca3af; font-size: .75rem; font-weight: 600; letter-spacing: .1em; text-transform: uppercase; }
h2:focus { outline: none; }
h2:focus-visible { outline: 2px solid #93c5fd; outline-offset: 2px; }
.moves-content { display: grid; gap: 1rem; padding: 1.25rem; color: #cbd5e1; font-size: .875rem; }
.moves-content > * { min-width: 0; }
.moves-message { display: flex; flex-wrap: wrap; align-items: center; gap: .75rem; }
@media (max-width: 1023px) {
  .moves-header, .moves-content { padding-inline: 1rem; }
}
</style>
