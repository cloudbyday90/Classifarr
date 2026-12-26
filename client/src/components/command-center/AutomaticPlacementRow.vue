<!-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 -->
<template>
  <li class="placement">
    <div class="placement-text">
      <h3>
        {{ placement.title }}
        <span
          v-if="placement.year"
          class="placement-muted"
        >({{ placement.year }})</span>
        <span aria-hidden="true">{{ ' → ' }}</span>
        <span class="sr-only">placed in</span>
        {{ row.library }}
      </h3>
      <p
        ref="stateRef"
        class="placement-state"
        tabindex="-1"
      >
        {{ row.states.join(' · ') }}
      </p>
      <p
        v-for="note in row.notes"
        :key="note"
      >
        {{ note }}
      </p>
      <p
        v-if="placement.placed_at"
        class="placement-muted"
      >
        Placed <time :datetime="placement.placed_at">{{ new Date(placement.placed_at).toLocaleDateString() }}</time>
      </p>
      <p v-if="placement.move === 'needs_attention'">
        <RouterLink :to="{ path: '/history', query: { search: placement.title } }">
          See what to do in History
        </RouterLink>
      </p>
      <p
        v-if="problem"
        role="alert"
        class="placement-problem"
      >
        {{ problem }}
      </p>
    </div>
    <div
      v-if="row.canMarkRight || row.canMove"
      class="placement-actions"
    >
      <Button
        v-if="row.canMarkRight"
        variant="secondary"
        size="sm"
        :loading="marking"
        :aria-label="`Looks right: ${placement.title}`"
        @click="$emit('right')"
      >
        Looks right
      </Button>
      <Button
        v-if="row.canMove"
        variant="outline-solid"
        size="sm"
        :disabled="marking"
        :aria-label="`Move to…: ${placement.title}`"
        @click="$emit('move')"
      >
        Move to…
      </Button>
    </div>
  </li>
</template>

<script setup>
import { computed, ref } from 'vue'
import { Button } from '@/components/common'
import { describePlacement } from '@/utils/automaticPlacements'

const props = defineProps({
  placement: { type: Object, required: true },
  /** Library names by ID. */
  labels: { type: Map, required: true },
  marking: Boolean,
  problem: { type: String, default: '' },
})
defineEmits(['right', 'move'])

const stateRef = ref(null)
const row = computed(() => describePlacement(props.placement, props.labels))

/** For when the button that was pressed is gone. */
defineExpose({ focusState: () => stateRef.value?.focus() })
</script>

<style scoped>
.placement { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: .75rem 1rem; padding: .875rem 0; border-top: 1px solid #374151; }
.placement:first-child { padding-top: 0; border-top: 0; }
.placement-text { flex: 1 1 18rem; min-width: 0; color: #cbd5e1; font-size: .8125rem; line-height: 1.5; overflow-wrap: anywhere; }
h3 { color: #f3f4f6; font-size: .9375rem; font-weight: 600; }
.placement-muted { color: #9ca3af; font-weight: 400; }
.placement-state { width: fit-content; }
.placement-state:focus { outline: none; }
.placement-state:focus-visible { outline: 2px solid #93c5fd; outline-offset: 2px; }
.placement-problem { color: #fca5a5; }
/* On the right, so that "Move to…" stays where it is when "Looks right" goes away. */
.placement-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: .5rem; margin-left: auto; }
a { color: #bfdbfe; text-decoration: underline; }
</style>
