<!--
  Classifarr - AI-powered media classification for the *arr ecosystem
  Copyright (C) 2024-2026 Classifarr Contributors
  
  This program is free software: licensed under GPL-3.0
  See LICENSE file for details.
-->

<template>
  <div class="space-y-6">
    <div class="flex items-center justify-between">
      <h1 class="text-2xl font-bold">
        Classification History
      </h1>
      <div
        v-if="selectedItems.length > 0"
        class="flex items-center gap-3"
      >
        <span class="text-sm text-gray-400">{{ selectedItems.length }} selected</span>
        <Button 
          variant="warning" 
          :disabled="!canReclassify"
          :title="!canReclassify ? lockdownTooltip : undefined"
          @click="handleReclassifyClick"
        >
          <span v-if="!canReclassify">🔒 </span>🔄 {{ reclassifyActionLabel }}
        </Button>
        <Button
          variant="secondary"
          size="sm"
          @click="clearSelection"
        >
          Clear
        </Button>
      </div>
    </div>

    <Card>
      <div class="mb-4 grid grid-cols-1 gap-3 border-b border-gray-800 pb-4 md:grid-cols-6">
        <input
          v-model="filters.search"
          type="text"
          placeholder="Search title..."
          class="md:col-span-2 rounded-lg border border-gray-700 bg-background px-3 py-2 text-sm text-white"
          @keyup.enter="applyFilters"
        >

        <select
          v-model="filters.media_type"
          class="rounded-lg border border-gray-700 bg-background px-3 py-2 text-sm text-white"
        >
          <option value="">
            All types
          </option>
          <option value="movie">
            Movie
          </option>
          <option value="tv">
            TV
          </option>
        </select>

        <select
          v-model="filters.library_id"
          class="rounded-lg border border-gray-700 bg-background px-3 py-2 text-sm text-white"
        >
          <option value="">
            All libraries
          </option>
          <option
            v-for="library in libraries"
            :key="`filter-library-${library.id}`"
            :value="String(library.id)"
          >
            {{ library.name }}
          </option>
        </select>

        <select
          v-model="filters.method"
          class="rounded-lg border border-gray-700 bg-background px-3 py-2 text-sm text-white"
        >
          <option value="">
            All methods
          </option>
          <option
            v-for="methodOption in methodOptions"
            :key="`filter-method-${methodOption.value}`"
            :value="methodOption.value"
          >
            {{ methodOption.label }}
          </option>
        </select>

        <div class="flex gap-2">
          <button
            type="button"
            class="rounded-lg border border-gray-700 bg-gray-800 px-3 py-2 text-sm text-gray-200 hover:bg-gray-700"
            @click="toggleAdvancedFilters"
          >
            {{ showAdvancedFilters ? 'Hide Dates' : 'Dates' }}
          </button>
          <button
            type="button"
            class="rounded-lg border border-blue-700/40 bg-blue-900/20 px-3 py-2 text-sm text-blue-200 hover:bg-blue-900/30"
            @click="applyFilters"
          >
            Apply
          </button>
          <button
            type="button"
            class="rounded-lg border border-gray-700 bg-gray-800 px-3 py-2 text-sm text-gray-200 hover:bg-gray-700"
            @click="resetFilters"
          >
            Reset
          </button>
        </div>
      </div>

      <div
        v-if="showAdvancedFilters"
        class="mb-4 flex flex-wrap items-center gap-3 border-b border-gray-800 pb-4"
      >
        <label class="text-sm text-gray-400">
          From
          <input
            v-model="filters.date_from"
            type="date"
            class="ml-2 rounded border border-gray-700 bg-background px-2 py-1 text-white"
          >
        </label>
        <label class="text-sm text-gray-400">
          To
          <input
            v-model="filters.date_to"
            type="date"
            class="ml-2 rounded border border-gray-700 bg-background px-2 py-1 text-white"
          >
        </label>
      </div>

      <div
        v-if="loading"
        class="text-center py-12 text-gray-400"
      >
        Loading history...
      </div>

      <div
        v-else-if="history.length === 0"
        class="text-center py-12 text-gray-400"
      >
        No classification history yet
      </div>

      <div
        v-else
        class="overflow-x-auto"
      >
        <table class="w-full">
          <thead class="border-b border-gray-800">
            <tr class="text-left text-sm text-gray-400">
              <th class="pb-3 w-8">
                <input 
                  type="checkbox" 
                  :checked="isAllSelected" 
                  class="w-4 h-4 rounded-sm"
                  @change="toggleSelectAll"
                >
              </th>
              <th class="pb-3">
                Title
              </th>
              <th class="pb-3">
                Type
              </th>
              <th class="pb-3">
                Library
              </th>
              <th class="pb-3">
                Method
              </th>
              <th class="pb-3">
                Status
              </th>
              <th class="pb-3">
                Confidence
              </th>
              <th class="pb-3">
                Date
              </th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="item in history"
              :key="item.id"
              class="border-b border-gray-800 hover:bg-background transition-colors cursor-pointer"
              :class="{ 'bg-primary/10': isSelected(item.id) }"
            >
              <td
                class="py-3"
                @click.stop
              >
                <input 
                  type="checkbox" 
                  :checked="isSelected(item.id)" 
                  class="w-4 h-4 rounded-sm"
                  @change="toggleSelection(item)"
                >
              </td>
              <td
                class="py-3"
                @click="openDetail(item)"
              >
                <button
                  type="button"
                  class="font-medium text-left rounded-sm focus-visible:outline-2 focus-visible:outline-primary"
                  :aria-label="`View details for ${item.title}`"
                  @click.stop="openDetail(item)"
                >
                  {{ item.title }}
                </button>
                <div class="text-sm text-gray-400">
                  {{ item.year }}
                </div>
                <MoveRecoveryStatus
                  :recovery="item.move_recovery"
                  compact
                />
              </td>
              <td
                class="py-3"
                @click="openDetail(item)"
              >
                <Badge>{{ item.media_type }}</Badge>
              </td>
              <td
                class="py-3"
                @click="openDetail(item)"
              >
                {{ item.library_name }}
              </td>
              <td
                class="py-3"
                @click="openDetail(item)"
              >
                <Badge :variant="getMethodVariant(item.method)">
                  {{ item.method }}
                </Badge>
              </td>
              <td
                class="py-3"
                @click="openDetail(item)"
              >
                <Badge :variant="historyStatusVariant(historyRecordStateId(item))">
                  {{ historyStatusLabel(historyRecordStateId(item)) }}
                </Badge>
              </td>
              <td
                class="py-3"
                @click="openDetail(item)"
              >
                <Badge :variant="getConfidenceVariant(item.confidence)">
                  {{ item.confidence }}%
                </Badge>
              </td>
              <td
                class="py-3 text-sm text-gray-400"
                @click="openDetail(item)"
              >
                {{ formatDate(item.created_at) }}
              </td>
            </tr>
          </tbody>
        </table>

        <div
          v-if="pagination"
          class="flex items-center justify-between mt-6"
        >
          <div class="text-sm text-gray-400">
            Page {{ pagination.page }} of {{ pagination.totalPages }}
          </div>
          <div class="flex gap-2">
            <Button
              :disabled="pagination.page <= 1"
              variant="secondary"
              @click="loadPage(pagination.page - 1)"
            >
              Previous
            </Button>
            <Button
              :disabled="pagination.page >= pagination.totalPages"
              variant="secondary"
              @click="loadPage(pagination.page + 1)"
            >
              Next
            </Button>
          </div>
        </div>
      </div>
    </Card>

    <!-- Detail Modal -->
    <div
      v-if="selectedItem"
      class="fixed inset-0 bg-black/50 flex items-center justify-center z-50"
      @click.self="selectedItem = null"
    >
      <div class="bg-background-light rounded-lg border border-gray-700 max-w-2xl w-full mx-4 max-h-[80vh] overflow-y-auto">
        <div class="p-6 border-b border-gray-700 flex items-center justify-between">
          <h2 class="text-xl font-bold">
            Classification Details
          </h2>
          <button
            class="text-gray-400 hover:text-white text-2xl"
            @click="selectedItem = null"
          >
            &times;
          </button>
        </div>
        <div class="p-6 space-y-4">
          <!-- Title & Basic Info -->
          <div class="flex items-start gap-4">
            <div class="text-4xl">
              {{ selectedItem.media_type === 'movie' ? '🎬' : '📺' }}
            </div>
            <div>
              <h3 class="text-lg font-bold">
                {{ selectedItem.title }}
              </h3>
              <p class="text-gray-400">
                {{ selectedItem.year }} • {{ selectedItem.media_type }}
              </p>
              <p
                v-if="selectedItem.tmdb_id"
                class="text-sm text-gray-500"
              >
                TMDB: {{ selectedItem.tmdb_id }}
              </p>
            </div>
          </div>

          <HistoryStatusSummary
            :classification="selectedItem"
            @open-record="openHistoryRecord"
          />
          <p
            v-if="recordLoadMessage"
            role="status"
            class="text-sm text-amber-200"
          >
            {{ recordLoadMessage }}
          </p>
          <ExhaustedRetryRecovery
            :key="selectedItem.id"
            :classification="selectedItem"
            @refresh="loadPage(pagination?.page || 1)"
          />
          <MoveRecoveryStatus :recovery="selectedItem.move_recovery" />

          <!-- Outcome summary -->
          <div class="bg-background rounded-lg p-4 border border-gray-700">
            <h4 class="font-semibold mb-3 text-emerald-400">
              {{ selectedItem.status_summary?.final === true ? 'Final Outcome' : 'Classification Details' }}
            </h4>
            <div class="flex items-center justify-between mb-3">
              <span class="text-gray-400">Classified To:</span>
              <span class="font-bold text-primary">{{ selectedItem.library_name }}</span>
            </div>
            <div class="flex items-center justify-between mb-3">
              <span class="text-gray-400">Confidence:</span>
              <Badge :variant="getConfidenceVariant(selectedItem.confidence)">
                {{ selectedItem.confidence }}%
              </Badge>
            </div>
            <div class="flex items-center justify-between mb-3">
              <span class="text-gray-400">Method:</span>
              <Badge :variant="getMethodVariant(selectedItem.method)">
                {{ getFriendlyMethodName(selectedItem.method) }}
              </Badge>
            </div>
            <div
              v-if="routingLabel"
              class="flex items-center justify-between mb-3"
            >
              <span class="text-gray-400">Routing:</span>
              <span class="text-gray-300 font-medium">{{ routingLabel }}</span>
            </div>
            <ManualRoutingCheck
              v-if="selectedItem.method === 'manual_classification' && selectedItem.status === 'completed'"
              :key="selectedItem.id"
              :classification-id="selectedItem.id"
              :details="parsedMetadata?.classification_details || {}"
            />
            <div class="flex items-center justify-between">
              <span class="text-gray-400">Date:</span>
              <span class="text-gray-300">
                {{ formatDate(selectedItem.created_at) }}
                <span 
                  v-if="parsedMetadata?.classification_details?.processing_time_ms" 
                  class="text-gray-500 text-sm"
                >
                  ({{ (parsedMetadata.classification_details.processing_time_ms / 1000).toFixed(2) }}s)
                </span>
              </span>
            </div>
            <p
              v-if="signalSnapshot.isOutcomeSeparated"
              class="mt-3 border-t border-gray-700 pt-3 text-xs text-gray-400"
            >
              This is the final recorded outcome. Signal diagnostics below describe the original automated snapshot that led to review or correction.
            </p>
          </div>

          <!-- Classification Lifecycle -->
          <div
            v-if="classificationEvents.length > 1"
            class="bg-background rounded-lg p-4 border border-gray-700"
          >
            <h4 class="font-semibold mb-3 text-violet-400">
              Classification Lifecycle
            </h4>
            <div class="space-y-2">
              <div
                v-for="event in classificationEvents"
                :key="`classification-event-${event.id}`"
                class="rounded-md border border-gray-700 bg-gray-800/50 p-3 text-sm"
              >
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <div class="flex flex-wrap items-center gap-2">
                    <Badge :variant="getMethodVariant(event.method)">
                      {{ getFriendlyMethodName(event.method) }}
                    </Badge>
                    <Badge
                      v-if="event.is_final"
                      :variant="isFinalHistoryStatus(event.status) ? 'success' : 'default'"
                    >
                      {{ isFinalHistoryStatus(event.status) ? 'Final outcome' : 'Current record' }}
                    </Badge>
                    <span class="text-gray-400">{{ historyEventStatusLabel(event.status) }}</span>
                    <span class="text-gray-300">{{ event.library_name || 'No library selected' }}</span>
                  </div>
                  <div class="flex items-center gap-2">
                    <span class="text-gray-500">{{ formatDate(event.created_at) }}</span>
                    <Button
                      v-if="String(event.id) !== String(selectedItem.id)"
                      variant="ghost"
                      size="sm"
                      :aria-label="`Open record #${event.id}`"
                      @click="openHistoryRecord(event.id)"
                    >
                      Open
                    </Button>
                  </div>
                </div>
                <p
                  v-if="event.reason"
                  class="mt-2 text-gray-400"
                >
                  {{ event.reason }}
                </p>
              </div>
            </div>
          </div>

          <!-- Source Library Indicator -->
          <div 
            v-if="selectedItem.method === 'source_library'" 
            class="bg-blue-900/20 border border-blue-700 rounded-lg p-3"
          >
            <div class="flex items-start gap-2">
              <span class="text-blue-400 text-lg">ℹ️</span>
              <div class="text-sm">
                <p class="text-blue-300">
                  This item already exists in your media server library.
                </p>
                <p class="text-blue-400/70 mt-1">
                  No classification analysis was needed.
                </p>
              </div>
            </div>
          </div>

          <!-- Signal Snapshot -->
          <div 
            v-if="shouldShowSignalBreakdown" 
            class="bg-background rounded-lg p-4 border border-gray-700"
          >
            <h4 class="font-semibold mb-3 text-yellow-400">
              🔬 Original Signal Snapshot
            </h4>
            <div class="mb-3 grid grid-cols-1 gap-2 text-sm md:grid-cols-3">
              <div class="bg-gray-800/50 rounded-md p-2">
                <span class="text-gray-400">Snapshot Source:</span>
                <span class="ml-2 text-gray-200">{{ signalSnapshotSourceLabel }}</span>
              </div>
              <div class="bg-gray-800/50 rounded-md p-2">
                <span class="text-gray-400">Snapshot Date:</span>
                <span class="ml-2 text-gray-200">{{ signalSnapshotDateLabel }}</span>
              </div>
              <div class="bg-gray-800/50 rounded-md p-2">
                <span class="text-gray-400">{{ selectedItem.status_summary?.final === true ? 'Final Outcome:' : 'Record status:' }}</span>
                <span class="ml-2 text-gray-200">{{ finalOutcomeCompactLabel }}</span>
              </div>
            </div>
            <p
              v-if="signalSnapshot.isOutcomeSeparated"
              class="mb-3 rounded border border-amber-700/60 bg-amber-950/20 p-2 text-xs text-amber-200"
            >
              Snapshot scores are diagnostic evidence from the earlier automated attempt; they are not the final manual/source outcome confidence.
            </p>
            <div class="space-y-1">
              <SignalRow
                icon="⚙️"
                label="Preset"
                :score="signalScores.preset"
                :weight="signalWeights.preset"
              />
              <SignalRow
                icon="📊"
                label="Profile"
                :score="signalScores.profile"
                :weight="signalWeights.profile"
              />
              <SignalRow
                icon="📚"
                label="Pattern"
                :score="signalScores.pattern"
                :weight="signalWeights.pattern"
              />
              <SignalRow
                icon="🧠"
                label="RAG"
                :score="signalScores.rag"
                :weight="signalWeights.rag"
                :detail="ragSignalDetail"
              />
              <SignalRow
                icon="📖"
                label="History"
                :score="signalScores.history"
                :weight="signalWeights.history"
              />
            </div>
            <div class="mt-3 pt-3 border-t border-gray-700 flex justify-between">
              <span class="text-gray-400">Snapshot Score:</span>
              <span class="font-bold text-primary">{{ signalSnapshotScoreLabel }}</span>
            </div>
          </div>

          <!-- Profile Scoring Detail -->
          <div
            v-if="profileScoring"
            class="bg-background rounded-lg p-4 border border-gray-700"
          >
            <h4 class="font-semibold mb-3 text-blue-400">
              Profile Scoring Detail
            </h4>
            <div
              v-if="profileScoring.available === false"
              class="text-sm text-gray-400"
            >
              Profile diagnostics unavailable: {{ profileScoring.reason || 'profile not available' }}
            </div>
            <div
              v-else
              class="space-y-3 text-sm"
            >
              <div class="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div class="bg-gray-800/50 rounded-md p-2">
                  <span class="text-gray-400">Media Type:</span>
                  <span class="ml-2 text-gray-200">{{ profileScoring.media_type || 'n/a' }}</span>
                </div>
                <div class="bg-gray-800/50 rounded-md p-2">
                  <span class="text-gray-400">Raw Delta:</span>
                  <span class="ml-2 text-gray-200">{{ formatScoreDelta(profileScoring.raw_score) }}</span>
                </div>
                <div class="bg-gray-800/50 rounded-md p-2">
                  <span class="text-gray-400">Profile Score:</span>
                  <span class="ml-2 text-gray-200">{{ profileScoring.final_score ?? 'n/a' }}</span>
                </div>
              </div>

              <div
                v-if="profileScoring.rating"
                class="rounded-md border border-gray-700 bg-gray-800/50 p-3"
              >
                <div class="flex flex-wrap items-center gap-2">
                  <span class="text-gray-400">Rating:</span>
                  <Badge>{{ profileScoring.rating.normalized || profileScoring.rating.input || 'n/a' }}</Badge>
                  <span class="text-gray-300">
                    {{ profileScoring.rating.distribution_percent ?? 0 }}% of profile
                  </span>
                  <span :class="profileScoring.rating.score_delta > 0 ? 'text-green-300' : 'text-gray-400'">
                    {{ formatScoreDelta(profileScoring.rating.score_delta) }}
                  </span>
                </div>
              </div>

              <div
                v-if="profileGenreMatches.length > 0"
                class="rounded-md border border-gray-700 bg-gray-800/50 p-3"
              >
                <p class="mb-2 text-gray-400">
                  Genre contributors
                </p>
                <div class="flex flex-wrap gap-2">
                  <span
                    v-for="match in profileGenreMatches"
                    :key="`profile-genre-${match.value}`"
                    class="rounded border border-gray-600 bg-gray-900 px-2 py-1 text-xs text-gray-200"
                  >
                    {{ match.value }} {{ match.distribution_percent }}% ({{ formatScoreDelta(match.score_delta) }})
                  </span>
                </div>
              </div>

              <div
                v-if="profileKeywordMatches.length > 0"
                class="rounded-md border border-gray-700 bg-gray-800/50 p-3"
              >
                <p class="mb-2 text-gray-400">
                  Keyword contributors
                </p>
                <div class="flex flex-wrap gap-2">
                  <span
                    v-for="match in profileKeywordMatches"
                    :key="`profile-keyword-${match.value}`"
                    class="rounded border border-gray-600 bg-gray-900 px-2 py-1 text-xs text-gray-200"
                  >
                    {{ match.value }} {{ match.distribution_percent }}% ({{ formatScoreDelta(match.score_delta) }})
                  </span>
                </div>
              </div>

              <div
                v-if="profileExclusionHits.length > 0"
                class="rounded-md border border-red-700/50 bg-red-950/20 p-3"
              >
                <p class="mb-2 text-red-300">
                  Exclusion hits
                </p>
                <div class="flex flex-wrap gap-2">
                  <span
                    v-for="hit in profileExclusionHits"
                    :key="`profile-exclusion-${hit.type}-${hit.value}`"
                    class="rounded border border-red-700/50 bg-red-950/30 px-2 py-1 text-xs text-red-100"
                  >
                    {{ hit.type }}: {{ hit.value }} ({{ formatScoreDelta(hit.score_delta) }})
                  </span>
                </div>
              </div>
            </div>
          </div>

          <!-- Reason (WHY it was classified this way) -->
          <div class="bg-background rounded-lg p-4 border border-gray-700">
            <h4 class="font-semibold mb-2 text-yellow-400">
              📋 Reason
            </h4>
            <p class="text-gray-300">
              {{ selectedItem.reason || 'No reason recorded' }}
            </p>
          </div>

          <!-- Decision Trace Correlation -->
          <div
            v-if="decisionTrace"
            class="bg-background rounded-lg p-4 border border-gray-700"
          >
            <h4 class="font-semibold mb-3 text-blue-400">
              Decision Trace
            </h4>
            <div class="space-y-3 text-sm">
              <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div class="bg-gray-800/50 rounded-md p-2">
                  <span class="text-gray-400">Trace ID:</span>
                  <span class="ml-2 text-gray-200 font-mono">{{ shortenTraceValue(decisionTrace.trace_id) }}</span>
                </div>
                <div class="bg-gray-800/50 rounded-md p-2">
                  <span class="text-gray-400">Correlation:</span>
                  <span class="ml-2 text-gray-200 font-mono">{{ shortenTraceValue(decisionTrace.correlation_id) }}</span>
                </div>
                <div class="bg-gray-800/50 rounded-md p-2 md:col-span-2">
                  <span class="text-gray-400">Traceparent:</span>
                  <span class="ml-2 text-gray-200 font-mono break-all">{{ decisionTrace.traceparent || 'n/a' }}</span>
                </div>
              </div>
              <div v-if="decisionTraceStages.length > 0">
                <p class="text-xs text-gray-400 mb-1">
                  Decision stages
                </p>
                <div class="flex flex-wrap gap-2">
                  <span
                    v-for="stage in decisionTraceStages"
                    :key="`decision-trace-${stage.name}-${stage.outcome}`"
                    class="px-2 py-1 rounded bg-gray-800 text-xs text-gray-200 border border-gray-700"
                  >
                    {{ stage.name }}: {{ stage.outcome || 'n/a' }}
                    <span
                      v-if="stage.reason_code"
                      class="text-gray-400"
                    >({{ stage.reason_code }})</span>
                    <span
                      v-if="Number.isFinite(Number(stage.duration_ms))"
                      class="text-blue-300"
                    >{{ formatDurationMs(stage.duration_ms) }}</span>
                  </span>
                </div>
              </div>
              <div v-if="decisionTraceSpans.length > 0">
                <p class="text-xs text-gray-400 mb-1">
                  Child spans
                </p>
                <div class="grid grid-cols-1 md:grid-cols-2 gap-2">
                  <div
                    v-for="span in decisionTraceSpans"
                    :key="`decision-span-${span.name}-${span.span_id}`"
                    class="rounded border border-gray-700 bg-gray-800/40 p-2"
                  >
                    <div class="flex items-center justify-between gap-2">
                      <span class="text-gray-200">{{ span.name }}</span>
                      <span class="font-mono text-blue-300">{{ formatDurationMs(span.duration_ms) }}</span>
                    </div>
                    <div class="mt-1 text-xs text-gray-400">
                      {{ span.outcome || span.status || 'n/a' }}
                      <span v-if="span.reason_code">({{ span.reason_code }})</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <!-- RAG Loop Trace -->
          <div class="bg-background rounded-lg p-4 border border-gray-700">
            <h4 class="font-semibold mb-3 text-cyan-400">
              🔁 Targeted Re-check Trace
            </h4>
            <div
              v-if="ragLoopSummary.hasTrace"
              class="space-y-3"
            >
              <div class="grid grid-cols-1 md:grid-cols-2 gap-3 text-sm">
                <div class="bg-gray-800/50 rounded-md p-2">
                  <span class="text-gray-400">Mode:</span>
                  <span class="ml-2 text-gray-200">{{ ragLoopSummary.mode || 'shadow' }}</span>
                </div>
                <div class="bg-gray-800/50 rounded-md p-2">
                  <span class="text-gray-400">Ran:</span>
                  <span class="ml-2 text-gray-200">{{ ragLoopSummary.ran ? 'yes' : 'no' }}</span>
                </div>
                <div class="bg-gray-800/50 rounded-md p-2">
                  <span class="text-gray-400">Trigger:</span>
                  <span class="ml-2 text-gray-200">{{ ragLoopSummary.trigger || 'n/a' }}</span>
                </div>
                <div class="bg-gray-800/50 rounded-md p-2">
                  <span class="text-gray-400">Strategy:</span>
                  <span class="ml-2 text-gray-200">{{ ragLoopSummary.strategy || 'n/a' }}</span>
                </div>
                <div class="bg-gray-800/50 rounded-md p-2">
                  <span class="text-gray-400">Top Similarity:</span>
                  <span class="ml-2 text-gray-200">{{ ragLoopBeforeAfterLabel }}</span>
                </div>
                <div class="bg-gray-800/50 rounded-md p-2">
                  <span class="text-gray-400">Decision:</span>
                  <span class="ml-2 text-gray-200">{{ ragLoopDecisionLabel }}</span>
                </div>
              </div>
              <div v-if="ragLoopSummary.events.length > 0">
                <p class="text-xs text-gray-400 mb-1">
                  Stage summary
                </p>
                <div class="flex flex-wrap gap-2">
                  <span
                    v-for="(event, idx) in ragLoopSummary.events.slice(0, 8)"
                    :key="`rag-loop-event-${idx}`"
                    class="px-2 py-1 rounded bg-gray-800 text-xs text-gray-200 border border-gray-700"
                  >
                    {{ event.stage }}: {{ event.outcome }}
                    <span
                      v-if="event.reason"
                      class="text-gray-400"
                    >({{ event.reason }})</span>
                  </span>
                </div>
              </div>
            </div>
            <p
              v-else
              class="text-sm text-gray-400"
            >
              No second-pass trace recorded for this item.
            </p>
          </div>

          <!-- RAG Evidence -->
          <div
            v-if="hasRagEvidence"
            class="bg-background rounded-lg p-4 border border-gray-700"
          >
            <h4 class="font-semibold mb-3 text-purple-400">
              RAG Evidence Snapshot
            </h4>
            <div class="space-y-3 text-sm">
              <div
                v-for="pass in ragEvidencePasses"
                :key="`rag-evidence-${pass.key}`"
                class="rounded-md border border-gray-700 bg-gray-800/40 p-3"
              >
                <div class="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <span class="font-medium text-gray-200">{{ pass.label }}</span>
                  <span class="text-xs text-gray-400">{{ pass.matches.length }} matches</span>
                </div>
                <div class="space-y-1">
                  <div
                    v-for="match in pass.matches"
                    :key="`${pass.key}-${match.title}-${match.library_id}`"
                    class="flex flex-wrap items-center gap-x-2 gap-y-1 text-gray-300"
                  >
                    <span class="text-gray-100">{{ match.title || 'Untitled' }}</span>
                    <span
                      v-if="match.year"
                      class="text-gray-500"
                    >({{ match.year }})</span>
                    <span class="text-gray-500">→</span>
                    <span>{{ formatRagEvidenceLibraryName(match) }}</span>
                    <span class="rounded bg-gray-900 px-2 py-0.5 text-xs text-blue-300">
                      {{ formatSimilarity(match.similarity) }}
                    </span>
                  </div>
                </div>
                <div
                  v-if="pass.libraryCounts.length > 0"
                  class="mt-2 flex flex-wrap gap-2 text-xs text-gray-400"
                >
                  <span
                    v-for="count in pass.libraryCounts"
                    :key="`${pass.key}-count-${count.library_id}`"
                    class="rounded border border-gray-700 bg-gray-900 px-2 py-1"
                  >
                    {{ formatRagEvidenceLibraryName(count) }}: {{ count.count }}
                    <span v-if="hasFiniteSimilarity(count.max_similarity)">
                      (max {{ formatSimilarity(count.max_similarity) }})
                    </span>
                  </span>
                </div>
              </div>
            </div>
          </div>

          <!-- Outcome Link -->
          <div class="bg-background rounded-lg p-4 border border-gray-700">
            <h4 class="font-semibold mb-3 text-emerald-400">
              🧭 Linked Outcome
            </h4>
            <div
              v-if="outcomeLink"
              class="space-y-3"
            >
              <div class="grid grid-cols-1 md:grid-cols-2 gap-3 text-sm">
                <div class="bg-gray-800/50 rounded-md p-2">
                  <span class="text-gray-400">Outcome:</span>
                  <span class="ml-2 text-gray-200">{{ outcomeTypeLabel }}</span>
                </div>
                <div class="bg-gray-800/50 rounded-md p-2">
                  <span class="text-gray-400">Source:</span>
                  <span class="ml-2 text-gray-200">{{ outcomeSourceLabel }}</span>
                </div>
                <div
                  v-if="outcomeLink.final_library_name"
                  class="bg-gray-800/50 rounded-md p-2"
                >
                  <span class="text-gray-400">Final Library:</span>
                  <span class="ml-2 text-gray-200">{{ outcomeLink.final_library_name }}</span>
                </div>
                <div
                  v-if="outcomeLink.replacement_classification_id"
                  class="bg-gray-800/50 rounded-md p-2"
                >
                  <span class="text-gray-400">Replacement Row:</span>
                  <span class="ml-2 text-gray-200">#{{ outcomeLink.replacement_classification_id }}</span>
                </div>
                <div
                  v-if="outcomeLink.replacement_task_id"
                  class="bg-gray-800/50 rounded-md p-2"
                >
                  <span class="text-gray-400">Retry Task:</span>
                  <span class="ml-2 text-gray-200">#{{ outcomeLink.replacement_task_id }}</span>
                </div>
                <div
                  v-if="outcomeLink.actor"
                  class="bg-gray-800/50 rounded-md p-2"
                >
                  <span class="text-gray-400">Actor:</span>
                  <span class="ml-2 text-gray-200">{{ outcomeLink.actor }}</span>
                </div>
                <div
                  v-if="outcomeRecordedAtLabel"
                  class="bg-gray-800/50 rounded-md p-2"
                >
                  <span class="text-gray-400">Recorded:</span>
                  <span class="ml-2 text-gray-200">{{ outcomeRecordedAtLabel }}</span>
                </div>
                <div
                  v-if="outcomeUpdatedAtLabel"
                  class="bg-gray-800/50 rounded-md p-2"
                >
                  <span class="text-gray-400">Updated:</span>
                  <span class="ml-2 text-gray-200">{{ outcomeUpdatedAtLabel }}</span>
                </div>
              </div>

              <div
                v-if="outcomeRoutingLabel"
                class="rounded-md border border-gray-700 bg-gray-800/40 px-3 py-2 text-sm text-gray-300"
              >
                Routing: {{ outcomeRoutingLabel }}
              </div>

              <div
                v-if="outcomePathSummary"
                class="rounded-md border border-gray-700 bg-gray-800/40 px-3 py-3 text-sm text-gray-300 space-y-2"
              >
                <div class="flex flex-wrap items-center gap-x-4 gap-y-1">
                  <span>
                    First:
                    <span class="text-gray-100">{{ outcomePathSummary.firstLabel }}</span>
                  </span>
                  <span>
                    Latest:
                    <span class="text-gray-100">{{ outcomePathSummary.latestLabel }}</span>
                  </span>
                </div>
                <div class="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-gray-400">
                  <span>Transitions: {{ outcomePathSummary.transitionCount }}</span>
                  <span v-if="outcomePathSummary.firstRecordedAt">First recorded: {{ outcomePathSummary.firstRecordedAt }}</span>
                  <span v-if="outcomePathSummary.latestUpdatedAt">Latest updated: {{ outcomePathSummary.latestUpdatedAt }}</span>
                </div>
              </div>
            </div>
            <p
              v-else
              class="text-sm text-gray-400"
            >
              No linked follow-up outcome recorded for this item yet.
            </p>
          </div>

          <!-- Metadata -->
          <div
            v-if="selectedItem.metadata"
            class="bg-background rounded-lg p-4 border border-gray-700"
          >
            <h4 class="font-semibold mb-3">
              📊 Metadata
            </h4>
            
            <div
              v-if="parsedMetadata?.genres?.length"
              class="mb-3"
            >
              <span class="text-gray-400 text-sm">Genres:</span>
              <div class="flex flex-wrap gap-1 mt-1">
                <Badge
                  v-for="genre in parsedMetadata.genres"
                  :key="genre"
                  variant="secondary"
                >
                  {{ genre }}
                </Badge>
              </div>
            </div>

            <div
              v-if="parsedMetadata?.keywords?.length"
              class="mb-3"
            >
              <span class="text-gray-400 text-sm">Keywords:</span>
              <div class="flex flex-wrap gap-1 mt-1">
                <Badge
                  v-for="keyword in parsedMetadata.keywords.slice(0, 10)"
                  :key="keyword"
                  variant="info"
                >
                  {{ keyword }}
                </Badge>
                <span
                  v-if="parsedMetadata.keywords.length > 10"
                  class="text-gray-500"
                >+{{ parsedMetadata.keywords.length - 10 }} more</span>
              </div>
            </div>

            <div
              v-if="parsedMetadata?.certification"
              class="mb-3"
            >
              <span class="text-gray-400 text-sm">Rating:</span>
              <Badge class="ml-2">
                {{ parsedMetadata.certification }}
              </Badge>
            </div>

            <div
              v-if="parsedMetadata?.original_language"
              class="mb-3"
            >
              <span class="text-gray-400 text-sm">Language:</span>
              <span class="ml-2 text-gray-300">{{ parsedMetadata.original_language }}</span>
            </div>

            <div
              v-if="parsedMetadata?.overview"
              class="mt-3"
            >
              <span class="text-gray-400 text-sm">Overview:</span>
              <p class="text-gray-300 text-sm mt-1">
                {{ parsedMetadata.overview }}
              </p>
            </div>
          </div>

          <!-- Collapsible Library Profile Panel -->
          <div
            v-if="selectedItem.library_id"
            class="bg-background rounded-lg border border-gray-700"
          >
            <button 
              class="w-full p-4 flex items-center justify-between text-left hover:bg-gray-800/50 transition-colors rounded-lg"
              @click="showLibraryProfile = !showLibraryProfile"
            >
              <span class="font-semibold text-blue-400">📊 Library Profile Used in Decision</span>
              <span class="text-gray-400 text-sm">{{ showLibraryProfile ? '▲ Hide' : '▼ Show' }}</span>
            </button>
            <div
              v-if="showLibraryProfile"
              class="border-t border-gray-700"
            >
              <LibraryProfilePanel :classification-id="selectedItem.id" />
            </div>
          </div>

          <!-- Actions -->
          <HistoryFeedbackReview
            :key="selectedItem.id"
            :classification-id="selectedItem.id"
          />
          <div class="space-y-3 pt-4 border-t border-gray-700">
            <!-- Correction Form -->
            <div
              v-if="!correcting"
              class="flex gap-3"
            >
              <Button
                variant="warning"
                class="flex-1"
                @click="correcting = true"
              >
                ✏️ Correct Classification
              </Button>
              <Button
                variant="secondary"
                class="flex-1"
                @click="selectedItem = null"
              >
                Close
              </Button>
            </div>
            <div
              v-else
              class="space-y-3"
            >
              <div>
                <label class="block text-sm text-gray-400 mb-1">Select correct library:</label>
                <select 
                  v-model="correctedLibraryId" 
                  class="w-full bg-background border border-gray-700 rounded-lg px-3 py-2 text-white"
                >
                  <option
                    value=""
                    disabled
                  >
                    Choose a library...
                  </option>
                  <option
                    v-for="lib in libraries"
                    :key="lib.id"
                    :value="lib.id"
                  >
                    {{ lib.name }}
                  </option>
                </select>
              </div>
              <div class="flex gap-3">
                <Button
                  :disabled="!correctedLibraryId || submitting"
                  class="flex-1"
                  @click="submitCorrection"
                >
                  {{ submitting ? 'Saving...' : '✅ Submit Correction' }}
                </Button>
                <Button
                  variant="secondary"
                  class="flex-1"
                  @click="correcting = false; correctedLibraryId = ''"
                >
                  Cancel
                </Button>
              </div>
              <p class="text-xs text-gray-500">
                This will teach the system to classify similar items correctly in the future.
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- Batch Reclassify Modal -->
    <BatchReclassifyModal
      v-model="showBatchModal"
      :items="selectedItems"
      @complete="onBatchComplete"
    />
  </div>
</template>

<script setup>
import { ref, computed, onMounted } from 'vue'
import { useLibrariesStore } from '@/stores/libraries'
import { useServiceRequirements } from '@/composables/useServiceRequirements'
import { useServiceLockdownDialog } from '@/composables/useServiceLockdownToast'
import api from '@/api'
import { buildRagLoopTraceSummary } from '@/utils/ragLoopUi'
import { buildSignalSnapshot, formatPercentValue } from '@/utils/historySignalSnapshot'
import Card from '@/components/common/Card.vue'
import Badge from '@/components/common/Badge.vue'
import Button from '@/components/common/Button.vue'
import BatchReclassifyModal from '@/components/BatchReclassifyModal.vue'
import LibraryProfilePanel from '@/components/history/LibraryProfilePanel.vue'
import ExhaustedRetryRecovery from '@/components/history/ExhaustedRetryRecovery.vue'
import HistoryStatusSummary from '@/components/history/HistoryStatusSummary.vue'
import {
  historyEventStatusLabel,
  historyRecordStateId,
  historyStatusLabel,
  historyStatusVariant,
  isFinalHistoryStatus,
} from '@/utils/historyStatusPresentation'
import MoveRecoveryStatus from '@/components/history/MoveRecoveryStatus.vue'
import ManualRoutingCheck from '@/components/history/ManualRoutingCheck.vue'
import HistoryFeedbackReview from '@/components/history/HistoryFeedbackReview.vue'
import SignalRow from '@/components/history/SignalRow.vue'

const librariesStore = useLibrariesStore()
const libraries = computed(() => librariesStore.libraries)

// Service lockdown for AI provider
const { canUseFeature: canReclassify, lockdownTooltip, firstUnavailableService } = useServiceRequirements(['aiProvider'])
const { showLockdownNotification } = useServiceLockdownDialog()

const history = ref([])
const loading = ref(true)
const pagination = ref(null)
const selectedItem = ref(null)
const correcting = ref(false)
const correctedLibraryId = ref('')
const submitting = ref(false)
const showLibraryProfile = ref(false)
const showAdvancedFilters = ref(false)
const recordLoadMessage = ref('')

const classificationEvents = computed(() => {
  return Array.isArray(selectedItem.value?.history_events)
    ? selectedItem.value.history_events
    : []
})

const filters = ref({
  search: '',
  media_type: '',
  library_id: '',
  method: '',
  date_from: '',
  date_to: '',
})

// Batch selection state
const selectedItems = ref([])
const showBatchModal = ref(false)
const methodOptions = [
  { value: 'policy_engine', label: 'Policy Engine' },
  { value: 'policy_auto', label: 'Policy Auto' },
  { value: 'policy_prompt', label: 'Policy Prompt' },
  { value: 'policy_confirm', label: 'Policy Confirmed' },
  { value: 'policy_supported_by_related_evidence', label: 'Related Evidence' },
  { value: 'source_library', label: 'Source Library' },
  { value: 'manual_classification', label: 'Manual Classification' },
  { value: 'manual_correction', label: 'Manual Correction' },
  { value: 'learned_pattern', label: 'Learned Pattern' },
  { value: 'exact_match', label: 'Exact Match' },
  { value: 'ai_analysis', label: 'AI Analysis' },
  { value: 'ai_fallback', label: 'AI Fallback' },
  { value: 'ai_verified', label: 'AI Verified' },
]

const isAllSelected = computed(() => {
  return history.value.length > 0 && selectedItems.value.length === history.value.length
})

const reclassifyActionLabel = computed(() => {
  return selectedItems.value.length > 1 ? 'Batch Reclassify' : 'Reclassify'
})

const isSelected = (id) => {
  return selectedItems.value.some(item => item.id === id)
}

const toggleSelection = (item) => {
  const index = selectedItems.value.findIndex(i => i.id === item.id)
  if (index >= 0) {
    selectedItems.value.splice(index, 1)
  } else {
    selectedItems.value.push(item)
  }
}

const toggleSelectAll = () => {
  if (isAllSelected.value) {
    selectedItems.value = []
  } else {
    selectedItems.value = [...history.value]
  }
}

const clearSelection = () => {
  selectedItems.value = []
}

const handleReclassifyClick = () => {
  // Check if AI provider is available
  if (!canReclassify.value) {
    showLockdownNotification(firstUnavailableService.value)
    return
  }
  
  showBatchModal.value = true
}

const onBatchComplete = () => {
  clearSelection()
  loadPage(pagination.value?.page || 1)
}

const toggleAdvancedFilters = () => {
  showAdvancedFilters.value = !showAdvancedFilters.value
}

const buildHistoryFilters = () => {
  const params = {}
  if (filters.value.search?.trim()) params.search = filters.value.search.trim()
  if (filters.value.media_type) params.media_type = filters.value.media_type
  if (filters.value.library_id) params.library_id = filters.value.library_id
  if (filters.value.method) params.method = filters.value.method
  if (filters.value.date_from) params.date_from = filters.value.date_from
  if (filters.value.date_to) params.date_to = filters.value.date_to
  return params
}

const applyFilters = async () => {
  await loadPage(1)
}

const resetFilters = async () => {
  filters.value = {
    search: '',
    media_type: '',
    library_id: '',
    method: '',
    date_from: '',
    date_to: '',
  }
  await loadPage(1)
}

const parsedMetadata = computed(() => {
  if (!selectedItem.value?.metadata) return null
  try {
    return typeof selectedItem.value.metadata === 'string' 
      ? JSON.parse(selectedItem.value.metadata) 
      : selectedItem.value.metadata
  } catch {
    return null
  }
})

const signalScores = computed(() => {
  return parsedMetadata.value?.classification_details?.scores || null
})

const signalWeights = computed(() => {
  return signalSnapshot.value.weights || {
    preset: 0.35, profile: 0.25, pattern: 0.15, rag: 0.15, history: 0.10
  }
})

const ragSignalDetail = computed(() => {
  const details = parsedMetadata.value?.classification_details?.rag_details
  if (!details) return ''
  const parts = []
  if (Number.isFinite(details.combined_similarity)) {
    parts.push(`Combined ${Math.round(details.combined_similarity * 100)}%`)
  }
  if (Number.isFinite(details.text_similarity)) {
    parts.push(`Text ${Math.round(details.text_similarity * 100)}%`)
  }
  if (Number.isFinite(details.image_similarity)) {
    parts.push(`Image ${Math.round(details.image_similarity * 100)}%`)
  }
  if (Number.isFinite(details.text_weight) || Number.isFinite(details.image_weight)) {
    const textWeight = Number.isFinite(details.text_weight) ? details.text_weight : 0
    const imageWeight = Number.isFinite(details.image_weight) ? details.image_weight : 0
    parts.push(`W ${textWeight.toFixed(2)}/${imageWeight.toFixed(2)}`)
  }
  return parts.join(' • ')
})

const candidateDiagnostics = computed(() => {
  const details = parsedMetadata.value?.classification_details
  if (!details) return null

  if (details.candidate_diagnostics) {
    return details.candidate_diagnostics
  }

  const ranked = Array.isArray(details.ranked_candidates) ? details.ranked_candidates : []
  return ranked[0]?.candidate_diagnostics || null
})

const profileScoring = computed(() => {
  return candidateDiagnostics.value?.profile_scoring || null
})

const profileGenreMatches = computed(() => {
  return Array.isArray(profileScoring.value?.genres?.matched)
    ? profileScoring.value.genres.matched
    : []
})

const profileKeywordMatches = computed(() => {
  return Array.isArray(profileScoring.value?.keywords?.matched)
    ? profileScoring.value.keywords.matched
    : []
})

const profileExclusionHits = computed(() => {
  const exclusions = profileScoring.value?.exclusions
  if (!exclusions || typeof exclusions !== 'object') return []

  return ['ratings', 'genres', 'keywords'].flatMap(type =>
    Array.isArray(exclusions[type])
      ? exclusions[type].map(hit => ({ ...hit, type }))
      : []
  )
})

const ragLoopSummary = computed(() => {
  return buildRagLoopTraceSummary(parsedMetadata.value, selectedItem.value?.confidence)
})

const signalSnapshot = computed(() => {
  return buildSignalSnapshot({
    selectedItem: selectedItem.value,
    metadata: parsedMetadata.value,
    classificationEvents: classificationEvents.value,
  })
})

const signalSnapshotSourceLabel = computed(() => {
  const event = signalSnapshot.value.sourceEvent
  return event?.method ? getFriendlyMethodName(event.method) : 'Original automated attempt'
})

const signalSnapshotDateLabel = computed(() => {
  const date = signalSnapshot.value.sourceEvent?.created_at || selectedItem.value?.created_at
  return date ? formatDate(date) : 'n/a'
})

const signalSnapshotScoreLabel = computed(() => {
  return formatPercentValue(signalSnapshot.value.score)
})

const finalOutcomeCompactLabel = computed(() => {
  const libraryName = selectedItem.value?.library_name || signalSnapshot.value.finalEvent?.library_name || 'No library selected'
  const confidence = formatPercentValue(selectedItem.value?.confidence)
  return `${libraryName} (${confidence})`
})

const decisionTrace = computed(() => {
  const details = parsedMetadata.value?.classification_details
  return details?.decision_trace || details?.rag_loop_trace?.trace_context || null
})

const decisionTraceStages = computed(() => {
  return Array.isArray(decisionTrace.value?.stages)
    ? decisionTrace.value.stages.slice(0, 8)
    : []
})

const decisionTraceSpans = computed(() => {
  const details = parsedMetadata.value?.classification_details
  const spans = Array.isArray(decisionTrace.value?.spans)
    ? decisionTrace.value.spans
    : details?.rag_loop_trace?.stage_spans
  return Array.isArray(spans) ? spans.slice(0, 8) : []
})

const ragLoopDecisionLabel = computed(() => {
  if (!ragLoopSummary.value.hasTrace) return null
  if (ragLoopSummary.value.decisionOutcome === 'pass2') {
    return 'Applied'
  }
  return `Skipped (${ragLoopSummary.value.decisionReason || 'baseline_preserved'})`
})

const ragLoopBeforeAfterLabel = computed(() => {
  if (!ragLoopSummary.value.hasTrace) return null
  const before = ragLoopSummary.value.beforeScorePercent
  const after = ragLoopSummary.value.afterScorePercent
  if (Number.isFinite(before) && Number.isFinite(after)) {
    return `${before}% -> ${after}%`
  }
  return 'n/a'
})

const ragEvidence = computed(() => {
  const details = parsedMetadata.value?.classification_details
  return details?.rag_evidence || details?.rag_loop_trace?.retrieval_evidence || null
})

const normalizeRagEvidenceMatches = (matches) => {
  return Array.isArray(matches)
    ? matches
      .filter(match => match && typeof match === 'object')
      .slice(0, 5)
    : []
}

const normalizeRagEvidenceCounts = (counts) => {
  return Array.isArray(counts)
    ? counts
      .filter(count => count && typeof count === 'object')
      .slice(0, 10)
    : []
}

const formatRagEvidenceLibraryName = (entry) => {
  if (typeof entry?.library_name === 'string' && entry.library_name.trim()) {
    return entry.library_name.trim()
  }
  if (entry?.library_id !== null && entry?.library_id !== undefined) {
    return `Library #${entry.library_id}`
  }
  return 'Unknown library'
}

const ragEvidencePasses = computed(() => {
  const evidence = ragEvidence.value
  if (!evidence || typeof evidence !== 'object') return []

  return [
    {
      key: 'pass1',
      label: 'Pass 1',
      matches: normalizeRagEvidenceMatches(evidence.pass1),
      libraryCounts: normalizeRagEvidenceCounts(evidence.library_counts?.pass1),
    },
    {
      key: 'pass2',
      label: 'Pass 2',
      matches: normalizeRagEvidenceMatches(evidence.pass2),
      libraryCounts: normalizeRagEvidenceCounts(evidence.library_counts?.pass2),
    },
  ].filter(pass => pass.matches.length > 0 || pass.libraryCounts.length > 0)
})

const hasRagEvidence = computed(() => ragEvidencePasses.value.length > 0)

const outcomeLink = computed(() => {
  const outcome = parsedMetadata.value?.classification_details?.outcome_link
  return outcome && typeof outcome === 'object' ? outcome : null
})

const outcomePath = computed(() => {
  const path = parsedMetadata.value?.classification_details?.outcome_path
  return path && typeof path === 'object' ? path : null
})

const formatOutcomeType = (type) => {
  const labels = {
    verified: 'Verified',
    corrected: 'Corrected',
    resolved: 'Resolved',
    retried: 'Retried'
  }
  return labels[type] || type || 'Unknown'
}

const formatOutcomeSource = (source) => {
  const labels = {
    discord_verification: 'Discord Verification',
    discord_correction: 'Discord Correction',
    policy_question: 'Policy Question',
    api_correction: 'API Correction',
    manual_retry: 'Manual Retry',
    retry_queue: 'Scheduler Retry',
    stale_decision_rerun: 'Stale Decision Re-run'
  }
  return labels[source] || source || 'Unknown'
}

const outcomeTypeLabel = computed(() => {
  return formatOutcomeType(outcomeLink.value?.type)
})

const outcomeSourceLabel = computed(() => {
  return formatOutcomeSource(outcomeLink.value?.source)
})

const outcomeRoutingLabel = computed(() => {
  const routing = outcomeLink.value?.routing
  if (!routing || typeof routing !== 'object') return null

  if (routing.routed === true) {
    return 'Completed'
  }

  const reason = routing.reason || 'not routed'
  return routing.error ? `${reason} (${routing.error})` : reason
})

const routingDisplayNames = {
  'manual_routing_pending': 'Routing unconfirmed — check Radarr/Sonarr',
  'routed': 'Completed',
  'no_library': 'No Library Configured',
  'not_final': 'Awaiting Decision',
  'confirmation_required': 'Confirmation Required',
  'threshold_not_met': 'Threshold Not Met',
  'no_mapping': 'No Mapping Found',
  'missing_arr_id': 'Missing Radarr/Sonarr ID',
  'unsupported_arr_type': 'Unsupported Arr Type',
  'unexpected_error': 'Unexpected Error',
  'policy_auto': 'Completed (Policy Auto)',
  'policy_threshold_met': 'Completed (Policy Threshold Met)',
}

const getFriendlyRoutingLabel = (routing) => {
  if (!routing) return null
  if (typeof routing === 'string') {
    return routingDisplayNames[routing] || routing.replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase())
  }
  return null
}

const routingLabel = computed(() => {
  if (outcomeRoutingLabel.value) {
    return outcomeRoutingLabel.value
  }

  const initialRouting = parsedMetadata.value?.classification_details?.routing
  if (!initialRouting) {
    return null
  }

  const error = parsedMetadata.value?.classification_details?.routing_error
  const friendly = getFriendlyRoutingLabel(initialRouting)
  return error ? `${friendly} (${error})` : friendly
})

const formatOptionalDateTime = (value) => {
  if (!value) return null
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return null
  return date.toLocaleString()
}

const formatSimilarity = (value) => {
  const number = Number(value)
  return Number.isFinite(number) ? `${Math.round(number * 100)}%` : 'n/a'
}

const hasFiniteSimilarity = (value) => Number.isFinite(Number(value))

const formatDurationMs = (value) => {
  const number = Number(value)
  if (!Number.isFinite(number)) return 'n/a'
  if (number < 1000) return `${Math.round(number)}ms`
  return `${(number / 1000).toFixed(2)}s`
}

const shortenTraceValue = (value) => {
  if (typeof value !== 'string' || value.length <= 18) return value || 'n/a'
  return `${value.slice(0, 10)}...${value.slice(-6)}`
}

const outcomeRecordedAtLabel = computed(() => {
  return formatOptionalDateTime(outcomeLink.value?.recorded_at)
})

const outcomeUpdatedAtLabel = computed(() => {
  return formatOptionalDateTime(outcomeLink.value?.updated_at)
})

const outcomePathSummary = computed(() => {
  const path = outcomePath.value
  if (!path) return null

  const transitionCount = Number.isFinite(Number(path.transition_count))
    ? Number(path.transition_count)
    : Array.isArray(path.transitions)
      ? path.transitions.length
      : 0
  if (transitionCount < 2) return null

  const firstType = path.first_type || path.first_outcome?.type
  const latestType = path.latest_type || path.latest_outcome?.type
  const firstSource = path.first_source || path.first_outcome?.source
  const latestSource = path.latest_source || path.latest_outcome?.source

  return {
    transitionCount,
    firstLabel: `${formatOutcomeType(firstType)} via ${formatOutcomeSource(firstSource)}`,
    latestLabel: `${formatOutcomeType(latestType)} via ${formatOutcomeSource(latestSource)}`,
    firstRecordedAt: formatOptionalDateTime(path.first_recorded_at || path.first_outcome?.recorded_at),
    latestUpdatedAt: formatOptionalDateTime(path.latest_updated_at || path.latest_outcome?.updated_at)
  }
})

// Check if a persisted automated snapshot exists.
const shouldShowSignalBreakdown = computed(() => {
  return signalSnapshot.value.available
})

const methodDisplayNames = {
  'policy_engine': 'Policy Engine',
  'policy_auto': 'Policy Engine',
  'policy_prompt': 'Policy Engine',
  'policy_confirm': 'Policy Confirmed',
  'policy_supported_by_related_evidence': 'Related Evidence',
  'source_library': 'Source Library',
  'manual_classification': 'Manual',
  'manual_correction': 'Manual',
  'learned_pattern': 'Learned Pattern',
  'exact_match': 'Exact Match',
  'ai_analysis': 'AI Analysis',
  'ai_fallback': 'AI Analysis',
  'ai_verified': 'AI Verified',
  'signal_calculation': 'Signal Calculation',
  'rule_match': 'Rule Match',
  'existing_media': 'Existing Media',
  'holiday_detection': 'Holiday Detection',
  'queued_for_retry': 'Queued For Retry'
}

const getFriendlyMethodName = (method) => {
  return methodDisplayNames[method] || 
    method?.replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase()) || 
    'Unknown'
}

onMounted(async () => {
  await loadPage(1)
})

// Only the latest record request may replace the dialog contents.
let recordLoadSequence = 0

const openDetail = (item) => {
  recordLoadSequence++
  selectedItem.value = item
  showLibraryProfile.value = false
  recordLoadMessage.value = ''
}

// Loads another History row (an earlier event or a replacement) into the same dialog.
const openHistoryRecord = async (id) => {
  const sequence = ++recordLoadSequence
  recordLoadMessage.value = ''
  try {
    const record = await api.getClassificationHistoryItem(id)
    if (sequence !== recordLoadSequence || !selectedItem.value) return
    if (!record || typeof record !== 'object') throw new TypeError('Invalid History record')
    // The detail endpoint has no lifecycle; keep the list row's lifecycle while moving inside it.
    const events = selectedItem.value.history_events
    const inLifecycle = Array.isArray(events) && events.some(event => String(event?.id) === String(record.id))
    selectedItem.value = !Array.isArray(record.history_events) && inLifecycle
      ? { ...record, history_events: events }
      : record
    showLibraryProfile.value = false
  } catch {
    if (sequence !== recordLoadSequence || !selectedItem.value) return
    recordLoadMessage.value = 'That record could not be loaded. Close this dialog and try again.'
  }
}

const loadPage = async (page) => {
  loading.value = true
  try {
    await librariesStore.fetchLibraries()
    const response = await api.getHistory({
      page,
      limit: 50,
      ...buildHistoryFilters(),
    })
    history.value = response.data
    pagination.value = response.pagination
    selectedItems.value = selectedItems.value.filter(selected =>
      history.value.some(item => item.id === selected.id)
    )
  } catch (error) {
    console.error('Failed to load history:', error)
  } finally {
    loading.value = false
  }
}

const submitCorrection = async () => {
  if (!selectedItem.value || !correctedLibraryId.value) return
  
  submitting.value = true
  try {
    await api.submitCorrection({
      classification_id: selectedItem.value.id,
      corrected_library_id: correctedLibraryId.value,
      corrected_by: 'user'
    })
    
    // Update the local item
    const lib = libraries.value.find(l => l.id === correctedLibraryId.value)
    if (lib) {
      selectedItem.value.library_name = lib.name
      selectedItem.value.library_id = lib.id
      // Update in history list too
      const historyItem = history.value.find(h => h.id === selectedItem.value.id)
      if (historyItem) {
        historyItem.library_name = lib.name
        historyItem.library_id = lib.id
      }
    }
    
    correcting.value = false
    correctedLibraryId.value = ''
    alert('Correction saved! The system will learn from this.')
  } catch (error) {
    console.error('Failed to submit correction:', error)
    alert('Failed to save correction: ' + error.message)
  } finally {
    submitting.value = false
  }
}

const getMethodVariant = (method) => {
  const variants = {
    // New standardized names
    'exact_match': 'success',
    'learned_pattern': 'info',
    'policy_confirm': 'info',
    'policy_supported_by_related_evidence': 'info',
    'custom_rule': 'default',
    'ai_analysis': 'warning',
    'source_library': 'success',
    'manual_correction': 'success',
    'existing_media': 'success',
    'reclassification': 'warning',
    // Legacy names (backwards compatibility)
    'rule_match': 'default',
    'ai_fallback': 'warning',
    'library_rule': 'default',
    'learned_correction': 'success',
  }
  return variants[method] || 'default'
}

const getConfidenceVariant = (confidence) => {
  if (confidence >= 90) return 'success'
  if (confidence >= 70) return 'info'
  if (confidence >= 50) return 'warning'
  return 'error'
}

const formatDate = (dateString) => {
  return new Date(dateString).toLocaleString()
}

const formatScoreDelta = (value) => {
  const numberValue = Number(value)
  if (!Number.isFinite(numberValue)) return '0'
  if (numberValue > 0) return `+${numberValue}`
  return String(numberValue)
}
</script>
