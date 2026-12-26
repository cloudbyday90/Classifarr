<!--
  Classifarr - AI-powered media classification for the *arr ecosystem
  Copyright (C) 2024-2026 Classifarr Contributors
  
  This program is free software: licensed under GPL-3.0
  See LICENSE file for details.
-->

<template>
  <div class="space-y-6">
    <div>
      <h2 class="text-xl font-semibold mb-2">
        Error Logs
      </h2>
      <p class="text-gray-400 text-sm">
        View and manage application error logs
      </p>
    </div>

    <!-- Statistics Dashboard -->
    <div
      v-if="stats"
      class="grid grid-cols-1 md:grid-cols-4 gap-4"
    >
      <div class="bg-gray-800 p-4 rounded-lg border border-gray-700">
        <div class="text-gray-400 text-sm">
          Total Logs
        </div>
        <div class="text-2xl font-bold text-red-400">
          {{ stats.totals.total_logs ?? stats.totals.total_errors }}
        </div>
      </div>
      <div class="bg-gray-800 p-4 rounded-lg border border-gray-700">
        <div class="text-gray-400 text-sm">
          Unresolved
        </div>
        <div class="text-2xl font-bold text-orange-400">
          {{ stats.totals.unresolved_logs ?? stats.totals.unresolved_errors }}
        </div>
      </div>
      <div class="bg-gray-800 p-4 rounded-lg border border-gray-700">
        <div class="text-gray-400 text-sm">
          Last 24h
        </div>
        <div class="text-2xl font-bold text-yellow-400">
          {{ stats.trends.last24h.logs_24h ?? stats.trends.last24h.errors_24h }}
        </div>
      </div>
      <div class="bg-gray-800 p-4 rounded-lg border border-gray-700">
        <div class="text-gray-400 text-sm">
          Last 7d
        </div>
        <div class="text-2xl font-bold text-blue-400">
          {{ stats.trends.last7d.logs_7d ?? stats.trends.last7d.errors_7d }}
        </div>
      </div>
    </div>

    <!-- Filters and Actions -->
    <section
      v-if="filters.reasonCode"
      class="rounded-lg border border-amber-700/70 bg-amber-950/10 p-3"
      aria-labelledby="capability-metrics-log-filter-heading"
    >
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3
            id="capability-metrics-log-filter-heading"
            class="font-medium text-amber-100"
          >
            Capability telemetry persistence warnings
          </h3>
          <p class="mt-1 text-sm text-gray-300">
            This protected view is pre-filtered from AI Settings. Clear the filter to return to unresolved Error Logs.
          </p>
        </div>
        <button
          class="rounded border border-gray-600 px-3 py-2 text-sm font-medium text-gray-200 hover:bg-gray-700 focus:outline-none focus:ring-2 focus:ring-blue-300 focus:ring-offset-2 focus:ring-offset-gray-950"
          @click="clearCapabilityMetricsHandoff"
        >
          Clear handoff filter
        </button>
      </div>
    </section>

    <div class="flex flex-wrap gap-4 items-center">
      <div class="flex-1 min-w-[200px]">
        <select
          v-model="filters.level"
          class="w-full px-4 py-2 bg-gray-800 border border-gray-700 rounded-lg"
          @change="resetAndLoadLogs"
        >
          <option value="">
            All Levels
          </option>
          <option value="ERROR">
            Error
          </option>
          <option value="WARN">
            Warning
          </option>
          <option value="INFO">
            Info
          </option>
        </select>
      </div>
      <div class="flex-1 min-w-[200px]">
        <input
          v-model="filters.module"
          placeholder="Filter by module..."
          class="w-full px-4 py-2 bg-gray-800 border border-gray-700 rounded-lg"
          @input="debouncedLoadLogs"
        >
      </div>
      <div class="flex-1 min-w-[200px]">
        <select
          v-model="filters.resolved"
          class="w-full px-4 py-2 bg-gray-800 border border-gray-700 rounded-lg"
          @change="resetAndLoadLogs"
        >
          <option value="">
            All Status
          </option>
          <option value="false">
            Unresolved
          </option>
          <option value="true">
            Resolved
          </option>
        </select>
      </div>
      <button
        :class="[
          'px-4 py-2 rounded-lg transition-colors border',
          filters.retryAudit
            ? 'bg-indigo-600 hover:bg-indigo-700 border-indigo-500'
            : 'bg-gray-700 hover:bg-gray-600 border-gray-600'
        ]"
        @click="toggleRetryAuditFilter"
      >
        Retry Audit Trail
      </button>
      <button
        class="px-4 py-2 bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors"
        @click="exportLogs"
      >
        Export JSON
      </button>
      <button
        class="px-4 py-2 bg-orange-600 hover:bg-orange-700 rounded-lg transition-colors"
        title="Delete logs older than retention period (default 90 days)"
        @click="cleanupLogs"
      >
        Prune Old
      </button>
      <button
        class="px-4 py-2 bg-red-600 hover:bg-red-700 rounded-lg transition-colors"
        @click="clearAllLogs"
      >
        Clear All
      </button>
    </div>

    <!-- Loading -->
    <div
      v-if="loading"
      class="text-center py-8"
    >
      <div class="text-gray-400">
        Loading logs...
      </div>
    </div>

    <!-- Error Message -->
    <div
      v-if="error"
      class="p-4 bg-red-900/30 border border-red-700 rounded-lg text-red-400"
    >
      {{ error }}
    </div>

    <!-- Logs Table -->
    <div
      v-if="!loading && logs.length > 0"
      class="bg-gray-800 rounded-lg border border-gray-700 overflow-hidden"
    >
      <table class="w-full">
        <thead class="bg-gray-700">
          <tr>
            <th class="px-4 py-3 text-left text-sm font-medium">
              Level
            </th>
            <th class="px-4 py-3 text-left text-sm font-medium">
              Module
            </th>
            <th class="px-4 py-3 text-left text-sm font-medium">
              Message
            </th>
            <th
              v-if="filters.retryAudit"
              class="px-4 py-3 text-left text-sm font-medium"
            >
              Result
            </th>
            <th
              v-if="filters.retryAudit"
              class="px-4 py-3 text-left text-sm font-medium"
            >
              Reason
            </th>
            <th
              v-if="filters.retryAudit"
              class="px-4 py-3 text-left text-sm font-medium"
            >
              Correlation
            </th>
            <th class="px-4 py-3 text-left text-sm font-medium">
              Time
            </th>
            <th class="px-4 py-3 text-left text-sm font-medium">
              Status
            </th>
            <th class="px-4 py-3 text-left text-sm font-medium">
              Actions
            </th>
          </tr>
        </thead>
        <tbody class="divide-y divide-gray-700">
          <tr
            v-for="log in logs"
            :key="log.id"
            class="hover:bg-gray-700/50"
          >
            <td class="px-4 py-3">
              <span
                :class="[
                  'px-2 py-1 rounded-sm text-xs font-medium',
                  getLevelClass(log.level)
                ]"
              >
                {{ log.level }}
              </span>
            </td>
            <td class="px-4 py-3 text-sm">
              {{ log.module }}
            </td>
            <td class="px-4 py-3 text-sm truncate max-w-xs">
              {{ log.message }}
            </td>
            <td
              v-if="filters.retryAudit"
              class="px-4 py-3 text-sm"
            >
              {{ log.result || '-' }}
            </td>
            <td
              v-if="filters.retryAudit"
              class="px-4 py-3 text-sm"
            >
              {{ log.reason_code || '-' }}
            </td>
            <td
              v-if="filters.retryAudit"
              class="px-4 py-3 text-xs font-mono text-gray-300"
            >
              <span class="truncate inline-block max-w-[180px] align-bottom">{{ log.correlation_id || '-' }}</span>
            </td>
            <td class="px-4 py-3 text-sm text-gray-400">
              {{ formatDate(log.created_at) }}
            </td>
            <td class="px-4 py-3">
              <span
                :class="[
                  'px-2 py-1 rounded-sm text-xs',
                  log.resolved ? 'bg-green-900/30 text-green-400' : 'bg-gray-700 text-gray-400'
                ]"
              >
                {{ log.resolved ? 'Resolved' : 'Open' }}
              </span>
            </td>
            <td class="px-4 py-3">
              <button
                class="text-blue-400 hover:text-blue-300 text-sm"
                @click="viewDetails(log.error_id)"
              >
                View
              </button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <!-- No Logs -->
    <div
      v-if="!loading && !error && logs.length === 0"
      class="text-center py-8 text-gray-400"
    >
      {{ emptyText }}
    </div>

    <!-- Pagination -->
    <div
      v-if="pagination.totalPages > 1"
      class="flex justify-center gap-2"
    >
      <button
        :disabled="pagination.page <= 1"
        class="px-4 py-2 bg-gray-700 hover:bg-gray-600 disabled:bg-gray-800 disabled:cursor-not-allowed rounded-lg"
        @click="changePage(pagination.page - 1)"
      >
        Previous
      </button>
      <span class="px-4 py-2 bg-gray-800 rounded-lg">
        Page {{ pagination.page }} of {{ pagination.totalPages }}
      </span>
      <button
        :disabled="pagination.page >= pagination.totalPages"
        class="px-4 py-2 bg-gray-700 hover:bg-gray-600 disabled:bg-gray-800 disabled:cursor-not-allowed rounded-lg"
        @click="changePage(pagination.page + 1)"
      >
        Next
      </button>
    </div>

    <!-- Detail Modal -->
    <div
      v-if="showModal"
      class="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4"
      @click.self="closeModal"
    >
      <div class="bg-gray-800 rounded-lg max-w-4xl w-full max-h-[90vh] overflow-y-auto">
        <div class="p-6 space-y-4">
          <div class="flex justify-between items-start">
            <h3 class="text-xl font-bold">
              Error Details
            </h3>
            <button
              class="text-gray-400 hover:text-white"
              @click="closeModal"
            >
              <svg
                class="w-6 h-6"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  stroke-width="2"
                  d="M6 18L18 6M6 6l12 12"
                />
              </svg>
            </button>
          </div>

          <div
            v-if="selectedLog"
            class="space-y-4"
          >
            <!-- Basic Info -->
            <div class="grid grid-cols-2 gap-4">
              <div>
                <div class="text-sm text-gray-400">
                  Error ID
                </div>
                <div class="font-mono text-sm">
                  {{ selectedLog.error_id }}
                </div>
              </div>
              <div>
                <div class="text-sm text-gray-400">
                  Timestamp
                </div>
                <div class="text-sm">
                  {{ formatDate(selectedLog.created_at) }}
                </div>
              </div>
              <div>
                <div class="text-sm text-gray-400">
                  Level
                </div>
                <div>
                  <span
                    :class="[
                      'px-2 py-1 rounded-sm text-xs',
                      getLevelClass(selectedLog.level)
                    ]"
                  >
                    {{ selectedLog.level }}
                  </span>
                </div>
              </div>
              <div>
                <div class="text-sm text-gray-400">
                  Module
                </div>
                <div>{{ selectedLog.module }}</div>
              </div>
            </div>

            <!-- Message -->
            <div>
              <div class="text-sm text-gray-400 mb-2">
                Message
              </div>
              <div class="bg-gray-900 p-3 rounded-sm">
                {{ selectedLog.message }}
              </div>
            </div>

            <!-- Resolution -->
            <div v-if="selectedLog.resolved">
              <div class="text-sm text-gray-400 mb-2">
                Status
              </div>
              <div class="bg-gray-900 p-3 rounded-sm space-y-2">
                <p>{{ resolvedText }}</p>
                <p
                  v-if="selectedLog.resolution_notes"
                  class="text-sm whitespace-pre-line break-words"
                >
                  {{ selectedLog.resolution_notes }}
                </p>
              </div>
            </div>

            <MediaSyncRemediation
              v-if="selectedLog.remediation"
              :key="selectedLog.error_id"
              :error-id="selectedLog.error_id"
              :remediation="selectedLog.remediation"
            />

            <!-- Stack Trace -->
            <div v-if="selectedLog.stack_trace">
              <div class="text-sm text-gray-400 mb-2">
                Stack Trace
              </div>
              <pre class="bg-gray-900 p-3 rounded-sm text-xs overflow-x-auto">{{ selectedLog.stack_trace }}</pre>
            </div>

            <!-- Request Context -->
            <div v-if="selectedLog.request_context">
              <div class="text-sm text-gray-400 mb-2">
                Request Context
              </div>
              <pre class="bg-gray-900 p-3 rounded-sm text-xs overflow-x-auto">{{ JSON.stringify(selectedLog.request_context, null, 2) }}</pre>
            </div>

            <!-- System Context -->
            <div v-if="selectedLog.system_context">
              <div class="text-sm text-gray-400 mb-2">
                System Context
              </div>
              <pre class="bg-gray-900 p-3 rounded-sm text-xs overflow-x-auto">{{ JSON.stringify(selectedLog.system_context, null, 2) }}</pre>
            </div>

            <!-- Metadata -->
            <div v-if="selectedLog.metadata">
              <div class="text-sm text-gray-400 mb-2">
                Additional Data
              </div>
              <pre class="bg-gray-900 p-3 rounded-sm text-xs overflow-x-auto">{{ JSON.stringify(selectedLog.metadata, null, 2) }}</pre>
            </div>

            <!-- Actions -->
            <div class="flex gap-2 pt-4 border-t border-gray-700">
              <button
                class="px-4 py-2 bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors"
                @click="copyBugReport"
              >
                Copy Bug Report
              </button>
              <button
                v-if="!selectedLog.resolved"
                class="px-4 py-2 bg-green-600 hover:bg-green-700 rounded-lg transition-colors"
                @click="resolveError"
              >
                Mark as Resolved
              </button>
            </div>

            <!-- Success Message -->
            <div
              v-if="copySuccess"
              class="p-3 bg-green-900/30 border border-green-700 rounded-lg text-green-400"
            >
              Bug report copied to clipboard!
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, ref, onMounted, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import api from '../../api'
import MediaSyncRemediation from '@/components/settings/MediaSyncRemediation.vue'
import {
  removeCapabilityMetricsErrorLogHandoffQuery,
  resolveCapabilityMetricsErrorLogHandoffReasonCode,
} from '@/utils/capabilityMetricsErrorLogHandoff'

const LOG_TIMESTAMP_FORMAT = new Intl.DateTimeFormat('en-US', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false
})

const logs = ref([])
const stats = ref(null)
const loading = ref(false)
const error = ref(null)
const showModal = ref(false)
const selectedLog = ref(null)
const copySuccess = ref(false)
const route = useRoute()
const router = useRouter()
let isMounted = false

const UNRESOLVED = 'false'
const filters = ref({
  level: '',
  module: '',
  resolved: UNRESOLVED,
  retryAudit: false,
  reasonCode: '',
})

const pagination = ref({
  page: 1,
  limit: 50,
  total: 0,
  totalPages: 0
})

const emptyText = computed(() => filters.value.resolved === UNRESOLVED
  ? 'No unresolved logs found. Choose All Status to see resolved logs too.'
  : 'No logs found')

const resolvedText = computed(() => {
  const time = selectedLog.value?.resolved_at ? formatDate(selectedLog.value.resolved_at) : ''
  return time ? `Resolved on ${time}` : 'Resolved'
})

onMounted(() => {
  isMounted = true
  loadStats()
  loadLogs()
})

watch(
  () => [route.query.handoff, route.query.reasonCode],
  () => {
    const handoffReasonCode = resolveCapabilityMetricsErrorLogHandoffReasonCode(route.query)
    if (filters.value.reasonCode === handoffReasonCode) return

    switchView({ reasonCode: handoffReasonCode || '' })
    pagination.value.page = 1
    if (isMounted) loadLogs()
  },
  { immediate: true },
)

// A pre-filtered view answers a question about past events, so it starts with resolved logs included.
// The plain list starts with what still needs attention. In between, the operator's own choice stands.
function switchView(changes) {
  const isPreFiltered = () => Boolean(filters.value.reasonCode || filters.value.retryAudit)
  const before = isPreFiltered()
  Object.assign(filters.value, changes)
  if (isPreFiltered() !== before) filters.value.resolved = before ? UNRESOLVED : ''
}

async function loadStats() {
  try {
    stats.value = await api.getLogStats()
  } catch (err) {
    console.error('Failed to load stats:', err)
  }
}

async function loadLogs() {
  loading.value = true
  error.value = null
  
  try {
    const params = new URLSearchParams({
      page: pagination.value.page,
      limit: pagination.value.limit
    })
    
    if (filters.value.level) params.append('level', filters.value.level)
    if (filters.value.module) params.append('module', filters.value.module)
    if (filters.value.resolved) params.append('resolved', filters.value.resolved)
    if (filters.value.retryAudit) params.append('audit', 'classification_retry')
    if (filters.value.reasonCode) params.append('reasonCode', filters.value.reasonCode)
    
    const response = await api.getLogs(params)
    
    logs.value = response.logs
    pagination.value = response.pagination
  } catch (err) {
    error.value = 'Failed to load logs: ' + (err.response?.data?.error || err.message)
  } finally {
    loading.value = false
  }
}

let debounceTimer = null
function debouncedLoadLogs() {
  clearTimeout(debounceTimer)
  debounceTimer = setTimeout(() => {
    pagination.value.page = 1
    loadLogs()
  }, 500)
}

function resetAndLoadLogs() {
  pagination.value.page = 1
  loadLogs()
}

function toggleRetryAuditFilter() {
  switchView({ retryAudit: !filters.value.retryAudit })
  if (filters.value.retryAudit && !filters.value.module) {
    filters.value.module = 'ClassificationRetryService'
  }
  if (!filters.value.retryAudit && filters.value.module === 'ClassificationRetryService') {
    filters.value.module = ''
  }
  resetAndLoadLogs()
}

async function clearCapabilityMetricsHandoff() {
  await router.replace({
    query: removeCapabilityMetricsErrorLogHandoffQuery(route.query),
  })
}

function changePage(page) {
  pagination.value.page = page
  loadLogs()
}

async function viewDetails(errorId) {
  try {
    selectedLog.value = await api.getLogError(errorId)
    showModal.value = true
    copySuccess.value = false
  } catch (err) {
    error.value = 'Failed to load error details: ' + (err.response?.data?.error || err.message)
  }
}

function closeModal() {
  showModal.value = false
  selectedLog.value = null
  copySuccess.value = false
}

async function copyBugReport() {
  try {
    const response = await api.getBugReport(selectedLog.value.error_id)
    
    // Improved clipboard copy with fallback for insecure/non-https contexts
    const text = response.report
    
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text)
    } else {
      // Fallback for http or older environments
      const textArea = document.createElement('textarea')
      textArea.value = text
      textArea.style.position = 'fixed'
      textArea.style.left = '-9999px'
      textArea.style.top = '0'
      document.body.appendChild(textArea)
      textArea.focus()
      textArea.select()
      try {
        document.execCommand('copy')
      } catch {
        throw new Error('Fallback copy failed')
      }
      document.body.removeChild(textArea)
    }

    copySuccess.value = true
    
    setTimeout(() => {
      copySuccess.value = false
    }, 3000)
  } catch (err) {
    error.value = 'Failed to copy bug report: ' + (err.response?.data?.error || err.message)
  }
}

async function resolveError() {
  try {
    await api.resolveLogError(selectedLog.value.error_id)
    
    closeModal()
    loadLogs()
    loadStats()
  } catch (err) {
    error.value = 'Failed to resolve error: ' + (err.response?.data?.error || err.message)
  }
}

async function exportLogs() {
  try {
    const params = new URLSearchParams()
    
    if (filters.value.level) params.append('level', filters.value.level)
    if (filters.value.module) params.append('module', filters.value.module)
    if (filters.value.retryAudit) params.append('audit', 'classification_retry')
    if (filters.value.reasonCode) params.append('reasonCode', filters.value.reasonCode)
    
    const response = await api.exportLogs(params)
    
    const blob = new Blob([JSON.stringify(response, null, 2)], { type: 'application/json' })
    const url = window.URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `logs-export-${Date.now()}.json`
    a.click()
    window.URL.revokeObjectURL(url)
  } catch (err) {
    error.value = 'Failed to export logs: ' + (err.response?.data?.error || err.message)
  }
}

async function clearAllLogs() {
  if (!confirm('Are you sure you want to delete ALL logs? This cannot be undone.')) {
    return
  }
  
  try {
    const response = await api.clearAllLogs()
    
    alert(`Cleared all logs. Deleted ${response.data.deleted.errorLogs} error logs and ${response.data.deleted.appLogs} app logs.`)
    loadLogs()
    loadStats()
  } catch (err) {
    error.value = 'Failed to clear logs: ' + (err.response?.data?.error || err.message)
  }
}

async function cleanupLogs() {
  if (!confirm('This will delete old logs based on retention settings. Continue?')) {
    return
  }
  
  try {
    const response = await api.cleanupLogs()
    
    alert(`Cleanup completed. Deleted ${response.data.deleted.errorLogs} error logs and ${response.data.deleted.appLogs} app logs.`)
    loadLogs()
    loadStats()
  } catch (err) {
    error.value = 'Failed to cleanup logs: ' + (err.response?.data?.error || err.message)
  }
}

function formatDate(dateString) {
  const date = new Date(dateString)
  if (Number.isNaN(date.getTime())) {
    return ''
  }

  const parts = Object.fromEntries(
    LOG_TIMESTAMP_FORMAT
      .formatToParts(date)
      .filter(({ type }) => type !== 'literal')
      .map(({ type, value }) => [type, value])
  )

  return `${parts.month}/${parts.day}/${parts.year}, ${parts.hour}:${parts.minute}:${parts.second}`
}

function getLevelClass(level) {
  if (level === 'ERROR') return 'bg-red-900/30 text-red-400'
  if (level === 'WARN') return 'bg-yellow-900/30 text-yellow-400'
  if (level === 'INFO') return 'bg-blue-900/30 text-blue-400'
  return 'bg-gray-700 text-gray-300'
}
</script>
