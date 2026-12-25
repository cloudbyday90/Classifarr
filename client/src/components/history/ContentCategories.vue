<!--
  Classifarr - AI-powered media classification for the *arr ecosystem
  Copyright (C) 2024-2026 Classifarr Contributors

  This program is free software: licensed under GPL-3.0
  See LICENSE file for details.
-->

<template>
  <div v-if="found">
    <span class="text-gray-400 text-sm">Detected categories:</span>
    <ul
      v-if="found.state === 'detected'"
      class="flex flex-wrap gap-1 mt-1"
    >
      <li
        v-for="category in found.categories"
        :key="category.type"
      >
        <Badge>{{ category.label }}</Badge>
      </li>
    </ul>
    <p
      v-else-if="found.state === 'failed'"
      class="text-sm text-amber-200 mt-1"
    >
      Could not be checked for this request. This did not affect the outcome.
    </p>
    <template v-else>
      <p class="text-sm text-gray-300 mt-1">
        None found.
      </p>
      <p
        v-if="found.missing.length"
        class="text-xs text-gray-400 mt-1"
      >
        Not available for this title: {{ found.missing.join(', ') }}.
      </p>
    </template>
  </div>
</template>

<script setup>
import { computed } from 'vue'
import Badge from '@/components/common/Badge.vue'
import { readContentCategories } from '@/utils/contentCategories'

const props = defineProps({
  metadata: { type: [Object, String], default: null },
})

const found = computed(() => readContentCategories(props.metadata))
</script>