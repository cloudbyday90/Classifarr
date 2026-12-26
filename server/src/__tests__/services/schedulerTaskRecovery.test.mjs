/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, jest, test } from '@jest/globals';
import { createSchedulerTaskRecovery, scheduledTaskFailureMessage } from '../../services/schedulerTaskRecovery.mjs';
import { COMPARISON_WARNING } from '../../services/comparisonIncidentRepository.mjs';
import { createInventoryDescriptionRecovery } from '../../services/inventoryDescriptionRecovery.mjs';
import { registerInventoryDescriptionRefreshSchedule } from '../../services/inventoryDescriptionRefreshScheduler.mjs';
import { registerInventoryRepresentativeProfileSchedule } from '../../services/inventoryRepresentativeProfileScheduler.mjs';
import { registerEvidenceGapAuditSchedule } from '../../services/evidenceGapAuditScheduler.mjs';
import { registerPurposeEvaluationSchedule } from '../../services/purposeEvaluationScheduler.mjs';
import { registerAutomaticSourcePairSchedule } from '../../services/automaticSourcePairScheduler.mjs';
import { registerAutomaticDestinationEvaluationSchedule } from '../../services/automaticDestinationEvaluationScheduler.mjs';
import { registerLiveMultiScaleSchedule } from '../../services/liveMultiScaleScheduler.mjs';

const PROVEN = {
  'inventory-description-refresh': ['up_to_date'],
  'inventory-representative-profile-refresh': ['published', 'up_to_date'],
  'evidence-gap-audit': ['evaluated', 'unchanged'],
  'purpose-evaluation': ['evaluated', 'unchanged'],
  'automatic-source-pair-evaluation': ['evaluated', 'unchanged'],
  'automatic-destination-evaluation': ['evaluated', 'unchanged'],
  'inventory-multi-scale-context': ['ready', 'revalidated'],
};
const names = Object.keys(PROVEN);
const statuses = [...new Set(Object.values(PROVEN).flat())];
const NOT_PROVEN = ['not_due', 'cooldown', 'yielded', 'deferred', 'busy', 'superseded', 'degraded', 'invalidated',
  'unavailable', 'disabled', 'unsupported_provider', 'empty_corpus', 'warming_cache', 'waiting_for_retry',
  'already_running', 'cancelled', 'stopped', 'failed', undefined];

function setup() {
  const recovery = { recovered: jest.fn(async () => {}), failed: jest.fn() };
  return { recovery, tasks: createSchedulerTaskRecovery({ recovery }) };
}

describe('which reports prove a recovery', () => {
  test.each(names.flatMap(name => PROVEN[name].map(status => [name, status])))('%s: %s', async (name, status) => {
    const { recovery, tasks } = setup();
    await tasks.completed(name, { status, detail: 'kept out' }, 1234);
    expect(recovery.recovered).toHaveBeenCalledTimes(1);
    const [key, requests] = recovery.recovered.mock.calls[0];
    expect(key).toBe(`task:${name}`);
    expect(requests[0]).toEqual({ level: 'ERROR', module: 'SchedulerService', message: `Failed scheduled task: ${name}`,
      hold: 'when_frequent', kind: 'scheduled_task_completed', elapsedMs: 1234, proof: status,
      note: expect.stringMatching(/^Closed automatically\. A later run of this scheduled task finished its work/) });
    expect(requests).toHaveLength(['inventory-description-refresh', 'inventory-multi-scale-context'].includes(name) ? 2 : 1);
  });

  test('no other report does, whatever the task', async () => {
    const { recovery, tasks } = setup();
    for (const name of names) {
      const others = statuses.filter(status => !PROVEN[name].includes(status));
      for (const status of [...NOT_PROVEN, ...others]) await tasks.completed(name, { status }, 1);
      for (const report of [undefined, null, true, 'ready', ...PROVEN[name], 7, [], {}]) await tasks.completed(name, report, 1);
    }
    expect(recovery.recovered).not.toHaveBeenCalled();
  });

  test('a task that is not listed does nothing', async () => {
    const { recovery, tasks } = setup();
    for (const name of ['library-sync', 'gap-analysis', 'constructor', '', undefined]) {
      for (const status of statuses) await tasks.completed(name, { status }, 1);
      tasks.failed(name);
    }
    expect(recovery.recovered).not.toHaveBeenCalled(); expect(recovery.failed).not.toHaveBeenCalled();
  });

  test('a failure is passed on for every listed task under the key of its recovery', () => {
    const { recovery, tasks } = setup();
    names.forEach(name => tasks.failed(name));
    expect(recovery.failed.mock.calls).toEqual(names.map(name => [`task:${name}`]));
  });
});

describe('what the other two warnings are', () => {
  test('the description warning is the one that the refresh writes', async () => {
    const { recovery, tasks } = setup(), log = { warn: jest.fn(), info: jest.fn() };
    createInventoryDescriptionRecovery({ log }).failed(new Error('fixture'));
    await tasks.completed('inventory-description-refresh', { status: 'up_to_date' }, 1);
    expect(recovery.recovered.mock.calls[0][1][1]).toEqual({ level: 'WARN', module: 'InventoryDescriptionRecovery',
      message: log.warn.mock.calls[0][0], hold: 'when_frequent', kind: 'description_refresh_caught_up',
      elapsedMs: 1, proof: 'up_to_date', note: expect.stringMatching(/^Closed automatically\. The description refresh later caught up/) });
  });

  test('comparison warnings close whoever wrote them and are never held', async () => {
    const { recovery, tasks } = setup();
    await tasks.completed('inventory-multi-scale-context', { status: 'revalidated' }, 1);
    expect(recovery.recovered.mock.calls[0][1][1]).toEqual({ level: 'WARN', module: 'LibraryComparisonContext',
      message: COMPARISON_WARNING, hold: 'never', kind: 'comparison_verified', elapsedMs: 1, proof: 'revalidated',
      note: expect.stringMatching(/^Closed automatically\. Library comparison was later verified/) });
  });
});

test('the listed names are the registered ones, and none runs under a lock that would drop its report', () => {
  const scheduler = { schedule: jest.fn(), scheduleInitial: jest.fn() };
  const worker = { run: jest.fn(), stop: jest.fn() };
  const log = { info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() };
  for (const register of [registerInventoryDescriptionRefreshSchedule, registerInventoryRepresentativeProfileSchedule,
    registerEvidenceGapAuditSchedule, registerPurposeEvaluationSchedule, registerAutomaticSourcePairSchedule,
    registerAutomaticDestinationEvaluationSchedule, registerLiveMultiScaleSchedule]) register(scheduler, { worker, log });
  scheduler.liveMultiScaleWorker.stop(); scheduler.inventoryRepresentativeProfileWorker.stop();
  expect(scheduler.schedule.mock.calls.map(([name]) => name)).toEqual(names);
  expect(scheduler.scheduleInitial.mock.calls.map(([name]) => name)).toEqual(names);
  expect(scheduler.schedule.mock.calls.map(call => call[3])).toEqual(names.map(() => null));
  expect(scheduler.scheduleInitial.mock.calls.map(call => call[3] ?? null)).toEqual(names.map(() => null));
});

test('the runner and recovery share one failure message', () => {
  expect(scheduledTaskFailureMessage('evidence-gap-audit')).toBe('Failed scheduled task: evidence-gap-audit');
});
