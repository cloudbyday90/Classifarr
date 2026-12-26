<!--
  Classifarr - AI-powered media classification for the *arr ecosystem
  Copyright (C) 2024-2026 Classifarr Contributors

  This program is free software: licensed under GPL-3.0
  See LICENSE file for details.
-->

<template>
  <Card>
    <template #header>
      <h2 class="text-xl font-semibold">
        Content categories
      </h2>
    </template>

    <p class="text-gray-400 mb-4">
      Classifarr recognizes some kinds of title, such as anime, concerts and documentaries.
      They are one of the things it compares with what is already in your libraries. They count in placing a title
      only when placement from contents is on for a library that could take it.
      Changes are saved right away.
    </p>

    <p
      v-if="loading"
      class="text-sm text-gray-400"
    >
      Loading...
    </p>

    <div
      v-else-if="!settings"
      role="alert"
      class="text-sm text-red-400 flex flex-wrap items-center gap-3"
    >
      <span>These settings could not be loaded.</span>
      <Button
        size="sm"
        variant="secondary"
        @click="load"
      >
        Try again
      </Button>
    </div>

    <div
      v-else
      class="space-y-4"
    >
      <div
        v-for="option in OPTIONS"
        :key="option.field"
      >
        <Toggle
          :id="`content-categories-${option.field}`"
          :model-value="settings[option.field]"
          :disabled="saving"
          :aria-describedby="`content-categories-${option.field}-description`"
          :label="option.label"
          @update:model-value="save(option.field, $event)"
        />
        <p
          :id="`content-categories-${option.field}-description`"
          class="mt-1 text-sm text-gray-400"
        >
          {{ option.description }}
        </p>
      </div>
      <p
        role="status"
        class="text-sm text-gray-300"
      >
        {{ promptState }}
      </p>
    </div>

    <section
      class="mt-6 pt-6 border-t border-gray-700 space-y-4"
      aria-labelledby="content-categories-report"
    >
      <h3
        id="content-categories-report"
        class="font-semibold"
      >
        What was found
      </h3>

      <p
        v-if="benefitText"
        class="text-sm text-gray-300"
      >
        {{ benefitText }}
      </p>

      <p
        v-if="reportLoading"
        class="text-sm text-gray-400"
      >
        Loading...
      </p>

      <div
        v-else-if="!report"
        role="alert"
        class="text-sm text-red-400 flex flex-wrap items-center gap-3"
      >
        <span>The counts could not be loaded. The settings above are not affected.</span>
        <Button
          size="sm"
          variant="secondary"
          @click="loadReport"
        >
          Try again
        </Button>
      </div>

      <template v-else>
        <p
          class="text-sm"
          :class="report.last_evaluation?.status === 'failed' ? 'text-red-400' : 'text-gray-300'"
        >
          {{ lastEvaluationText }}
        </p>
        <p class="text-sm text-gray-300">
          {{ requestText }}
        </p>

        <div v-if="report.evidence.evaluated">
          <p class="text-sm text-gray-300">
            Data available for the {{ count(report.evidence.evaluated) }} library titles that were checked:
          </p>
          <ul class="mt-1 text-sm text-gray-400 list-disc list-inside">
            <li
              v-for="(label, field) in CONTENT_CATEGORY_EVIDENCE"
              :key="field"
            >
              {{ label }}: {{ count(report.evidence[field]) }}
            </li>
          </ul>
          <p class="mt-1 text-sm text-gray-400">
            Without this data, "nothing found" can also mean that there was little to look at.
          </p>
        </div>

        <div
          v-if="report.libraries.length"
          class="overflow-x-auto"
        >
          <table class="w-full text-sm text-left">
            <caption class="text-left text-gray-400 pb-2">
              Titles by category in each library. A title can be in more than one category.
            </caption>
            <thead class="border-b border-gray-700">
              <tr>
                <th
                  v-for="heading in ['Library', 'Checked', 'Could not be checked', 'Categories']"
                  :key="heading"
                  scope="col"
                  class="pb-2 pr-4 font-medium"
                >
                  {{ heading }}
                </th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="library in report.libraries"
                :key="library.id"
                class="border-b border-gray-800"
              >
                <th
                  scope="row"
                  class="py-2 pr-4 font-normal"
                >
                  {{ library.name }}
                </th>
                <td class="py-2 pr-4 text-gray-400">
                  {{ count(library.evaluated) }} of {{ count(library.items) }}
                </td>
                <td
                  class="py-2 pr-4"
                  :class="library.failed ? 'text-red-400' : 'text-gray-400'"
                >
                  {{ count(library.failed) }}
                </td>
                <td class="py-2">
                  {{ categoryText(library) }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </template>
    </section>
  </Card>
</template>

<script setup>
import { computed, onMounted, ref } from 'vue'
import { useToast } from '@/stores/toast'
import api from '@/api'
import Button from '@/components/common/Button.vue'
import Card from '@/components/common/Card.vue'
import Toggle from '@/components/common/Toggle.vue'
import { useLibraryContentsCheck } from '@/composables/useLibraryContentsCheck'
import { CONTENT_CATEGORY_EVIDENCE, contentCategoryLabel } from '@/utils/contentCategories'
import { describeCategories } from '@/utils/libraryContentsCheck'

const OPTIONS = Object.freeze([
  { field: 'enabled', label: 'Detect categories for new requests',
    description: 'Shows the categories with the request, in History and in Discord messages. For libraries that use placement from library contents, the categories also help to decide where a title goes. Titles in your libraries are checked either way.' },
  { field: 'include_supporting', label: 'Include categories with weaker evidence',
    description: 'When this is off, a category needs strong evidence, such as a TMDB genre or keyword. When it is on, a mention in the description is enough. Titles in your libraries follow the next time they are checked.' },
  { field: 'in_ai_prompts', label: 'Tell the AI about detected categories',
    description: 'When this is on, questions to the AI include a line with the detected categories. That can change which library the AI suggests, and you still confirm its suggestions. When it is off, the line is not sent. Earlier versions always sent it.' },
])

const emit = defineEmits(['changed'])
const toast = useToast()
const settings = ref(null)
const loading = ref(true)
const saving = ref(false)
const report = ref(null)
const reportLoading = ref(true)
const { check: contentsCheck, failed: contentsCheckFailed } = useLibraryContentsCheck()

const isSettings = value => OPTIONS.every(({ field }) => typeof value?.[field] === 'boolean')
const isReport = value => Array.isArray(value?.libraries) && Boolean(value.evidence) && Boolean(value.requests)
const count = value => Number(value || 0).toLocaleString()

const benefitText = computed(() => (contentsCheckFailed.value
  ? 'Whether categories help to tell your libraries apart could not be loaded.' : describeCategories(contentsCheck.value)))

const promptState = computed(() => {
  if (!settings.value.in_ai_prompts) return 'The AI is not told about categories.'
  return settings.value.enabled
    ? 'The AI is told about detected categories.'
    : 'The AI is not told about categories, because they are not detected for new requests.'
})

const lastEvaluationText = computed(() => {
  const last = report.value.last_evaluation
  if (!last) return 'Nothing has been checked yet. Titles are checked when a library is synced.'
  const when = new Date(last.at).toLocaleString()
  return last.status === 'failed'
    ? `The last check failed (${when}). Categories found earlier were kept.`
    : `The last check was completed (${when}).`
})

const requestText = computed(() => {
  const { window_days: days, evaluated, with_categories: withCategories, failed } = report.value.requests
  const checked = evaluated
    ? `In the last ${days} days, ${count(withCategories)} of ${count(evaluated)} checked requests had a category. Only those can carry the line to the AI.`
    : `No request was checked in the last ${days} days.`
  return failed ? `${checked} ${count(failed)} could not be checked.` : checked
})

function categoryText({ categories }) {
  const found = Object.entries(categories).sort(([, left], [, right]) => right - left)
  return found.map(([type, titles]) => `${contentCategoryLabel(type)}: ${count(titles)}`).join('; ') || 'None'
}

async function load() {
  loading.value = true
  try {
    const response = await api.getContentCategorySettings()
    settings.value = isSettings(response) ? response : null
  } catch (error) {
    console.error('Failed to load the content category settings:', error)
    settings.value = null
  } finally {
    loading.value = false
  }
}

async function loadReport() {
  reportLoading.value = true
  try {
    const response = await api.getContentCategoryReport()
    report.value = isReport(response) ? response : null
  } catch (error) {
    console.error('Failed to load the content category counts:', error)
    report.value = null
  } finally {
    reportLoading.value = false
  }
}

async function save(field, value) {
  saving.value = true
  try {
    const response = await api.updateContentCategorySettings({ [field]: value })
    settings.value = isSettings(response?.data) ? response.data : { ...settings.value, [field]: value }
    toast.success('The content category setting was saved')
    emit('changed')
  } catch (error) {
    console.error('Failed to save the content category settings:', error)
    toast.error('The setting was not changed: ' + (error.response?.data?.error || error.message || 'Unknown error'))
  } finally {
    saving.value = false
  }
}

defineExpose({ load })
onMounted(() => { load(); loadReport() })
</script>