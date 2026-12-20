/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  FAILED_TASK_ENDED_CODE_SQL,
  OPEN_RETRY_HANDOFF_SQL,
  RESTORE_REVIVED_RETRY_SOURCES_CTE,
  RETRY_NO_RECORD_REASON,
  RETRY_NOT_LINKED_REASON,
  RETRY_TASK_OUTCOME_VERSION,
  RETRY_TASK_REOPEN_REASONS,
  retryEndCtes,
} from '../../services/classificationRetrySourceOutcomeSql.mjs';
import { RETRY_TASK_RESOLUTION_VERSION } from '../../services/classificationRetryEligibility.mjs';
import {
  CLEAR_COMPLETED_TASKS_SQL,
  CLEAR_FAILED_TASKS_SQL,
  DISMISS_FAILED_TASK_SQL,
} from '../../services/queueMutationService.mjs';
import { DELETE_STALE_ROWS_SQL, TRIM_COUNT_CAP_SQL } from '../../services/queueMaintenanceQueries.mjs';
import { RETRY_RESULT_CHECK_CANDIDATES_SQL } from '../../services/classificationRetryResultCheck.mjs';

const compact = sql => sql.replace(/--[^\n]*/g, ' ').replace(/\s+/g, ' ').replace(/\( /g, '(').replace(/ \)/g, ')').trim();
const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const COMPOSITIONS = [
  ['typed', false], ['typed', true], ['anchored', false], ['anchored', true], ['selected', false], ['selected', true],
];

describe('retry end settle CTEs', () => {
  test('reject unknown compositions', () => {
    expect(() => retryEndCtes({ lookup: 'other', skipLocked: false })).toThrow(TypeError);
    expect(() => retryEndCtes({ lookup: 'typed', skipLocked: 'yes' })).toThrow(TypeError);
    expect(() => retryEndCtes({ lookup: 'toString', skipLocked: false })).toThrow(TypeError);
    expect(() => retryEndCtes({})).toThrow(TypeError);
  });

  test.each(COMPOSITIONS)('%s lookup (skip locked %s) repeats every fence', (lookup, skipLocked) => {
    const sql = compact(retryEndCtes({ lookup, skipLocked }));
    for (const fence of [
      "e.task_type = 'classification'",
      compact(OPEN_RETRY_HANDOFF_SQL),
      "jsonb_typeof(history.metadata) = 'object'",
      "jsonb_typeof(history.metadata #> '{classification_details,outcome_link}') = 'object'",
      "history.metadata #>> '{classification_details,outcome_link,replacement_task_id}' = e.task_id::text",
      "history.metadata #>> '{classification_details,outcome_link,replacement_task_id}' = p.task_id::text",
      'replacement.id <> ev.source_id',
      'replacement.media_type = ev.media_type',
      'WHEN ev.tmdb_id > 0 THEN replacement.tmdb_id = ev.tmdb_id',
      'WHEN ev.pending_identity_key IS NOT NULL THEN replacement.pending_identity_key = ev.pending_identity_key',
      'replacement.created_at >= ev.handoff_at',
      "receipt.queued_at AT TIME ZONE current_setting('TimeZone')",
      "NOT COALESCE(history.metadata #>> '{retry_task_resolution,task_id}' = p.task_id::text, false)",
    ]) expect(sql).toContain(fence);
    const anchoredJoin = 'JOIN classification_history history ON history.metadata #>> \'{classification_details,outcome_link,replacement_task_id}\' = e.task_id::text AND (e.source_classification_id IS NULL OR history.id = e.source_classification_id)';
    expect(sql).toContain({
      typed: 'JOIN classification_history history ON history.id = e.source_classification_id',
      anchored: anchoredJoin,
      selected: `${anchoredJoin} AND history.id = ANY($3::bigint[])`,
    }[lookup]);
    expect(sql.includes('SKIP LOCKED')).toBe(skipLocked);
    expect(sql.includes('FOR NO KEY UPDATE OF history SKIP LOCKED')).toBe(skipLocked);
    expect(sql).not.toMatch(/FOR (UPDATE|SHARE|KEY SHARE)\b/);
    expect(sql.includes('history.id IN (SELECT locked.id FROM retry_end_locks locked)')).toBe(skipLocked);
    expect(sql).not.toContain('${');
    expect(sql.match(/\$\d/g) ?? []).toEqual(lookup === 'selected' ? ['$3'] : []);
  });

  test('evidence is taken in a fixed order and each source gets one outcome', () => {
    const sql = compact(retryEndCtes({ lookup: 'typed', skipLocked: false }));
    expect(sql).toContain("CASE WHEN s.result_id IS NOT NULL THEN 'task_result' WHEN s.routing_classification_id IS NOT NULL THEN 'task_routing' WHEN s.receipt_id IS NOT NULL THEN 'intake_receipt' END AS evidence");
    expect(sql).toContain('COALESCE(s.result_id, s.routing_classification_id, s.receipt_id) AS evidence_id');
    expect(sql).toContain("WHEN replacement.id IS NOT NULL THEN 'linked'");
    expect(sql).toContain("WHEN ev.resolution_mode = 'settle' AND NOT ev.settled_for_task THEN 'not_linked'");
    expect(sql).toContain("e.task_result ->> 'reason' = 'unsupported_media_type'");
    expect(sql).toContain("WHERE p.outcome IN ('linked', 'no_record', 'not_linked')");
    expect(sql).toContain("WHERE p.outcome = 'reopened'");
  });

  test('settling never writes status or the retained failure fields; only the reopen writes status', () => {
    const sql = compact(retryEndCtes({ lookup: 'anchored', skipLocked: false }));
    const settled = sql.slice(sql.indexOf('retry_end_settled AS'), sql.indexOf('retry_end_reopened AS'));
    const reopened = sql.slice(sql.indexOf('retry_end_reopened AS'), sql.indexOf('retry_end_applied AS'));
    expect(settled).not.toMatch(/[^.\w]status\s*=/);
    expect(settled).toMatch(/SET pending_reason = CASE p\.outcome/);
    expect(reopened).toContain("SET status = 'failed'");
    for (const part of [settled, reopened]) {
      expect(part).not.toMatch(/\b(method|library_id|retry_count|max_retries|error_message|retry_failure_code|recorded_at)\s*=/);
    }
    expect(settled).toContain(`WHEN 'no_record' THEN '${RETRY_NO_RECORD_REASON}'`);
    expect(settled).toContain(`WHEN 'not_linked' THEN '${RETRY_NOT_LINKED_REASON}'`);
    expect(settled).toContain(`'version', '${RETRY_TASK_RESOLUTION_VERSION}'`);
    expect(settled).toContain("'reason_code', CASE p.outcome WHEN 'no_record' THEN 'task_completed_without_result' WHEN 'not_linked' THEN CASE WHEN p.evidence IS NULL THEN 'task_result_unavailable' ELSE 'replacement_check_failed' END END");
    expect(settled).toContain("jsonb_set(history.metadata #> '{classification_details,outcome_path,transitions}', '{-1}'");
    expect(settled).toContain("'linked_outcome_updated_at', clock.iso");
    for (const reason of Object.values(RETRY_TASK_REOPEN_REASONS)) expect(reopened).toContain(`'${reason}'`);
    expect(reopened).toContain("metadata = jsonb_set(history.metadata - 'retry_task_resolution', '{retry_task_outcome}'");
    expect(reopened).toContain(`'{retry_task_outcome}', jsonb_build_object('version', '${RETRY_TASK_OUTCOME_VERSION}', 'task_id', p.task_id::text, 'state', p.reopen_state, 'code', p.ended_code, 'ended_at', NOW()), true)`);
  });

  test('versions and sentences are fixed', () => {
    expect(RETRY_TASK_OUTCOME_VERSION).toBe('classification.retry_task_outcome.v1');
    expect(RETRY_TASK_RESOLUTION_VERSION).toBe('classification.retry_task_resolution.v1');
    expect(RETRY_NO_RECORD_REASON).toBe('The re-run finished without saving a new record for this item.');
    expect(RETRY_NOT_LINKED_REASON).toBe('The re-run ended, but its result could not be matched to a record.');
    for (const sentence of [RETRY_NO_RECORD_REASON, RETRY_NOT_LINKED_REASON, ...Object.values(RETRY_TASK_REOPEN_REASONS)]) {
      expect(sentence).not.toContain("'");
    }
  });

  test('the open hand-off predicate is the partial index predicate', () => {
    const migration = compact(read('../../../../database/migrations/20261219_180000_retry_result_check.sql'));
    expect(migration).toContain(`WHERE ${compact(OPEN_RETRY_HANDOFF_SQL.replaceAll('history.', ''))};`);
    expect(migration).toContain("ON classification_history ((metadata #>> '{classification_details,outcome_link,replacement_task_id}'))");
    expect(migration).toContain("ON classification_history ((metadata #>> '{retry_task_outcome,task_id}')) WHERE status = 'failed' AND metadata ? 'retry_task_outcome';");
    expect(compact(RETRY_RESULT_CHECK_CANDIDATES_SQL)).toContain(compact(OPEN_RETRY_HANDOFF_SQL));
    expect(migration).not.toMatch(/CONCURRENTLY/);
  });
});

describe('revival restore', () => {
  test('restores typed and legacy sources with the same exact fences', () => {
    const sql = compact(RESTORE_REVIVED_RETRY_SOURCES_CTE);
    expect(sql).toMatch(/^restored_retry_sources AS \(UPDATE classification_history history SET status = 'reclassified', pending_reason = NULL, metadata = history\.metadata - 'retry_task_outcome'/);
    const [typed, legacy] = sql.split('restored_legacy_retry_sources AS');
    expect(legacy).toBeDefined();
    for (const part of [typed, legacy]) {
      for (const guard of [
        "revived.task_type = 'classification'",
        "history.status = 'failed'",
        "jsonb_typeof(history.metadata) = 'object'",
        "history.metadata #>> '{retry_task_outcome,task_id}' = revived.id::text",
        "history.metadata #>> '{classification_details,outcome_link,replacement_task_id}' = revived.id::text",
      ]) expect(part).toContain(guard);
      expect(part).toContain('RETURNING history.id');
    }
    expect(typed).toContain('revived.source_classification_id IS NOT NULL AND history.id = revived.source_classification_id');
    expect(legacy).toContain('revived.source_classification_id IS NULL');
    expect(legacy).toContain("history.metadata ? 'retry_task_outcome'");
    expect(legacy).not.toContain('history.id = revived.source_classification_id');
  });
});

describe('every task-deleting statement settles its sources in the same statement', () => {
  test.each([
    ['dismiss', DISMISS_FAILED_TASK_SQL, "'dismissed'::text AS reopen_state"],
    ['clear failed', CLEAR_FAILED_TASKS_SQL, "'dismissed'::text AS reopen_state"],
    ['clear completed', CLEAR_COMPLETED_TASKS_SQL, 'NULL::text AS reopen_state'],
    ['retention purge', DELETE_STALE_ROWS_SQL, "CASE WHEN status IN ('failed', 'cancelled') THEN status::text END AS reopen_state"],
    ['row-cap trim', TRIM_COUNT_CAP_SQL, "CASE WHEN status IN ('failed', 'cancelled') THEN status::text END AS reopen_state"],
  ])('%s', (_name, statement, reopenState) => {
    const sql = compact(statement);
    expect(sql).toMatch(/^WITH (ended|removed) AS \(DELETE FROM task_queue /);
    expect(sql.match(/DELETE FROM task_queue/g)).toHaveLength(1);
    expect(sql).toContain(compact(retryEndCtes({ lookup: 'anchored', skipLocked: false })));
    expect(sql).toContain(reopenState);
    expect(sql).toContain("'settle'::text AS resolution_mode");
    expect(sql).toContain("'queue_removal'::text AS resolved_by");
    expect(sql).toMatch(/RETURNING id, task_type, (payload, )?(status, )?(created_at, )?source_classification_id, routing_classification_id/);
  });

  test('the retention purge and trim delete only rows still in the selected status', () => {
    for (const statement of [DELETE_STALE_ROWS_SQL, TRIM_COUNT_CAP_SQL]) {
      expect(compact(statement)).toContain(') AND status = $1 RETURNING');
      expect(compact(statement)).toMatch(/SELECT \(SELECT count\(\*\) FROM removed\) AS deleted_count$/);
    }
  });

  test('no other runtime code deletes classification tasks without settling', () => {
    const root = fileURLToPath(new URL('../../', import.meta.url));
    const sources = [];
    const walk = dir => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.isDirectory()) {
          if (!['__tests__', 'scripts', 'node_modules'].includes(entry.name)) walk(join(dir, entry.name));
        } else if (/\.(mjs|js|cjs)$/.test(entry.name)) {
          sources.push(join(dir, entry.name));
        }
      }
    };
    walk(root);
    const deleting = Object.fromEntries(sources
      .map(path => [relative(root, path).split(sep).join('/'),
        (readFileSync(path, 'utf8').match(/DELETE\s+FROM\s+(ONLY\s+)?(public\.)?task_queue\b/gi) ?? []).length])
      .filter(([, count]) => count > 0));
    // queueMutationService (dismiss, clear failed, clear completed) and queueMaintenanceQueries
    // (retention purge, cap trim) settle (above). The retry service deletes only live metadata
    // enrichment tasks; Clear & Resync deletes History rows in the same transaction.
    expect(deleting).toEqual({
      'services/classificationRetryStateService.mjs': 1,
      'services/queueCarsaCleanup.mjs': 1,
      'services/queueMaintenanceQueries.mjs': 2,
      'services/queueMutationService.mjs': 3,
    });
    expect(read('../../services/classificationRetryStateService.mjs'))
      .toMatch(/DELETE FROM task_queue\s+WHERE task_type = 'metadata_enrichment'/);
    expect(read('../../services/queueCarsaCleanup.mjs')).toMatch(/DELETE FROM classification_history/);
  });

  test('ended code never copies free text', () => {
    expect(FAILED_TASK_ENDED_CODE_SQL).toBe(
      "CASE WHEN error_message ~ '^task_[a-z0-9_]{1,100}$' THEN error_message ELSE 'task_processing_failed' END",
    );
    for (const sql of [FAILED_TASK_ENDED_CODE_SQL, RESTORE_REVIVED_RETRY_SOURCES_CTE]) {
      expect(sql).not.toContain('${');
      expect(sql).not.toMatch(/\$\d/);
    }
  });
});
