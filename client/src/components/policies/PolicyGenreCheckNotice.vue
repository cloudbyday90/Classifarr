<!--
  Classifarr - AI-powered media classification for the *arr ecosystem
  Copyright (C) 2024-2026 Classifarr Contributors

  This program is free software: licensed under GPL-3.0
  See LICENSE file for details.
-->

<template>
  <section
    v-if="hasFindings"
    class="rounded-lg border border-amber-700/70 bg-amber-950/30 p-4 text-sm text-amber-100"
    aria-labelledby="policy-genre-check-title"
    role="status"
  >
    <h4
      id="policy-genre-check-title"
      class="font-semibold"
    >
      {{ title }}
    </h4>
    <template v-if="hasUncheckable">
      <template v-if="unavailable.length > 0">
        <p class="mt-2">
          <span class="font-medium">TMDB has no such genre for {{ titles }}:</span>
          {{ unavailable.join(', ') }}.
        </p>
        <p class="mt-2 text-amber-50">
          A rule that only asks for these genres does not rule this library out, but it never places a title here
          automatically either. A limit or avoid rule against them keeps nothing out.
        </p>
      </template>
      <template v-if="unrecognized.length > 0">
        <p class="mt-2">
          <span class="font-medium">Classifarr does not recognize these genre names:</span>
          {{ unrecognized.join(', ') }}.
        </p>
        <p class="mt-2 text-amber-50">
          A rule that asks for one of these names only fits titles that carry the same name. Check the spelling or
          choose another genre.
        </p>
      </template>
    </template>
    <template v-if="wider.length > 0">
      <p class="mt-2">
        <span class="font-medium">TMDB only has a wider genre for {{ titles }}:</span>
        {{ wider.map(({ genre, widerGenre }) => `${genre} (${widerGenre})`).join(', ') }}.
      </p>
      <p class="mt-2 text-amber-50">
        A rule that asks for one of these genres accepts the wider genre. A hard limit against one of them stops
        automatic placement here, because TMDB does not say which part applies.
      </p>
    </template>
  </section>
  <p
    v-else-if="failed"
    class="text-sm text-gray-400"
    role="status"
  >
    Classifarr could not check whether TMDB has the genres in this policy.
  </p>
</template>

<script setup>
import { computed } from 'vue'

defineOptions({
  name: 'PolicyGenreCheckNotice',
})

const props = defineProps({
  checks: {
    type: Array,
    default: () => [],
  },
  failed: {
    type: Boolean,
    default: false,
  },
  mediaType: {
    type: String,
    default: '',
  },
})

const withStatus = statusId => props.checks.filter(check => check?.statusId === statusId)

const titles = computed(() => (props.mediaType === 'tv' ? 'TV titles' : 'movies'))
const unavailable = computed(() => withStatus('not_available_for_media_type').map(({ genre }) => genre))
const unrecognized = computed(() => withStatus('not_recognized').map(({ genre }) => genre))
const wider = computed(() => withStatus('wider_genre_only'))
const hasUncheckable = computed(() => unavailable.value.length + unrecognized.value.length > 0)
const hasFindings = computed(() => hasUncheckable.value || wider.value.length > 0)
const title = computed(() => (hasUncheckable.value
  ? `Some genres in this policy cannot be checked for ${titles.value}`
  : `Some genres in this policy are part of a wider genre for ${titles.value}`))
</script>
