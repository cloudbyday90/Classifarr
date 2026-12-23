/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { EventEmitter } from 'node:events';
import { jest } from '@jest/globals';
import { UPGRADE_READY_EXIT } from '../config/upgradeMaintenanceContract.mjs';

const refreshFromDatabase = jest.fn();
jest.unstable_mockModule('../config/runtimeSettings.mjs', () => ({ refreshFromDatabase }));
jest.unstable_mockModule('../routes/auth.mjs', () => ({ router: 'auth' }));
const { startUpgradeServer, createUpgradeRerunRequest, createUpgradeState, readSignInAvailability } = await import('../bootstrap/upgradeRuntime.mjs');

function setup({ reasons = ['postgres_version_unsupported'], signIn = false } = {}) {
  const database = { query: jest.fn() };
  const server = Object.assign(new EventEmitter(), { close: jest.fn(callback => callback()) });
  const listen = jest.fn((_port, _host, callback) => { queueMicrotask(callback); return server; });
  const createApp = jest.fn(() => ({ listen }));
  const processRef = Object.assign(new EventEmitter(), { exit: jest.fn() });
  const assess = jest.fn().mockResolvedValue({ reasons, heldBefore: 'current.sql', postgres: null });
  const readSignIn = jest.fn().mockResolvedValue(signIn);
  const options = { database, port: 0, processRef, assess, readSignIn, createApp, authRouter: 'auth', refreshSettings: refreshFromDatabase };
  return { database, server, listen, createApp, processRef, assess, readSignIn, options, start: extra => startUpgradeServer({ ...options, ...extra }) };
}
beforeEach(() => { jest.clearAllMocks(); });
afterEach(() => { jest.useRealTimers(); });

test.each(['SIGTERM', 'SIGINT'])('own assessment decides what is served; HTTP starts and stops on %s', async signal => {
  const s = setup();
  await expect(s.start({ schemaEnvironment: { MIGRATIONS_DIR: '/fixed' } })).resolves.toBe(s.server);
  expect(s.assess).toHaveBeenCalledWith({ database: s.database, environment: { MIGRATIONS_DIR: '/fixed' } });
  expect(s.readSignIn).toHaveBeenCalledWith(s.database);
  expect(refreshFromDatabase).toHaveBeenCalledTimes(1);
  const [{ getState, authRouter, database }] = s.createApp.mock.calls[0];
  expect({ authRouter, database }).toEqual({ authRouter: 'auth', database: s.database });
  expect(getState()).toEqual({ reasons: ['postgres_version_unsupported'], signInAvailable: false, restoring: false });
  expect(s.listen).toHaveBeenCalledWith(0, '0.0.0.0', expect.any(Function));
  s.processRef.emit(signal);
  expect(s.server.close).toHaveBeenCalledTimes(1);
  expect(s.processRef.exit).toHaveBeenCalledWith(0);
});

test('nothing held: no HTTP; the process exits ready so maintenance runs again', async () => {
  const s = setup({ reasons: [] });
  await expect(s.start({ rerun: 'supervisor' })).resolves.toBeNull();
  expect(s.createApp).not.toHaveBeenCalled();
  expect(s.processRef.exit).toHaveBeenCalledWith(UPGRADE_READY_EXIT);
});

test('the coordinator hook receives the rerun request, which drains HTTP and exits ready once', async () => {
  const s = setup();
  let hook;
  await s.start({ rerun: 'supervisor', startCoordinator: context => { hook = context; } });
  expect(hook.rerun).toBe('supervisor');
  expect(hook.state.getState().reasons).toEqual(['postgres_version_unsupported']);
  expect(hook.requestRerun('cleared')).toBe(true);
  expect(hook.requestRerun('cleared')).toBe(false);
  expect(s.server.close).toHaveBeenCalledTimes(1);
  expect(s.processRef.exit.mock.calls).toEqual([[UPGRADE_READY_EXIT]]);
});

test('the coordinator starts before HTTP, backs the status route and stops with the server', async () => {
  const s = setup();
  const coordinator = { getStatus: jest.fn(() => ({ state: 'held' })), stop: jest.fn(), pauseWork: jest.fn(), resumeWork: jest.fn() };
  const startCoordinator = jest.fn(() => {
    expect(s.listen).not.toHaveBeenCalled();
    return coordinator;
  });
  const createRouter = jest.fn(() => 'upgrade-router');
  await s.start({ rerun: 'supervisor', schemaEnvironment: { MIGRATIONS_DIR: '/fixed' }, startCoordinator, createRouter });
  const [context] = startCoordinator.mock.calls[0];
  expect(context).toMatchObject({ database: s.database, rerun: 'supervisor', schemaEnvironment: { MIGRATIONS_DIR: '/fixed' },
    assessment: { reasons: ['postgres_version_unsupported'], heldBefore: 'current.sql' }, assess: s.assess });
  expect(typeof context.requestRerun).toBe('function');
  const [{ getStatus, getState, pauseWork, resumeWork }] = createRouter.mock.calls[0];
  expect(getStatus).toBe(coordinator.getStatus);
  expect(pauseWork).toBe(coordinator.pauseWork);
  expect(resumeWork).toBe(coordinator.resumeWork);
  expect(getState()).toEqual({ reasons: ['postgres_version_unsupported'], signInAvailable: false, restoring: false });
  expect(s.createApp.mock.calls[0][0].upgradeRouter).toBe('upgrade-router');
  s.processRef.emit('SIGTERM');
  expect(coordinator.stop).toHaveBeenCalledTimes(1);
});

test('the default coordinator and status route are wired; a listen error stops the coordinator', async () => {
  const s = setup();
  await s.start();
  const { upgradeRouter } = s.createApp.mock.calls[0][0];
  expect(typeof upgradeRouter).toBe('function');
  s.processRef.emit('SIGTERM');
  const failed = setup();
  const coordinator = { getStatus: () => ({}), stop: jest.fn() };
  failed.listen.mockImplementation(() => { queueMicrotask(() => failed.server.emit('error', new Error('port unavailable'))); return failed.server; });
  await expect(failed.start({ startCoordinator: () => coordinator })).rejects.toThrow('port unavailable');
  expect(coordinator.stop).toHaveBeenCalledTimes(1);
});

test('an undrained request cannot block the ready exit', () => {
  jest.useFakeTimers();
  const processRef = { exit: jest.fn() };
  const server = { close: jest.fn() };
  createUpgradeRerunRequest({ processRef, getServer: () => server, forceAfterMs: 50 })('cleared');
  expect(processRef.exit).not.toHaveBeenCalled();
  jest.advanceTimersByTime(50);
  expect(processRef.exit).toHaveBeenCalledWith(UPGRADE_READY_EXIT);
});

test('an invalid rerun mode or a listen error is fatal', async () => {
  await expect(setup().start({ rerun: 'loop' })).rejects.toThrow('upgrade_rerun_mode_invalid');
  const s = setup();
  s.listen.mockImplementation(() => { queueMicrotask(() => s.server.emit('error', new Error('port unavailable'))); return s.server; });
  await expect(s.start()).rejects.toThrow('port unavailable');
});

test('state accepts only closed-set reasons', () => {
  const state = createUpgradeState({ reasons: ['dump_required', 'dump_required'], signInAvailable: true });
  expect(state.getState()).toEqual({ reasons: ['dump_required'], signInAvailable: true, restoring: false });
  expect(() => state.setReasons(['private'])).toThrow('upgrade_reason_invalid');
  expect(() => createUpgradeState({ reasons: 'dump_required', signInAvailable: false })).toThrow('upgrade_reason_invalid');
  state.setReasons([]);
  expect(state.getState().reasons).toEqual([]);
});

test.each([
  [[{ users_table: null }], false, 1],
  [[{ users_table: 'users' }, { has_admin: false }], false, 2],
  [[{ users_table: 'users' }, { has_admin: true }], true, 2],
])('sign-in availability is read-only: %j', async (rows, expected, queries) => {
  const database = { query: jest.fn() };
  for (const row of rows) database.query.mockResolvedValueOnce({ rows: [row] });
  await expect(readSignInAvailability(database)).resolves.toBe(expected);
  expect(database.query).toHaveBeenCalledTimes(queries);
  expect(database.query.mock.calls.every(([sql]) => sql.startsWith('SELECT'))).toBe(true);
});

test('the upgrade runtime import graph excludes normal bootstraps, workers and logger database binding', () => {
  const visited = new Set();
  const inspect = file => {
    if (visited.has(file)) return;
    visited.add(file);
    const source = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(source).not.toMatch(/(?<!function\s)\bsetLoggerDb\s*\(/);
    const module = new vm.SourceTextModule(source, { identifier: file });
    for (const specifier of module.dependencySpecifiers) {
      if (specifier.startsWith('.') && specifier.endsWith('.mjs')) inspect(path.resolve(path.dirname(file), specifier));
    }
  };
  inspect(path.resolve(import.meta.dirname, '..', 'bootstrap/upgradeRuntime.mjs'));
  const filenames = [...visited].map(file => path.basename(file));
  expect(filenames).toEqual(expect.arrayContaining(['createUpgradeApp.mjs', 'upgradeHoldAssessment.mjs', 'auth.mjs',
    'upgradeCoordinator.mjs', 'upgrade.mjs']));
  for (const forbidden of ['normalRuntime.mjs', 'createApp.mjs', 'startupPreflight.mjs', 'initializeServices.mjs',
    'api.mjs', 'queueService.mjs', 'scheduler.mjs', 'discordBot.mjs', 'ollama.mjs', 'embeddingRouter.mjs',
    'providerLock.mjs', 'classificationEvidenceService.mjs', 'backup.mjs', 'webhook.mjs']) {
    expect(filenames).not.toContain(forbidden);
  }
});
