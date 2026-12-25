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
import { canonicalClassificationHistoryId } from '@/utils/classificationHistoryId'

export function classify(data) {
  return apiClient.post('/classification/classify', data)
}

export function getHistory(params) {
  // Each history row may include a safe move_recovery summary, separate from confidence.
  // Rows include server-derived retry_recovery (null unless exhaustion recovery is eligible).
  // Rows include status_summary: { state_id, final, retry_task_id, replacement_classification_id }.
  return getDataRequest('/classification/history', { params })
}

export function getHistoryMethods() {
  // { methods: [{ value, label }] }: the server's own list, for the History filter and labels.
  return getDataRequest('/classification/history-methods')
}

export function getClassificationHistoryItem(classificationId) {
  // One History row with the same status_summary and retry_recovery projection as the list.
  const id = canonicalClassificationHistoryId(classificationId)
  if (!id) return Promise.reject(new TypeError('Invalid classification id'))
  return getDataRequest(`/classification/history/${id}`)
}

export function submitCorrection(data) {
  // Keep classification_id as a safe number or an exact decimal string through PostgreSQL BIGINT.
  return apiClient.post('/classification/corrections', data)
}

export function getStats() {
  return getDataRequest('/classification/stats')
}

export function getClassificationProfile(classificationId) {
  const id = canonicalClassificationHistoryId(classificationId)
  if (!id) return Promise.reject(new TypeError('Invalid classification id'))
  return getDataRequest(`/classification/history/${id}/profile`)
}

export function getClassificationProgress() {
  return getDataRequest('/classification/progress')
}

export function getSecondPassEvaluation(days = 30) {
  return getDataRequest('/classification/second-pass-evaluation', {
    params: { days },
  })
}

export function getLiveFeed(limit = 50) {
  return getDataRequest('/classification/live-feed', { params: { limit } })
}

export function getPendingClassifications() {
  // Nested cards retain their actual v1/v2 version; presentation utilities validate their semantics.
  // A question contract's History ID can be a safe number or an exact decimal string.
  // Primary read failures reject. An empty items array represents a successful read.
  // automatic_rerun is the saved result of the daily automatic re-run, or null when unavailable.
  // rerun_result_check is the saved result of the daily re-run result check, or null when unavailable.
  return getDataRequest('/classification/pending')
}

export function getPendingClassificationCount() {
  return getDataRequest('/classification/pending/count')
}

/** Dry-run records carry classificationId as a safe number, exact decimal string, or null. */
export function getPendingQuestionCleanupInventory() {
  return getDataRequest('/classification/pending-cleanup/inventory')
}

export function getHistoricRouteSafetyRefreshInventory(params = {}) {
  return getDataRequest('/classification/pending/route-safety-refresh-inventory', { params })
}

export function executeHistoricRouteSafetyRefresh(classificationIds) {
  // Forward at most 50 unique safe numbers or canonical BIGINT decimal strings.
  return apiClient.post('/classification/pending/route-safety-refresh/retry', { classificationIds })
}

export function getHistoricRouteSafetyRefreshReceipt(retryReceipt) {
  return getDataRequest(
    `/classification/pending/route-safety-refresh/receipts/${encodeURIComponent(retryReceipt)}`,
  )
}

export function getHistoricRouteSafetyRefreshRecentReceipt() {
  return getDataRequest('/classification/pending/route-safety-refresh/receipts/recent')
}

export function resolvePendingClassification(classificationId, payload) {
  // The answer builder sends a positive INTEGER destination when required.
  // The response keeps safe IDs numeric and returns larger IDs as decimal strings.
  const id = canonicalClassificationHistoryId(classificationId)
  if (!id) return Promise.reject(new TypeError('Invalid classification id'))

  return apiClient.post(`/classification/pending/${id}/resolve`, payload)
}

export function rememberResolvedExactItem(classificationId) {
  return apiClient.post(`/classification/history/${classificationId}/exact-item-memory`)
}

export function retryClassifications(classificationIds, options = {}) {
  // Forward safe integer numbers and canonical BIGINT decimal strings unchanged.
  // HTTP success is not queue success: inspect the per-item results[].queued flag.
  return apiClient.post('/classification/retry', { classificationIds, options })
}

const classificationOperationsApi = {
  classify,
  getHistory,
  getHistoryMethods,
  getClassificationHistoryItem,
  submitCorrection,
  getStats,
  getClassificationProfile,
  getClassificationProgress,
  getSecondPassEvaluation,
  getLiveFeed,
  getPendingClassifications,
  getPendingClassificationCount,
  getPendingQuestionCleanupInventory,
  getHistoricRouteSafetyRefreshInventory,
  executeHistoricRouteSafetyRefresh,
  getHistoricRouteSafetyRefreshReceipt,
  getHistoricRouteSafetyRefreshRecentReceipt,
  resolvePendingClassification,
  rememberResolvedExactItem,
  retryClassifications,
}

export default classificationOperationsApi
