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

import { apiClient, getDataRequest } from './core'

export function getGeneralSettings() {
  return getDataRequest('/settings')
}

export function updateGeneralSettings(data) {
  return apiClient.put('/settings', data)
}

/** { enabled, held_back_count, held_back_window_days } */
export function getPlacementConfirmation() {
  return getDataRequest('/settings/placement-confirmation')
}

export function updatePlacementConfirmation(enabled) {
  return apiClient.put('/settings/placement-confirmation', { enabled })
}

/** { enabled, include_supporting, in_ai_prompts } */
export function getContentCategorySettings() {
  return getDataRequest('/settings/content-categories')
}

/** Changes only the fields that are given. */
export function updateContentCategorySettings(changes) {
  return apiClient.put('/settings/content-categories', changes)
}

/** { libraries, evidence, requests, last_evaluation } */
export function getContentCategoryReport() {
  return getDataRequest('/settings/content-categories/report')
}

const settingsGeneralApi = {
  getGeneralSettings,
  updateGeneralSettings,
  getPlacementConfirmation,
  updatePlacementConfirmation,
  getContentCategorySettings,
  updateContentCategorySettings,
  getContentCategoryReport,
}

export default settingsGeneralApi
