/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { jest } from '@jest/globals';
import { QueueTaskAcknowledgementService, releaseQueueClaim } from '../services/queueTaskAcknowledgementService.mjs';
import { ClassificationMetadataFailure, classificationMetadataFailureLogFields } from '../services/classificationMetadataFailure.mjs';
import { RetryLineageRefusal } from '../services/classificationRetryLineageContract.mjs';

const token = '11111111-1111-4111-8111-111111111111';
const task = { id: 1, claim_token: token };
let db, logger, receiptService, service;
beforeEach(() => {
  db = { query: jest.fn().mockResolvedValue({ rows: [] }) };
  logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
  receiptService = { recordTerminal: jest.fn().mockResolvedValue(true) };
  service = new QueueTaskAcknowledgementService({ db, logger, receiptService });
});

test.each([null, undefined, '', 'private-token', {}, token + 'x'])('missing/malformed token %j never queries or logs the token', async invalid => {
  expect(await service.complete(1, {}, invalid)).toBe(false);
  expect(await service.fail(1, 'private error', invalid)).toBe(false);
  expect(await releaseQueueClaim(db, { id: 1, claim_token: invalid })).toBe(false);
  expect(db.query).not.toHaveBeenCalled();
  expect(logger.debug).toHaveBeenCalledWith(expect.any(String), { taskId: 1, reasonCode: 'queue_claim_not_owned' });
});

test('stale acknowledgements produce no success or intake receipt', async () => {
  expect(await service.complete(1, { owner: 'stale' }, token)).toBe(false);
  expect(await service.fail(1, 'private error', token)).toBe(false);
  expect(receiptService.recordTerminal).not.toHaveBeenCalled();
  expect(logger.info).not.toHaveBeenCalled();
  expect(logger.warn).not.toHaveBeenCalled();
  expect(logger.error).not.toHaveBeenCalled();
  for (const [sql] of db.query.mock.calls) {
    expect(sql).toContain("status = 'processing' AND claim_token = $3::uuid");
  }
});

test.each(['classification', 'metadata_enrichment'])('accepted %s completion records only the appropriate receipt', async taskType => {
  db.query.mockResolvedValue({ rows: [{ task_type: taskType, attempts: 1 }] });
  expect(await service.complete(1, { success: true }, token)).toBe(true);
  expect(db.query).toHaveBeenCalledWith(expect.stringContaining('claim_token = NULL'), [1, '{"result":{"success":true}}', token]);
  expect(receiptService.recordTerminal).toHaveBeenCalledTimes(taskType === 'classification' ? 1 : 0);
  expect(logger.info).toHaveBeenCalledWith('Task completed', { taskId: 1 });
});

test.each(['pending', 'failed'])('accepted %s failure uses returned authoritative attempts', async status => {
  db.query.mockResolvedValue({ rows: [{ task_type: 'classification', status, attempts: 3 }] });
  expect(await service.fail(1, 'url=https://private/?token=secret', token)).toBe(true);
  expect(receiptService.recordTerminal).toHaveBeenCalledWith(1, status === 'failed' ? 'failed' : 'retry_scheduled', 3, 'task_processing_failed');
  expect(db.query.mock.calls[0][1]).toEqual([1, 'task_processing_failed', token, [30, 60, 120, 300, 600], null]);
});

test('a terminal failure settles the linked History source in the same statement', async () => {
  db.query.mockResolvedValue({ rows: [{ task_type: 'classification', status: 'failed', attempts: 5, max_attempts: 5 }] });
  expect(await service.fail(1, 'task_metadata_not_found', token)).toBe(true);
  expect(db.query).toHaveBeenCalledTimes(1);
  const [sql] = db.query.mock.calls[0];
  expect(sql).toMatch(/ended AS \(\s*UPDATE task_queue/);
  expect(sql).toContain("CASE WHEN status = 'failed' THEN 'failed' END AS ended_state");
  expect(sql).toContain("CASE WHEN error_message ~ '^task_[a-z0-9_]{1,100}$' THEN error_message ELSE 'task_processing_failed' END AS ended_code");
  expect(sql).toContain("'end'::text AS resolution_mode, 'task_end'::text AS resolved_by");
  expect(sql).toContain('JOIN classification_history history ON history.id = e.source_classification_id');
  expect(sql).toContain('retry_end_reopened AS (');
  expect(sql).not.toContain('SKIP LOCKED');
  expect(sql).toMatch(/SELECT task_type, attempts, max_attempts, status FROM ended\s*$/);
  expect(sql).toContain("WHERE id = $1 AND status = 'processing' AND claim_token = $3::uuid");
  expect(sql).not.toContain('${');
});

test('completion links the History source in the same statement without waiting on it', async () => {
  db.query.mockResolvedValue({ rows: [{ task_type: 'classification', attempts: 1, retry_source_outcome: 'linked' }] });
  expect(await service.complete(1, { success: true, classification_id: 9 }, token)).toBe(true);
  expect(db.query).toHaveBeenCalledTimes(1);
  const [sql, params] = db.query.mock.calls[0];
  expect(params).toEqual([1, '{"result":{"success":true,"classification_id":9}}', token]);
  expect(sql).toMatch(/^WITH completed AS \(\s*UPDATE task_queue/);
  expect(sql).toContain("WHERE task_type = 'classification' AND source_classification_id IS NOT NULL");
  expect(sql).toContain("'complete'::text AS resolution_mode, 'task_completion'::text AS resolved_by");
  expect(sql).toContain('FOR NO KEY UPDATE OF history SKIP LOCKED');
  expect(sql).not.toContain('${');
  expect(logger.warn).not.toHaveBeenCalled();
  expect(receiptService.recordTerminal).toHaveBeenCalledWith(1, 'completed', 1);
});

test('a failing combined completion falls back to the plain completion with a fixed reason', async () => {
  db.query.mockRejectedValueOnce(new Error('secret lock detail'))
    .mockResolvedValueOnce({ rows: [{ task_type: 'classification', attempts: 2 }] });
  expect(await service.complete(1, { success: true }, token)).toBe(true);
  expect(db.query).toHaveBeenCalledTimes(2);
  expect(db.query.mock.calls[0][0]).toContain('retry_end_sources');
  expect(db.query.mock.calls[1][0]).not.toContain('retry_end_sources');
  expect(db.query.mock.calls[1][1]).toEqual([1, '{"result":{"success":true}}', token]);
  expect(logger.warn).toHaveBeenCalledWith('Task completion deferred its source record update', {
    taskId: 1, reasonCode: 'retry_source_link_deferred',
  });
  expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('secret');
  expect(receiptService.recordTerminal).toHaveBeenCalledTimes(1);
  expect(logger.info).toHaveBeenCalledWith('Task completed', { taskId: 1 });

  db.query.mockRejectedValue(new Error('secret database connection'));
  expect(await service.complete(1, { success: true }, token)).toBe(false);
  expect(logger.error).toHaveBeenCalledWith('Failed to complete task', { taskId: 1, reasonCode: expect.any(String) });
  expect(receiptService.recordTerminal).toHaveBeenCalledTimes(1);
});

test.each([
  ['task_retry_lineage_refused', new RetryLineageRefusal('media_request_links'), 'media_request_links'],
  ['task_retry_lineage_refused', { category: 'media_request_links' }, null],
  ['task_retry_lineage_refused', new RetryLineageRefusal('unsupported_reason'), null],
  ['task_processing_failed', new RetryLineageRefusal('webhook_links'), null],
])('persists evidence only for the observed lineage refusal (%s, %j)', async (reason, failure, expected) => {
  db.query.mockResolvedValue({ rows: [{ task_type: 'classification', status: 'failed', attempts: 1 }] });
  expect(await service.fail(1, reason, token, failure)).toBe(true);
  expect(db.query.mock.calls[0][1][4]).toBe(expected);
});

test('query errors fail closed without logging private details', async () => {
  db.query.mockRejectedValue(new Error('secret database connection'));
  expect(await service.complete(1, {}, token)).toBe(false);
  expect(await service.fail(1, 'private', token)).toBe(false);
  expect(JSON.stringify(logger.error.mock.calls)).not.toContain('secret');
  expect(receiptService.recordTerminal).not.toHaveBeenCalled();
  await expect(releaseQueueClaim(db, task)).rejects.toThrow('secret database connection');
});

test('missing metadata stops immediate retries without claiming deletion or budget exhaustion', async () => {
  const error = new ClassificationMetadataFailure({ response: { status: 404 } }, true, { tmdbId: 42, mediaType: 'movie' });
  db.query.mockResolvedValue({ rows: [{ task_type: 'classification', status: 'failed', attempts: 1, max_attempts: 5 }] });
  await service.fail(1, 'task_metadata_not_found', token, error);
  expect(logger.error).toHaveBeenCalledWith('Task stopped; automatic queue retries ended', {
    ...classificationMetadataFailureLogFields(error), taskId: 1, attempts: 1, maxAttempts: 5,
    reasonCode: 'task_metadata_not_found', retryOutcome: 'stopped', retryStopReason: 'metadata_not_found',
  });
  expect(JSON.stringify(logger.error.mock.calls)).not.toContain(token);
});

test('release reports accepted/stale separately and requires the exact claim', async () => {
  expect(await releaseQueueClaim(db, task)).toBe(false);
  db.query.mockResolvedValue({ rows: [{ id: 1 }] });
  expect(await releaseQueueClaim(db, task, 'task_graceful_shutdown_recovered')).toBe(true);
  expect(db.query).toHaveBeenLastCalledWith(expect.stringContaining("status = 'processing' AND claim_token = $2::uuid"), [1, token, 'task_graceful_shutdown_recovered']);
  expect(await releaseQueueClaim(db, undefined)).toBe(false);
});
