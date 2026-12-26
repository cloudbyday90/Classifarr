<!-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 -->
<template>
  <section
    v-if="comparison.state || comparison.libraries.length || comparison.separating"
    class="placement-comparison"
    :aria-label="`What speaks for each library: ${title}`"
  >
    <p
      v-if="comparison.state"
      class="placement-comparison-state"
    >
      {{ comparison.state }}
    </p>
    <p v-if="comparison.separating">
      {{ comparison.separating }}
    </p>
    <ul v-if="comparison.libraries.length">
      <li
        v-for="library in comparison.libraries"
        :key="library.id"
        class="placement-comparison-library"
      >
        <p class="placement-comparison-name">
          {{ library.name }}
        </p>
        <p v-if="!library.isKnown">
          Nothing found for or against it.
        </p>
        <p v-if="library.share">
          {{ library.share }}
        </p>
        <p v-if="library.notCompared">
          {{ library.notCompared }}
        </p>
        <dl v-if="library.supports.length || library.against.length">
          <div v-if="library.supports.length">
            <dt>For</dt>
            <dd
              v-for="(text, index) in library.supports"
              :key="index"
            >
              {{ text }}
            </dd>
          </div>
          <div v-if="library.against.length">
            <dt>Against</dt>
            <dd
              v-for="(text, index) in library.against"
              :key="index"
            >
              {{ text }}
            </dd>
          </div>
        </dl>
      </li>
    </ul>
  </section>
</template>

<script setup>
import { computed } from 'vue'
import { placementComparison } from '@/utils/placementQuestion'

const props = defineProps({
  reason: { type: Object, required: true },
  title: { type: String, default: '' },
  /** Library names by ID. */
  labels: { type: Map, required: true },
})
const comparison = computed(() => placementComparison(props.reason, props.labels))
</script>

<style scoped>
.placement-comparison { margin-top: 1rem; padding-top: .75rem; border-top: 1px solid #374151; color: #cbd5e1; font-size: .75rem; line-height: 1.5; }
.placement-comparison-state { color: #bfdbfe; }
.placement-comparison > * + * { margin-top: .5rem; }
.placement-comparison-library + .placement-comparison-library { margin-top: .75rem; }
.placement-comparison-name { color: #f3f4f6; font-weight: 600; }
dl > div { display: grid; grid-template-columns: 4rem minmax(0, 1fr); margin-top: .125rem; }
dt { grid-column: 1; grid-row: 1; color: #bfdbfe; font-weight: 600; }
dd { grid-column: 2; }
</style>
