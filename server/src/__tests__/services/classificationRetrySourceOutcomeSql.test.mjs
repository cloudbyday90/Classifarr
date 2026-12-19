/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import {
  FAILED_TASK_ENDED_CODE_SQL,
  REOPEN_ENDED_RETRY_SOURCES_CTE,
  RESTORE_REVIVED_RETRY_SOURCES_CTE,
  RETRY_TASK_OUTCOME_VERSION,
} from '../../services/classificationRetrySourceOutcomeSql.mjs';

const compact = sql => sql.replace(/\s+/g, ' ');

describe('retry source outcome SQL', () => {
  test('reopen is limited to the History row that still hands off to the ending task', () => {
    const sql = compact(REOPEN_ENDED_RETRY_SOURCES_CTE);
    expect(sql).toMatch(/^reopened_retry_sources AS \( UPDATE classification_history history SET status = 'failed'/);
    for (const guard of [
      "ended.ended_state IN ('failed', 'cancelled', 'dismissed')",
      "ended.task_type = 'classification'",
      'ended.source_classification_id IS NOT NULL',
      'history.id = ended.source_classification_id',
      "history.status = 'reclassified'",
      "jsonb_typeof(history.metadata) = 'object'",
      "history.metadata #>> '{classification_details,outcome_link,type}' = 'retried'",
      "history.metadata #>> '{classification_details,outcome_link,replacement_task_id}' = ended.id::text",
      "COALESCE(history.metadata #> '{classification_details,outcome_link,replacement_classification_id}', 'null'::jsonb) = 'null'::jsonb",
      'NOT (history.tmdb_id > 0 AND EXISTS',
      'newer.tmdb_id = history.tmdb_id AND newer.media_type = history.media_type',
      'newer.created_at >= ended.created_at',
      'NOT (COALESCE(history.tmdb_id, 0) <= 0 AND history.pending_identity_key IS NOT NULL',
      'newer.pending_identity_key = history.pending_identity_key',
    ]) expect(sql).toContain(guard);
    expect(sql).toContain(`'version', '${RETRY_TASK_OUTCOME_VERSION}'`);
    expect(RETRY_TASK_OUTCOME_VERSION).toBe('classification.retry_task_outcome.v1');
    for (const key of ["'task_id', ended.id::text", "'state', ended.ended_state", "'code', ended.ended_code", "'ended_at', NOW()"]) {
      expect(sql).toContain(key);
    }
    expect(sql).not.toMatch(/method\s*=|library_id\s*=|retry_count\s*=|error_message\s*=|retry_failure_code\s*=/);
    expect(sql).toMatch(/RETURNING history\.id \)$/);
  });

  test('restore requires a failed source that was reopened by the revived task', () => {
    const sql = compact(RESTORE_REVIVED_RETRY_SOURCES_CTE);
    expect(sql).toMatch(/^restored_retry_sources AS \( UPDATE classification_history history SET status = 'reclassified', pending_reason = NULL, metadata = history\.metadata - 'retry_task_outcome'/);
    for (const guard of [
      "revived.task_type = 'classification'",
      'revived.source_classification_id IS NOT NULL',
      'history.id = revived.source_classification_id',
      "history.status = 'failed'",
      "history.metadata #>> '{retry_task_outcome,task_id}' = revived.id::text",
      "history.metadata #>> '{classification_details,outcome_link,replacement_task_id}' = revived.id::text",
    ]) expect(sql).toContain(guard);
  });

  test('ended code never copies free text', () => {
    expect(FAILED_TASK_ENDED_CODE_SQL).toBe(
      "CASE WHEN error_message ~ '^task_[a-z0-9_]{1,100}$' THEN error_message ELSE 'task_processing_failed' END",
    );
    for (const sql of [FAILED_TASK_ENDED_CODE_SQL, REOPEN_ENDED_RETRY_SOURCES_CTE, RESTORE_REVIVED_RETRY_SOURCES_CTE]) {
      expect(sql).not.toContain('${');
      expect(sql).not.toMatch(/\$\d/);
    }
  });
});
