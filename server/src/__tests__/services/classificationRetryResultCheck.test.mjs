/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { jest } from '@jest/globals';
import {
  ClassificationRetryResultCheck,
  RETRY_RESULT_CHECK_CANDIDATES_SQL,
  RETRY_RESULT_CHECK_LIMITS,
  RETRY_RESULT_CHECK_LOCK_SQL,
  RETRY_RESULT_CHECK_SETTLE_SQL,
} from '../../services/classificationRetryResultCheck.mjs';

const compact = sql => sql.replace(/\s+/g, ' ');
const candidate = (sourceId, taskId, present) => ({ source_id: String(sourceId), task_id: String(taskId), task_present: present });

// Each batch: candidates, then (when tasks are present) the lock, then the settle statement.
function fixture(batches, { limits = { batchSize: 3, maxBatches: 20, budgetMs: 30_000 }, now = () => 0 } = {}) {
  const client = { query: jest.fn() };
  for (const { rows, locked = null, settled = [] } of batches) {
    for (let index = 0; index < 4; index += 1) client.query.mockResolvedValueOnce({ rows: [] });
    client.query.mockResolvedValueOnce({ rows });
    if (rows.length === 0) continue;
    if (locked !== null) client.query.mockResolvedValueOnce({ rows: locked.map(task_id => ({ task_id: String(task_id) })) });
    client.query.mockResolvedValueOnce({ rows: settled });
  }
  const db = { withTransaction: jest.fn(fn => fn(client)) };
  const logger = { info: jest.fn(), warn: jest.fn() };
  const recordProgress = jest.fn().mockResolvedValue(undefined);
  const check = new ClassificationRetryResultCheck({ db, logger, recordProgress, now, limits });
  return { check, client, db, logger, recordProgress };
}

describe('re-run result check', () => {
  test('uses bounded defaults', () => {
    expect(RETRY_RESULT_CHECK_LIMITS).toEqual({ batchSize: 100, maxBatches: 20, budgetMs: 30_000 });
    expect(Object.isFrozen(RETRY_RESULT_CHECK_LIMITS)).toBe(true);
  });

  test('statements select only ended or gone tasks, lock tasks without waiting, and settle by the anchor', () => {
    const candidates = compact(RETRY_RESULT_CHECK_CANDIDATES_SQL);
    expect(candidates).toContain("history.clarification_status IS DISTINCT FROM 'superseded'");
    expect(candidates).toContain("task.status IN ('completed', 'failed', 'cancelled')");
    expect(candidates).toContain('task.id IS NULL OR');
    expect(candidates).toContain('ORDER BY open_handoffs.id LIMIT $2');
    expect(candidates).not.toMatch(/FOR (UPDATE|SHARE)/);
    expect(compact(RETRY_RESULT_CHECK_LOCK_SQL)).toContain('ORDER BY id FOR SHARE SKIP LOCKED');
    const settle = compact(RETRY_RESULT_CHECK_SETTLE_SQL);
    expect(settle).toContain("'settle'::text AS resolution_mode, 'scheduled_check'::text AS resolved_by");
    expect(settle).toContain("'removed'::text");
    expect(settle).toContain('WHERE NOT EXISTS (SELECT 1 FROM task_queue present WHERE present.id = removed.id)');
    expect(settle).toContain('(e.source_classification_id IS NULL OR history.id = e.source_classification_id)');
    expect(settle).toContain('FOR NO KEY UPDATE OF history SKIP LOCKED');
    expect(settle).toContain('AND history.id = ANY($3::bigint[])');
    expect(settle).toContain("WHEN 'failed' THEN CASE WHEN task.error_message ~");
    for (const sql of [RETRY_RESULT_CHECK_CANDIDATES_SQL, RETRY_RESULT_CHECK_LOCK_SQL, RETRY_RESULT_CHECK_SETTLE_SQL]) {
      expect(sql).not.toContain('${');
    }
  });

  test('runs each batch with fixed timeouts, candidates, locks, then one settle statement', async () => {
    const { check, client, recordProgress, logger } = fixture([{
      rows: [candidate(4, '9007199254740993', true), candidate(5, 12, false), candidate(6, 13, true)],
      locked: ['9007199254740993'],
      settled: [{ outcome: 'linked', count: 1 }, { outcome: 'not_linked', count: 1 }],
    }, { rows: [] }]);
    const summary = await check.run();
    const sql = client.query.mock.calls.map(([text]) => compact(text));
    expect(sql.slice(0, 4)).toEqual([
      "SET LOCAL statement_timeout = '10s'", "SET LOCAL lock_timeout = '1s'",
      "SET LOCAL idle_in_transaction_session_timeout = '10s'", "SET LOCAL transaction_timeout = '15s'",
    ]);
    expect(client.query.mock.calls[4]).toEqual([RETRY_RESULT_CHECK_CANDIDATES_SQL, ['0', 3]]);
    expect(client.query.mock.calls[5]).toEqual([RETRY_RESULT_CHECK_LOCK_SQL, [['9007199254740993', '13']]]);
    expect(client.query.mock.calls[6]).toEqual([RETRY_RESULT_CHECK_SETTLE_SQL, [['9007199254740993'], ['12'], ['4', '5', '6']]]);
    expect(client.query.mock.calls[11]).toEqual([RETRY_RESULT_CHECK_CANDIDATES_SQL, ['6', 3]]);
    expect(summary).toEqual({ outcomeId: 'completed', selected: 3, linked: 1, noRecord: 0, notLinked: 1, reopened: 0, deferred: 1 });
    expect(recordProgress).toHaveBeenCalledTimes(1);
    expect(recordProgress).toHaveBeenCalledWith(summary);
    expect(logger.info).toHaveBeenCalledWith('Re-run result check finished', summary);
  });

  test('a batch with only gone tasks skips the lock statement', async () => {
    const { check, client } = fixture([{ rows: [candidate(1, 2, false), candidate(3, 2, false)],
      settled: [{ outcome: 'not_linked', count: 2 }] }]);
    expect(await check.run()).toMatchObject({ outcomeId: 'completed', selected: 2, notLinked: 2, deferred: 0 });
    expect(client.query.mock.calls[5]).toEqual([RETRY_RESULT_CHECK_SETTLE_SQL, [[], ['2'], ['1', '3']]]);
    expect(client.query).toHaveBeenCalledTimes(6);
  });

  test('no candidates records no_candidates', async () => {
    const { check, recordProgress } = fixture([{ rows: [] }]);
    expect(await check.run()).toEqual({ outcomeId: 'no_candidates', selected: 0, linked: 0, noRecord: 0, notLinked: 0,
      reopened: 0, deferred: 0 });
    expect(recordProgress).toHaveBeenCalledTimes(1);
  });

  test.each([
    ['the batch limit', { batchSize: 1, maxBatches: 2, budgetMs: 30_000 }, () => 0],
    ['the time budget', { batchSize: 1, maxBatches: 20, budgetMs: 0 }, () => 0],
  ])('stops at %s and reports more remaining', async (_label, limits, now) => {
    const full = id => ({ rows: [candidate(id, id + 100, false)], settled: [{ outcome: 'reopened', count: 1 }] });
    const { check, db } = fixture([full(1), full(2), full(3)], { limits, now });
    const summary = await check.run();
    expect(summary.outcomeId).toBe('more_remaining');
    expect(db.withTransaction).toHaveBeenCalledTimes(limits.maxBatches === 2 ? 2 : 1);
    expect(summary.reopened).toBe(summary.selected);
  });

  test('counts unknown outcome rows as deferred, never as settled', async () => {
    const { check } = fixture([{ rows: [candidate(1, 2, false)], settled: [{ outcome: 'other', count: 1 }] }]);
    expect(await check.run()).toMatchObject({ selected: 1, linked: 0, deferred: 1 });
  });

  test('a failing batch records failed or partial_failure and never throws', async () => {
    const first = fixture([]);
    first.db.withTransaction.mockRejectedValueOnce(new Error('secret database detail'));
    expect(await first.check.run()).toMatchObject({ outcomeId: 'failed', selected: 0 });
    expect(first.logger.warn).toHaveBeenCalledWith('Re-run result check stopped early', { reasonCode: 'retry_result_check_failed' });
    expect(JSON.stringify(first.logger.warn.mock.calls)).not.toContain('secret');
    expect(first.recordProgress).toHaveBeenCalledWith(expect.objectContaining({ outcomeId: 'failed' }));

    const later = fixture([{ rows: [candidate(1, 2, false), candidate(3, 4, false), candidate(5, 6, false)],
      settled: [{ outcome: 'linked', count: 3 }] }]);
    later.db.withTransaction.mockImplementationOnce(fn => fn(later.client)).mockRejectedValueOnce(new Error('boom'));
    expect(await later.check.run()).toMatchObject({ outcomeId: 'partial_failure', selected: 3, linked: 3 });
    expect(later.recordProgress).toHaveBeenCalledTimes(1);
  });

  test('a failed progress write is logged with a fixed reason and never throws', async () => {
    const { check, recordProgress, logger } = fixture([{ rows: [] }]);
    recordProgress.mockRejectedValueOnce(new Error('secret relation detail'));
    await expect(check.run()).resolves.toMatchObject({ outcomeId: 'no_candidates' });
    expect(logger.warn).toHaveBeenCalledWith('Re-run result check result could not be saved', {
      reasonCode: 'retry_result_check_progress_write_failed',
    });
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('secret');
  });
});
