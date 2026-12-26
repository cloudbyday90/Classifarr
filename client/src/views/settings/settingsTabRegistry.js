/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 */

import { defineAsyncComponent } from 'vue'

import AI from './AI.vue'
import Backup from './Backup.vue'
import Confidence from './Confidence.vue'
import Discord from './Discord.vue'
import General from './General.vue'
import Libraries from './Libraries.vue'
import Logs from './Logs.vue'
import MediaServer from './MediaServer.vue'
import OMDb from './OMDb.vue'
import Profile from './Profile.vue'
import Queue from './Queue.vue'
import Radarr from './Radarr.vue'
import RatingNormalization from './RatingNormalization.vue'
import Scheduler from './Scheduler.vue'
import Security from './Security.vue'
import Sonarr from './Sonarr.vue'
import SSL from './SSL.vue'
import TMDB from './TMDB.vue'
import WebSearchProviders from './WebSearchProviders.vue'
import Webhooks from './Webhooks.vue'

const RAGSettings = defineAsyncComponent({
  loader: () => import('../RAGSettings.vue'),
  suspensible: false,
})

export const settingsGroups = [
  {
    name: 'General',
    tabs: [
      { id: 'general', label: 'General', icon: '⚙️', component: General },
      { id: 'scheduler', label: 'Scheduler', icon: '🕐', component: Scheduler },
      { id: 'queue', label: 'Queue', icon: '📋', component: Queue },
    ],
  },
  {
    name: 'Connections',
    tabs: [
      { id: 'mediaserver', label: 'Media Server', icon: '🖥️', component: MediaServer },
      { id: 'radarr', label: 'Radarr', icon: '🎬', component: Radarr },
      { id: 'sonarr', label: 'Sonarr', icon: '📺', component: Sonarr },
    ],
  },
  {
    name: 'Metadata',
    tabs: [
      { id: 'tmdb', label: 'TMDB', icon: '🎞️', component: TMDB },
      { id: 'omdb', label: 'OMDb', icon: '🎬', component: OMDb },
      { id: 'web-search', label: 'Web Search', icon: '🔍', component: WebSearchProviders, aliases: ['tavily'] },
      { id: 'rating-normalization', label: 'Rating Normalization', icon: '⭐', component: RatingNormalization },
    ],
  },
  {
    name: 'Classification',
    tabs: [
      { id: 'ai', label: 'AI', icon: '🤖', component: AI },
      { id: 'confidence', label: 'Confidence', icon: '📊', component: Confidence },
      { id: 'libraries', label: 'Libraries', icon: '📚', component: Libraries },
      { id: 'rag', label: 'RAG & Embeddings', icon: '🧠', component: RAGSettings },
    ],
  },
  {
    name: 'Notifications',
    tabs: [
      { id: 'discord', label: 'Discord', icon: '💬', component: Discord },
      { id: 'webhooks', label: 'Webhooks', icon: '🔗', component: Webhooks },
    ],
  },
  {
    name: 'System',
    tabs: [
      { id: 'profile', label: 'Profile', icon: '👤', component: Profile },
      { id: 'security', label: 'Security', icon: '🔑', component: Security },
      { id: 'backup', label: 'Backup', icon: '💾', component: Backup },
      { id: 'ssl', label: 'SSL/HTTPS', icon: '🔒', component: SSL },
      { id: 'logs', label: 'Logs', icon: '📝', component: Logs },
    ],
  },
]

const settingsTabs = settingsGroups.flatMap((group) => group.tabs)
const settingsTabMap = new Map()
settingsTabs.forEach((tab) => {
  settingsTabMap.set(tab.id, tab)
  const aliases = tab.aliases || []
  aliases.forEach((alias) => settingsTabMap.set(alias, tab))
})

export function hasSettingsTab(tabId) {
  return settingsTabMap.has(tabId)
}

export function resolveSettingsTabId(tabId) {
  return settingsTabMap.get(tabId)?.id || null
}

export function resolveSettingsTabComponent(tabId) {
  return settingsTabMap.get(tabId)?.component
}
