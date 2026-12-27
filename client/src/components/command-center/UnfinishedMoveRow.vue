<!-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 -->
<template>
  <li class="move">
    <div class="move-text">
      <h3>
        {{ row.heading }}
        <span
          v-if="row.isInHistory && move.year"
          class="move-muted"
        >({{ move.year }})</span>
        <span aria-hidden="true">{{ ' · ' }}</span>
        <span class="sr-only">from</span>
        {{ row.source }}
        <span aria-hidden="true">{{ ' → ' }}</span>
        <span class="sr-only">to</span>
        {{ row.target }}
      </h3>
      <p
        ref="reasonRef"
        class="move-reason"
        tabindex="-1"
      >
        {{ row.reason }}
      </p>
      <p
        v-if="row.isWaiting"
        class="move-muted"
      >
        Classifarr checks again by itself after
        <time :datetime="move.next_attempt_at">{{ new Date(move.next_attempt_at).toLocaleString() }}</time>.
      </p>
      <p
        v-if="checking"
        role="status"
      >
        Checking the move. This can take a while.
      </p>
      <p
        v-if="problem"
        role="alert"
        class="move-problem"
      >
        {{ problem }}
      </p>
    </div>
    <div
      v-if="row.canGiveUp"
      class="move-actions"
    >
      <Button
        v-if="row.canCheck"
        variant="secondary"
        size="sm"
        :loading="checking"
        :aria-label="`Check again: ${row.title}`"
        @click="$emit('check')"
      >
        Check again
      </Button>
      <Button
        variant="outline-solid"
        size="sm"
        :disabled="checking"
        :aria-label="`Give up…: ${row.title}`"
        @click="$emit('give-up')"
      >
        Give up…
      </Button>
    </div>
  </li>
</template>

<script setup>
import { computed, ref } from 'vue'
import { Button } from '@/components/common'
import { describeUnfinishedMove } from '@/utils/unfinishedMoves'

const props = defineProps({
  move: { type: Object, required: true },
  checking: Boolean,
  problem: { type: String, default: '' },
})
defineEmits(['check', 'give-up'])

const reasonRef = ref(null)
const row = computed(() => describeUnfinishedMove(props.move))

/** For when the button that was pressed was switched off or is gone. */
defineExpose({ focusReason: () => reasonRef.value?.focus() })
</script>

<style scoped>
.move { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: .75rem 1rem; padding: .875rem 0; border-top: 1px solid #374151; }
.move:first-child { padding-top: 0; border-top: 0; }
.move-text { flex: 1 1 18rem; min-width: 0; color: #cbd5e1; font-size: .8125rem; line-height: 1.5; overflow-wrap: anywhere; }
h3 { color: #f3f4f6; font-size: .9375rem; font-weight: 600; }
.move-reason:focus { outline: none; }
.move-reason:focus-visible { outline: 2px solid #93c5fd; outline-offset: 2px; }
.move-muted { color: #9ca3af; font-weight: 400; }
.move-problem { color: #fca5a5; }
.move-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: .5rem; margin-left: auto; }
</style>
