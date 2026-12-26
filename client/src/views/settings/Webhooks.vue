<!--
  Classifarr - AI-powered media classification for the *arr ecosystem
  Copyright (C) 2024-2026 Classifarr Contributors

  This program is free software: you can redistribute it and/or modify
  it under the terms of the GNU General Public License as published by
  the Free Software Foundation, either version 3 of the License, or
  (at your option) any later version.

  This program is distributed in the hope that it will be useful,
  but WITHOUT ANY WARRANTY; without even the implied warranty of
  MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
  GNU General Public License for more details.

  You should have received a copy of the GNU General Public License
  along with this program. If not, see <https://www.gnu.org/licenses/>.
-->

<template>
  <div class="space-y-6">
    <div
      v-if="!loading && config.enabled && config.secret_key_status === 'missing'"
      class="p-4 bg-red-900/20 border border-red-800 rounded-lg"
    >
      <div class="flex items-center gap-3">
        <span class="text-2xl">⚠️</span>
        <div>
          <div class="font-medium text-red-400">
            Webhook Security Warning
          </div>
          <p class="text-sm text-red-300">
            No secret key configured. All webhook requests will be rejected. 
            <button
              class="underline hover:text-white"
              @click="isEditing = true"
            >
              Configure now
            </button>
          </p>
        </div>
      </div>
    </div>

    <div
      v-else-if="!loading && config.enabled && config.secret_key_status === 'unavailable'"
      class="p-4 bg-yellow-900/20 border border-yellow-800 rounded-lg"
    >
      <div class="flex items-center gap-3">
        <span class="text-2xl">⚠️</span>
        <div>
          <div class="font-medium text-yellow-400">
            Webhook Authorization Header Unavailable
          </div>
          <p class="text-sm text-yellow-300">
            The stored authorization header cannot be decrypted with the current API key encryption key.
            Restore the key or explicitly regenerate the header below.
          </p>
        </div>
      </div>
    </div>

    <div class="flex items-center justify-between">
      <div>
        <h2 class="text-xl font-semibold mb-2">
          Request Manager Webhook
        </h2>
        <p class="text-gray-400 text-sm">
          Configure webhook integration for automatic media classification from requests.
        </p>
      </div>
      <Button
        variant="secondary"
        size="sm"
        @click="showSetupHelp = true"
      >
        ❓ Setup Guide
      </Button>
    </div>

    <div
      v-if="loading"
      class="text-center py-8"
    >
      <Spinner />
    </div>

    <!-- Setup Guide Modal -->
    <div
      v-if="showSetupHelp"
      class="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4 backdrop-blur-xs"
    >
      <div class="bg-gray-800 rounded-lg max-w-2xl w-full max-h-[90vh] overflow-y-auto border border-gray-700 shadow-xl">
        <div class="p-6 border-b border-gray-700 flex justify-between items-center">
          <h3 class="text-lg font-medium">
            How to Configure Overseerr/Jellyseerr
          </h3>
          <button
            class="text-gray-400 hover:text-white"
            @click="showSetupHelp = false"
          >
            ✕
          </button>
        </div>
        <div class="p-6 space-y-6 text-gray-300">
          <div class="space-y-4">
            <div class="flex gap-4">
              <div class="flex-none w-8 h-8 bg-blue-600 rounded-full flex items-center justify-center font-bold">
                1
              </div>
              <div>
                <h4 class="font-medium text-white mb-1">
                  Open Overseerr Settings
                </h4>
                <p class="text-sm">
                  Go to <strong>Settings → Notifications → Webhook</strong>.
                </p>
              </div>
            </div>

            <div class="flex gap-4">
              <div class="flex-none w-8 h-8 bg-blue-600 rounded-full flex items-center justify-center font-bold">
                2
              </div>
              <div>
                <h4 class="font-medium text-white mb-1">
                  Copy the Secret Key
                </h4>
                <p class="text-sm mb-2">
                  Generate a secret key in Classifarr (below) and copy it.
                </p>
              </div>
            </div>

            <div class="flex gap-4">
              <div class="flex-none w-8 h-8 bg-blue-600 rounded-full flex items-center justify-center font-bold">
                3
              </div>
              <div>
                <h4 class="font-medium text-white mb-1">
                  Add Authorization Header
                </h4>
                <p class="text-sm mb-2">
                  Paste the secret key into the <strong>Authorization Header</strong> field in Overseerr.
                </p>
                <div class="text-xs bg-yellow-900/20 text-yellow-500 p-2 rounded-sm border border-yellow-900/30">
                  ⚠️ Required. Webhooks will be rejected without the secret key.
                </div>
              </div>
            </div>

            <div class="flex gap-4">
              <div class="flex-none w-8 h-8 bg-blue-600 rounded-full flex items-center justify-center font-bold">
                4
              </div>
              <div>
                <h4 class="font-medium text-white mb-1">
                  Add Webhook URL
                </h4>
                <p class="text-sm mb-2">
                  Copy the <strong>Webhook Endpoint</strong> from this page and paste it into the <strong>Webhook URL</strong> field in Overseerr.
                </p>
              </div>
            </div>

            <div class="flex gap-4">
              <div class="flex-none w-8 h-8 bg-blue-600 rounded-full flex items-center justify-center font-bold">
                5
              </div>
              <div>
                <h4 class="font-medium text-white mb-1">
                  Set JSON Payload
                </h4>
                <p class="text-sm mb-2">
                  Copy the <strong>JSON Payload</strong> template from this page and paste it into the <strong>JSON Payload</strong> field in Overseerr.
                </p>
                <div class="text-xs bg-yellow-900/20 text-yellow-500 p-2 rounded-sm border border-yellow-900/30">
                  ⚠️ This is critical. Without the correct payload, Classifarr cannot read the request data.
                </div>
              </div>
            </div>

            <div class="flex gap-4">
              <div class="flex-none w-8 h-8 bg-blue-600 rounded-full flex items-center justify-center font-bold">
                6
              </div>
              <div>
                <h4 class="font-medium text-white mb-1">
                  Select Notification Types
                </h4>
                <p class="text-sm mb-2">
                  Check the events you want to trigger classification:
                </p>
                <ul class="list-disc list-inside text-sm text-gray-400 ml-2 space-y-1">
                  <li><strong>Request Pending Approval</strong> (Recommended)</li>
                  <li><strong>Request Approved</strong></li>
                  <li><strong>Request Automatically Approved</strong></li>
                </ul>
              </div>
            </div>

            <div class="flex gap-4">
              <div class="flex-none w-8 h-8 bg-blue-600 rounded-full flex items-center justify-center font-bold">
                7
              </div>
              <div>
                <h4 class="font-medium text-white mb-1">
                  Test and Save
                </h4>
                <p class="text-sm">
                  Click <strong>Test</strong> in Overseerr to verify connectivity. You should see a success message and a new entry in the Classifarr logs. Finally, click <strong>Save</strong>.
                </p>
              </div>
            </div>
          </div>
        </div>
        <div class="p-6 border-t border-gray-700 bg-gray-800/50 flex justify-end">
          <Button
            variant="primary"
            @click="showSetupHelp = false"
          >
            Got it
          </Button>
        </div>
      </div>
    </div>

    <div
      v-else
      class="space-y-6"
    >
      <!-- View Mode: Status & Summary -->
      <div
        v-if="!isEditing"
        class="space-y-6"
      >
        <div class="bg-gray-800 border border-gray-700 rounded-lg p-6">
          <div class="flex items-center justify-between mb-6">
            <div class="flex items-center gap-4">
              <div :class="['p-3 rounded-full', config.enabled ? 'bg-green-900/30 text-green-400' : 'bg-gray-700/50 text-gray-400']">
                <span class="text-2xl">📡</span>
              </div>
              <div>
                <h3 class="text-lg font-medium flex items-center gap-2">
                  Webhook Listener
                  <span
                    v-if="config.enabled"
                    class="text-xs bg-green-900/50 text-green-400 px-2 py-0.5 rounded-full border border-green-900"
                  >Active</span>
                  <span
                    v-else
                    class="text-xs bg-gray-700/50 text-gray-400 px-2 py-0.5 rounded-full border border-gray-600"
                  >Inactive</span>
                </h3>
                <p class="text-sm text-gray-400">
                  {{ sources.length > 0 ? `Receiving from ${sources.length} source${sources.length !== 1 ? 's' : ''}` : 'No sources configured' }}
                </p>
              </div>
            </div>
            <div class="flex gap-3">
              <Button
                :disabled="testing"
                variant="secondary"
                @click="testWebhook"
              >
                {{ testing ? '⏳ Testing...' : '🧪 Test' }}
              </Button>
              <button 
                class="px-4 py-2 bg-blue-600 hover:bg-blue-500 rounded-lg text-sm font-medium transition-colors"
                @click="isEditing = true"
              >
                Configure
              </button>
            </div>
          </div>

          <!-- URL Display -->
          <div class="bg-gray-900/50 rounded-lg p-4 border border-gray-700/50 mb-6">
            <label class="block text-xs text-gray-500 uppercase tracking-widest mb-2">Webhook Endpoint</label>
            <div class="flex gap-2">
              <code class="flex-1 bg-gray-950 px-3 py-2 rounded-sm text-gray-300 font-mono text-sm overflow-x-auto whitespace-nowrap">
                {{ webhookUrl }}
              </code>
              <Button
                variant="secondary"
                size="sm"
                @click="copyUrl"
              >
                📋 Copy
              </Button>
            </div>
            
            <div class="mt-4 pt-4 border-t border-gray-800">
              <label class="block text-xs text-gray-500 uppercase tracking-widest mb-2">JSON Payload</label>
              <p class="text-xs text-gray-400 mb-2">
                Paste this into the "JSON Payload" field in your Overseerr/Jellyseerr Webhook settings:
              </p>
              <p class="text-xs text-gray-400 mb-2">
                Keep the <code class="font-mono">event</code> line in the template: Classifarr reads from it whether a request is for 4K.
              </p>
              <div class="relative group">
                <pre class="bg-gray-950 p-3 rounded-sm text-gray-300 font-mono text-xs overflow-x-auto">{{ jsonPayload }}</pre>
                <button 
                  class="absolute top-2 right-2 p-1.5 bg-gray-800 hover:bg-gray-700 rounded-sm text-gray-400 opacity-0 group-hover:opacity-100 transition-opacity" 
                  title="Copy JSON"
                  @click="copyPayload"
                >
                  📋
                </button>
              </div>
            </div>
          </div>

          <WebhookAuthorizationHeaderCard
            :masked-secret-key="config.secret_key"
            :secret-status="config.secret_key_status"
            @secret-updated="handleSecretUpdated"
            @secret-status-updated="handleSecretStatusUpdated"
          />

          <!-- Quick Stats -->
          <div
            v-if="stats"
            class="grid grid-cols-2 md:grid-cols-4 gap-4 pt-4 border-t border-gray-700"
          >
            <div>
              <div class="text-2xl font-bold text-blue-400">
                {{ stats.total }}
              </div>
              <div class="text-xs text-gray-500 uppercase">
                Total Received
              </div>
            </div>
            <div>
              <div class="text-2xl font-bold text-green-400">
                {{ stats.completed }}
              </div>
              <div class="text-xs text-gray-500 uppercase">
                Processed
              </div>
            </div>
            <div>
              <div class="text-2xl font-bold text-red-400">
                {{ stats.failed }}
              </div>
              <div class="text-xs text-gray-500 uppercase">
                Failed
              </div>
            </div>
            <div>
              <div class="text-2xl font-bold text-yellow-400">
                {{ stats.avgProcessingTime }}ms
              </div>
              <div class="text-xs text-gray-500 uppercase">
                Avg Time
              </div>
            </div>
          </div>
        </div>

        <!-- Recent Logs (Always Visible) -->
        <Card>
          <div class="flex items-center justify-between mb-4">
            <h3 class="text-lg font-medium">
              Recent Activity
            </h3>
            <Button
              variant="secondary"
              size="sm"
              @click="loadLogs()"
            >
              🔄 Refresh
            </Button>
          </div>

          <div
            v-if="loadingLogs"
            class="text-center py-8 text-gray-500"
          >
            <Spinner />
          </div>

          <div
            v-else-if="logs.length === 0"
            class="text-center py-8 text-gray-500"
          >
            No webhook activity yet
          </div>

          <div
            v-else
            class="space-y-2"
          >
            <div
              v-for="log in logs"
              :key="log.id"
              class="p-4 bg-gray-800 rounded-lg border border-gray-700 hover:border-gray-600 transition-colors"
            >
              <div class="flex items-start justify-between mb-2">
                <div class="flex-1">
                  <div class="flex items-center gap-2 mb-1">
                    <span class="font-medium">{{ log.media_title || 'Unknown' }}</span>
                    <span
                      v-if="log.media_type"
                      class="px-2 py-0.5 bg-blue-900/30 text-blue-400 text-xs rounded-sm"
                    >
                      {{ log.media_type }}
                    </span>
                  </div>
                  <div class="text-sm text-gray-400">
                    {{ log.notification_type || log.event_name }}
                  </div>
                </div>
                <span
                  :class="[
                    'px-2 py-1 rounded-sm text-xs font-medium',
                    log.processing_status === 'completed' ? 'bg-green-900/30 text-green-400' :
                    log.processing_status === 'failed' ? 'bg-red-900/30 text-red-400' :
                    log.processing_status === 'skipped' ? 'bg-yellow-900/30 text-yellow-400' :
                    'bg-gray-900/30 text-gray-400'
                  ]"
                >
                  {{ log.processing_status }}
                </span>
              </div>

              <div class="flex items-center gap-4 text-xs text-gray-500">
                <span>{{ formatDate(log.received_at) }}</span>
                <span v-if="log.routed_to_library">→ {{ log.routed_to_library }}</span>
                <span v-if="log.processing_time_ms">{{ log.processing_time_ms }}ms</span>
              </div>

              <div
                v-if="log.error_message"
                class="mt-2 text-xs text-red-400 bg-red-900/20 p-2 rounded-sm"
              >
                {{ log.error_message }}
              </div>
            </div>

            <!-- Pagination -->
            <div
              v-if="logsData.totalPages > 1"
              class="flex justify-center gap-2 mt-4"
            >
              <Button
                :disabled="logsData.page <= 1"
                variant="secondary"
                size="sm"
                @click="changePage(logsData.page - 1)"
              >
                ← Previous
              </Button>
              <span class="px-4 py-2 text-sm text-gray-400">
                Page {{ logsData.page }} of {{ logsData.totalPages }}
              </span>
              <Button
                :disabled="logsData.page >= logsData.totalPages"
                variant="secondary"
                size="sm"
                @click="changePage(logsData.page + 1)"
              >
                Next →
              </Button>
            </div>
          </div>
        </Card>
      </div>

      <!-- Edit Mode: Full Configuration -->
      <div
        v-else
        class="space-y-6"
      >
        <div class="flex justify-between items-center bg-gray-800 p-4 rounded-lg border border-gray-700">
          <h3 class="text-lg font-medium">
            Configuration
          </h3>
          <div class="flex gap-2">
            <button 
              class="px-4 py-2 text-gray-300 hover:text-white transition-colors"
              @click="isEditing = false"
            >
              Done
            </button>
          </div>
        </div>

        <!-- Enable/Disable -->
        <Card>
          <div class="flex items-center justify-between">
            <div>
              <h3 class="text-lg font-medium">
                Enable Webhook Listener
              </h3>
              <p class="text-sm text-gray-400">
                Toggle the entire webhook processing system
              </p>
            </div>
            <Toggle
              v-model="config.enabled"
              @update:model-value="saveConfig"
            />
          </div>
        </Card>

        <!-- Multi-Source Manager -->
        <Card>
          <div class="flex items-center justify-between mb-4">
            <h3 class="text-lg font-medium">
              Authorized Sources
            </h3>
            <button
              class="px-3 py-1.5 bg-blue-600 hover:bg-blue-500 rounded-lg text-sm font-medium transition-colors"
              @click="showAddSource = true"
            >
              + Add Source
            </button>
          </div>

          <div
            v-if="sources.length === 0"
            class="text-gray-500 text-center py-4 bg-gray-900/30 rounded-lg border border-dashed border-gray-700"
          >
            No sources configured. Webhooks may be rejected.
          </div>

          <div
            v-else
            class="space-y-2"
          >
            <div
              v-for="source in sources"
              :key="source.id"
              :class="[
                'flex items-center justify-between p-3 rounded-lg border transition-colors',
                source.is_primary ? 'bg-blue-900/20 border-blue-700' : 'bg-gray-800 border-gray-700'
              ]"
            >
              <div class="flex items-center gap-3">
                <span class="text-lg">
                  {{ source.webhook_type === 'seer' ? '⭐' : source.webhook_type === 'jellyseerr' ? '🍇' : '🎬' }}
                </span>
                <div>
                  <div class="flex items-center gap-2">
                    <span class="font-medium">{{ source.name || 'Unnamed' }}</span>
                    <span
                      v-if="source.is_primary"
                      class="text-xs bg-blue-600 px-1.5 py-0.5 rounded-sm"
                    >Primary</span>
                    <span 
                      :class="['text-xs px-1.5 py-0.5 rounded-sm', source.enabled ? 'bg-green-900/30 text-green-400' : 'bg-gray-900 text-gray-500']"
                    >
                      {{ source.enabled ? 'Active' : 'Disabled' }}
                    </span>
                  </div>
                  <div class="text-xs text-gray-400">
                    {{ source.webhook_type }}
                  </div>
                </div>
              </div>
              <div class="flex items-center gap-2">
                <button
                  v-if="!source.is_primary"
                  class="px-2 py-1 text-xs bg-gray-700 hover:bg-blue-600 rounded-sm transition-colors"
                  title="Set as primary"
                  @click="setPrimary(source.id)"
                >
                  ★ Set Primary
                </button>
                <button
                  v-if="sources.length > 1"
                  class="px-2 py-1 text-xs bg-gray-700 hover:bg-red-600 rounded-sm transition-colors"
                  title="Delete"
                  @click="deleteSource(source.id)"
                >
                  ✕
                </button>
              </div>
            </div>
          </div>
        </Card>

        <!-- Global Settings Grid -->
        <div class="grid grid-cols-1 md:grid-cols-2 gap-6">
          <!-- Event Processing -->
          <Card>
            <h3 class="text-lg font-medium mb-4">
              Event Rules
            </h3>
            <div class="space-y-3">
              <div class="flex items-center justify-between">
                <div class="text-sm">
                  Pending Requests
                </div>
                <Toggle
                  v-model="config.process_pending"
                  @update:model-value="saveConfig"
                />
              </div>
              <div class="flex items-center justify-between">
                <div class="text-sm">
                  Approved Requests
                </div>
                <Toggle
                  v-model="config.process_approved"
                  @update:model-value="saveConfig"
                />
              </div>
              <div class="flex items-center justify-between">
                <div class="text-sm">
                  Auto-Approved
                </div>
                <Toggle
                  v-model="config.process_auto_approved"
                  @update:model-value="saveConfig"
                />
              </div>
              <div class="flex items-center justify-between">
                <div class="text-sm">
                  Declined Requests
                </div>
                <Toggle
                  v-model="config.process_declined"
                  @update:model-value="saveConfig"
                />
              </div>
              <div class="flex items-center justify-between">
                <div class="text-sm">
                  Include Specials (Season 0)
                </div>
                <Toggle
                  v-model="config.include_specials"
                  @update:model-value="saveConfig"
                />
              </div>
            </div>
          </Card>

          <!-- Notifications & Auth -->
          <div class="space-y-6">
            <Card>
              <h3 class="text-lg font-medium mb-4">
                Notifications
              </h3>
              <div class="space-y-3">
                <div class="flex items-center justify-between">
                  <div class="text-sm">
                    Notify on Receive
                  </div>
                  <Toggle
                    v-model="config.notify_on_receive"
                    @update:model-value="saveConfig"
                  />
                </div>
                <div class="flex items-center justify-between">
                  <div class="text-sm">
                    Notify on Error
                  </div>
                  <Toggle
                    v-model="config.notify_on_error"
                    @update:model-value="saveConfig"
                  />
                </div>
              </div>
            </Card>
          </div>
        </div>

        <div class="flex justify-end pt-4">
          <button 
            class="px-6 py-2 bg-blue-600 hover:bg-blue-500 rounded-lg text-sm font-medium transition-colors"
            @click="isEditing = false"
          >
            Done Configuration
          </button>
        </div>
      </div>

      <!-- Add Source Modal -->
      <div
        v-if="showAddSource"
        class="fixed inset-0 bg-black/50 flex items-center justify-center z-50"
      >
        <div class="bg-gray-800 rounded-lg p-6 w-full max-w-md mx-4 border border-gray-700 shadow-xl">
          <h3 class="text-lg font-medium mb-4">
            Add Webhook Source
          </h3>
          <div class="space-y-4">
            <div>
              <label class="block text-sm font-medium mb-2">Name</label>
              <input
                v-model="newSource.name"
                type="text"
                placeholder="e.g. Plex Overseerr"
                class="w-full px-4 py-2 bg-gray-900 border border-gray-700 rounded-lg focus:ring-2 focus:ring-blue-500"
              >
            </div>
            <div>
              <label class="block text-sm font-medium mb-2">Type</label>
              <select
                v-model="newSource.webhook_type"
                class="w-full px-4 py-2 bg-gray-900 border border-gray-700 rounded-lg focus:ring-2 focus:ring-blue-500"
              >
                <option value="overseerr">
                  Overseerr
                </option>
                <option value="jellyseerr">
                  Jellyseerr
                </option>
                <option value="seer">
                  Seer
                </option>
              </select>
            </div>
          </div>
          <div class="flex gap-3 mt-6">
            <button
              class="flex-1 px-4 py-2 bg-gray-700 hover:bg-gray-600 rounded-lg transition-colors"
              @click="showAddSource = false"
            >
              Cancel
            </button>
            <button
              :disabled="!newSource.name"
              class="flex-1 px-4 py-2 bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors disabled:opacity-50"
              @click="addSource"
            >
              Add Source
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, onMounted } from 'vue'
import api from '@/api'
import { useToast } from '@/stores/toast'
import { Card, Button, Toggle, Spinner } from '@/components/common'
import WebhookAuthorizationHeaderCard from '@/components/settings/WebhookAuthorizationHeaderCard.vue'

const toast = useToast()

const loading = ref(true)
const loadingLogs = ref(false)
const testing = ref(false)
const isEditing = ref(false)

const config = ref({
  enabled: true,
  webhook_type: 'overseerr',
  secret_key: '',
  secret_key_status: null,
  process_pending: true,
  process_approved: true,
  process_auto_approved: true,
  process_declined: false,
  notify_on_receive: true,
  notify_on_error: true,
  include_specials: false
})

// Multi-source management
const sources = ref([])
const showAddSource = ref(false)
const newSource = ref({ name: '', webhook_type: 'overseerr' })

const loadSources = async () => {
  try {
    const response = await api.getWebhookConfigs()
    sources.value = response || []
  } catch (error) {
    console.error('Failed to load sources:', error)
  }
}

const addSource = async () => {
  try {
    await api.createWebhookConfig(newSource.value)
    await loadSources()
    showAddSource.value = false
    newSource.value = { name: '', webhook_type: 'overseerr' }
    toast.success('Source added')
  } catch (error) {
    console.error('Failed to add source:', error)
    toast.error('Failed to add source')
  }
}

const deleteSource = async (id) => {
  if (!confirm('Delete this webhook source?')) return
  try {
    await api.deleteWebhookConfig(id)
    await loadSources()
    toast.success('Source deleted')
  } catch (error) {
    console.error('Failed to delete source:', error)
    toast.error(error.response?.data?.error || 'Failed to delete source')
  }
}

const setPrimary = async (id) => {
  try {
    await api.setPrimaryWebhookConfig(id)
    await loadSources()
    toast.success('Primary source updated')
  } catch (error) {
    console.error('Failed to set primary:', error)
    toast.error('Failed to set primary')
  }
}

const stats = ref(null)
const logsData = ref({ logs: [], page: 1, limit: 20, totalPages: 1 })
const logs = computed(() => logsData.value.logs || [])

// Masked token pattern - matches backend maskToken format
const MASKED_TOKEN_PREFIX = '••••••••'

const isMaskedToken = (token) => {
  return token && token.startsWith(MASKED_TOKEN_PREFIX)
}

const webhookUrl = computed(() => {
  const baseUrl = window.location.origin
  // Universal webhook endpoint - works for all request managers
  let url = `${baseUrl}/api/webhook/request`
  if (config.value.secret_key && !isMaskedToken(config.value.secret_key)) {
    url += `?key=${config.value.secret_key}`
  }
  return url
})

const showSetupHelp = ref(false)

// ... (existing code)

const jsonPayload = `{
  "notification_type": "{{notification_type}}",
  "event": "{{event}}",
  "subject": "{{subject}}",
  "message": "{{message}}",
  "image": "{{image}}",
  "media": {
    "media_type": "{{media_type}}",
    "tmdbId": "{{media_tmdbid}}",
    "tvdbId": "{{media_tvdbid}}",
    "status": "{{media_status}}",
    "status4k": "{{media_status4k}}"
  },
  "request": {
    "request_id": "{{request_id}}",
    "requestedBy_email": "{{requestedBy_email}}",
    "requestedBy_username": "{{requestedBy_username}}",
    "requestedBy_avatar": "{{requestedBy_avatar}}"
  },
  "extra": []
}`

// ... (existing code)


const copyPayload = async () => {
  try {
    await navigator.clipboard.writeText(jsonPayload)
    toast.success('JSON payload copied to clipboard')
  } catch {
    toast.error('Failed to copy payload')
  }
}

onMounted(async () => {
  await Promise.all([
    loadConfig(),
    loadStats(),
    loadLogs(),
    loadSources()
  ])
  loading.value = false
})

const loadConfig = async () => {
  try {
    const response = await api.getWebhookConfig()
    if (response) {
      config.value = response
    }
  } catch (error) {
    console.error('Failed to load webhook config:', error)
    toast.error('Failed to load webhook configuration')
  }
}

const saveConfig = async () => {
  try {
    const response = await api.updateWebhookConfig(config.value)
    config.value = response.data
    toast.success('Webhook configuration saved')
  } catch (error) {
    console.error('Failed to save config:', error)
    toast.error('Failed to save configuration')
  }
}

const copyUrl = async () => {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(webhookUrl.value)
      toast.success('Webhook URL copied to clipboard')
      return
    }

    const textArea = document.createElement('textarea')
    textArea.value = webhookUrl.value
    textArea.style.position = 'fixed'
    textArea.style.left = '-9999px'
    document.body.appendChild(textArea)
    textArea.focus()
    textArea.select()
    document.execCommand('copy')
    document.body.removeChild(textArea)
    toast.success('Webhook URL copied to clipboard')
  } catch (error) {
    console.error('Failed to copy URL:', error)
    toast.error('Failed to copy URL')
  }
}

const handleSecretUpdated = (maskedSecretKey) => {
  config.value.secret_key = maskedSecretKey
  config.value.secret_key_status = 'available'
}

const handleSecretStatusUpdated = (secretStatus) => {
  config.value.secret_key_status = secretStatus
}

const loadStats = async () => {
  try {
    const response = await api.getWebhookStats()
    stats.value = response
  } catch (error) {
    console.error('Failed to load stats:', error)
  }
}

const loadLogs = async (page = 1) => {
  loadingLogs.value = true
  try {
    const response = await api.getWebhookLogs({ 
      page, 
      limit: logsData.value.limit 
    })
    logsData.value = response
  } catch (error) {
    console.error('Failed to load logs:', error)
    toast.error('Failed to load webhook logs')
  } finally {
    loadingLogs.value = false
  }
}

const changePage = (page) => {
  loadLogs(page)
}

const testWebhook = async () => {
  testing.value = true
  try {
    await api.testWebhook()
    toast.success('Test webhook sent successfully')
    // Reload logs and stats to show the test
    await Promise.all([loadLogs(), loadStats()])
  } catch (error) {
    console.error('Failed to send test webhook:', error)
    toast.error('Failed to send test webhook: ' + (error.response?.data?.error || error.message))
  } finally {
    testing.value = false
  }
}

const formatDate = (dateString) => {
  if (!dateString) return 'N/A'
  const date = new Date(dateString)
  return date.toLocaleString()
}
</script>
