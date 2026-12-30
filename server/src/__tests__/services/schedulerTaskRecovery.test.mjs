/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, jest, test } from '@jest/globals';
import { closeRetiredTaskEntries, createSchedulerTaskRecovery, scheduledTaskFailureMessage } from '../../services/schedulerTaskRecovery.mjs';
import { COMPARISON_WARNING } from '../../services/comparisonIncidentRepository.mjs';
import { createInventoryDescriptionRecovery } from '../../services/inventoryDescriptionRecovery.mjs';
import { registerInventoryDescriptionRefreshSchedule } from '../../services/inventoryDescriptionRefreshScheduler.mjs';
import { registerEvidenceGapAuditSchedule } from '../../services/evidenceGapAuditScheduler.mjs';
import { registerPurposeEvaluationSchedule } from '../../services/purposeEvaluationScheduler.mjs';
import { registerAutomaticSourcePairSchedule } from '../../services/automaticSourcePairScheduler.mjs';
import { registerAutomaticDestinationEvaluationSchedule } from '../../services/automaticDestinationEvaluationScheduler.mjs';

const PROVEN = {
  'inventory-description-refresh': ['up_to_date'],
  'evidence-gap-audit': ['evaluated', 'unchanged'],
  'purpose-evaluation': ['evaluated', 'unchanged'],
  'automatic-source-pair-evaluation': ['evaluated', 'unchanged'],
  'automatic-destination-evaluation': ['evaluated', 'unchanged'],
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
    expect(requests).toHaveLength(name === 'inventory-description-refresh' ? 2 : 1);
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

describe('what the other warning is', () => {
  test('the description warning is the one that the refresh writes', async () => {
    const { recovery, tasks } = setup(), log = { warn: jest.fn(), info: jest.fn() };
    createInventoryDescriptionRecovery({ log }).failed(new Error('fixture'));
    await tasks.completed('inventory-description-refresh', { status: 'up_to_date' }, 1);
    expect(recovery.recovered.mock.calls[0][1][1]).toEqual({ level: 'WARN', module: 'InventoryDescriptionRecovery',
      message: log.warn.mock.calls[0][0], hold: 'when_frequent', kind: 'description_refresh_caught_up',
      elapsedMs: 1, proof: 'up_to_date', note: expect.stringMatching(/^Closed automatically\. The description refresh later caught up/) });
  });

});

test('the listed names are the registered ones, and none runs under a lock that would drop its report', () => {
  const scheduler = { schedule: jest.fn(), scheduleInitial: jest.fn() };
  const worker = { run: jest.fn(), stop: jest.fn() };
  const log = { info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() };
  for (const register of [registerInventoryDescriptionRefreshSchedule,
    registerEvidenceGapAuditSchedule, registerPurposeEvaluationSchedule, registerAutomaticSourcePairSchedule,
    registerAutomaticDestinationEvaluationSchedule]) register(scheduler, { worker, log });
  expect(scheduler.schedule.mock.calls.map(([name]) => name)).toEqual(names);
  expect(scheduler.scheduleInitial.mock.calls.map(([name]) => name)).toEqual(names);
  expect(scheduler.schedule.mock.calls.map(call => call[3])).toEqual(names.map(() => null));
  expect(scheduler.scheduleInitial.mock.calls.map(call => call[3] ?? null)).toEqual(names.map(() => null));
});

describe('entries of the two removed background checks', () => {
  test('each of their messages is closed until nothing is left, and no other task is named', async () => {
    const left = new Map([['Failed scheduled task: inventory-multi-scale-context', [4000, 67, 0]], [COMPARISON_WARNING, [16, 0]]]);
    const closer = { close: jest.fn(async ({ message }) => left.get(message)?.shift() ?? 0) };
    await closeRetiredTaskEntries({ closer });
    const calls = closer.close.mock.calls.map(([request]) => request);
    expect(calls.map(({ level, module, message }) => `${level} ${module}: ${message}`)).toEqual([
      'ERROR SchedulerService: Failed scheduled task: inventory-representative-profile-refresh',
      ...Array(3).fill('ERROR SchedulerService: Failed scheduled task: inventory-multi-scale-context'),
      'WARN InventoryRepresentativeProfile: Inventory refresh readiness check failed; heavy work remains deferred',
      'WARN RepresentativeValidation: Library comparison data failed validation',
      ...Array(2).fill(`WARN LibraryComparisonContext: ${COMPARISON_WARNING}`),
      'WARN LibraryComparisonContext: Library comparison incident persistence deferred',
    ]);
    for (const request of calls) {
      expect(request).toMatchObject({ hold: 'never', elapsedMs: 0, kind: 'background_check_removed', proof: 'task_removed',
        note: expect.stringMatching(/removed from Classifarr, so there is nothing to do/) });
    }
  });

  test('a store that never runs empty ends the round, and one that fails says so', async () => {
    const endless = { close: jest.fn(async () => 500) };
    await closeRetiredTaskEntries({ closer: endless });
    expect(endless.close).toHaveBeenCalledTimes(6 * 20);
    await expect(closeRetiredTaskEntries({ closer: { close: async () => { throw new Error('offline'); } } })).rejects.toThrow('offline');
  });
});

test('the runner and recovery share one failure message', () => {
  expect(scheduledTaskFailureMessage('evidence-gap-audit')).toBe('Failed scheduled task: evidence-gap-audit');
});
