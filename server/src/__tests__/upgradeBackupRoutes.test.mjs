/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, jest, test } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import { errorHandler } from '../middleware/errorHandler.mjs';
import { createUpgradeRouter } from '../routes/upgrade.mjs';
import { parseUpgradeBackupAction } from '../routes/upgradeBackupActions.mjs';
import { createUpgradeApp } from '../bootstrap/createUpgradeApp.mjs';
import { upgradeBackupActionLimiterConfig } from '../config/rateLimits.mjs';

const ADMIN = { id: 1, username: 'admin', role: 'admin', type: 'access' };
const HELD = '20990101_000000_contract.sql';
const BASE = Object.freeze({ workKind: 'pre_contract_dump', workKey: HELD, revision: 3 });
const DUMP_ID = 'pcd-20261001T000000Z-00000001';
const WORK = Object.freeze({ workKind: 'pre_contract_dump', workKey: HELD, domain: 'media', status: 'cancelled',
  reasonId: 'cancelled_by_administrator', attempts: 1, revision: 4, updatedAt: '2026-12-11T12:00:00.000Z',
  ledgerDigest: 'a'.repeat(64), attestedBy: null });
const SUMMARY = { workKind: 'pre_contract_dump', workKey: HELD, status: 'cancelled', reasonId: 'cancelled_by_administrator',
  attempts: 1, revision: 4, updatedAt: '2026-12-11T12:00:00.000Z' };
const ROUTES = Object.freeze([
  ['cancel', '/backup/cancel', BASE],
  ['retry', '/backup/retry', BASE],
  ['deleteOldest', '/backup/delete-oldest', { ...BASE, dumpId: DUMP_ID }],
  ['attest', '/backup/attest', { ...BASE, confirmation: 'I HAVE A BACKUP' }],
]);
const pass = (_req, _res, next) => next();

function fixture({ user = ADMIN, outcome = { outcome: 'changed', work: WORK }, signInAvailable = true, backupLimiter = pass } = {}) {
  const backupActions = Object.fromEntries(ROUTES.map(([name]) => [name, jest.fn().mockResolvedValue(outcome)]));
  const authenticate = jest.fn((req, res, next) => {
    if (!user) return res.status(401).json({ error: 'Authentication required' });
    req.user = user;
    return next();
  });
  const app = express();
  app.use(express.json());
  app.use('/api/upgrade', createUpgradeRouter({ getStatus: () => ({}), getState: () => ({ reasons: [], signInAvailable }),
    backupActions, authenticate, limiter: pass, actionLimiter: pass, backupLimiter }));
  app.use(errorHandler);
  return { app, backupActions, authenticate };
}

describe('upgrade backup actions', () => {
  test.each(ROUTES)('%s passes the named backup, revision and the signed-in administrator; never cached; answers a summary', async (name, route, body) => {
    const s = fixture();
    const response = await request(s.app).post(`/api/upgrade${route}`).send(body).expect(200);
    expect(response.body).toEqual({ accepted: true, changed: true, work: SUMMARY });
    expect(response.headers['cache-control']).toBe('no-store');
    expect(s.backupActions[name]).toHaveBeenCalledWith(body, { userId: '1', username: 'admin' });
  });

  test.each([
    [{ outcome: 'unchanged', work: WORK }, 200, { accepted: true, changed: false, work: SUMMARY }],
    [{ outcome: 'conflict', work: WORK }, 409, { accepted: false, code: 'UPGRADE_WORK_REVISION_CONFLICT', work: SUMMARY }],
    [{ outcome: 'not_found', work: null }, 404, { accepted: false, code: 'UPGRADE_WORK_NOT_FOUND', work: null }],
    [{ outcome: 'unavailable', work: null }, 409, { accepted: false, code: 'UPGRADE_WORK_ACTION_UNAVAILABLE', work: null }],
    [{ outcome: 'confirmation_mismatch', work: WORK }, 400, { accepted: false, code: 'UPGRADE_BACKUP_CONFIRMATION_REQUIRED' }],
  ])('a %j result answers %s', async (outcome, status, body) => {
    const response = await request(fixture({ outcome }).app).post('/api/upgrade/backup/attest')
      .send({ ...BASE, confirmation: 'I HAVE A BACKUP' }).expect(status);
    expect(response.body).toMatchObject(body);
  });

  test.each([
    ['cancel', { ...BASE, revision: '3' }],
    ['cancel', { ...BASE, workKind: 'key_backfill' }],
    ['cancel', { ...BASE, workKey: '../etc/passwd' }],
    ['retry', { ...BASE, extra: true }],
    ['deleteOldest', BASE],
    ['deleteOldest', { ...BASE, dumpId: '../../x.dump' }],
    ['attest', BASE],
    ['attest', { ...BASE, confirmation: 'x'.repeat(65) }],
    ['attest', { ...BASE, confirmation: 1 }],
  ])('%s refuses the body %j', (name, body) => {
    expect(parseUpgradeBackupAction(name, body)).toBeNull();
  });

  test('a malformed body or any query answers 400 before the coordinator', async () => {
    const s = fixture();
    await request(s.app).post('/api/upgrade/backup/delete-oldest').send(BASE).expect(400);
    await request(s.app).post('/api/upgrade/backup/cancel?force=1').send(BASE).expect(400);
    expect(s.backupActions.deleteOldest).not.toHaveBeenCalled();
    expect(s.backupActions.cancel).not.toHaveBeenCalled();
  });

  test.each([
    [null, 401], [{ id: 2, role: 'viewer', type: 'access' }, 403], [{ id: 1, role: 'admin', type: 'refresh' }, 403],
    [{ id: 1, role: 'admin', type: 'access', token_use: 'scoped' }, 403],
  ])('refuses %j with %s', async (user, status) => {
    const s = fixture({ user });
    for (const [name, route, body] of ROUTES) {
      await request(s.app).post(`/api/upgrade${route}`).send(body).expect(status);
      expect(s.backupActions[name]).not.toHaveBeenCalled();
    }
  });

  test('refuses API keys before authentication, and answers like sign-in without an administrator', async () => {
    const s = fixture();
    await request(s.app).post('/api/upgrade/backup/retry').set('X-API-Key', 'synthetic').send(BASE).expect(403);
    expect(s.authenticate).not.toHaveBeenCalled();
    const unavailable = fixture({ signInAvailable: false });
    expect((await request(unavailable.app).post('/api/upgrade/backup/cancel').send(BASE).expect(503)).body.code).toBe('UPGRADE_SIGN_IN_UNAVAILABLE');
  });

  test('the default backup limiter allows 10 a minute across the backup routes, counted before authentication', async () => {
    expect(upgradeBackupActionLimiterConfig).toMatchObject({ windowMs: 60_000, max: 10 });
    const app = express();
    app.use(express.json());
    const authenticate = jest.fn((_req, res) => res.status(401).json({ error: 'Authentication required' }));
    app.use('/api/upgrade', createUpgradeRouter({ getStatus: () => ({}), getState: () => ({ signInAvailable: true }),
      backupActions: { cancel: jest.fn(), retry: jest.fn(), deleteOldest: jest.fn(), attest: jest.fn() }, authenticate, limiter: pass }));
    for (let attempt = 0; attempt < 10; attempt += 1) {
      await request(app).post(attempt % 2 ? '/api/upgrade/backup/cancel' : '/api/upgrade/backup/retry').send(BASE).expect(401);
    }
    await request(app).post('/api/upgrade/backup/attest').send(BASE).expect(429);
    expect(authenticate).toHaveBeenCalledTimes(10);
  });

  test('without backup actions the routes are not served', async () => {
    const app = express();
    app.use('/api/upgrade', createUpgradeRouter({ getStatus: () => ({}), getState: () => ({ signInAvailable: true }), authenticate: pass, limiter: pass }));
    await request(app).post('/api/upgrade/backup/cancel').send(BASE).expect(404);
  });

  test('in upgrade maintenance, a cookie session needs the CSRF header for backup actions', async () => {
    const s = fixture();
    const app = createUpgradeApp({ database: { query: jest.fn() }, authRouter: express.Router(),
      getState: () => ({ reasons: ['dump_cancelled'], signInAvailable: true }),
      upgradeRouter: createUpgradeRouter({ getStatus: () => ({}), getState: () => ({ signInAvailable: true }),
        backupActions: s.backupActions, authenticate: s.authenticate, limiter: pass, backupLimiter: pass }) });
    const cookie = 'access_token=session; classifarr_csrf_token=csrf-test';
    expect((await request(app).post('/api/upgrade/backup/retry').set('Cookie', cookie).send(BASE)).status).toBe(403);
    expect(s.backupActions.retry).not.toHaveBeenCalled();
    expect((await request(app).post('/api/upgrade/backup/retry').set('Cookie', cookie).set('x-csrf-token', 'csrf-test').send(BASE)).status)
      .toBe(200);
    expect(s.backupActions.retry).toHaveBeenCalledTimes(1);
  });
});
