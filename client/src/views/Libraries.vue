<!--
  Classifarr - AI-powered media classification for the *arr ecosystem
  Copyright (C) 2024-2026 Classifarr Contributors
  
  This program is free software: licensed under GPL-3.0
  See LICENSE file for details.
-->

<template>
  <div class="space-y-6">
    <!-- Mapping Warning Banner -->
    <MappingWarningBanner />

    <div class="flex items-center justify-between">
      <h1 class="text-2xl font-bold">
        Libraries
      </h1>
      <div class="relative flex flex-wrap items-center gap-3">
        <RouterLink
          to="/libraries/recovery"
          class="rounded border border-gray-500 px-3 py-2 text-sm"
        >
          Metadata recovery
        </RouterLink>
        <RouterLink
          to="/libraries/identity-review"
          class="rounded border border-gray-500 px-3 py-2 text-sm"
        >
          Review media IDs
        </RouterLink>
        <Button 
          :disabled="!syncStore.canStartSync || !canSyncLibraries" 
          :loading="syncStore.isRunning && syncStore.type === SYNC_TYPE.LIBRARY_SYNC"
          :title="!canSyncLibraries ? lockdownTooltip : undefined"
          @click="handleSyncClick"
        >
          <template v-if="syncStore.isRunning && syncStore.type === SYNC_TYPE.LIBRARY_SYNC">
            Syncing... {{ syncStore.progress }}%
          </template>
          <template v-else-if="syncStore.isRunning">
            {{ syncStore.statusText }}
          </template>
          <template v-else>
            <span v-if="!canSyncLibraries">🔒 </span>🔄 Sync Libraries
          </template>
        </Button>
      </div>
    </div>

    <div
      v-if="discoveryResult"
      role="status"
      class="border border-gray-600 rounded-lg p-4"
    >
      <p>{{ discoveryResult.message }}</p>
      <ul
        v-if="discoveryResult.preservedLibraries?.length"
        class="list-disc pl-5"
      >
        <li
          v-for="library in discoveryResult.preservedLibraries"
          :key="library.id"
        >
          <RouterLink :to="`/libraries/${library.id}`">
            {{ library.name }} — preserved; review connection or archive
          </RouterLink>
        </li>
      </ul>
    </div>
    <PlacementPauseNotice
      :paused="pausedLibraries"
      :failed="pausesFailed"
      :may-resume="mayResume"
      :resuming="resuming"
      :problem="resumeProblem"
      :resumed="resumed"
      :resume-library="resume"
      @retry="refreshPauses"
    />
    <!-- Progress bar during sync -->
    <div
      v-if="syncStore.isRunning"
      data-testid="library-sync-progress"
      class="p-4 bg-gray-800 rounded-lg border border-gray-700"
    >
      <div class="mb-2 h-2 bg-gray-700 rounded-full overflow-hidden">
        <div
          class="h-full bg-primary transition-all duration-300"
          :style="{ width: `${syncStore.progress}%` }"
        />
      </div>
      <span class="text-sm text-gray-400">
        {{ syncStore.currentLibrary || 'Processing...' }}
      </span>
    </div>

    <div
      v-if="loading"
      class="text-center py-12 text-gray-400"
    >
      Loading libraries...
    </div>

    <div
      v-else-if="libraries.length === 0"
      class="text-center py-12"
    >
      <div class="text-gray-400 mb-4">
        No libraries found
      </div>
      <Button @click="$router.push('/settings?tab=mediaserver')">
        Configure Media Server
      </Button>
    </div>

    <div
      v-else
      class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4"
    >
      <Card
        v-for="library in libraries"
        :key="library.id"
        class="cursor-pointer hover:border-primary transition-colors"
        @click="$router.push(`/libraries/${library.id}`)"
      >
        <div class="space-y-3">
          <div class="flex items-start justify-between">
            <div>
              <h3 class="font-semibold text-lg">
                {{ library.name }}
              </h3>
              <p class="text-sm text-gray-400">
                {{ library.media_type }}
              </p>
            </div>
            <Badge :variant="library.is_active ? 'success' : 'default'">
              {{ library.archived_at ? 'Archived' : library.is_active ? 'Active' : 'Inactive' }}
            </Badge>
          </div>

          <div class="text-sm space-y-1">
            <div
              v-if="library.arr_type"
              class="flex items-center gap-2"
            >
              <span class="text-gray-400">ARR:</span>
              <span>{{ library.arr_type }}</span>
            </div>
            <div class="flex items-center gap-2">
              <span class="text-gray-400">Priority:</span>
              <span>{{ library.priority }}</span>
            </div>
            <p
              v-if="contentsLines.get(library.id)"
              class="wrap-anywhere"
            >
              <span class="text-gray-400">Library contents:</span>
              {{ contentsLines.get(library.id) }}
            </p>
            <p v-if="pausedIds.has(library.id)">
              Automatic placement paused
            </p>
          </div>
          <LibraryImportLink :library="library" />
        </div>
      </Card>
    </div>
    <LibraryObservationHealth />
    <LibrarySourceRepairWorklist />
    <LibrarySourceObservations />
    <LibraryObservationHistory :libraries="libraries" />
    <LibraryOverlapSummary />
  </div>
</template>

<script setup>
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { storeToRefs } from 'pinia'
import { useLibrariesStore } from '@/stores/libraries'
import { useSyncStatusStore, SYNC_TYPE } from '@/stores/syncStatus'
import { useToast } from '@/stores/toast'
import { useServiceRequirements } from '@/composables/useServiceRequirements'
import { useServiceLockdownDialog } from '@/composables/useServiceLockdownToast'
import { useLibraryContentsCheck } from '@/composables/useLibraryContentsCheck'
import { usePlacementPauses } from '@/composables/usePlacementPauses'
import { describeLibrary } from '@/utils/libraryContentsCheck'
import api from '@/api'
import Card from '@/components/common/Card.vue'
import Button from '@/components/common/Button.vue'
import Badge from '@/components/common/Badge.vue'
import MappingWarningBanner from '@/components/MappingWarningBanner.vue'
import LibraryOverlapSummary from '@/components/library/LibraryOverlapSummary.vue'
import LibraryObservationHealth from '@/components/library/LibraryObservationHealth.vue'
import LibrarySourceObservations from '@/components/library/LibrarySourceObservations.vue'
import LibrarySourceRepairWorklist from '@/components/library/LibrarySourceRepairWorklist.vue'
import LibraryObservationHistory from '@/components/library/LibraryObservationHistory.vue'
import LibraryImportLink from '@/components/library/LibraryImportLink.vue'
import PlacementPauseNotice from '@/components/library/PlacementPauseNotice.vue'

// HTTP status codes
const HTTP_CONFLICT = 409

const librariesStore = useLibrariesStore()
const { libraries, loading } = storeToRefs(librariesStore)

const syncStore = useSyncStatusStore()
const toast = useToast()
const discoveryResult = ref(null)
const { check: contentsCheck, refresh: refreshContentsCheck } = useLibraryContentsCheck()
const contentsLines = computed(() => new Map(libraries.value.map(library => [library.id, describeLibrary(contentsCheck.value, library)])))
const { paused: pausedLibraries, pausedIds, failed: pausesFailed, mayResume, resuming, problem: resumeProblem, resumed,
  refresh: refreshPauses, resume } = usePlacementPauses({ known: libraries })

// Service lockdown for media server
const { canUseFeature: canSyncLibraries, lockdownTooltip, firstUnavailableService } = useServiceRequirements(['mediaServer'])
const { showLockdownNotification } = useServiceLockdownDialog()

onMounted(async () => {
  await librariesStore.fetchLibraries()
  syncStore.startPolling()
})

onUnmounted(() => {
  syncStore.stopPolling()
})

const handleSyncClick = () => {
  // Check if media server is available
  if (!canSyncLibraries.value) {
    showLockdownNotification(firstUnavailableService.value)
    return
  }
  
  syncLibraries()
}

const syncLibraries = async () => {
  discoveryResult.value = null
  try {
    const result = await api.syncMediaServer()
    discoveryResult.value = result?.data ?? null
    await librariesStore.fetchLibraries()
    void refreshContentsCheck()
  } catch (error) {
    if (error.response?.status === HTTP_CONFLICT) {
      // Sync already running - show message
      toast.warning(error.response.data.message || 'Sync already in progress', 'Sync In Progress')
    } else {
      console.error('Failed to sync libraries:', error)
      toast.error(error.message || 'An error occurred while syncing libraries', 'Sync Failed')
    }
  }
}
</script>
