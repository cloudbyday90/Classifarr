/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { jest } from '@jest/globals';
import { createMockLogger } from './helpers/mockFactory.mjs';
import { ClassificationMaintenanceService } from '../services/classificationMaintenanceService.mjs';
import {
  createStaleClassificationHandoffRepository,
  LEGACY_STALE_RERUN_REASON_PREFIX,
} from '../services/staleClassificationHandoffRepository.mjs';
import { STALE_AWAITING_DECISION_DAYS } from '../constants/classificationFlow.mjs';

const repository = (candidates = []) => ({
  findCandidates: jest.fn().mockResolvedValue(candidates),
  checkEligible: jest.fn().mockResolvedValue({ eligible: true }),
  recordReceipt: jest.fn().mockResolvedValue(),
});

const summary = (outcomeId, selected, queued = 0, skipped = 0, failed = 0) => ({ outcomeId, selected, queued, skipped, failed });

test('empty selection is quiet, starts no retry and saves a no-candidates result', async () => {
  const logger = createMockLogger();
  const handoffRepository = repository();
  const retryService = { retrySingle: jest.fn() };
  const recordProgress = jest.fn().mockResolvedValue();
  await new ClassificationMaintenanceService({ logger, handoffRepository, retryService, recordProgress })
    .cleanupStaleAwaitingDecisions();
  expect(handoffRepository.findCandidates).toHaveBeenCalledTimes(1);
  expect(retryService.retrySingle).not.toHaveBeenCalled();
  expect(logger.info).not.toHaveBeenCalled();
  expect(recordProgress).toHaveBeenCalledTimes(1);
  expect(recordProgress).toHaveBeenCalledWith(summary('no_candidates', 0));
});

test.each([
  [[{ queued: true }, { skipped: true }], summary('completed', 2, 1, 1, 0)],
  [[{ queued: true }, { failed: true }], summary('partial_failure', 2, 1, 0, 1)],
  [[{ failed: true }, { failed: true }], summary('failed', 2, 0, 0, 2)],
])('saves the run outcome for results %j', async (results, expected) => {
  const retryService = { retrySingle: jest.fn() };
  for (const result of results) retryService.retrySingle.mockResolvedValueOnce(result);
  const recordProgress = jest.fn().mockResolvedValue();
  await new ClassificationMaintenanceService({ logger: createMockLogger(), handoffRepository: repository([1, 2]),
    retryService, recordProgress }).cleanupStaleAwaitingDecisions();
  expect(recordProgress).toHaveBeenCalledWith(expected);
});

test('a hand-off that throws saves a failed result with the counts reached', async () => {
  const retryService = { retrySingle: jest.fn().mockResolvedValueOnce({ queued: true })
    .mockRejectedValueOnce(new Error('connection reset')) };
  const recordProgress = jest.fn().mockResolvedValue();
  await new ClassificationMaintenanceService({ logger: createMockLogger(), handoffRepository: repository([1, 2, 3]),
    retryService, recordProgress }).cleanupStaleAwaitingDecisions();
  expect(retryService.retrySingle).toHaveBeenCalledTimes(2);
  expect(recordProgress).toHaveBeenCalledWith(summary('failed', 3, 1));
});

test('a result that cannot be saved is logged with a fixed reason and the run still resolves', async () => {
  const logger = createMockLogger();
  const recordProgress = jest.fn().mockRejectedValue(new Error('relation does not exist: secret'));
  await expect(new ClassificationMaintenanceService({ logger, handoffRepository: repository(),
    retryService: { retrySingle: jest.fn() }, recordProgress }).cleanupStaleAwaitingDecisions()).resolves.toBeUndefined();
  expect(logger.warn).toHaveBeenCalledWith('Automatic re-run result could not be saved', {
    reasonId: 'stale_decision_rerun_progress_write_failed',
  });
  expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('secret');
});

test('the default recorder writes through the service database', async () => {
  const db = { query: jest.fn().mockResolvedValue({ rows: [] }) };
  await new ClassificationMaintenanceService({ db, logger: createMockLogger(), handoffRepository: repository(),
    retryService: { retrySingle: jest.fn() } }).cleanupStaleAwaitingDecisions();
  expect(db.query).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO stale_decision_rerun_progress'),
    ['no_candidates', 0, 0, 0, 0]);
});

test('each candidate is handed off once through the shared retry transaction', async () => {
  const logger = createMockLogger();
  const handoffRepository = repository([11, 12, 13, 14]);
  const retryService = { retrySingle: jest.fn()
    .mockResolvedValueOnce({ queued: true })
    .mockResolvedValueOnce({ skipped: true, reasonCode: 'duplicate_pending_task' })
    .mockResolvedValueOnce({ failed: true, reasonCode: 'retry_failed' })
    .mockResolvedValueOnce({ queued: true }) };
  const recordProgress = jest.fn().mockResolvedValue();
  await new ClassificationMaintenanceService({ logger, handoffRepository, retryService, recordProgress })
    .cleanupStaleAwaitingDecisions();
  expect(recordProgress).toHaveBeenCalledWith(summary('partial_failure', 4, 2, 1, 1));

  expect(retryService.retrySingle.mock.calls.map(([args]) => args.classificationId)).toEqual([11, 12, 13, 14]);
  const [args] = retryService.retrySingle.mock.calls[0];
  expect(args).toEqual({
    classificationId: 11,
    actor: 'scheduler',
    correlationId: expect.stringMatching(/^stale-rerun-[0-9a-f-]{36}$/),
    taskSource: 'stale_decision_rerun',
    metadataEnrichmentSource: 'stale_decision_rerun_followup',
    route: 'scheduler:stale-awaiting-cleanup',
    retryEligibilityCheck: expect.any(Function),
    retryReceiptRecorder: expect.any(Function),
  });
  expect(new Set(retryService.retrySingle.mock.calls.map(([call]) => call.correlationId)).size).toBe(1);

  const client = {}, classification = { id: 11 };
  await args.retryEligibilityCheck({ client, classification });
  expect(handoffRepository.checkEligible).toHaveBeenCalledWith(client, classification);
  await args.retryReceiptRecorder({ client, classificationId: 11, retryTaskId: 91, correlationId: 'x', taskSource: 'y' });
  expect(handoffRepository.recordReceipt).toHaveBeenCalledWith(client, { classificationId: 11, retryTaskId: 91 });

  expect(logger.info).toHaveBeenCalledWith('Stale awaiting_decision cleanup: tasks admitted', {
    count: 2, skipped: 1, failed: 1, correlationId: args.correlationId,
  });
});

test('selection errors remain visible without leaking SQL or titles; no immediate retries', async () => {
  const logger = createMockLogger();
  const handoffRepository = repository();
  handoffRepository.findCandidates.mockRejectedValue(new Error('private title / secret SQL'));
  const retryService = { retrySingle: jest.fn() };
  const recordProgress = jest.fn().mockResolvedValue();
  await expect(new ClassificationMaintenanceService({ logger, handoffRepository, retryService, recordProgress })
    .cleanupStaleAwaitingDecisions()).resolves.toBeUndefined();
  expect(recordProgress).toHaveBeenCalledWith(summary('failed', 0));
  expect(handoffRepository.findCandidates).toHaveBeenCalledTimes(1);
  expect(retryService.retrySingle).not.toHaveBeenCalled();
  expect(logger.error).toHaveBeenCalledWith('Stale awaiting_decision cleanup failed', {
    code: 'stale_classification_handoff_failed',
    recovery: 'No partial handoff is committed. Check database availability and retry on the next scheduled run.',
  });
});

test('repository selection is read-only, bounded and parameterized', async () => {
  const client = { query: jest.fn()
    .mockResolvedValueOnce({ rows: [] })
    .mockResolvedValueOnce({ rows: [{ id: 5 }, { id: '9007199254740993' }] }) };
  const withTransaction = jest.fn(fn => fn(client));
  const ids = await createStaleClassificationHandoffRepository({ withTransaction }).findCandidates();
  expect(ids).toEqual([5, '9007199254740993']);
  expect(withTransaction).toHaveBeenCalledTimes(1);
  expect(client.query).toHaveBeenCalledTimes(2);
  expect(client.query).toHaveBeenNthCalledWith(1, "SET LOCAL statement_timeout = '10s'");
  const [sql, params] = client.query.mock.calls[1];
  expect(params).toEqual([STALE_AWAITING_DECISION_DAYS, LEGACY_STALE_RERUN_REASON_PREFIX, 100]);
  expect(sql).not.toMatch(/FOR UPDATE|lock_timeout|INSERT|UPDATE /);
  expect(sql).toContain('ORDER BY history.created_at, history.id LIMIT $3::integer');
  expect(sql).toContain("starts_with(prior.pending_reason, $2::text)");
  expect(sql).toContain("prior.metadata ? 'stale_cleanup'");
  expect(sql).not.toMatch(/title\s*=/i);
  expect(LEGACY_STALE_RERUN_REASON_PREFIX).toBe('Re-queued after stale awaiting_decision');
});

test('locked re-check and receipt use the retry transaction client', async () => {
  const handoff = createStaleClassificationHandoffRepository({ withTransaction: jest.fn() });
  const client = { query: jest.fn().mockResolvedValueOnce({ rowCount: 1 }).mockResolvedValueOnce({ rowCount: 0 }) };
  await expect(handoff.checkEligible(client, { id: 31 })).resolves.toEqual({ eligible: true });
  await expect(handoff.checkEligible(client, { id: 31 }))
    .resolves.toEqual({ eligible: false, reasonCode: 'stale_rerun_ineligible' });
  expect(client.query.mock.calls[0][1]).toEqual([STALE_AWAITING_DECISION_DAYS, LEGACY_STALE_RERUN_REASON_PREFIX, 31]);
  expect(client.query.mock.calls[0][0]).toContain('history.id = $3');

  const receiptClient = { query: jest.fn().mockResolvedValueOnce({ rowCount: 1 }).mockResolvedValueOnce({ rowCount: 0 }) };
  await handoff.recordReceipt(receiptClient, { classificationId: 31, retryTaskId: 77 });
  expect(receiptClient.query.mock.calls[0][1]).toEqual([31, 77]);
  expect(receiptClient.query.mock.calls[0][0]).toContain("'queue_task_id', $2::bigint::text");
  expect(receiptClient.query.mock.calls[0][0]).toContain("status = 'awaiting_decision'");
  await expect(handoff.recordReceipt(receiptClient, { classificationId: 31, retryTaskId: 77 }))
    .rejects.toThrow('stale_rerun_receipt_not_recorded');
});

test('repository propagates selection failures so the transaction wrapper can roll back', async () => {
  const failure = new Error('fixture');
  const query = jest.fn().mockRejectedValue(failure);
  const handoff = createStaleClassificationHandoffRepository({ withTransaction: fn => fn({ query }) });
  await expect(handoff.findCandidates()).rejects.toBe(failure);
  expect(query).toHaveBeenCalledTimes(1);
});
