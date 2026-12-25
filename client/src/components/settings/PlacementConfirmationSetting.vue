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
        Ask me before every placement
      </h2>
    </template>

    <p
      id="placement-confirmation-description"
      class="text-gray-400 mb-4"
    >
      When this is on, Classifarr asks you to confirm every title before it sends it to Radarr or Sonarr.
      When it is off, Classifarr sends a title by itself once it is sure enough, and asks you only about the rest.
      Changes are saved right away. Questions already waiting for you stay in the review list.
    </p>

    <p
      v-if="loading"
      class="text-sm text-gray-400"
    >
      Loading...
    </p>

    <div
      v-else-if="!setting"
      role="alert"
      class="text-sm text-red-400 flex flex-wrap items-center gap-3"
    >
      <span>This setting could not be loaded.</span>
      <Button
        size="sm"
        variant="secondary"
        @click="load"
      >
        Try again
      </Button>
    </div>

    <template v-else>
      <Toggle
        id="placement-confirmation"
        :model-value="setting.enabled"
        :disabled="saving"
        aria-describedby="placement-confirmation-description"
        label="Ask me before every placement"
        @update:model-value="save"
      />
      <p
        role="status"
        class="mt-3 text-sm text-gray-300"
      >
        <strong>{{ setting.enabled ? 'On.' : 'Off.' }}</strong>
        {{ setting.enabled ? 'Nothing is sent until you confirm it.' : 'Classifarr sends the titles it is sure about.' }}
      </p>
      <p class="mt-1 text-sm text-gray-400">
        {{ heldBackText }}
      </p>
    </template>
  </Card>
</template>

<script setup>
import { computed, onMounted, ref } from 'vue'
import { useToast } from '@/stores/toast'
import api from '@/api'
import Button from '@/components/common/Button.vue'
import Card from '@/components/common/Card.vue'
import Toggle from '@/components/common/Toggle.vue'

const toast = useToast()
const setting = ref(null)
const loading = ref(true)
const saving = ref(false)

const isSetting = (value) => typeof value?.enabled === 'boolean'

const heldBackText = computed(() => {
  const { held_back_count: count, held_back_window_days: days } = setting.value
  if (!count) return `It has not held back any placement in the last ${days} days.`
  return `It held back ${count} ${count === 1 ? 'placement' : 'placements'} in the last ${days} days.`
})

async function load() {
  loading.value = true
  try {
    const response = await api.getPlacementConfirmation()
    setting.value = isSetting(response) ? response : null
  } catch (error) {
    console.error('Failed to load the placement confirmation setting:', error)
    setting.value = null
  } finally {
    loading.value = false
  }
}

async function save(enabled) {
  saving.value = true
  try {
    const response = await api.updatePlacementConfirmation(enabled)
    setting.value = isSetting(response?.data) ? response.data : { ...setting.value, enabled }
    toast.success(setting.value.enabled
      ? 'Classifarr will ask before every placement'
      : 'Classifarr will send the titles it is sure about')
  } catch (error) {
    console.error('Failed to save the placement confirmation setting:', error)
    toast.error('The setting was not changed: ' + (error.response?.data?.error || error.message || 'Unknown error'))
  } finally {
    saving.value = false
  }
}

onMounted(load)
</script>
