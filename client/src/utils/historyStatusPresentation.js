/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

// Operator labels for History record states. Raw status strings are never shown.
export const HISTORY_STATUS_LABELS = Object.freeze({
  completed: 'Completed',
  routed: 'Added to library',
  verified: 'Verified',
  corrected: 'Corrected',
  needs_decision: 'Needs decision',
  retry_scheduled: 'Retry scheduled',
  rerun_requested: 'Re-run requested',
  rerun_no_result: 'Re-run found nothing to record',
  rerun_not_linked: 'Re-run finished; result not linked',
  replaced: 'Replaced by newer record',
  reclassified: 'Reclassified',
  failed: 'Did not finish',
  unknown: 'Status unavailable',
})

const FINAL_STATUSES = new Set(['completed', 'routed', 'verified', 'corrected'])
const ATTENTION_STATES = new Set(['needs_decision', 'retry_scheduled'])
const INFO_STATES = new Set(['rerun_requested', 'rerun_no_result', 'rerun_not_linked', 'replaced'])

// Lifecycle events carry the stored status, so they map through this table instead.
const EVENT_STATUS_STATES = Object.freeze({
  completed: 'completed',
  routed: 'routed',
  verified: 'verified',
  corrected: 'corrected',
  awaiting_decision: 'needs_decision',
  pending_retry: 'retry_scheduled',
  reclassified: 'reclassified',
  failed: 'failed',
})

const ownLabel = stateId => typeof stateId === 'string' && Object.hasOwn(HISTORY_STATUS_LABELS, stateId)

export function historyStatusLabel(stateId) {
  return ownLabel(stateId) ? HISTORY_STATUS_LABELS[stateId] : HISTORY_STATUS_LABELS.unknown
}

export function historyStatusVariant(stateId) {
  if (FINAL_STATUSES.has(stateId)) return 'success'
  if (ATTENTION_STATES.has(stateId)) return 'warning'
  if (stateId === 'failed') return 'error'
  if (INFO_STATES.has(stateId)) return 'info'
  return 'default'
}

export function historyEventStateId(status) {
  return typeof status === 'string' && Object.hasOwn(EVENT_STATUS_STATES, status)
    ? EVENT_STATUS_STATES[status]
    : 'unknown'
}

export function historyEventStatusLabel(status) {
  return historyStatusLabel(historyEventStateId(status))
}

export function isFinalHistoryStatus(status) {
  return FINAL_STATUSES.has(status)
}

/** The server summary's state, or the stored status mapped the same way when the summary is absent. */
export function historyRecordStateId(record) {
  const stateId = record?.status_summary?.state_id
  return ownLabel(stateId) ? stateId : historyEventStateId(record?.status)
}
