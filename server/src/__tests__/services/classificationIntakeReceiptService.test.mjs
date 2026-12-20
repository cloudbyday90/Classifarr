/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { jest, test, expect } from '@jest/globals';
import { ClassificationIntakeReceiptService } from '../../services/classificationIntakeReceiptService.mjs';
import { buildClassificationIntakeComparison } from '../../services/classificationIntakeComparison.mjs';
import { buildClassificationDestinationDecision } from '../../services/classificationDestinationDecision.mjs';

test('captures only bounded matching original decisions and keeps capture failures advisory', async () => {
  const repository = { upsert: jest.fn().mockResolvedValue(true) };
  const service = new ClassificationIntakeReceiptService({ repository });
  const capture = buildClassificationDestinationDecision({ metadata: { media_type: 'tv', tmdb_id: 42 },
    method: 'ai_analysis', status: 'completed', libraryId: 2 });
  expect(await service.recordClassification(7, '11', null, capture)).toBe(true);
  expect(repository.upsert.mock.calls[0][0][6]).toEqual({ classificationId: 11, capture });
  expect(await service.record({ taskId: 7, classificationId: '11', decisionContext: { classificationId: 11, capture } })).toBe(true);
  expect(await service.record({ taskId: 7, classificationId: 11, decisionContext: { classificationId: 12, capture } })).toBe(false);
  expect(await service.recordClassification(7, 11, null, { ...capture, title: 'private' })).toBe(true);
  expect(repository.upsert.mock.calls[2][0][6]).toBeNull();
});

test('links and captures canonical BIGINT IDs with an exact persisted representation', async () => {
  const repository = { upsert: jest.fn().mockResolvedValue(true) };
  const service = new ClassificationIntakeReceiptService({ repository });
  const capture = buildClassificationDestinationDecision({ metadata: { media_type: 'tv', tmdb_id: 42 },
    method: 'ai_analysis', status: 'completed', libraryId: 2 });
  for (const [id, classificationId] of [['2147483648', 2147483648], ['9007199254740991', Number.MAX_SAFE_INTEGER],
    ['9007199254740993', '9007199254740993'], ['9223372036854775807', '9223372036854775807']]) {
    expect(await service.recordClassification(7, id, { statusId: 'captured', reasonId: null }, capture)).toBe(true);
    expect(repository.upsert).toHaveBeenLastCalledWith([7, null, id, 'captured', null, null, { classificationId, capture }]);
  }
  for (const id of [0, 1.5, Number.MAX_SAFE_INTEGER + 1, 42n, ['42'], ' leading ', '42\n', '042', '9223372036854775808']) {
    expect(await service.recordClassification(7, id, null, capture)).toBe(false);
  }
  expect(repository.upsert).toHaveBeenCalledTimes(4);
});

test('accepts only fixed comparison diagnostics, not arbitrary provider or media text', async () => {
  const repository = { upsert: jest.fn().mockResolvedValue(true) };
  const service = new ClassificationIntakeReceiptService({ repository });
  expect(await service.record({ taskId: 7, classificationId: 11,
    comparison: { statusId: 'not_captured', reasonId: 'retrieval_unavailable' },
    title: 'Private title', payload: { api_key: 'secret' } })).toBe(true);
  expect(repository.upsert).toHaveBeenCalledWith([
    7, null, '11', 'not_captured', 'retrieval_unavailable', null, null,
  ]);
  expect(await service.record({ taskId: 7, classificationId: 11,
    comparison: { statusId: 'not_captured', reasonId: 'private endpoint token' } })).toBe(false);
  expect(await service.record({ taskId: 7, classificationId: 11,
    comparison: { statusId: 'captured', reasonId: 'private endpoint token' } })).toBe(false);
  expect(await service.record({ taskId: 7, classificationId: 11, comparison: false })).toBe(false);
  expect(repository.upsert).toHaveBeenCalledTimes(1);
});

test('normalizes failure code and rejects malformed task, transition and attempt identities', async () => {
  const repository = { upsert: jest.fn().mockResolvedValue(true) };
  const service = new ClassificationIntakeReceiptService({ repository });
  expect(await service.recordTerminal(8, 'failed', 2, 'provider url=https://private')).toBe(true);
  expect(repository.upsert).toHaveBeenCalledWith([
    8, 2, null, null, null, 'task_processing_failed', null,
  ]);
  expect(await service.record({ taskId: '08', transition: 'queued' })).toBe(false);
  expect(await service.record({ taskId: 8, transition: 'routed' })).toBe(false);
  expect(await service.record({ taskId: 8, attempts: -1 })).toBe(false);
  expect(repository.upsert).toHaveBeenCalledTimes(1);
});

test.each([
  ['8', 8],
  [Number.MAX_SAFE_INTEGER, 9007199254740991],
  ['9007199254740992', '9007199254740992'],
  ['9007199254740993', '9007199254740993'],
  ['9223372036854775807', '9223372036854775807'],
])('binds exact intake task identity %s', async (taskId, expected) => {
  const repository = { upsert: jest.fn().mockResolvedValue(true) };
  const service = new ClassificationIntakeReceiptService({ repository });
  expect(await service.recordQueued(taskId)).toBe(true);
  expect(repository.upsert).toHaveBeenCalledWith([expected, null, null, null, null, null, null]);
});

test('rejects noncanonical, unsafe and out-of-range task IDs before storage', async () => {
  const repository = { upsert: jest.fn() };
  const logger = { warn: jest.fn() };
  const service = new ClassificationIntakeReceiptService({ repository, logger });
  for (const taskId of [null, true, 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, 8n,
    ['8'], {}, '08', ' 8 ', '8\n', '+8', '8.0', '8e0', '9223372036854775808']) {
    expect(await service.recordQueued(taskId)).toBe(false);
  }
  expect(repository.upsert).not.toHaveBeenCalled();
  expect(logger.warn).not.toHaveBeenCalled();
});

test('receipt failures stay advisory and log only fixed, rate-limited codes', async () => {
  const logger = { warn: jest.fn() };
  const repository = { upsert: jest.fn().mockRejectedValue(new Error('secret value')) };
  const service = new ClassificationIntakeReceiptService({ repository, logger, now: () => 100000 });
  expect(await service.recordQueued(1)).toBe(false);
  expect(await service.recordQueued(2)).toBe(false);
  expect(logger.warn).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('secret value');
  expect(logger.warn).toHaveBeenCalledWith('Classification intake receipt could not be recorded',
    { reasonCode: 'receipt_write_failed', suppressedWarnings: 0 });
});

test('reconciliation and expiry are independent and bounded by repository policy', async () => {
  const repository = { reconcile: jest.fn().mockRejectedValue(new Error('private')),
    reconcileClassificationLinks: jest.fn().mockResolvedValue(2),
    recoverDecisionContexts: jest.fn().mockResolvedValue(4),
    prune: jest.fn().mockResolvedValue(3) };
  const logger = { warn: jest.fn() };
  const service = new ClassificationIntakeReceiptService({ repository, logger, now: () => 100000 });
  expect(await service.reconcileAndPrune()).toEqual({ reconciled: 0, linked: 2, recovered: 4, pruned: 3 });
  expect(logger.warn).toHaveBeenCalledWith(expect.any(String),
    expect.objectContaining({ reasonCode: 'receipt_reconcile_failed' }));
});

test('the before-prune step runs after linking and before expiry, and its failure never blocks the prune', async () => {
  const order = [];
  const step = (name, value) => jest.fn(async () => { order.push(name); return value; });
  const repository = { reconcile: step('reconcile', 1), reconcileClassificationLinks: step('link', 2),
    recoverDecisionContexts: step('recover', 3), prune: step('prune', 4) };
  const logger = { warn: jest.fn() };
  const service = new ClassificationIntakeReceiptService({ repository, logger, now: () => 100000 });
  const beforePrune = step('check');
  expect(await service.reconcileAndPrune({ beforePrune }))
    .toEqual({ reconciled: 1, linked: 2, recovered: 3, pruned: 4 });
  expect(order).toEqual(['reconcile', 'link', 'recover', 'check', 'prune']);

  const failing = jest.fn().mockRejectedValue(new Error('private check detail'));
  expect((await service.reconcileAndPrune({ beforePrune: failing })).pruned).toBe(4);
  expect(repository.prune).toHaveBeenCalledTimes(2);
  expect(logger.warn).toHaveBeenCalledWith(expect.any(String),
    { reasonCode: 'receipt_before_prune_failed', suppressedWarnings: 0 });
  expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('private check detail');
});

test('decision recovery failure remains advisory, redacted and independently retryable', async () => {
  const repository = { reconcile: jest.fn().mockResolvedValue(0), reconcileClassificationLinks: jest.fn().mockResolvedValue(0),
    recoverDecisionContexts: jest.fn().mockRejectedValueOnce(new Error('private source')).mockResolvedValue(2),
    prune: jest.fn().mockResolvedValue(1) };
  const logger = { warn: jest.fn() };
  const service = new ClassificationIntakeReceiptService({ repository, logger });
  expect(await service.reconcileAndPrune()).toEqual({ reconciled: 0, linked: 0, recovered: 0, pruned: 1 });
  expect(logger.warn).toHaveBeenCalledWith(expect.any(String),
    { reasonCode: 'receipt_decision_recovery_failed', suppressedWarnings: 0 });
  expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('private source');
  expect((await service.reconcileAndPrune()).recovered).toBe(2);
  expect(repository.prune).toHaveBeenCalledTimes(2);
});

test('comparison projection does not interpret absent evidence as a routing grant', () => {
  expect(buildClassificationIntakeComparison({ mediaType: 'movie' }))
    .toEqual({ statusId: 'not_captured', reasonId: 'no_policy_result' });
  expect(buildClassificationIntakeComparison({ mediaType: 'audio', result: { policyResult: {} } }))
    .toEqual({ statusId: 'not_captured', reasonId: 'not_applicable_media' });
  expect(buildClassificationIntakeComparison({ mediaType: 'tv', result: {
    policyResult: { inventoryRankingShadowReasonId: 'retrieval_mismatch' },
  } })).toEqual({ statusId: 'not_captured', reasonId: 'retrieval_mismatch' });
  expect(buildClassificationIntakeComparison({ mediaType: 'movie', capture: {} }))
    .toEqual({ statusId: 'captured', reasonId: null });
});
