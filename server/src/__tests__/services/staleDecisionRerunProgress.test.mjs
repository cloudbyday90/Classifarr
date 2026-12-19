/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { jest } from '@jest/globals';
import {
  readStaleDecisionRerunProgress,
  recordStaleDecisionRerunProgress,
  STALE_DECISION_RERUN_OUTCOME_IDS,
} from '../../services/staleDecisionRerunProgress.mjs';

const valid = { outcomeId: 'partial_failure', selected: 5, queued: 2, skipped: 1, failed: 1 };

describe('stale decision re-run progress', () => {
  test('outcome IDs are fixed', () => {
    expect(STALE_DECISION_RERUN_OUTCOME_IDS).toEqual(['completed', 'no_candidates', 'partial_failure', 'failed']);
  });

  test('upserts the single row with bound counts and the statement time', async () => {
    const db = { query: jest.fn().mockResolvedValue({ rows: [] }) };
    await recordStaleDecisionRerunProgress(db, valid);
    const [sql, params] = db.query.mock.calls[0];
    expect(params).toEqual(['partial_failure', 5, 2, 1, 1]);
    const compact = sql.replace(/\s+/g, ' ');
    expect(compact).toContain('VALUES (1, statement_timestamp(), $1, $2, $3, $4, $5)');
    expect(compact).toContain('ON CONFLICT (singleton_id) DO UPDATE SET');
    for (const column of ['last_run_at', 'outcome_id', 'selected_count', 'queued_count', 'skipped_count', 'failed_count']) {
      expect(compact).toContain(`${column} = EXCLUDED.${column}`);
    }
  });

  test.each([
    { outcomeId: 'unknown' },
    { outcomeId: undefined },
    { selected: -1 },
    { selected: 1.5 },
    { queued: '1' },
    { failed: null },
    { skipped: Number.MAX_SAFE_INTEGER + 1 },
    { selected: 2147483648, queued: 0, skipped: 0, failed: 0 },
    { selected: 3, queued: 2, skipped: 1, failed: 1 },
  ])('rejects %j without writing', async patch => {
    const db = { query: jest.fn() };
    await expect(recordStaleDecisionRerunProgress(db, { ...valid, ...patch })).rejects.toThrow(TypeError);
    expect(db.query).not.toHaveBeenCalled();
  });

  test('reads the saved row as a fixed projection', async () => {
    const db = { query: jest.fn().mockResolvedValue({ rows: [{
      last_run_at: new Date('2026-12-19T03:00:00.000Z'), outcome_id: 'completed',
      selected_count: 3, queued_count: '2', skipped_count: 1, failed_count: 0,
    }] }) };
    await expect(readStaleDecisionRerunProgress(db)).resolves.toEqual({
      last_run_at: '2026-12-19T03:00:00.000Z', outcome_id: 'completed', selected: 3, queued: 2, skipped: 1, failed: 0,
    });
    expect(db.query.mock.calls[0][0]).toContain('WHERE singleton_id = 1');
  });

  test.each([
    [[]],
    [[{ last_run_at: new Date(), outcome_id: 'other', selected_count: 0, queued_count: 0, skipped_count: 0, failed_count: 0 }]],
    [[{ last_run_at: 'not a date', outcome_id: 'failed', selected_count: 0, queued_count: 0, skipped_count: 0, failed_count: 0 }]],
    [[{ last_run_at: new Date(), outcome_id: 'failed', selected_count: -1, queued_count: 0, skipped_count: 0, failed_count: 0 }]],
  ])('returns null for a missing or unexpected row %#', async rows => {
    const db = { query: jest.fn().mockResolvedValue({ rows }) };
    await expect(readStaleDecisionRerunProgress(db)).resolves.toBeNull();
  });
});
