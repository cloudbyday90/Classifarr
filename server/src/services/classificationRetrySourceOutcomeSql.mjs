/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
// A task created from a History row decides that row's open state when the task ends. In the same
// statement as the task change: link the record the task saved, record that it saved none, reopen
// the row, or record that its result cannot be matched. Reviving the task restores the hand-off.
// Fixed module-owned SQL: callers compose these constants at module scope, never with input.
import { RETRY_TASK_RESOLUTION_VERSION } from './classificationRetryEligibility.mjs';
import { savedDecisionKeySql, sharesQuestionSql } from './pendingDecisionIdentitySql.mjs';

export const RETRY_TASK_OUTCOME_VERSION = 'classification.retry_task_outcome.v1';
export const RETRY_TASK_REOPEN_REASONS = Object.freeze({
  cancelled: 'The classification task for this item was cancelled before it saved a result.',
  dismissed: 'The failed classification task for this item was dismissed before it saved a result.',
  failed: 'The classification task for this item stopped before it saved a result.',
});
export const RETRY_NO_RECORD_REASON = 'The re-run finished without saving a new record for this item.';
export const RETRY_NOT_LINKED_REASON = 'The re-run ended, but its result could not be matched to a record.';

/** Composed into a RETURNING list for updated/deleted failed tasks; never exposes free text. */
export const FAILED_TASK_ENDED_CODE_SQL =
  "CASE WHEN error_message ~ '^task_[a-z0-9_]{1,100}$' THEN error_message ELSE 'task_processing_failed' END";

const MAX_SAFE_ID = '9007199254740991';
const MAX_BIGINT_ID = '9223372036854775807';
/** Exact positive BIGINT from text or NULL; the cast runs only after the shape checks pass. */
const exactBigint = text => `CASE WHEN octet_length(${text}) BETWEEN 1 AND 19 THEN CASE
      WHEN ${text} COLLATE "C" ~ '^[1-9][0-9]{0,18}$'
        AND (octet_length(${text}) < 19 OR ${text} COLLATE "C" <= '${MAX_BIGINT_ID}')
      THEN (${text})::bigint END END`;

export const RETRY_HANDOFF_TASK_TEXT_SQL =
  "history.metadata #>> '{classification_details,outcome_link,replacement_task_id}'";
export const RETRY_HANDOFF_TASK_ID_SQL = exactBigint(`(${RETRY_HANDOFF_TASK_TEXT_SQL})`);
// Exactly the predicate of idx_classification_history_retry_handoff_task (without the alias).
export const OPEN_RETRY_HANDOFF_SQL = `history.status = 'reclassified'
      AND history.metadata #>> '{classification_details,outcome_link,type}' = 'retried'
      AND COALESCE(history.metadata #> '{classification_details,outcome_link,replacement_classification_id}', 'null'::jsonb) = 'null'::jsonb`;
const OPEN_SOURCE_SQL = `${OPEN_RETRY_HANDOFF_SQL}
      AND jsonb_typeof(history.metadata) = 'object'
      AND jsonb_typeof(history.metadata #> '{classification_details,outcome_link}') = 'object'`;
const settledFor = taskIdText =>
  `COALESCE(history.metadata #>> '{retry_task_resolution,task_id}' = ${taskIdText}, false)`;

const LOOKUPS = Object.freeze({
  // Task completion and terminal propagation follow the typed column.
  typed: 'history.id = e.source_classification_id',
  // Removal and the daily check also reach tasks created before the column existed.
  anchored: `${RETRY_HANDOFF_TASK_TEXT_SQL} = e.task_id::text
        AND (e.source_classification_id IS NULL OR history.id = e.source_classification_id)`,
  // The daily check: the anchored lookup limited to the source rows it selected, passed as $3.
  selected: `${RETRY_HANDOFF_TASK_TEXT_SQL} = e.task_id::text
        AND (e.source_classification_id IS NULL OR history.id = e.source_classification_id)
        AND history.id = ANY($3::bigint[])`,
});

const CLOCK_CTE = `retry_end_clock AS (
    SELECT to_jsonb(to_char(statement_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) AS iso
  )`;

const sourcesCte = lookup => `retry_end_sources AS MATERIALIZED (
    SELECT e.task_id, e.task_state, e.reopen_state, e.ended_code, e.resolution_mode, e.resolved_by,
      history.id AS source_id, history.media_type, history.tmdb_id, history.pending_identity_key,
      ${settledFor('e.task_id::text')} AS settled_for_task,
      CASE WHEN jsonb_typeof(e.task_result) = 'object'
        THEN ${exactBigint("(e.task_result ->> 'classification_id')")} END AS result_id,
      COALESCE(jsonb_typeof(e.task_result) = 'object'
        AND e.task_result -> 'skipped' = 'true'::jsonb
        AND e.task_result ->> 'reason' = 'unsupported_media_type'
        AND COALESCE(e.task_result -> 'classification_id', 'null'::jsonb) = 'null'::jsonb, false) AS skipped_result,
      e.routing_classification_id, receipt.classification_id AS receipt_id,
      COALESCE(e.task_created_at, receipt.queued_at AT TIME ZONE current_setting('TimeZone')) AS handoff_at
    FROM retry_task_ends e
    JOIN classification_history history ON ${LOOKUPS[lookup]}
    LEFT JOIN classification_intake_receipts receipt ON receipt.queue_task_id = e.task_id
    WHERE e.task_type = 'classification'
      AND ${OPEN_SOURCE_SQL}
      AND ${RETRY_HANDOFF_TASK_TEXT_SQL} = e.task_id::text
  )`;

// The first evidence present decides; a weaker source never overrides it.
const EVIDENCE_CTE = `retry_end_evidence AS MATERIALIZED (
    SELECT s.*,
      CASE WHEN s.result_id IS NOT NULL THEN 'task_result'
        WHEN s.routing_classification_id IS NOT NULL THEN 'task_routing'
        WHEN s.receipt_id IS NOT NULL THEN 'intake_receipt' END AS evidence,
      COALESCE(s.result_id, s.routing_classification_id, s.receipt_id) AS evidence_id
    FROM retry_end_sources s
  )`;

const PLANS_CTE = `retry_end_plans AS MATERIALIZED (
    SELECT ev.*, replacement.id AS replacement_id,
      CASE WHEN replacement.id IS NULL THEN NULL
        WHEN replacement.id <= ${MAX_SAFE_ID} THEN to_jsonb(replacement.id)
        ELSE to_jsonb(replacement.id::text) END AS replacement_json,
      CASE
        WHEN replacement.id IS NOT NULL THEN 'linked'
        WHEN ev.resolution_mode IN ('complete', 'settle') AND ev.task_state = 'completed'
          AND ev.evidence IS NULL AND ev.skipped_result AND NOT ev.settled_for_task THEN 'no_record'
        WHEN ev.resolution_mode IN ('end', 'settle') AND ev.reopen_state IS NOT NULL
          AND NOT (ev.tmdb_id > 0 AND EXISTS (SELECT 1 FROM classification_history newer
            WHERE newer.tmdb_id = ev.tmdb_id AND newer.media_type = ev.media_type
              AND ${sharesQuestionSql(savedDecisionKeySql('newer'), 'ev.pending_identity_key')}
              AND newer.id <> ev.source_id AND newer.created_at >= ev.handoff_at))
          AND NOT (COALESCE(ev.tmdb_id, 0) <= 0 AND ev.pending_identity_key IS NOT NULL
            AND EXISTS (SELECT 1 FROM classification_history newer
              WHERE newer.pending_identity_key = ev.pending_identity_key
                AND newer.id <> ev.source_id AND newer.created_at >= ev.handoff_at)) THEN 'reopened'
        WHEN ev.resolution_mode = 'settle' AND NOT ev.settled_for_task THEN 'not_linked'
      END AS outcome
    FROM retry_end_evidence ev
    LEFT JOIN classification_history replacement
      ON replacement.id = ev.evidence_id
     AND replacement.id <> ev.source_id
     AND replacement.media_type = ev.media_type
     AND CASE WHEN ev.tmdb_id > 0 THEN replacement.tmdb_id = ev.tmdb_id
       WHEN ev.pending_identity_key IS NOT NULL THEN replacement.pending_identity_key = ev.pending_identity_key
       ELSE true END
     AND replacement.created_at >= ev.handoff_at
  )`;

// Completion and the daily check never wait on a History row; a busy row is settled later.
// NO KEY UPDATE is the lock the UPDATE itself takes, so a foreign-key check's KEY SHARE never
// makes the row look busy.
const LOCKS_CTE = `retry_end_locks AS MATERIALIZED (
    SELECT history.id FROM classification_history history
    JOIN retry_end_plans p ON p.source_id = history.id
    WHERE p.outcome IS NOT NULL
    FOR NO KEY UPDATE OF history SKIP LOCKED
  )`;

const RESOLUTION_SQL = `jsonb_build_object(
          'version', '${RETRY_TASK_RESOLUTION_VERSION}', 'task_id', p.task_id::text, 'outcome', p.outcome,
          'task_state', p.task_state,
          'evidence', CASE WHEN p.outcome = 'no_record' THEN 'task_result' ELSE p.evidence END,
          'replacement_classification_id', p.replacement_json,
          'reason_code', CASE p.outcome WHEN 'no_record' THEN 'task_completed_without_result'
            WHEN 'not_linked' THEN CASE WHEN p.evidence IS NULL THEN 'task_result_unavailable'
              ELSE 'replacement_check_failed' END END,
          'resolved_by', p.resolved_by, 'resolved_at', clock.iso)
        || CASE WHEN jsonb_typeof(history.metadata -> 'retry_task_resolution') = 'object'
            AND history.metadata #>> '{retry_task_resolution,task_id}' = p.task_id::text
          THEN jsonb_build_object('previous', (history.metadata -> 'retry_task_resolution') - 'previous')
          ELSE '{}'::jsonb END`;

const PATH = "history.metadata #> '{classification_details,outcome_path}'";
const TRANSITIONS = "history.metadata #> '{classification_details,outcome_path,transitions}'";
const LAST = `((${TRANSITIONS}) -> -1)`;
const LINK_PATCH = "jsonb_build_object('replacement_classification_id', p.replacement_json, 'updated_at', clock.iso)";
// While outcome_link.type is 'retried' the hand-off's transition is the last one (recordOutcome
// appends only for a new type, which would also replace outcome_link.type). Require it anyway.
const PATH_MATCHES = `CASE WHEN jsonb_typeof(${PATH}) = 'object' AND jsonb_typeof(${TRANSITIONS}) = 'array'
        THEN CASE WHEN jsonb_typeof(${LAST}) = 'object'
          THEN COALESCE(${LAST} ->> 'type' = 'retried' AND ${LAST} ->> 'replacement_task_id' = p.task_id::text, false)
          ELSE false END
        ELSE false END`;
const NEW_LAST = `(${LAST} || ${LINK_PATCH})`;
// The patch recordOutcome writes for {replacement_classification_id}, computed from the locked row.
const LINKED_METADATA_SQL = `history.metadata || jsonb_build_object(
          'classification_details', (history.metadata -> 'classification_details')
            || jsonb_build_object('outcome_link', (history.metadata #> '{classification_details,outcome_link}') || ${LINK_PATCH})
            || CASE WHEN ${PATH_MATCHES} THEN
                jsonb_build_object('outcome_path', (${PATH}) || jsonb_build_object(
                    'transitions', jsonb_set(${TRANSITIONS}, '{-1}', ${NEW_LAST}, false),
                    'latest_outcome', ${NEW_LAST},
                    'latest_updated_at', clock.iso)
                  || CASE WHEN jsonb_array_length(${TRANSITIONS}) = 1
                    THEN jsonb_build_object('first_outcome', ${NEW_LAST}) ELSE '{}'::jsonb END)
                || CASE WHEN jsonb_typeof(history.metadata #> '{classification_details,rag_loop_summary}') = 'object'
                  THEN jsonb_build_object('rag_loop_summary',
                    (history.metadata #> '{classification_details,rag_loop_summary}')
                      || jsonb_build_object('linked_outcome_updated_at', clock.iso))
                  ELSE '{}'::jsonb END
              ELSE '{}'::jsonb END,
          'retry_task_resolution', ${RESOLUTION_SQL})`;

const updateFences = skipLocked => `history.id = p.source_id${skipLocked ? `
      AND history.id IN (SELECT locked.id FROM retry_end_locks locked)` : ''}
      AND ${OPEN_SOURCE_SQL}
      AND ${RETRY_HANDOFF_TASK_TEXT_SQL} = p.task_id::text`;

// status is never listed here, so the totals trigger does not run for link outcomes.
const settledCte = skipLocked => `retry_end_settled AS (
    UPDATE classification_history history
    SET pending_reason = CASE p.outcome
          WHEN 'no_record' THEN '${RETRY_NO_RECORD_REASON}'
          WHEN 'not_linked' THEN '${RETRY_NOT_LINKED_REASON}' END,
        metadata = CASE p.outcome
          WHEN 'linked' THEN ${LINKED_METADATA_SQL}
          ELSE history.metadata || jsonb_build_object('retry_task_resolution', ${RESOLUTION_SQL}) END
    FROM retry_end_plans p CROSS JOIN retry_end_clock clock
    WHERE p.outcome IN ('linked', 'no_record', 'not_linked')
      AND ${updateFences(skipLocked)}
      AND (p.outcome = 'linked' OR NOT ${settledFor('p.task_id::text')})
    RETURNING history.id, p.outcome
  )`;

// The terminal-propagation reopen: same predicates, sentences and retry_task_outcome shape. A reopened
// row never keeps an earlier resolution note.
const reopenedCte = skipLocked => `retry_end_reopened AS (
    UPDATE classification_history history
    SET status = 'failed',
        pending_reason = CASE p.reopen_state
          WHEN 'cancelled' THEN '${RETRY_TASK_REOPEN_REASONS.cancelled}'
          WHEN 'dismissed' THEN '${RETRY_TASK_REOPEN_REASONS.dismissed}'
          ELSE '${RETRY_TASK_REOPEN_REASONS.failed}' END,
        metadata = jsonb_set(history.metadata - 'retry_task_resolution', '{retry_task_outcome}', jsonb_build_object(
          'version', '${RETRY_TASK_OUTCOME_VERSION}', 'task_id', p.task_id::text,
          'state', p.reopen_state, 'code', p.ended_code, 'ended_at', NOW()), true)
    FROM retry_end_plans p
    WHERE p.outcome = 'reopened'
      AND ${updateFences(skipLocked)}
    RETURNING history.id, p.outcome
  )`;

const APPLIED_CTE = `retry_end_applied AS (
    SELECT id, outcome FROM retry_end_settled
    UNION ALL
    SELECT id, outcome FROM retry_end_reopened
  )`;

/**
 * CTE chain that settles the History rows handed to ending tasks. Requires a preceding CTE
 * retry_task_ends(task_id bigint, task_type text, task_state text, reopen_state text, ended_code text,
 *   task_created_at timestamp, source_classification_id bigint, routing_classification_id bigint,
 *   task_result jsonb, resolution_mode text, resolved_by text).
 * task_state: completed | failed | cancelled | removed. reopen_state: failed | cancelled | dismissed | NULL.
 * resolution_mode: complete (linked, no_record), end (linked, reopened), settle (all four).
 * Exposes retry_end_applied(id, outcome).
 */
export function retryEndCtes({ lookup, skipLocked }) {
  if (!Object.hasOwn(LOOKUPS, lookup) || typeof skipLocked !== 'boolean') {
    throw new TypeError('Invalid retry end composition');
  }
  return [CLOCK_CTE, sourcesCte(lookup), EVIDENCE_CTE, PLANS_CTE, ...(skipLocked ? [LOCKS_CTE] : []),
    settledCte(skipLocked), reopenedCte(skipLocked), APPLIED_CTE].join(',\n  ');
}

const RESTORED_SOURCE_SQL = `SET status = 'reclassified', pending_reason = NULL,
      metadata = history.metadata - 'retry_task_outcome'
  FROM revived
  WHERE revived.task_type = 'classification'`;
const RESTORE_FENCES_SQL = `history.status = 'failed'
    AND jsonb_typeof(history.metadata) = 'object'
    AND history.metadata #>> '{retry_task_outcome,task_id}' = revived.id::text
    AND history.metadata #>> '{classification_details,outcome_link,replacement_task_id}' = revived.id::text`;

/**
 * Requires CTE revived(id, task_type, source_classification_id). A task with the typed link
 * restores the row it names. A task created before that column existed restores the row reopened
 * for it, found through idx_classification_history_ended_retry_task. Both use the same exact fences.
 */
export const RESTORE_REVIVED_RETRY_SOURCES_CTE = `restored_retry_sources AS (
  UPDATE classification_history history
  ${RESTORED_SOURCE_SQL}
    AND revived.source_classification_id IS NOT NULL
    AND history.id = revived.source_classification_id
    AND ${RESTORE_FENCES_SQL}
  RETURNING history.id
),
restored_legacy_retry_sources AS (
  UPDATE classification_history history
  ${RESTORED_SOURCE_SQL}
    AND revived.source_classification_id IS NULL
    AND history.metadata ? 'retry_task_outcome'
    AND ${RESTORE_FENCES_SQL}
  RETURNING history.id
)`;
