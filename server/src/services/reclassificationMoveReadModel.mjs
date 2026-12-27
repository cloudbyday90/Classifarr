/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { givenUpMoveSql } from './reclassificationMoveRepository.mjs';

const GIVEN_UP = givenUpMoveSql('move');

// Static SQL fragments only; do not interpolate request values or the private plan. The one part of the plan that is
// shown says what was seen when the move was given up.
export const moveRecoveryJsonSql = `jsonb_build_object(
  'operationId', move.id, 'state', CASE WHEN ${GIVEN_UP} THEN 'given_up' ELSE move.state END, 'reasonCode', move.reason_code,
  'givenUp', CASE WHEN ${GIVEN_UP} THEN jsonb_build_object('stateBefore', move.plan->'givenUp'->>'stateBefore',
    'observed', move.plan->'givenUp'->'observed') END,
  'nextAttemptAt', CASE WHEN move.state IN ('moving', 'files_verified') THEN move.next_attempt_at END,
  'updatedAt', move.updated_at, 'completedAt', move.completed_at)`;

export const historyMoveRecoverySql = `(SELECT ${moveRecoveryJsonSql}
  FROM reclassification_move_operations move WHERE move.classification_id = ch.id
  ORDER BY (move.state <> 'completed') DESC, move.created_at DESC, move.id DESC LIMIT 1)`;
