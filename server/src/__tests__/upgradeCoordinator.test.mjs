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
    steps: UPGRADE_STEPS.map(id => ({ id, status: 'pending', progress: null, updatedAt: null })),
    progress: { stepsComplete: 0, stepsTotal: 4 },
    lastError: null,
    actions: [
      { id: 'cancel', available: false, unavailableReason: 'nothing_running' },
      { id: 'retry', available: false, unavailableReason: 'nothing_to_retry' },
    ],
    rerun: 'restart',
    check: { intervalMs: 30_000, lastCheckedAt: '2026-12-11T12:00:00.000Z', nextCheckAt: null, lastFailedAt: null, failure: null },
  });
  expect(UPGRADE_STEPS).toEqual(['reconcile', 'backup', 'verify', 'apply']);
  // A caller cannot change the coordinator through a returned status.
  status.reasons[0].postgres.major = 99;
  expect(s.coordinator.getStatus().reasons[0].postgres.major).toBe(17);
});

test('cancel and retry report that they are unavailable and change nothing', async () => {
  const s = setup();
  expect(s.coordinator.cancel()).toEqual({ accepted: false, code: 'action_unavailable', action: 'cancel', reason: 'nothing_running' });
  expect(s.coordinator.retry()).toEqual({ accepted: false, code: 'action_unavailable', action: 'retry', reason: 'nothing_to_retry' });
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
