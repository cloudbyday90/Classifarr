<!-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 -->
<template>
  <!-- It stays in place while its text changes, so that a screen reader says the new reason once. -->
  <div
    class="placement-reason"
    aria-live="polite"
    aria-atomic="true"
  >
    <p class="placement-reason-headline">
      {{ reason.headline }}
    </p>
    <p v-if="reason.detail">
      {{ reason.detail }}
    </p>
    <p v-if="reason.disagreement">
      {{ reason.disagreement }}
    </p>
  </div>
</template>

<script setup>
defineProps({
  reason: { type: Object, required: true },
})
</script>

<style scoped>
.placement-reason { margin-top: .5rem; color: #cbd5e1; font-size: .8125rem; line-height: 1.5; }
.placement-reason-headline { color: #f3f4f6; font-size: .875rem; font-weight: 600; }
p + p { margin-top: .25rem; }
</style>
