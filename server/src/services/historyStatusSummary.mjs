/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
// Fixed status projection for one History row. Returns state IDs and exact IDs only, never
// free text; the client owns every operator label.
import { normalizeDatabaseBigintId } from './databaseIntegerValues.mjs';
import { hasEndedRetryTaskMarker, PENDING_STATUS_REPAIR_VERSION } from './classificationRetryEligibility.mjs';

export const HISTORY_STATUS_STATE_IDS = Object.freeze([
  'completed', 'routed', 'verified', 'corrected', 'needs_decision', 'retry_scheduled',
  'rerun_requested', 'replaced', 'reclassified', 'failed', 'unknown',
]);

const FINAL_STATUSES = new Set(['completed', 'routed', 'verified', 'corrected']);
const OPEN_STATUS_STATES = Object.freeze({ awaiting_decision: 'needs_decision', pending_retry: 'retry_scheduled' });
const plainObject = value => value && typeof value === 'object' && !Array.isArray(value) ? value : null;

function replacementClassificationId(metadata, link) {
  const lifecycle = plainObject(metadata?.pending_decision_lifecycle);
  const repair = plainObject(metadata?.pending_status_repair);
  const candidates = [
    link?.replacement_classification_id,
    lifecycle?.state === 'superseded' ? lifecycle.superseded_by_classification_id : null,
    repair?.version === PENDING_STATUS_REPAIR_VERSION && repair.rule === 'superseded'
      ? repair.successor_classification_id : null,
  ];
  for (const candidate of candidates) {
    const id = normalizeDatabaseBigintId(candidate);
    if (id !== null) return id;
  }
  return null;
}

/** @returns {{state_id: string, final: boolean, retry_task_id: number|string|null, replacement_classification_id: number|string|null}} */
export function projectHistoryStatusSummary(row) {
  const summary = (stateId, extra = {}) => ({
    state_id: stateId, final: FINAL_STATUSES.has(stateId), retry_task_id: null,
    replacement_classification_id: null, ...extra,
  });
  const status = row?.status;
  if (FINAL_STATUSES.has(status)) return summary(status);
  if (Object.hasOwn(OPEN_STATUS_STATES, status)) return summary(OPEN_STATUS_STATES[status]);

  const metadata = plainObject(row?.metadata);
  const link = plainObject(plainObject(metadata?.classification_details)?.outcome_link);
  if (status === 'reclassified') {
    const replacementId = replacementClassificationId(metadata, link);
    if (replacementId !== null || row.clarification_status === 'superseded') {
      return summary('replaced', { replacement_classification_id: replacementId });
    }
    if (link?.type === 'retried') {
      return summary('rerun_requested', { retry_task_id: normalizeDatabaseBigintId(link.replacement_task_id) });
    }
    return summary('reclassified');
  }
  if (status === 'failed') {
    const taskId = hasEndedRetryTaskMarker(row)
      ? normalizeDatabaseBigintId(plainObject(metadata?.retry_task_outcome)?.task_id) : null;
    return summary('failed', { retry_task_id: taskId });
  }
  return summary('unknown');
}
