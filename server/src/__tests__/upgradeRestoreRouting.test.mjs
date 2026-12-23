/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
// How a pre-update backup restore is requested, routed through a restart and served: the
// normal-mode service and routes, the restart exit, the runner's hold on the next start, the
// upgrade coordinator's suspension while the restore writes, and the upgrade routes.
import { EventEmitter } from 'node:events';
import path from 'node:path';
import { jest } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import { createRestoreWorkDatabase } from './helpers/restoreWorkDatabase.mjs';

const checkRestoreAvailability = jest.fn();
const listRestoreCandidates = jest.fn();
const availability = await import('../services/preContractRestore/availability.mjs');
jest.unstable_mockModule('../services/preContractRestore/availability.mjs', () => ({ ...availability,
  checkRestoreAvailability, listRestoreCandidates }));
const { createPreContractRestoreService, RESTORE_OFFER_DAYS } = await import('../services/preContractRestore/service.mjs');
const { registerUpgradeRestoreRoutes } = await import('../routes/systemRouteUpgradeRestore.mjs');
const { parseUpgradeRestoreAction } = await import('../routes/upgradeRestoreActions.mjs');
const { createUpgradeRouter } = await import('../routes/upgrade.mjs');
const { createUpgradeApp } = await import('../bootstrap/createUpgradeApp.mjs');
const { createUpgradeCoordinator } = await import('../services/upgradeCoordinator.mjs');
const { createMigrationRunner } = await import('../config/migrations.mjs');
const { registerProcessHandlers, requestRegisteredShutdown, canRequestRegisteredShutdown } = await import('../bootstrap/runtimeLifecycle.mjs');
const { UPGRADE_RESTORE_RESTART_EXIT, isUpgradeHoldReason } = await import('../config/upgradeMaintenanceContract.mjs');
const { errorHandler } = await import('../middleware/errorHandler.mjs');
const { upgradeRestoreActionLimiterConfig } = await import('../config/rateLimits.mjs');

const DUMP_ID = 'pcd-20261213T100000Z-0a1b2c3d';
const HELD = '20261213_000000_contract_fixture.sql';
const LEDGER = ['001_init.sql', '20261201_000000_previous.sql', HELD];
const ADMIN = { id: 7, username: 'admin', role: 'admin', type: 'access' };
const candidate = Object.freeze({ dumpId: DUMP_ID, shortId: '0a1b2c3d', createdAt: '2026-12-13T10:00:00.000Z', bytes: 2048,
  databaseBytes: 4096, heldBefore: HELD, ledgerDigest: 'a'.repeat(64), ledgerCount: 2, buildRevision: 'abc1234' });
const pass = (_req, _res, next) => next();
const logger = () => ({ warn: jest.fn(), info: jest.fn(), error: jest.fn() });

beforeEach(() => {
  jest.resetAllMocks();
  checkRestoreAvailability.mockResolvedValue({ ok: true, reasonId: null, serverMajor: 18 });
  listRestoreCandidates.mockResolvedValue([candidate]);
});

function service({ environment = {}, canRestart = () => true, appliedAt = { [HELD]: '2026-12-13T11:00:00.000Z' }, rows = [],
  freeBytes = 1e12 } = {}) {
  const database = createRestoreWorkDatabase({ ledger: LEDGER, appliedAt, rows });
  const restart = jest.fn();
  const scheduled = [];
  const log = logger();
  const restore = createPreContractRestoreService({ database, storage: { root: '/app/data/schema-upgrade-backups' }, environment,
    readFreeBytes: async () => freeBytes, canRestart, restart, releaseMap: () => null, logger: log, now: () => new Date('2026-12-13T12:00:00.000Z'),
    schedule: (callback, delayMs) => scheduled.push({ callback, delayMs }) });
  return { database, restart, scheduled, log, restore };
}

describe('normal mode: request, then restart', () => {
  test('the card offers kept backups of updates applied in the last 14 days, with what runs afterwards', async () => {
    const s = service();
    const status = await s.restore.readStatus();
    expect(RESTORE_OFFER_DAYS).toBe(14);
    expect(status).toMatchObject({ available: true, unavailableReason: null, location: '/app/data/schema-upgrade-backups',
      offerDays: 14, shortIdLength: 8, request: null, restarting: false });
    expect(status.candidates).toEqual([expect.objectContaining({ dumpId: DUMP_ID, appliedAt: '2026-12-13T11:00:00.000Z', revision: 0,
      target: expect.objectContaining({ heldBefore: HELD, buildRevision: 'abc1234' }) })]);
    expect(status.actions.map(action => [action.id, action.available])).toEqual([
      ['request_restore', true], ['restart_to_restore', false], ['cancel_restore', false]]);
    // Not applied in the window (the query bounds it by the database clock): nothing offered.
    expect((await service({ appliedAt: {} }).restore.readStatus()).candidates).toEqual([]);
  });

  test('a request needs the typed short id; it is saved once, logged with the administrator, and the restart follows', async () => {
    const s = service();
    const action = { workKind: 'pre_contract_restore', workKey: DUMP_ID, revision: 0 };
    await expect(s.restore.request({ ...action, confirmation: 'pcd-2026' }, { userId: '7', username: 'admin' }))
      .resolves.toEqual({ outcome: 'confirmation_mismatch', work: null });
    expect(s.database.row(DUMP_ID)).toBeNull();
    const saved = await s.restore.request({ ...action, confirmation: ' 0A1B2C3D ' }, { userId: '7', username: 'admin' });
    expect(saved).toMatchObject({ outcome: 'changed', work: { status: 'pending', revision: 1, heldBefore: HELD, origin: 'normal',
      requestedBy: { userId: '7', username: 'admin' } } });
    expect(s.log.warn).toHaveBeenCalledWith(expect.stringContaining('restore the backup'),
      expect.objectContaining({ dumpId: DUMP_ID, userId: '7', username: 'admin' }), { skipDbPersist: true });
    // A replay of the same request is not a second request.
    expect((await s.restore.request({ ...action, confirmation: '0a1b2c3d' }, { userId: '7', username: 'admin' })).outcome).toBe('unchanged');

    const status = await s.restore.readStatus();
    expect(status.request).toMatchObject({ workKey: DUMP_ID, shortId: '0a1b2c3d', status: 'pending', revision: 1, requestedBy: 'admin' });
    expect(status.actions.find(item => item.id === 'restart_to_restore')).toEqual({ id: 'restart_to_restore', available: true,
      unavailableReason: null });

    await expect(s.restore.confirmRestart({ ...action, revision: 0 }, {})).resolves.toMatchObject({ outcome: 'conflict' });
    const restarted = await s.restore.confirmRestart({ ...action, revision: 1 }, { userId: '7', username: 'admin' });
    expect(restarted).toMatchObject({ outcome: 'changed', restart: { exitCode: UPGRADE_RESTORE_RESTART_EXIT } });
    expect(s.restart).not.toHaveBeenCalled();
    expect(s.scheduled).toHaveLength(1);
    expect(s.scheduled[0].delayMs).toBe(750);
    s.scheduled[0].callback();
    expect(s.restart).toHaveBeenCalledTimes(1);
    // Once restarting, a second confirmation answers the same and nothing else changes.
    expect((await s.restore.confirmRestart({ ...action, revision: 1 }, {})).outcome).toBe('unchanged');
    expect((await s.restore.cancel({ ...action, revision: 1 }, {})).outcome).toBe('unavailable');
    expect(s.scheduled).toHaveLength(1);
  });

  test('a request without enough free space is refused before any restart, and the card shows both numbers', async () => {
    const needed = Math.ceil(4096 * 1.2) + 1024 ** 3;
    const action = { workKind: 'pre_contract_restore', workKey: DUMP_ID, revision: 0, confirmation: '0a1b2c3d' };
    const full = service({ freeBytes: needed - 1 });
    expect((await full.restore.readStatus()).candidates[0].space).toEqual({ neededBytes: needed, availableBytes: needed - 1 });
    expect(await full.restore.request(action, {})).toEqual({ outcome: 'space_insufficient', work: null });
    expect(full.database.row(DUMP_ID)).toBeNull();
    const unknown = service({ freeBytes: null });
    expect((await unknown.restore.readStatus()).candidates[0].space).toEqual({ neededBytes: needed, availableBytes: null });
    expect((await unknown.restore.request(action, {})).outcome).toBe('changed');
  });

  test('cancel withdraws a waiting request on the revision shown', async () => {
    const s = service();
    const action = { workKind: 'pre_contract_restore', workKey: DUMP_ID, revision: 0 };
    await s.restore.request({ ...action, confirmation: '0a1b2c3d' }, { userId: '7', username: 'admin' });
    expect((await s.restore.cancel({ ...action, revision: 0 }, {})).outcome).toBe('conflict');
    expect(await s.restore.cancel({ ...action, revision: 1 }, { userId: '7', username: 'admin' }))
      .toMatchObject({ outcome: 'changed', work: { status: 'cancelled', reasonId: 'cancelled_by_administrator' } });
    expect((await s.restore.readStatus()).request).toBeNull();
  });

  test('refused with external schema maintenance, without restart handlers, and for an unknown backup', async () => {
    const external = service({ environment: { CLASSIFARR_SCHEMA_MAINTENANCE: 'external' } });
    const status = await external.restore.readStatus();
    expect(status).toMatchObject({ available: false, unavailableReason: 'schema_maintenance_external' });
    expect(status.actions[0]).toMatchObject({ id: 'request_restore', available: false });
    expect(checkRestoreAvailability).not.toHaveBeenCalled();
    expect((await external.restore.request({ workKind: 'pre_contract_restore', workKey: DUMP_ID, revision: 0,
      confirmation: '0a1b2c3d' }, {})).outcome).toBe('unavailable');

    const noHandlers = service({ canRestart: () => false });
    await noHandlers.restore.request({ workKind: 'pre_contract_restore', workKey: DUMP_ID, revision: 0, confirmation: '0a1b2c3d' }, {});
    expect((await noHandlers.restore.confirmRestart({ workKind: 'pre_contract_restore', workKey: DUMP_ID, revision: 1 }, {})).outcome)
      .toBe('unavailable');

    const unknown = service();
    expect((await unknown.restore.request({ workKind: 'pre_contract_restore', workKey: 'pcd-20261213T100000Z-ffffffff', revision: 0,
      confirmation: 'ffffffff' }, {})).outcome).toBe('not_found');
    checkRestoreAvailability.mockResolvedValueOnce({ ok: false, reasonId: 'restore_tools_unavailable' });
    const tools = service();
    expect(await tools.restore.readStatus()).toMatchObject({ available: false, unavailableReason: 'restore_tools_unavailable' });
  });
});

describe('normal mode routes', () => {
  function app({ user = ADMIN, restore } = {}) {
    const instance = express();
    instance.use(express.json());
    instance.use((req, _res, next) => { req.user = user; next(); });
    const router = express.Router();
    registerUpgradeRestoreRoutes(router, { service: restore, limiter: pass, actionLimiter: pass });
    instance.use('/api/system', router);
    instance.use(errorHandler);
    return instance;
  }

  test('status and actions are for an administrator access session only, never cached, without query parameters', async () => {
    const s = service();
    const ok = await request(app({ restore: s.restore })).get('/api/system/upgrade-restore').expect(200);
    expect(ok.headers['cache-control']).toBe('no-store');
    expect(ok.body.candidates).toHaveLength(1);
    await request(app({ restore: s.restore })).get('/api/system/upgrade-restore?x=1').expect(400);
    for (const user of [{ id: 2, role: 'viewer', type: 'access' }, { id: 1, role: 'admin', type: 'refresh' },
      { id: 1, role: 'admin', type: 'access', token_use: 'scoped' }]) {
      await request(app({ user, restore: s.restore })).get('/api/system/upgrade-restore').expect(403);
      await request(app({ user, restore: s.restore })).post('/api/system/upgrade-restore/request')
        .send({ workKind: 'pre_contract_restore', workKey: DUMP_ID, revision: 0, confirmation: '0a1b2c3d' }).expect(403);
    }
    expect(s.database.row(DUMP_ID)).toBeNull();
  });

  test('request, restart and cancel answer with the row and, for the restart, the exit it ends with', async () => {
    const s = service();
    const server = app({ restore: s.restore });
    const body = { workKind: 'pre_contract_restore', workKey: DUMP_ID, revision: 0 };
    const mismatch = await request(server).post('/api/system/upgrade-restore/request').send({ ...body, confirmation: 'nope' }).expect(400);
    expect(mismatch.body).toMatchObject({ accepted: false, code: 'UPGRADE_RESTORE_CONFIRMATION_REQUIRED' });
    const saved = await request(server).post('/api/system/upgrade-restore/request').send({ ...body, confirmation: '0a1b2c3d' }).expect(200);
    expect(saved.body).toMatchObject({ accepted: true, changed: true, work: { workKey: DUMP_ID, status: 'pending', revision: 1 } });
    await request(server).post('/api/system/upgrade-restore/restart').send({ ...body, confirmation: '0a1b2c3d' }).expect(400);
    await request(server).post('/api/system/upgrade-restore/restart?now=1').send({ ...body, revision: 1 }).expect(400);
    const restart = await request(server).post('/api/system/upgrade-restore/restart').send({ ...body, revision: 1 }).expect(200);
    expect(restart.body).toMatchObject({ accepted: true, changed: true, restart: { exitCode: 84 } });
    expect(restart.headers['cache-control']).toBe('no-store');
    expect((await request(server).post('/api/system/upgrade-restore/cancel').send({ ...body, revision: 1 }).expect(409)).body.code)
      .toBe('UPGRADE_WORK_ACTION_UNAVAILABLE');
  });

  test.each([
    ['request', { workKind: 'pre_contract_dump', workKey: DUMP_ID, revision: 0, confirmation: 'x' }],
    ['request', { workKind: 'pre_contract_restore', workKey: '../etc/passwd', revision: 0, confirmation: 'x' }],
    ['request', { workKind: 'pre_contract_restore', workKey: DUMP_ID, revision: 0 }],
    ['request', { workKind: 'pre_contract_restore', workKey: DUMP_ID, revision: 0, confirmation: 'x'.repeat(65) }],
    ['start', { workKind: 'pre_contract_restore', workKey: DUMP_ID, revision: -1, confirmation: 'x' }],
    ['restart', { workKind: 'pre_contract_restore', workKey: DUMP_ID, revision: '1' }],
    ['cancel', { workKind: 'pre_contract_restore', workKey: DUMP_ID, revision: 1, extra: true }],
    ['retryRecords', null],
    ['unknown', { workKind: 'pre_contract_restore', workKey: DUMP_ID, revision: 1 }],
  ])('%s refuses the body %j', (name, body) => {
    expect(parseUpgradeRestoreAction(name, body)).toBeNull();
  });
});

describe('the restart and the next start', () => {
  test('a confirmed restart ends the normal runtime through the graceful shutdown with the restore exit', async () => {
    const processRef = new EventEmitter();
    const exit = jest.fn();
    const queueService = { gracefulShutdown: jest.fn().mockResolvedValue() };
    const server = { close: jest.fn(callback => callback()) };
    registerProcessHandlers({ processRef, queueService, getServer: () => server, logger: logger(), exit,
      setTimeoutFn: () => ({ unref() {} }), clearTimeoutFn: () => {} });
    expect(canRequestRegisteredShutdown()).toBe(true);
    expect(requestRegisteredShutdown('restore_requested', UPGRADE_RESTORE_RESTART_EXIT)).toBe(true);
    await new Promise(resolve => { setImmediate(resolve); });
    expect(server.close).toHaveBeenCalledTimes(1);
    expect(queueService.gracefulShutdown).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(84);
    // A later signal joins the same shutdown.
    processRef.emit('SIGTERM');
    await new Promise(resolve => { setImmediate(resolve); });
    expect(exit).toHaveBeenCalledTimes(1);
  });

  function runner({ files, ledger, restoreRequest }) {
    const statements = [];
    const query = async sql => {
      statements.push(sql);
      if (sql.includes('SELECT EXISTS')) return { rows: [{ exists: true }] };
      if (sql.startsWith('SELECT filename')) return { rows: ledger.map(filename => ({ filename })) };
      if (sql.includes('server_version_num')) return { rows: [{ version_num: 180007 }] };
      return { rows: [] };
    };
    const readRestoreRequest = jest.fn(async () => restoreRequest);
    const migrationRunner = createMigrationRunner({ dbClient: { query, withTransaction: callback => callback({ query }) },
      fileSystem: { existsSync: () => true, readdirSync: () => files,
        readFileSync: file => `-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0\nSELECT '${path.basename(file)}';\n` },
      onEvent: () => {}, returnHeldOutcome: true, readRestoreRequest });
    return { migrationRunner, statements, readRestoreRequest };
  }

  test.each([
    ['nothing pending', LEDGER],
    ['a newer file pending', LEDGER.slice(0, 2)],
  ])('an open request holds the next start with restore_requested before anything is applied (%s)', async (_name, ledger) => {
    const s = runner({ files: LEDGER, ledger, restoreRequest: { workKey: DUMP_ID, status: 'pending', heldBefore: HELD } });
    const outcome = await s.migrationRunner.run();
    expect(outcome).toMatchObject({ status: 'held', heldBefore: HELD, reasons: ['restore_requested'], applied: 0 });
    expect(isUpgradeHoldReason('restore_requested')).toBe(true);
    expect(s.statements.some(sql => /^\s*(INSERT|CREATE TABLE IF NOT EXISTS public\.)/.test(sql) && sql.includes(HELD))).toBe(false);
    expect(s.statements.filter(sql => sql.includes(`SELECT '${HELD}'`))).toEqual([]);
  });

  test('without a request the start goes on as before', async () => {
    const s = runner({ files: LEDGER, ledger: LEDGER, restoreRequest: null });
    await expect(s.migrationRunner.run()).resolves.toMatchObject({ applied: 0, total: 3 });
    expect(s.readRestoreRequest).toHaveBeenCalledTimes(1);
  });
});

describe('upgrade maintenance', () => {
  const START = new Date('2026-12-13T12:00:00.000Z');
  const held = (reasons = ['restore_requested']) => ({ reasons, heldBefore: HELD, postgres: null, restore: null });
  afterEach(() => { jest.useRealTimers(); });

  function fakeRestore({ running = false, blocking = false } = {}) {
    const calls = [];
    const restore = {
      running, blocking: jest.fn(() => blocking),
      refresh: jest.fn(async () => { calls.push('refresh'); }),
      recover: jest.fn(async () => { calls.push('recover'); }),
      runPending: jest.fn(async () => { calls.push('runPending'); }),
      isRunning: jest.fn(() => restore.running),
      actions: () => [{ id: 'start_restore', available: true, unavailableReason: null },
        { id: 'cancel_restore', available: false, unavailableReason: 'nothing_running' }],
      status: () => ({ state: restore.running ? 'running' : 'idle' }),
      start: jest.fn(async () => ({ outcome: 'changed', work: null })),
      cancel: jest.fn(async () => ({ outcome: 'changed', work: null })),
      retryRecords: jest.fn(async () => ({ outcome: 'unchanged', work: null })),
      stop: jest.fn(),
    };
    return { restore, calls };
  }

  function coordinatorWith({ restore, assess = jest.fn().mockResolvedValue(held()) }) {
    let reasons = ['restore_requested'];
    const state = { setReasons: jest.fn(next => { reasons = [...next]; }), getState: () => ({ reasons, signInAvailable: true }) };
    const dump = { refresh: jest.fn(async () => {}), interrupt: jest.fn(async () => {}), stop: jest.fn(), steps: () => [],
      status: () => null, actions: () => [{ id: 'retry', available: true, unavailableReason: null }],
      retry: jest.fn(async () => ({ outcome: 'changed', work: null })) };
    const requestRerun = jest.fn(() => true);
    const coordinator = createUpgradeCoordinator({ database: { pool: {} }, state, requestRerun, rerun: 'supervisor',
      assessment: held(), assess, dump, restore });
    return { coordinator, dump, assess, requestRerun };
  }

  test('on start a requested restore is recovered and run; its status and actions are on the page', async () => {
    jest.useFakeTimers({ now: START });
    const { restore, calls } = fakeRestore();
    const s = coordinatorWith({ restore });
    s.coordinator.start();
    await jest.advanceTimersByTimeAsync(0);
    expect(calls).toEqual(['refresh', 'recover', 'runPending']);
    expect(restore.refresh).toHaveBeenCalledWith(held());
    const status = s.coordinator.getStatus();
    expect(status.restore).toEqual({ state: 'idle' });
    expect(status.actions.map(action => action.id)).toEqual(expect.arrayContaining(['start_restore', 'cancel_restore']));
    await s.coordinator.restoreActions.start({ workKey: DUMP_ID, revision: 0, confirmation: '0a1b2c3d' }, { userId: '7', username: 'admin' });
    expect(restore.start).toHaveBeenCalledWith({ workKey: DUMP_ID, revision: 0, confirmation: '0a1b2c3d' }, { userId: '7', username: 'admin' });
    s.coordinator.stop();
    expect(restore.stop).toHaveBeenCalledTimes(1);
    expect(await s.coordinator.restoreActions.cancel({}, {})).toEqual({ outcome: 'unavailable', work: null });
  });

  test('while a restore writes: no checks, the backup is interrupted, and other actions are refused', async () => {
    jest.useFakeTimers({ now: START });
    const { restore } = fakeRestore();
    const s = coordinatorWith({ restore });
    s.coordinator.start();
    await s.coordinator.suspendForRestore();
    restore.running = true;
    expect(s.dump.interrupt).toHaveBeenCalledTimes(1);
    expect(s.coordinator.getStatus().check.nextCheckAt).toBeNull();
    await jest.advanceTimersByTimeAsync(120_000);
    expect(s.assess).not.toHaveBeenCalled();
    const actions = Object.fromEntries(s.coordinator.getStatus().actions.map(action => [action.id, action.available]));
    expect(actions).toMatchObject({ retry: false, cancel_apply: false, retry_apply: false, pause: false, resume: false });
    expect(await s.coordinator.backupActions.retry({}, {})).toEqual({ outcome: 'unavailable', work: null });
    expect(await s.coordinator.applyActions.retry({ workKey: HELD }, {})).toEqual({ outcome: 'unavailable', work: null });
    expect(s.dump.retry).not.toHaveBeenCalled();
    restore.running = false;
    s.coordinator.resumeAfterRestore();
    await jest.advanceTimersByTimeAsync(0);
    expect(s.assess).toHaveBeenCalledTimes(1);
    s.coordinator.stop();
  });

  test('a cleared hold is not ready while the restore still blocks (running or its records unsaved)', async () => {
    jest.useFakeTimers({ now: START });
    const { restore } = fakeRestore({ blocking: true });
    const s = coordinatorWith({ restore, assess: jest.fn().mockResolvedValue(held([])) });
    s.coordinator.start();
    await jest.advanceTimersByTimeAsync(30_000);
    expect(s.assess).not.toHaveBeenCalled();
    expect(s.requestRerun).not.toHaveBeenCalled();
    restore.blocking.mockReturnValue(false);
    await jest.advanceTimersByTimeAsync(30_000);
    expect(s.requestRerun).toHaveBeenCalledWith('cleared');
  });
});

describe('upgrade restore routes', () => {
  const BODY = Object.freeze({ workKind: 'pre_contract_restore', workKey: DUMP_ID, revision: 0, confirmation: '0a1b2c3d' });
  function fixture({ user = ADMIN, outcome = { outcome: 'changed', work: null } } = {}) {
    const restoreActions = { start: jest.fn().mockResolvedValue(outcome), cancel: jest.fn().mockResolvedValue(outcome),
      retryRecords: jest.fn().mockResolvedValue(outcome) };
    const authenticate = jest.fn((req, res, next) => {
      if (!user) return res.status(401).json({ error: 'Authentication required' });
      req.user = user;
      return next();
    });
    const app = express();
    app.use(express.json());
    app.use('/api/upgrade', createUpgradeRouter({ getStatus: () => ({}), getState: () => ({ reasons: [], signInAvailable: true }),
      restoreActions, authenticate, limiter: pass, restoreLimiter: pass }));
    app.use(errorHandler);
    return { app, restoreActions, authenticate };
  }

  test.each([
    ['start', '/restore/start', BODY],
    ['cancel', '/restore/cancel', { workKind: 'pre_contract_restore', workKey: DUMP_ID, revision: 2 }],
    ['retryRecords', '/restore/retry-records', { workKind: 'pre_contract_restore', workKey: DUMP_ID, revision: 3 }],
  ])('%s passes the backup, revision and administrator; never cached', async (name, route, body) => {
    const s = fixture();
    const response = await request(s.app).post(`/api/upgrade${route}`).send(body).expect(200);
    expect(response.body).toEqual({ accepted: true, changed: true, work: null });
    expect(response.headers['cache-control']).toBe('no-store');
    expect(s.restoreActions[name]).toHaveBeenCalledWith(body, { userId: '7', username: 'admin' });
  });

  test.each([
    [{ outcome: 'conflict', work: null }, 409, 'UPGRADE_WORK_REVISION_CONFLICT'],
    [{ outcome: 'not_found', work: null }, 404, 'UPGRADE_WORK_NOT_FOUND'],
    [{ outcome: 'unavailable', work: null }, 409, 'UPGRADE_WORK_ACTION_UNAVAILABLE'],
    [{ outcome: 'confirmation_mismatch', work: null }, 400, 'UPGRADE_RESTORE_CONFIRMATION_REQUIRED'],
    [{ outcome: 'space_insufficient', work: null }, 409, 'UPGRADE_RESTORE_SPACE_INSUFFICIENT'],
  ])('a %j result answers %s', async (outcome, status, code) => {
    expect((await request(fixture({ outcome }).app).post('/api/upgrade/restore/start').send(BODY).expect(status)).body.code).toBe(code);
  });

  test('refuses API keys, non-administrators, malformed bodies and query parameters before the coordinator', async () => {
    const s = fixture();
    await request(s.app).post('/api/upgrade/restore/start').set('X-API-Key', 'synthetic').send(BODY).expect(403);
    expect(s.authenticate).not.toHaveBeenCalled();
    await request(fixture({ user: { id: 2, role: 'viewer', type: 'access' } }).app).post('/api/upgrade/restore/start').send(BODY).expect(403);
    await request(s.app).post('/api/upgrade/restore/start').send({ ...BODY, confirmation: undefined }).expect(400);
    await request(s.app).post('/api/upgrade/restore/start?force=1').send(BODY).expect(400);
    expect(s.restoreActions.start).not.toHaveBeenCalled();
    expect(upgradeRestoreActionLimiterConfig).toMatchObject({ windowMs: 60_000, max: 6 });
  });

  test('while the restore writes, sign-in answers 503 and the status page keeps working', async () => {
    let restoring = true;
    const authRouter = express.Router().use((_req, res) => res.json({ signedIn: true }));
    const upgradeRouter = express.Router().get('/status', (_req, res) => res.json({ served: true }));
    const app = createUpgradeApp({ database: { query: jest.fn() }, authRouter, upgradeRouter,
      getState: () => ({ reasons: ['restore_requested'], signInAvailable: true, restoring }) });
    for (const [method, url] of [['post', '/api/auth/login'], ['post', '/api/auth/refresh'], ['get', '/api/auth/me']]) {
      const response = await request(app)[method](url);
      expect([url, response.status, response.body.code]).toEqual([url, 503, 'UPGRADE_RESTORE_RUNNING']);
    }
    expect((await request(app).get('/api/upgrade/status')).body).toEqual({ served: true });
    restoring = false;
    expect((await request(app).post('/api/auth/login')).body).toEqual({ signedIn: true });
  });
});
