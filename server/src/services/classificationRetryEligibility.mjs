/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

import { AUTOMATIC_RECOVERY_TASK_SOURCE, isAutomaticRecoveryDue } from './automaticClassificationRecoveryPolicy.mjs';
import { canonicalDatabaseBigintId } from './databaseIntegerValues.mjs';

export const MANUAL_RETRY_TASK_SOURCE = 'manual_retry';
export const SCHEDULER_RETRY_TASK_SOURCE = 'retry_queue';
export const STALE_DECISION_RERUN_TASK_SOURCE = 'stale_decision_rerun';
export const RETRY_TASK_ENDED_REASON_CODE = 'retry_task_ended';
export const LEGACY_PENDING_UNRESOLVED_REASON_CODE = 'legacy_pending_unresolved';
export const PENDING_STATUS_REPAIR_VERSION = 'classification.pending_status_repair.v1';
/** Audit note on a re-run's source row: how its finished task was settled. */
export const RETRY_TASK_RESOLUTION_VERSION = 'classification.retry_task_resolution.v1';

const RETRY_TASK_OUTCOME_STATES = new Set(['failed', 'cancelled', 'dismissed']);
const plainObject = value => value && typeof value === 'object' && !Array.isArray(value) ? value : null;

function hasValidBudget(row) {
  return Number.isSafeInteger(row?.retry_count) && row.retry_count >= 0 &&
    Number.isSafeInteger(row?.max_retries) && row.max_retries > 0;
}

// This method is produced by the pre-route AI failure path with no destination.
// Do not infer recoverability from arbitrary error text or provider metadata.
export function getExhaustedRetryRecovery(row) {
  if (row?.status !== 'failed' || row.method !== 'queued_for_retry' ||
      row.library_id !== null || row.retry_after !== null || !hasValidBudget(row) ||
      row.retry_count < row.max_retries) return null;

  return { eligible: true, reasonCode: 'retry_exhausted' };
}

// A History row reopened because the task created from it ended without a result.
// Manual only: automatic recovery keeps accepting just the exhausted AI shape.
export function getEndedRetryTaskRecovery(row) {
  const metadata = plainObject(row?.metadata);
  const ended = plainObject(metadata?.retry_task_outcome);
  const link = plainObject(plainObject(metadata?.classification_details)?.outcome_link);
  if (row?.status !== 'failed' || !ended || !RETRY_TASK_OUTCOME_STATES.has(ended.state) ||
      link?.type !== 'retried' || link.replacement_classification_id != null ||
      !hasEndedRetryTaskMarker(row)) return null;
  return { eligible: true, reasonCode: RETRY_TASK_ENDED_REASON_CODE };
}

// The retry handoff removes the marker, so a match means the current handoff's task ended.
// Matches the automatic recovery selection SQL; any match keeps the row out of automatic recovery.
export function hasEndedRetryTaskMarker(row) {
  const metadata = plainObject(row?.metadata);
  const taskId = canonicalDatabaseBigintId(plainObject(metadata?.retry_task_outcome)?.task_id);
  const link = plainObject(plainObject(metadata?.classification_details)?.outcome_link);
  return taskId !== null && canonicalDatabaseBigintId(link?.replacement_task_id) === taskId;
}

/** Rows repaired from the retired waiting status are for an operator, never automatic recovery. */
export function hasPendingStatusRepair(row) {
  const metadata = plainObject(row?.metadata);
  return metadata !== null && Object.hasOwn(metadata, 'pending_status_repair');
}

const LEGACY_PENDING_RECOVERY_RULES = new Set(['outcome_unknown', 'task_ended']);

// A failed row an earlier version left waiting, when no ended-task recovery describes it (an
// ended task whose inherited link already names a replacement). Manual only. A retried link
// written after the repair belongs to a History Retry; its terminal propagation describes the row.
export function getLegacyPendingRecovery(row) {
  const metadata = plainObject(row?.metadata);
  const repair = plainObject(metadata?.pending_status_repair);
  const link = plainObject(plainObject(metadata?.classification_details)?.outcome_link);
  if (row?.status !== 'failed' || repair?.version !== PENDING_STATUS_REPAIR_VERSION ||
      !LEGACY_PENDING_RECOVERY_RULES.has(repair.rule)) return null;
  const retriedAfterRepair = link?.type === 'retried' &&
    Date.parse(link.updated_at) > Date.parse(repair.repaired_at);
  return retriedAfterRepair ? null : { eligible: true, reasonCode: LEGACY_PENDING_UNRESOLVED_REASON_CODE };
}

/** Operator-facing recovery projection; a reopened row is described by its ended task. */
export const getRetryRecovery = row =>
  getEndedRetryTaskRecovery(row) ?? getLegacyPendingRecovery(row) ?? getExhaustedRetryRecovery(row);

export function getClassificationRetryEligibility(row, taskSource = MANUAL_RETRY_TASK_SOURCE) {
  if (taskSource === AUTOMATIC_RECOVERY_TASK_SOURCE) {
    const eligible = getExhaustedRetryRecovery(row) !== null && !hasEndedRetryTaskMarker(row) &&
      !hasPendingStatusRepair(row) && isAutomaticRecoveryDue(row);
    return { eligible, reasonCode: eligible ? null : 'automatic_recovery_ineligible' };
  }
  if (taskSource === SCHEDULER_RETRY_TASK_SOURCE) {
    if (row?.status !== 'pending_retry') return { eligible: false, reasonCode: 'status_ineligible' };
    if (!hasValidBudget(row) || row.retry_count >= row.max_retries) {
      return { eligible: false, reasonCode: 'retry_budget_exhausted' };
    }
    return { eligible: true, reasonCode: null };
  }
  if (taskSource === STALE_DECISION_RERUN_TASK_SOURCE) {
    // Age and once-per-item are re-checked by the stale repository under the row lock.
    const metadata = row?.metadata == null ? {} : plainObject(row.metadata);
    const eligible = row?.status === 'awaiting_decision' && metadata !== null &&
      !Object.hasOwn(metadata, 'stale_cleanup');
    return { eligible, reasonCode: eligible ? null : 'status_ineligible' };
  }

  const eligible = row?.status === 'awaiting_decision' || row?.status === 'pending_retry' ||
    (taskSource === MANUAL_RETRY_TASK_SOURCE && getRetryRecovery(row) !== null);
  return { eligible, reasonCode: eligible ? null : 'status_ineligible' };
}
