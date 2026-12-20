/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { jest } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import { createIntegrationDatabaseModuleMock, getPool } from './setup.mjs';
import { createMockLogger } from '../helpers/mockFactory.mjs';

jest.unstable_mockModule('../../config/database.mjs', () => createIntegrationDatabaseModuleMock());

const { default: db } = await import('../../config/database.mjs');
const { ClassificationMaintenanceService } = await import('../../services/classificationMaintenanceService.mjs');
const { readStaleDecisionRerunProgress } = await import('../../services/staleDecisionRerunProgress.mjs');
const { registerPendingRoutes } = await import('../../routes/classificationRoutePending.mjs');
const { STALE_AWAITING_DECISION_DAYS } = await import('../../constants/classificationFlow.mjs');
const { errorHandler } = await import('../../middleware/errorHandler.mjs');

const query = (sql, params) => getPool().query(sql, params);
const saved = async () => (await query('SELECT * FROM stale_decision_rerun_progress')).rows;

beforeEach(async () => {
  await query('DELETE FROM stale_decision_rerun_progress');
});

function service(candidates, results = [], { findCandidates } = {}) {
  const retrySingle = jest.fn();
  for (const result of results) retrySingle.mockResolvedValueOnce(result);
  return new ClassificationMaintenanceService({
    db, logger: createMockLogger(), retryService: { retrySingle },
    handoffRepository: {
      findCandidates: findCandidates ?? jest.fn().mockResolvedValue(candidates),
      checkEligible: jest.fn(), recordReceipt: jest.fn(),
    },
  });
}

test('records completed, no_candidates, partial_failure and failed runs in one row', async () => {
  const runs = [
    [service([1, 2, 3], [{ queued: true }, { queued: true }, { skipped: true }]),
      { outcome_id: 'completed', selected_count: 3, queued_count: 2, skipped_count: 1, failed_count: 0 }],
    [service([]), { outcome_id: 'no_candidates', selected_count: 0, queued_count: 0, skipped_count: 0, failed_count: 0 }],
    [service([1, 2], [{ queued: true }, { failed: true }]),
      { outcome_id: 'partial_failure', selected_count: 2, queued_count: 1, skipped_count: 0, failed_count: 1 }],
    [service([], [], { findCandidates: jest.fn().mockRejectedValue(new Error('database unavailable')) }),
      { outcome_id: 'failed', selected_count: 0, queued_count: 0, skipped_count: 0, failed_count: 0 }],
  ];
  let previous = null;
  for (const [maintenance, expected] of runs) {
    await maintenance.cleanupStaleAwaitingDecisions();
    const rows = await saved();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ singleton_id: 1, ...expected });
    if (previous) expect(rows[0].last_run_at.getTime()).toBeGreaterThanOrEqual(previous.getTime());
    previous = rows[0].last_run_at;
  }
  await expect(readStaleDecisionRerunProgress(db)).resolves.toEqual({
    last_run_at: previous.toISOString(), outcome_id: 'failed', selected: 0, queued: 0, skipped: 0, failed: 0,
  });
});

test('the table only accepts fixed outcomes and consistent counts', async () => {
  const insert = (outcome, selected, queued, skipped, failed) => query(`INSERT INTO stale_decision_rerun_progress
    (singleton_id, last_run_at, outcome_id, selected_count, queued_count, skipped_count, failed_count)
    VALUES (1, NOW(), $1, $2, $3, $4, $5)`, [outcome, selected, queued, skipped, failed]);
  await expect(insert('completed', 1, 1, 1, 0)).rejects.toMatchObject({ code: '23514' });
  await expect(insert('other', 0, 0, 0, 0)).rejects.toMatchObject({ code: '23514' });
  await expect(insert('failed', 0, -1, 0, 0)).rejects.toMatchObject({ code: '23514' });
  await expect(query(`INSERT INTO stale_decision_rerun_progress
    (singleton_id, last_run_at, outcome_id, selected_count, queued_count, skipped_count, failed_count)
    VALUES (2, NOW(), 'failed', 0, 0, 0, 0)`)).rejects.toMatchObject({ code: '23514' });
  await insert('completed', 3, 1, 1, 1);
  await expect(insert('completed', 3, 1, 1, 1)).rejects.toMatchObject({ code: '23505' });
});

test('GET /pending includes the saved result and survives a missing row', async () => {
  const router = express.Router();
  registerPendingRoutes(router, {
    db, logger: createMockLogger(), classificationService: {},
    clarificationService: { getPendingClassifications: jest.fn().mockResolvedValue([]) },
  });
  const app = express();
  app.use('/api/classification', router);
  app.use(errorHandler);

  const empty = await request(app).get('/api/classification/pending').expect(200);
  expect(empty.body).toEqual({ count: 0, items: [],
    automatic_rerun: { threshold_days: STALE_AWAITING_DECISION_DAYS, last_run: null },
    rerun_result_check: { last_run: null } });

  await service([5], [{ queued: true }]).cleanupStaleAwaitingDecisions();
  const recorded = await request(app).get('/api/classification/pending').expect(200);
  expect(recorded.body.automatic_rerun).toEqual({ threshold_days: STALE_AWAITING_DECISION_DAYS, last_run: {
    last_run_at: expect.stringMatching(/Z$/), outcome_id: 'completed', selected: 1, queued: 1, skipped: 0, failed: 0,
  } });
});
