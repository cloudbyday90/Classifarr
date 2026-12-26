<!-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 -->
<template>
  <section
    v-if="paused.length || failed || resumed"
    class="placement-pause"
    aria-label="Paused automatic placement"
  >
    <p
      v-for="library in paused"
      :key="library.library_id"
      class="placement-pause-library"
    >
      <span>Automatic placement into {{ library.label }} is paused. {{ library.corrected }} of its last {{ library.placements }} automatic placements were moved to another library.</span>
      <Button
        v-if="mayResume"
        variant="secondary"
        size="sm"
        :loading="Boolean(resuming[library.library_id])"
        :aria-label="`Resume automatic placement into ${library.label}`"
        @click="resume(library)"
      >
        Resume
      </Button>
    </p>
    <p
      v-if="problem"
      role="alert"
    >
      {{ problem }}
    </p>
    <p
      v-if="resumed"
      ref="resumedRef"
      role="status"
      tabindex="-1"
    >
      {{ resumed }}
    </p>
    <p
      v-if="failed"
      class="placement-pause-library"
    >
      <span role="alert">Classifarr couldn't load whether automatic placement is paused.</span>
      <Button
        variant="secondary"
        size="sm"
        @click="$emit('retry')"
      >
        Try again
      </Button>
    </p>
  </section>
</template>

<script setup>
import { nextTick, ref } from 'vue'
import Button from '@/components/common/Button.vue'

const props = defineProps({
  paused: { type: Array, default: () => [] },
  failed: Boolean,
  mayResume: Boolean,
  /** By library ID: true while it is being resumed. */
  resuming: { type: Object, default: () => ({}) },
  problem: { type: String, default: '' },
  resumed: { type: String, default: '' },
  /** Answers whether the library was resumed. */
  resumeLibrary: { type: Function, required: true },
})
defineEmits(['retry'])

const resumedRef = ref(null)

/** The button goes away with the pause, so the keyboard continues at the message. */
async function resume(library) {
  if (!await props.resumeLibrary(library)) return
  await nextTick()
  resumedRef.value?.focus()
}
</script>

<style scoped>
.placement-pause { display: grid; gap: .75rem; padding: .875rem 1rem; border: 1px solid #92400e; border-radius: .5rem; background: rgb(146 64 14 / 12%); color: #fde68a; font-size: .875rem; line-height: 1.5; overflow-wrap: anywhere; }
.placement-pause-library { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: .5rem 1rem; }
.placement-pause-library > span { flex: 1 1 16rem; min-width: 0; }
p:focus { outline: none; }
</style>
