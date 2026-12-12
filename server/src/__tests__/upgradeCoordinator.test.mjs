/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { jest } from '@jest/globals';
import { isUpgradeHoldReason } from '../config/upgradeMaintenanceContract.mjs';
import { createUpgradeCoordinator, startUpgradeCoordinator, UPGRADE_ASSESSMENT_INTERVAL_MS, UPGRADE_STEPS }
  from '../services/upgradeCoordinator.mjs';

const START = new Date('2026-12-11T12:00:00.000Z');
const POSTGRES_17 = Object.freeze({ versionNum: 170004, major: 17, minimumMajor: 18, supported: false });
const held = (reasons = ['postgres_version_unsupported']) => ({ reasons, heldBefore: '20990101_000000_program.sql', postgres: POSTGRES_17 });

function fakeState(reasons) {
  let current = [...reasons];
  return {
    setReasons: jest.fn(next => {
      if (!Array.isArray(next) || !next.every(isUpgradeHoldReason)) throw new Error('upgrade_reason_invalid');
      current = [...next];
    }),
    getState: () => ({ reasons: current, signInAvailable: true }),
  };
}

function setup({ assess = jest.fn().mockResolvedValue(held()), rerun = 'supervisor' } = {}) {
  const state = fakeState(['postgres_version_unsupported']);
  const requestRerun = jest.fn(() => true);
  const database = { pool: {} };
  const coordinator = createUpgradeCoordinator({ database, state, requestRerun, rerun, schemaEnvironment: { MIGRATIONS_DIR: '/fixed' },
    assessment: held(), assess });
  return { coordinator, state, requestRerun, assess, database };
}

beforeEach(() => { jest.useFakeTimers({ now: START }); });
afterEach(() => { jest.useRealTimers(); });

test('checks on a 30 second cadence, the first one interval after the start assessment', async () => {
  const s = setup();
  expect(UPGRADE_ASSESSMENT_INTERVAL_MS).toBe(30_000);
  s.coordinator.start();
  expect(s.coordinator.getStatus().check.nextCheckAt).toBe('2026-12-11T12:00:30.000Z');
  await jest.advanceTimersByTimeAsync(29_999);
  expect(s.assess).not.toHaveBeenCalled();
  await jest.advanceTimersByTimeAsync(1);
  expect(s.assess).toHaveBeenCalledWith({ database: s.database, environment: { MIGRATIONS_DIR: '/fixed' } });
  await jest.advanceTimersByTimeAsync(30_000);
  expect(s.assess).toHaveBeenCalledTimes(2);
  expect(s.coordinator.getStatus().check).toMatchObject({ intervalMs: 30_000, lastCheckedAt: '2026-12-11T12:01:00.000Z',
    nextCheckAt: '2026-12-11T12:01:30.000Z', failure: null });
  s.coordinator.stop();
});

test('single-flight: overlapping requests share one check, and the next waits a full interval after it settles', async () => {
  let release;
  const assess = jest.fn(() => new Promise(resolve => { release = () => resolve(held()); }));
  const s = setup({ assess });
  s.coordinator.start();
  await jest.advanceTimersByTimeAsync(30_000);
  const joined = s.coordinator.checkNow();
  await jest.advanceTimersByTimeAsync(120_000);
  expect(assess).toHaveBeenCalledTimes(1);
  release();
  await joined;
  expect(s.coordinator.getStatus().check.nextCheckAt).toBe('2026-12-11T12:03:00.000Z');
  await jest.advanceTimersByTimeAsync(29_999);
  expect(assess).toHaveBeenCalledTimes(1);
  s.coordinator.stop();
});

test('still held: reasons follow the assessment and no ready request is made', async () => {
  const assess = jest.fn().mockResolvedValue(held(['postgres_version_unsupported', 'dump_required']));
  const s = setup({ assess });
  await s.coordinator.checkNow();
  expect(s.state.setReasons).toHaveBeenLastCalledWith(['postgres_version_unsupported', 'dump_required']);
  expect(s.requestRerun).not.toHaveBeenCalled();
  expect(s.coordinator.getStatus()).toMatchObject({ state: 'held', reasons: [{ id: 'postgres_version_unsupported' }, { id: 'dump_required' }] });
  s.coordinator.stop();
});

test('a cleared hold requests the ready exit exactly once and stops checking', async () => {
  const assess = jest.fn().mockResolvedValue({ reasons: [], heldBefore: '20990101_000000_program.sql', postgres: { ...POSTGRES_17, versionNum: 180001, major: 18, supported: true } });
  const s = setup({ assess });
  s.coordinator.start();
  await jest.advanceTimersByTimeAsync(30_000);
  expect(s.requestRerun.mock.calls).toEqual([['cleared']]);
  expect(s.state.getState().reasons).toEqual([]);
  expect(s.coordinator.getStatus()).toMatchObject({ state: 'ready', reasons: [], check: { nextCheckAt: null } });
  await s.coordinator.checkNow();
  await jest.advanceTimersByTimeAsync(300_000);
  expect(assess).toHaveBeenCalledTimes(1);
  expect(s.requestRerun).toHaveBeenCalledTimes(1);
});

test.each([
  ['an assessment error', () => Promise.reject(new Error('connection refused'))],
  ['an unknown reason', () => Promise.resolve(held(['private_reason']))],
  ['a malformed result', () => Promise.resolve({ reasons: 'none' })],
])('%s keeps the update held, reports the failure and tries again', async (_label, outcome) => {
  const assess = jest.fn(outcome);
  const s = setup({ assess });
  s.coordinator.start();
  await jest.advanceTimersByTimeAsync(30_000);
  expect(s.requestRerun).not.toHaveBeenCalled();
  expect(s.state.getState().reasons).toEqual(['postgres_version_unsupported']);
  expect(s.coordinator.getStatus()).toMatchObject({ state: 'held', check: { failure: 'assessment_failed',
    lastFailedAt: '2026-12-11T12:00:30.000Z', lastCheckedAt: '2026-12-11T12:00:00.000Z', nextCheckAt: '2026-12-11T12:01:00.000Z' } });
  assess.mockResolvedValue(held());
  await jest.advanceTimersByTimeAsync(30_000);
  expect(s.coordinator.getStatus().check).toMatchObject({ failure: null, lastCheckedAt: '2026-12-11T12:01:00.000Z' });
  s.coordinator.stop();
});

test('stop cancels the schedule and discards a check that clears after it', async () => {
  let release;
  const assess = jest.fn(() => new Promise(resolve => { release = () => resolve({ reasons: [], heldBefore: null, postgres: null }); }));
  const s = setup({ assess });
  s.coordinator.start();
  await jest.advanceTimersByTimeAsync(30_000);
  s.coordinator.stop();
  release();
  await jest.advanceTimersByTimeAsync(300_000);
  expect(s.requestRerun).not.toHaveBeenCalled();
  expect(s.state.setReasons).not.toHaveBeenCalled();
  expect(assess).toHaveBeenCalledTimes(1);
  expect(s.coordinator.getStatus().check.nextCheckAt).toBeNull();
  await s.coordinator.checkNow();
  expect(assess).toHaveBeenCalledTimes(1);
  const idle = setup();
  idle.coordinator.start();
  idle.coordinator.stop();
  await jest.advanceTimersByTimeAsync(300_000);
  expect(idle.assess).not.toHaveBeenCalled();
});

test('status: reasons with the server version, placeholder steps, unavailable actions and the re-run mode', () => {
  const s = setup({ rerun: 'restart' });
  const status = s.coordinator.getStatus();
  expect(status).toEqual({
    mode: 'upgrade',
    state: 'held',
    reasons: [{ id: 'postgres_version_unsupported', postgres: POSTGRES_17 }],
    heldBefore: '20990101_000000_program.sql',
    steps: UPGRADE_STEPS.map(id => ({ id, status: 'pending', progress: null, updatedAt: null, lastError: null })),
    progress: { stepsComplete: 0, stepsTotal: 4 },
    lastError: null,
    work: [],
    backup: null,
    actions: [
      { id: 'cancel', available: false, unavailableReason: 'nothing_running' },
      { id: 'retry', available: false, unavailableReason: 'nothing_to_retry' },
      { id: 'delete_oldest', available: false, unavailableReason: 'storage_not_full' },
      { id: 'attest', available: false, unavailableReason: 'backup_possible' },
      { id: 'pause', available: false, unavailableReason: 'nothing_to_pause' },
      { id: 'resume', available: false, unavailableReason: 'nothing_paused' },
    ],
    rerun: 'restart',
    check: { intervalMs: 30_000, lastCheckedAt: '2026-12-11T12:00:00.000Z', nextCheckAt: null, lastFailedAt: null, failure: null },
  });
  expect(UPGRADE_STEPS).toEqual(['reconcile', 'backup', 'verify', 'apply']);
  // A caller cannot change the coordinator through a returned status.
  status.reasons[0].postgres.major = 99;
  expect(s.coordinator.getStatus().reasons[0].postgres.major).toBe(17);
});

test('without a backup driver, the backup actions are unavailable and change nothing', async () => {
  const s = setup();
  for (const name of ['cancel', 'retry', 'deleteOldest', 'attest']) {
    expect(await s.coordinator.backupActions[name]({ workKind: 'pre_contract_dump', workKey: 'a.sql', revision: 0 }))
      .toEqual({ outcome: 'unavailable', work: null });
  }
  expect(s.assess).not.toHaveBeenCalled();
  expect(s.requestRerun).not.toHaveBeenCalled();
});

test('the start hook starts the schedule; an invalid interval is refused', async () => {
  const state = fakeState(['dump_required']);
  const assess = jest.fn().mockResolvedValue(held(['dump_required']));
  const coordinator = startUpgradeCoordinator({ database: {}, state, requestRerun: jest.fn(), rerun: 'supervisor', assess });
  expect(coordinator.getStatus().check).toMatchObject({ lastCheckedAt: null, nextCheckAt: '2026-12-11T12:00:30.000Z' });
  expect(coordinator.getStatus().reasons).toEqual([{ id: 'dump_required' }]);
  await jest.advanceTimersByTimeAsync(30_000);
  expect(assess).toHaveBeenCalledWith({ database: {}, environment: {} });
  coordinator.stop();
  expect(() => createUpgradeCoordinator({ state, requestRerun: jest.fn(), intervalMs: 0 })).toThrow('upgrade_assessment_interval_invalid');
});

const workRow = (overrides = {}) => ({ workKind: 'key_backfill', workKey: 'media_items.id', domain: 'media', mode: 'fill_own_uid',
  status: 'running', rowsTotal: 1000, rowsDone: 400, rowsUnresolved: 0, reasonId: null, attempts: 0, revision: 3,
  verifiedAt: null, startedAt: '2026-12-11T11:59:00.000Z', updatedAt: '2026-12-11T11:59:30.000Z', completedAt: null,
  enrolled: true, saved: true, actions: { pause: true, resume: false }, ...overrides });

function fakeReconcile({ work = [workRow()], order = [] } = {}) {
  const driver = {
    work,
    runTick: jest.fn(async () => { order.push('tick'); return { status: 'ran', batches: 1, outcome: 'filled' }; }),
    readWork: jest.fn(async () => { order.push('read'); return driver.work; }),
    setPaused: jest.fn(async (_action, paused) => ({ outcome: 'changed', work: workRow({ status: paused ? 'paused' : 'running' }) })),
    stop: jest.fn(),
  };
  return driver;
}

function setupWithReconcile({ reconcile = fakeReconcile(), assess = jest.fn().mockResolvedValue(held(['reconcile_incomplete'])) } = {}) {
  const state = fakeState(['reconcile_incomplete']);
  const requestRerun = jest.fn(() => true);
  const coordinator = createUpgradeCoordinator({ database: { pool: {} }, state, requestRerun, rerun: 'supervisor',
    assessment: held(['reconcile_incomplete']), assess, reconcile });
  return { coordinator, state, requestRerun, assess, reconcile };
}

test('each check runs one reconciler tick, then reads saved work, then assesses, all single-flight', async () => {
  const order = [];
  const reconcile = fakeReconcile({ order });
  const assess = jest.fn(async () => { order.push('assess'); return held(['reconcile_incomplete']); });
  const s = setupWithReconcile({ reconcile, assess });
  s.coordinator.start();
  await jest.advanceTimersByTimeAsync(30_000);
  const joined = s.coordinator.checkNow();
  await joined;
  expect(order).toEqual(['tick', 'read', 'assess', 'tick', 'read', 'assess']);
  const status = s.coordinator.getStatus();
  expect(status.steps[0]).toEqual({ id: 'reconcile', status: 'running', progress: { done: 400, total: 1000 },
    updatedAt: '2026-12-11T11:59:30.000Z', lastError: null });
  expect(status.work).toEqual([workRow()]);
  expect(status.actions.find(action => action.id === 'pause')).toEqual({ id: 'pause', available: true, unavailableReason: null });
  // A caller cannot change the saved work through a returned status.
  status.work[0].actions.pause = false;
  expect(s.coordinator.getStatus().work[0].actions.pause).toBe(true);
  s.coordinator.stop();
  expect(reconcile.stop).toHaveBeenCalledTimes(1);
});

test('a reconciler failure or unreadable work never skips the assessment', async () => {
  const reconcile = fakeReconcile();
  reconcile.runTick.mockRejectedValueOnce(new Error('connection lost'));
  reconcile.readWork.mockRejectedValueOnce(new Error('connection lost'));
  const s = setupWithReconcile({ reconcile });
  await s.coordinator.checkNow();
  expect(s.assess).toHaveBeenCalledTimes(1);
  expect(s.coordinator.getStatus().work).toEqual([]);
  await s.coordinator.checkNow();
  expect(s.coordinator.getStatus().work).toHaveLength(1);
  s.coordinator.stop();
});

test('a complete reconcile step counts toward progress; a failed row names its reason', async () => {
  const reconcile = fakeReconcile({ work: [workRow({ status: 'complete', rowsDone: 1000, verifiedAt: '2026-12-11T11:59:40.000Z',
    actions: { pause: false, resume: false } })] });
  const s = setupWithReconcile({ reconcile });
  await s.coordinator.checkNow();
  expect(s.coordinator.getStatus().progress).toEqual({ stepsComplete: 1, stepsTotal: 4 });
  reconcile.work = [workRow({ status: 'failed', reasonId: 'unresolved_references', rowsUnresolved: 2, actions: { pause: false, resume: true } })];
  await s.coordinator.checkNow();
  const status = s.coordinator.getStatus();
  expect(status.steps[0]).toMatchObject({ status: 'failed', lastError: { reasonId: 'unresolved_references', at: '2026-12-11T11:59:30.000Z' } });
  expect(status.actions.find(action => action.id === 'resume')).toEqual({ id: 'resume', available: true, unavailableReason: null });
  s.coordinator.stop();
});

test('pause and resume go to the driver with the action named; a change refreshes work and starts a check', async () => {
  const s = setupWithReconcile();
  const action = { workKind: 'key_backfill', workKey: 'media_items.id', revision: 3 };
  const paused = await s.coordinator.pauseWork(action);
  expect(paused.outcome).toBe('changed');
  expect(s.reconcile.setPaused).toHaveBeenLastCalledWith(action, true);
  await jest.advanceTimersByTimeAsync(0);
  // Refreshed once for the action, once more by the check it started.
  expect(s.reconcile.readWork).toHaveBeenCalledTimes(2);
  expect(s.reconcile.runTick).toHaveBeenCalledTimes(1);
  expect(s.assess).toHaveBeenCalledTimes(1);
  s.reconcile.setPaused.mockResolvedValueOnce({ outcome: 'conflict', work: workRow({ revision: 4 }) });
  const conflict = await s.coordinator.resumeWork(action);
  expect(conflict.outcome).toBe('conflict');
  expect(s.reconcile.setPaused).toHaveBeenLastCalledWith(action, false);
  await jest.advanceTimersByTimeAsync(0);
  expect(s.assess).toHaveBeenCalledTimes(1);
  s.coordinator.stop();
  expect(await s.coordinator.pauseWork(action)).toEqual({ outcome: 'unavailable', work: null });
  expect(s.reconcile.setPaused).toHaveBeenCalledTimes(2);
});

const DUMP_TARGET = Object.freeze({ heldBefore: '20990101_000000_program.sql', domain: 'media', ledgerDigest: 'a'.repeat(64),
  ledgerCount: 3, evidence: { status: 'none', evidence: null } });
const heldForBackup = (reasons = ['dump_required'], dump = DUMP_TARGET) => ({ ...held(reasons), dump });

function fakeDump({ order = [], runIfDue = async () => ({ ran: true, outcome: 'complete' }) } = {}) {
  return {
    refresh: jest.fn(async target => { order.push(`refresh:${target ? 'target' : 'none'}`); }),
    runIfDue: jest.fn(async target => { order.push('backup'); return runIfDue(target); }),
    steps: jest.fn(() => [{ id: 'backup', status: 'running', progress: null, updatedAt: null, lastError: null },
      { id: 'verify', status: 'failed', progress: null, updatedAt: null, lastError: { reasonId: 'verify_read_failed', at: 'x' } }]),
    actions: jest.fn(() => [{ id: 'cancel', available: true, unavailableReason: null },
      { id: 'retry', available: false, unavailableReason: 'nothing_to_retry' }]),
    status: jest.fn(() => ({ workKind: 'pre_contract_dump', status: 'running' })),
    cancel: jest.fn(async () => ({ outcome: 'changed', work: { status: 'cancelled' } })),
    retry: jest.fn(async () => ({ outcome: 'conflict', work: null })),
    deleteOldest: jest.fn(async () => ({ outcome: 'changed', work: null })),
    attest: jest.fn(async () => ({ outcome: 'changed', work: null })),
    stop: jest.fn(),
  };
}

function setupWithDump({ dump = fakeDump(), assess = jest.fn().mockResolvedValue(heldForBackup()), reconcile = null } = {}) {
  const state = fakeState(['dump_required']);
  const requestRerun = jest.fn(() => true);
  const coordinator = createUpgradeCoordinator({ database: { pool: {} }, state, requestRerun, rerun: 'supervisor',
    assessment: heldForBackup(), assess, dump, reconcile });
  return { coordinator, state, requestRerun, assess, dump };
}

test('a check that finds only backup reasons runs the backup inside the check, then assesses again and becomes ready', async () => {
  const order = [];
  const assess = jest.fn(async () => { order.push('assess'); return assess.mock.calls.length > 1 ? heldForBackup([]) : heldForBackup(); });
  const s = setupWithDump({ dump: fakeDump({ order }), assess });
  s.coordinator.start();
  expect(order).toEqual(['refresh:target']);
  await jest.advanceTimersByTimeAsync(30_000);
  expect(order).toEqual(['refresh:target', 'assess', 'refresh:target', 'backup', 'assess', 'refresh:target']);
  expect(s.dump.runIfDue).toHaveBeenCalledWith(DUMP_TARGET);
  expect(s.requestRerun.mock.calls).toEqual([['cleared']]);
});

test.each([
  ['another reason still holds', heldForBackup(['reconcile_incomplete', 'dump_required'])],
  ['the PostgreSQL version holds', heldForBackup(['postgres_version_unsupported', 'dump_required'])],
  ['no update needs a backup', heldForBackup(['reconcile_incomplete'], null)],
  ['no packaged file requires a backup, even with a backup reason', heldForBackup(['dump_required'], null)],
])('no backup runs when %s', async (_label, result) => {
  const s = setupWithDump({ assess: jest.fn().mockResolvedValue(result) });
  await s.coordinator.checkNow();
  expect(s.dump.runIfDue).not.toHaveBeenCalled();
  expect(s.assess).toHaveBeenCalledTimes(1);
  s.coordinator.stop();
});

test('a backup that is not due, or that throws, does not trigger a second assessment and keeps the update held', async () => {
  const dump = fakeDump({ runIfDue: async () => ({ ran: false, reason: 'waiting_for_administrator' }) });
  const s = setupWithDump({ dump });
  await s.coordinator.checkNow();
  expect(s.assess).toHaveBeenCalledTimes(1);
  dump.runIfDue.mockRejectedValueOnce(new Error('connection lost'));
  await s.coordinator.checkNow();
  expect(s.assess).toHaveBeenCalledTimes(2);
  expect(s.requestRerun).not.toHaveBeenCalled();
  s.coordinator.stop();
});

test('status: backup and verify steps, the last backup error, the backup object and its live actions', async () => {
  const s = setupWithDump();
  const status = s.coordinator.getStatus();
  expect(status.steps.map(step => [step.id, step.status])).toEqual([['reconcile', 'pending'], ['backup', 'running'],
    ['verify', 'failed'], ['apply', 'pending']]);
  expect(status.lastError).toEqual({ step: 'verify', reasonId: 'verify_read_failed', at: 'x' });
  expect(status.backup).toEqual({ workKind: 'pre_contract_dump', status: 'running' });
  expect(status.actions.slice(0, 4)).toEqual([
    { id: 'cancel', available: true, unavailableReason: null },
    { id: 'retry', available: false, unavailableReason: 'nothing_to_retry' },
    { id: 'delete_oldest', available: false, unavailableReason: 'storage_not_full' },
    { id: 'attest', available: false, unavailableReason: 'backup_possible' },
  ]);
  s.coordinator.stop();
  expect(s.dump.stop).toHaveBeenCalledTimes(1);
  expect(s.coordinator.getStatus().actions[0]).toEqual({ id: 'cancel', available: false, unavailableReason: 'nothing_running' });
});

test('a changed backup action starts a check, after the one in flight; a refused one does not', async () => {
  let release;
  const assess = jest.fn(() => new Promise(resolve => { release = () => resolve(heldForBackup(['dump_cancelled'])); }));
  const s = setupWithDump({ assess, dump: fakeDump({ runIfDue: async () => ({ ran: false, reason: 'waiting_for_administrator' }) }) });
  const user = { userId: '1', username: 'admin' };
  const action = { workKind: 'pre_contract_dump', workKey: DUMP_TARGET.heldBefore, revision: 2 };
  const inFlight = s.coordinator.checkNow();
  expect(await s.coordinator.backupActions.cancel(action, user)).toEqual({ outcome: 'changed', work: { status: 'cancelled' } });
  expect(s.dump.cancel).toHaveBeenCalledWith(action, user);
  release();
  await inFlight;
  await jest.advanceTimersByTimeAsync(0);
  expect(assess).toHaveBeenCalledTimes(2);
  release();
  await jest.advanceTimersByTimeAsync(0);
  expect((await s.coordinator.backupActions.retry(action, user)).outcome).toBe('conflict');
  await jest.advanceTimersByTimeAsync(0);
  expect(assess).toHaveBeenCalledTimes(2);
  s.coordinator.stop();
  expect(await s.coordinator.backupActions.attest(action, user)).toEqual({ outcome: 'unavailable', work: null });
  expect(s.dump.attest).not.toHaveBeenCalled();
});

test('the start hook gives the coordinator a backup driver', () => {
  const state = fakeState(['dump_required']);
  const coordinator = startUpgradeCoordinator({ database: {}, state, requestRerun: jest.fn(), rerun: 'supervisor',
    assess: jest.fn().mockResolvedValue(held(['dump_required'])) });
  expect(Object.keys(coordinator.backupActions)).toEqual(['cancel', 'retry', 'deleteOldest', 'attest']);
  expect(coordinator.getStatus().backup).toBeNull();
  coordinator.stop();
});

test('without a reconcile driver, pause and resume are unavailable', async () => {
  const s = setup();
  expect(await s.coordinator.pauseWork({ workKind: 'key_backfill', workKey: 'a.id', revision: 0 })).toEqual({ outcome: 'unavailable', work: null });
});
