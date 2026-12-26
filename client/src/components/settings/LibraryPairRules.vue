<!-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 -->
<template>
  <Card>
    <template #header>
      <h2
        ref="headingRef"
        tabindex="-1"
        class="text-xl font-semibold focus:outline-none"
      >
        Libraries with the same contents
      </h2>
    </template>

    <div class="mb-4 space-y-2 text-gray-400">
      <p>
        Some libraries hold the same kind of titles, for example a standard and a 4K library. Classifarr can't tell from their contents
        which of the two a title belongs to, so it asks you. Here you can set a rule instead.
      </p>
      <p>
        A rule is used only while placement from contents is on for the library that receives the title. You turn it on under
        <RouterLink
          to="/libraries"
          class="text-blue-300 underline"
        >Libraries</RouterLink>.
      </p>
      <p>
        Overseerr and Seerr say in the request whether it is for 4K. When a request doesn't say it, Classifarr asks.
      </p>
    </div>

    <p
      v-if="loading && !pairs"
      class="text-sm text-gray-400"
    >
      Loading...
    </p>
    <p
      v-else-if="refused"
      class="text-sm text-gray-300"
    >
      Only an administrator who is signed in can see and change these rules.
    </p>
    <div
      v-else-if="!pairs"
      role="alert"
      class="text-sm text-red-400 flex flex-wrap items-center gap-3"
    >
      <span>These rules could not be loaded.</span>
      <Button
        size="sm"
        variant="secondary"
        @click="load"
      >
        Try again
      </Button>
    </div>
    <p
      v-else-if="pairs.length === 0"
      class="text-sm text-gray-300"
    >
      There is nothing to decide here now. When the test of your libraries finds two that it can't tell apart, they are listed here.
    </p>
    <ul
      v-else
      class="space-y-4"
    >
      <LibraryPairRule
        v-for="pair in pairs"
        :key="pair.key"
        :pair="pair"
        :saving="Boolean(saving[pair.key])"
        :problem="problems[pair.key]"
        :save-choice="choice => saveRule(pair, choice)"
      />
    </ul>
  </Card>
</template>

<script setup>
import { nextTick, ref } from 'vue'
import { useToast } from '@/stores/toast'
import Button from '@/components/common/Button.vue'
import Card from '@/components/common/Card.vue'
import { useLibraryPairRules } from '@/composables/useLibraryPairRules'
import { KEEP_ASKING } from '@/utils/libraryPairRules'
import LibraryPairRule from './LibraryPairRule.vue'

const toast = useToast()
const { pairs, loading, refused, saving, problems, load, save } = useLibraryPairRules()
const headingRef = ref(null)

async function saveRule(pair, choice) {
  if (!await save(pair, choice)) return
  toast.success(choice === KEEP_ASKING ? `Classifarr will ask about ${pair.title}` : `The rule for ${pair.title} was saved`)
  if (pairs.value?.some(({ key }) => key === pair.key)) return
  await nextTick()
  // The pair is gone with its rule, so the keyboard continues at the top of the section.
  headingRef.value?.focus()
}
</script>
