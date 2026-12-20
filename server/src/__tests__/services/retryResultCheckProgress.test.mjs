/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { jest } from '@jest/globals';
import {
  readRetryResultCheckProgress,
  recordRetryResultCheckProgress,
  RETRY_RESULT_CHECK_OUTCOME_IDS,
} from '../../services/retryResultCheckProgress.mjs';

const valid = { outcomeId: 'more_remaining', selected: 9, linked: 3, noRecord: 1, notLinked: 2, reopened: 1, deferred: 2 };
const row = patch => ({
  last_run_at: new Date('2026-12-19T03:15:00.000Z'), outcome_id: 'completed', selected_count: 6, linked_count: 1,
  no_record_count: 1, not_linked_count: '2', reopened_count: 1, deferred_count: 1, ...patch,
});

describe('re-run result check progress', () => {
  test('outcome IDs are fixed', () => {
    expect(RETRY_RESULT_CHECK_OUTCOME_IDS).toEqual(['completed', 'no_candidates', 'more_remaining', 'partial_failure', 'failed']);
    expect(Object.isFrozen(RETRY_RESULT_CHECK_OUTCOME_IDS)).toBe(true);
  });

  test('upserts the single row with bound counts and the statement time', async () => {
    const db = { query: jest.fn().mockResolvedValue({ rows: [] }) };
    await recordRetryResultCheckProgress(db, valid);
    const [sql, params] = db.query.mock.calls[0];
    expect(params).toEqual(['more_remaining', 9, 3, 1, 2, 1, 2]);
    const compact = sql.replace(/\s+/g, ' ');
    expect(compact).toContain('INSERT INTO retry_result_check_progress');
    expect(compact).toContain('VALUES (1, statement_timestamp(), $1, $2, $3, $4, $5, $6, $7)');
    expect(compact).toContain('ON CONFLICT (singleton_id) DO UPDATE SET');
    for (const column of ['last_run_at', 'outcome_id', 'selected_count', 'linked_count', 'no_record_count',
      'not_linked_count', 'reopened_count', 'deferred_count']) {
      expect(compact).toContain(`${column} = EXCLUDED.${column}`);
    }
  });

  test.each([
    { outcomeId: 'unknown' },
    { outcomeId: undefined },
    { outcomeId: 'toString' },
    { selected: -1 },
    { selected: 1.5 },
    { linked: '1' },
    { deferred: null },
    { reopened: undefined },
    { noRecord: Number.MAX_SAFE_INTEGER + 1 },
    { selected: 2147483648 },
    { selected: 8 },
  ])('rejects %j without writing', async patch => {
    const db = { query: jest.fn() };
    await expect(recordRetryResultCheckProgress(db, { ...valid, ...patch })).rejects.toThrow(TypeError);
    expect(db.query).not.toHaveBeenCalled();
  });

  test('rejects a missing summary without writing', async () => {
    const db = { query: jest.fn() };
    await expect(recordRetryResultCheckProgress(db)).rejects.toThrow(TypeError);
    await expect(recordRetryResultCheckProgress(db, null)).rejects.toThrow(TypeError);
    expect(db.query).not.toHaveBeenCalled();
  });

  test('reads the saved row as a fixed projection', async () => {
    const db = { query: jest.fn().mockResolvedValue({ rows: [row()] }) };
    await expect(readRetryResultCheckProgress(db)).resolves.toEqual({
      last_run_at: '2026-12-19T03:15:00.000Z', outcome_id: 'completed', selected: 6, linked: 1, no_record: 1,
      not_linked: 2, reopened: 1, deferred: 1,
    });
    expect(db.query.mock.calls[0][0]).toContain('WHERE singleton_id = 1');
  });

  test('returns null only when no check has been saved', async () => {
    const db = { query: jest.fn().mockResolvedValue({ rows: [] }) };
    await expect(readRetryResultCheckProgress(db)).resolves.toBeNull();
  });

  test.each([
    [row({ outcome_id: 'other' })],
    [row({ last_run_at: 'not a date' })],
    [row({ linked_count: -1 })],
    [row({ deferred_count: '1.5' })],
    [row({ reopened_count: null })],
    [row({ selected_count: 2 })],
  ])('throws for a malformed saved row %#', async saved => {
    const db = { query: jest.fn().mockResolvedValue({ rows: [saved] }) };
    await expect(readRetryResultCheckProgress(db)).rejects.toThrow('Invalid saved re-run result check progress');
  });
});
