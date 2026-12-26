/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
// The repair migration writes the same shapes as the runtime code it hands rows to. These checks
// fail if either side changes without the other.
import { readFileSync } from 'node:fs';
import {
  FAILED_TASK_ENDED_CODE_SQL,
  RETRY_TASK_OUTCOME_VERSION,
  retryEndCtes,
} from '../services/classificationRetrySourceOutcomeSql.mjs';
import {
  CLASSIFICATION_PENDING_DECISION_IDENTITY_VERSION,
  PENDING_DECISION_SUPERSEDED_REASON,
} from '../services/classificationPendingDecisionLifecycleService.mjs';
import { LEGACY_STALE_RERUN_REASON_PREFIX } from '../services/staleClassificationHandoffRepository.mjs';
import {
  PENDING_STATUS_REPAIR_VERSION,
  STALE_DECISION_RERUN_TASK_SOURCE,
} from '../services/classificationRetryEligibility.mjs';
import { STALE_RERUN_ROUTE } from '../services/classificationMaintenanceService.mjs';
import { MARK_SUPERSEDED_PENDING_NOTIFICATIONS_READ_SQL } from '../services/pendingDecisionNotificationSql.mjs';
import { historyOutcomePrioritySql } from '../routes/classificationRouteHistory.mjs';
import { historyIdentitySql } from '../services/historyIdentitySql.mjs';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const compact = sql => sql.replace(/--[^\n]*/g, ' ').replace(/\s+/g, ' ').replace(/\( /g, '(').replace(/ \)/g, ')').trim();
const migration = compact(read('../../../database/migrations/20261219_150000_retire_pending_history_status.sql'));
const lifecycleSource = compact(read('../services/classificationPendingDecisionLifecycleService.mjs'));
const reopen = compact(retryEndCtes({ lookup: 'typed', skipLocked: false }));
const sentence = (sql, pattern) => sql.match(pattern)?.[1];

describe('pending History repair migration contract', () => {
  test('task_ended rows use the reopen sentences of terminal propagation', () => {
    const cancelled = /WHEN 'cancelled' THEN '(The [^']+)'/;
    const stopped = /ELSE '(The classification task for this item stopped[^']+)' END/;
    expect(sentence(reopen, cancelled)).toEqual(expect.any(String));
    expect(sentence(migration, cancelled)).toBe(sentence(reopen, cancelled));
    expect(sentence(reopen, stopped)).toEqual(expect.any(String));
    expect(sentence(migration, stopped)).toBe(sentence(reopen, stopped));
    // A task row can only be failed or cancelled; 'dismissed' exists only for deleted tasks.
    expect(migration).toContain("WHEN task.status IN ('failed', 'cancelled') THEN 'task_ended'");
  });

  test('task_ended rows write the retry task outcome exactly as terminal propagation does', () => {
    expect(RETRY_TASK_OUTCOME_VERSION).toBe('classification.retry_task_outcome.v1');
    expect(reopen).toContain(`'{retry_task_outcome}', jsonb_build_object('version', '${RETRY_TASK_OUTCOME_VERSION}', 'task_id', p.task_id::text, 'state', p.reopen_state, 'code', p.ended_code, 'ended_at', NOW()), true)`);
    expect(migration).toContain(`'{retry_task_outcome}', jsonb_build_object('version', '${RETRY_TASK_OUTCOME_VERSION}', 'task_id', r.task_id::text, 'state', r.task_status, 'code', r.ended_code, 'ended_at', NOW()), true)`);
    expect(migration).toContain(`CASE task.status WHEN 'cancelled' THEN 'task_cancelled' WHEN 'failed' THEN ${FAILED_TASK_ENDED_CODE_SQL.replaceAll('error_message', 'task.error_message')} END AS ended_code`);
  });

  test('superseded rows follow the pending-decision supersede convention', () => {
    expect(PENDING_DECISION_SUPERSEDED_REASON).toBe('Superseded by a newer decision for the same media item');
    expect(lifecycleSource).toContain("pending_reason = '${PENDING_DECISION_SUPERSEDED_REASON}'");
    expect(lifecycleSource).toContain("clarification_status = 'superseded'");
    expect(lifecycleSource).toContain('policy_question = NULL');
    expect(lifecycleSource).toContain("'{pending_decision_lifecycle}', jsonb_build_object('version', $2::text, 'state', 'superseded', 'superseded_by_classification_id', $3::jsonb, 'superseded_at', NOW())");
    expect(migration).toContain(`WHEN 'superseded' THEN '${PENDING_DECISION_SUPERSEDED_REASON}'`);
    expect(migration).toContain("clarification_status = CASE WHEN r.rule = 'superseded' THEN 'superseded'");
    expect(migration).toContain("policy_question = CASE WHEN r.rule = 'superseded' THEN NULL");
    expect(migration).toContain(`'{pending_decision_lifecycle}', jsonb_build_object('version', '${CLASSIFICATION_PENDING_DECISION_IDENTITY_VERSION}', 'state', 'superseded', 'superseded_by_classification_id', r.successor_json, 'superseded_at', NOW()), true)`);
  });

  test('notifications use the supersede convention predicate: mark read, never delete', () => {
    const predicate = compact(MARK_SUPERSEDED_PENDING_NOTIFICATIONS_READ_SQL);
    expect(predicate).toContain(`SET is_read = true, read_at = COALESCE(read_at, NOW()) WHERE is_read = false AND data IS NOT NULL AND data->>'notificationType' = 'awaiting_decision' AND (data->>'classificationId') ~ '^[0-9]+$' AND (ltrim(data->>'classificationId', '0') COLLATE "C")`);
    expect(migration).toContain(`SET is_read = true, read_at = COALESCE(n.read_at, NOW()) WHERE n.is_read = false AND n.data IS NOT NULL AND n.data->>'notificationType' = 'awaiting_decision' AND (n.data->>'classificationId') ~ '^[0-9]+$' AND (ltrim(n.data->>'classificationId', '0') COLLATE "C") IN (SELECT repaired.id::text FROM repaired);`);
    expect(migration).not.toMatch(/DELETE\s+FROM/i);
  });

  test('task_live rows get the outcome link the stale re-run hand-off writes', () => {
    expect(STALE_DECISION_RERUN_TASK_SOURCE).toBe('stale_decision_rerun');
    expect(STALE_RERUN_ROUTE).toBe('scheduler:stale-awaiting-cleanup');
    expect(migration).toContain(`jsonb_build_object('type', 'retried', 'source', '${STALE_DECISION_RERUN_TASK_SOURCE}', 'actor', 'scheduler', 'purged_learning', false, 'replacement_task_id', prepared.task_id::text, 'correlation_id', NULL, 'route', '${STALE_RERUN_ROUTE}'`);
  });

  test('once-per-item markers and the audit note use the runtime constants', () => {
    expect(migration).toContain(`starts_with(h.pending_reason, '${LEGACY_STALE_RERUN_REASON_PREFIX}')`);
    expect(migration).toContain("jsonb_build_object('stale_cleanup', jsonb_build_object('queue_task_id', NULL, 'admitted_at', NULL, 'source', 'legacy_pending_reason'))");
    expect(migration).toContain(`'version', '${PENDING_STATUS_REPAIR_VERSION}'`);
    expect(migration).toContain("WHERE h.id = r.id AND h.status = 'pending'");
  });

  test('the rebuilt canonical index matches the History ranking expressions', () => {
    const unaliased = sql => compact(sql.replaceAll('x.', ''));
    expect(migration).toContain(`(${unaliased(historyIdentitySql('x'))}), (${unaliased(historyOutcomePrioritySql('x'))}), created_at DESC, id DESC)`);
    expect(historyOutcomePrioritySql('x')).not.toContain("'pending'");
    expect(compact(historyOutcomePrioritySql('x'))).toContain("x.status IN ('awaiting_decision', 'pending_retry') THEN 1");
  });

  test('the status CHECK keeps the eight remaining values and only replays when pending is still allowed', () => {
    expect(migration).toContain("CHECK (status IN ('completed', 'failed', 'corrected', 'awaiting_decision', 'pending_retry', 'verified', 'reclassified', 'routed'))");
    expect(migration.match(/!~ '''pending''::'/g)).toHaveLength(2);
    expect(migration).toContain('DROP INDEX IF EXISTS public.idx_classification_history_pending;');
    expect(migration).toContain("SET LOCAL lock_timeout = '5s'; SET LOCAL statement_timeout = '300s';");
    expect(migration).not.toMatch(/CONCURRENTLY/);
  });
});
