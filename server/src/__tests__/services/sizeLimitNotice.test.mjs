/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { expect, jest, test } from '@jest/globals';
import { createSizeLimitNotice, SIZE_LIMIT_PARTS, withSizeLimit } from '../../services/sizeLimitNotice.mjs';
import { registerAutomaticSourcePairSchedule } from '../../services/automaticSourcePairScheduler.mjs';
import { registerAutomaticDestinationEvaluationSchedule } from '../../services/automaticDestinationEvaluationScheduler.mjs';
import { registerEvidenceGapAuditSchedule } from '../../services/evidenceGapAuditScheduler.mjs';
import { registerPurposeEvaluationSchedule } from '../../services/purposeEvaluationScheduler.mjs';
import { registerInventoryDescriptionRefreshSchedule } from '../../services/inventoryDescriptionRefreshScheduler.mjs';

const DAY = 86_400_000;
function setup({ open = false } = {}) {
  const log = { warn: jest.fn(async () => 'entry-id'), debug: jest.fn() }, closer = { close: jest.fn(async () => 1) };
  const database = { query: jest.fn(async () => ({ rows: open ? [{}] : [] })) };
  return { log, closer, database, notice: createSizeLimitNotice({ log, closer, database }) };
}

test('a limit is reported once however often it is met, closes when the size is back, and can be reported again', async () => {
  const { log, closer, database, notice } = setup(), { message } = SIZE_LIMIT_PARTS.learned_fit_movie;
  await Promise.all([notice.reached('learned_fit_movie', { titles: 50_001 }), notice.reached('learned_fit_movie'), notice.reached('learned_fit_movie')]);
  expect(log.warn).toHaveBeenCalledTimes(1);
  expect(log.warn).toHaveBeenCalledWith(message, { limit: expect.stringContaining('50,000 movies'), effect: expect.any(String),
    stillWorks: expect.any(String), current: { titles: 50_001 }, closes: expect.stringContaining('closes by itself') });
  expect(database.query).toHaveBeenCalledTimes(1); expect(closer.close).not.toHaveBeenCalled();
  for (let i = 0; i < 3; i++) await notice.cleared('learned_fit_movie');
  expect(closer.close).toHaveBeenCalledTimes(1);
  expect(closer.close).toHaveBeenCalledWith(expect.objectContaining({ level: 'WARN', module: 'SizeLimit', message, hold: 'never' }));
  await notice.reached('learned_fit_movie');
  expect(log.warn).toHaveBeenCalledTimes(2);
});

test('after a restart an open entry is not written again, and the first look closes one that is out of date', async () => {
  const known = setup({ open: true });
  await known.notice.reached('policy_comparison');
  expect(known.log.warn).not.toHaveBeenCalled();
  const fresh = setup({ open: true });
  await fresh.notice.cleared('policy_comparison');
  expect(fresh.closer.close).toHaveBeenCalledTimes(1);
});

test('movies and TV shows have entries of their own', async () => {
  const { log, closer, notice } = setup();
  await notice.reached('learned_fit_movie'); await notice.reached('learned_fit_tv'); await notice.cleared('learned_fit_tv');
  expect(new Set(log.warn.mock.calls.map(([message]) => message)).size).toBe(2);
  expect(closer.close.mock.calls.map(([request]) => request.message)).toEqual([SIZE_LIMIT_PARTS.learned_fit_tv.message]);
});

test('a notice replaces only failures that named the same limit as their cause', async () => {
  const { closer, notice } = setup();
  for (const partId of Object.keys(SIZE_LIMIT_PARTS)) if (partId !== 'policy_comparison') await notice.reached(partId);
  expect(closer.close).not.toHaveBeenCalled();
  await notice.reached('policy_comparison');
  expect(closer.close.mock.calls).toEqual([[expect.objectContaining({ level: 'ERROR', module: 'SchedulerService', hold: 'never',
    message: 'Failed scheduled task: automatic-source-pair-evaluation',
    metadataFilter: { taskFailureCode: 'automatic_source_pair_evaluation_unavailable:evidence_budget' } })]]);
});

test.each(['database', 'log', 'closer'])('without the %s nothing rejects, and the next call tries again', async broken => {
  const { log, closer, database, notice } = setup();
  if (broken === 'database') database.query.mockRejectedValueOnce(new Error('PRIVATE offline'));
  if (broken === 'log') log.warn.mockResolvedValueOnce(null);
  if (broken === 'closer') closer.close.mockRejectedValueOnce(new Error('PRIVATE offline'));
  await expect(notice.reached('policy_comparison')).resolves.toBeUndefined();
  expect(log.debug).toHaveBeenCalledTimes(1); expect(JSON.stringify(log.debug.mock.calls)).not.toContain('PRIVATE');
  await notice.reached('policy_comparison');
  expect(database.query).toHaveBeenCalledTimes(2); expect(log.warn).toHaveBeenCalled();
  await notice.reached('policy_comparison');
  expect(database.query).toHaveBeenCalledTimes(2);
});

test('every part explains itself without internal words', () => {
  for (const { message, limit, effect, stillWorks } of Object.values(SIZE_LIMIT_PARTS)) {
    for (const text of [message, limit, effect, stillWorks]) expect(text).toMatch(/^[A-Z]/);
    expect([message, limit, effect, stillWorks].join(' ')).not.toMatch(/_|budget|evidence_|snapshot|payload|vector/i);
  }
});

test('a task above its limit rests for a day, looks again, and only a run within the limit clears the notice', async () => {
  let now = 5, result = { status: 'failed', reason: 'evidence_budget' };
  const notice = { reached: jest.fn(async () => {}), cleared: jest.fn(async () => {}) }, attempt = jest.fn(async () => result);
  const run = withSizeLimit('purpose_review', attempt, { notice, steadyNow: () => now });
  const paused = { status: 'paused', reason: 'size_limit' };
  expect(await run()).toEqual(paused); now += DAY - 1; expect(await run()).toEqual(paused);
  expect(attempt).toHaveBeenCalledTimes(1);
  now += 1; expect(await run()).toEqual(paused);
  expect(attempt).toHaveBeenCalledTimes(2); expect(notice.reached).toHaveBeenCalledTimes(2);
  now += DAY; result = { status: 'cooldown' };
  expect(await run()).toBe(result); expect(notice.cleared).not.toHaveBeenCalled();
  for (const reason of ['deadline', 'evaluation_unavailable', undefined]) { result = { status: 'failed', reason }; expect(await run()).toBe(result); }
  result = { status: 'deferred', reason: 'busy' }; expect(await run()).toBe(result);
  result = { status: 'evaluated' }; expect(await run()).toBe(result);
  expect(notice.cleared.mock.calls).toEqual([['purpose_review']]); expect(notice.reached).toHaveBeenCalledTimes(2);
});

test.each([{ status: 'evaluated' }, { status: 'unchanged' }, { status: 'up_to_date' }, { status: 'warming_cache' }, { status: 'empty_corpus' },
  { status: 'disabled' }, { status: 'unsupported_provider' }, { status: 'deferred', reason: 'disabled' }, { status: 'deferred', reason: 'unsupported_provider' },
])('%j ends the notice, because the limit does not apply any more', async result => {
  const notice = { reached: jest.fn(), cleared: jest.fn(async () => {}) };
  expect(await withSizeLimit('description_refresh', async () => result, { notice })()).toBe(result);
  expect(notice.cleared.mock.calls).toEqual([['description_refresh']]); expect(notice.reached).not.toHaveBeenCalled();
});

test.each([[registerAutomaticSourcePairSchedule, 'policy_comparison', 'evaluated'],
  [registerAutomaticDestinationEvaluationSchedule, 'destination_review', 'unchanged'],
  [registerEvidenceGapAuditSchedule, 'evidence_audit', 'evaluated'], [registerPurposeEvaluationSchedule, 'purpose_review', 'unchanged'],
  [registerInventoryDescriptionRefreshSchedule, 'description_refresh', 'up_to_date'],
])('%p reports its limit instead of failing, and keeps failing for every other reason', async (register, partId, finished) => {
  const scheduler = { schedule: jest.fn(), scheduleInitial: jest.fn() }, worker = { run: jest.fn(), stop: jest.fn() };
  const notice = { reached: jest.fn(async () => {}), cleared: jest.fn(async () => {}) };
  let steady = 0;
  register(scheduler, { worker, notice, steadyNow: () => steady, log: { info: jest.fn(), warn: jest.fn() } });
  const handler = scheduler.schedule.mock.calls[0][2]; steady = DAY;
  worker.run.mockResolvedValueOnce({ status: finished });
  await expect(handler()).resolves.toEqual({ status: finished });
  worker.run.mockResolvedValueOnce({ status: 'failed', reason: 'deadline' });
  await expect(handler()).rejects.toThrow('unavailable');
  worker.run.mockResolvedValueOnce({ status: 'failed', reason: 'evidence_budget' });
  await expect(handler()).resolves.toEqual({ status: 'paused', reason: 'size_limit' });
  await expect(handler()).resolves.toEqual({ status: 'paused', reason: 'size_limit' });
  expect(worker.run).toHaveBeenCalledTimes(3);
  expect(notice.cleared.mock.calls).toEqual([[partId]]); expect(notice.reached.mock.calls).toEqual([[partId]]);
  const { replaces } = SIZE_LIMIT_PARTS[partId];
  if (replaces) expect(replaces.task).toBe(scheduler.schedule.mock.calls[0][0]);
});
