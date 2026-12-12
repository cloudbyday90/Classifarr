/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, jest, test } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import { errorHandler } from '../middleware/errorHandler.mjs';
import { createUpgradeRouter } from '../routes/upgrade.mjs';
import { parseUpgradeApplyAction } from '../routes/upgradeApplyActions.mjs';
import { createUpgradeApp } from '../bootstrap/createUpgradeApp.mjs';
import { upgradeApplyActionLimiterConfig } from '../config/rateLimits.mjs';

const ADMIN = { id: 1, username: 'admin', role: 'admin', type: 'access' };
const HELD = '20990101_000200_pilot_contract.sql';
const BASE = Object.freeze({ workKind: 'contract_gate', workKey: HELD, revision: 3 });
const WORK = Object.freeze({ workKind: 'contract_gate', workKey: HELD, domain: 'pilot', status: 'cancelled',
  reasonId: 'operator_confirmation_required', attempts: 1, maxAttempts: 3, revision: 4, failure: null, sqlstate: null,
  referenceId: null, check: null, count: null, updatedAt: '2026-12-12T12:00:00.000Z', applied: false });
const SUMMARY = { workKind: 'contract_gate', workKey: HELD, status: 'cancelled', reasonId: 'operator_confirmation_required',
  attempts: 1, revision: 4, updatedAt: '2026-12-12T12:00:00.000Z' };
const ROUTES = Object.freeze([['cancel', '/apply/cancel'], ['retry', '/apply/retry']]);
const pass = (_req, _res, next) => next();

function fixture({ user = ADMIN, outcome = { outcome: 'changed', work: WORK }, signInAvailable = true } = {}) {
  const applyActions = { cancel: jest.fn().mockResolvedValue(outcome), retry: jest.fn().mockResolvedValue(outcome) };
  const authenticate = jest.fn((req, res, next) => {
    if (!user) return res.status(401).json({ error: 'Authentication required' });
    req.user = user;
    return next();
  });
  const app = express();
  app.use(express.json());
  app.use('/api/upgrade', createUpgradeRouter({ getStatus: () => ({}), getState: () => ({ reasons: [], signInAvailable }),
    applyActions, authenticate, limiter: pass, actionLimiter: pass, backupLimiter: pass, applyLimiter: pass }));
  app.use(errorHandler);
  return { app, applyActions, authenticate };
}

describe('upgrade apply actions', () => {
  test.each(ROUTES)('%s passes the named update, revision and the signed-in administrator; never cached', async (name, route) => {
    const s = fixture();
    const response = await request(s.app).post(`/api/upgrade${route}`).send(BASE).expect(200);
    expect(response.body).toEqual({ accepted: true, changed: true, work: SUMMARY });
    expect(response.headers['cache-control']).toBe('no-store');
    expect(s.applyActions[name]).toHaveBeenCalledWith(BASE, { userId: '1', username: 'admin' });
  });

  test.each([
    [{ outcome: 'unchanged', work: WORK }, 200, { accepted: true, changed: false, work: SUMMARY }],
    [{ outcome: 'conflict', work: WORK }, 409, { accepted: false, code: 'UPGRADE_WORK_REVISION_CONFLICT', work: SUMMARY }],
    [{ outcome: 'not_found', work: null }, 404, { accepted: false, code: 'UPGRADE_WORK_NOT_FOUND', work: null }],
    [{ outcome: 'unavailable', work: null }, 409, { accepted: false, code: 'UPGRADE_WORK_ACTION_UNAVAILABLE', work: null }],
    [{ outcome: 'something_else', work: null }, 409, { accepted: false, code: 'UPGRADE_WORK_ACTION_UNAVAILABLE', work: null }],
  ])('a %j result answers %s', async (outcome, status, body) => {
    const response = await request(fixture({ outcome }).app).post('/api/upgrade/apply/retry').send(BASE).expect(status);
    expect(response.body).toMatchObject(body);
  });

  test.each([
    { ...BASE, revision: '3' },
    { ...BASE, revision: -1 },
    { ...BASE, revision: 1.5 },
    { ...BASE, workKind: 'pre_contract_dump' },
    { ...BASE, workKey: '../etc/passwd' },
    { ...BASE, workKey: 'pilot_parent.id' },
    { ...BASE, extra: true },
    { workKind: 'contract_gate', workKey: HELD },
    [],
    null,
  ])('refuses the body %j', body => {
    expect(parseUpgradeApplyAction(body)).toBeNull();
  });

  test('a malformed body or any query answers 400 before the coordinator', async () => {
    const s = fixture();
    await request(s.app).post('/api/upgrade/apply/cancel').send({ ...BASE, revision: 'x' }).expect(400);
    await request(s.app).post('/api/upgrade/apply/retry?force=1').send(BASE).expect(400);
    expect(s.applyActions.cancel).not.toHaveBeenCalled();
    expect(s.applyActions.retry).not.toHaveBeenCalled();
  });

  test.each([
    [null, 401], [{ id: 2, role: 'viewer', type: 'access' }, 403], [{ id: 1, role: 'admin', type: 'refresh' }, 403],
    [{ id: 1, role: 'admin', type: 'access', token_use: 'scoped' }, 403],
  ])('refuses %j with %s', async (user, status) => {
    const s = fixture({ user });
    for (const [name, route] of ROUTES) {
      await request(s.app).post(`/api/upgrade${route}`).send(BASE).expect(status);
      expect(s.applyActions[name]).not.toHaveBeenCalled();
    }
  });

  test('refuses API keys before authentication, and answers like sign-in without an administrator', async () => {
    const s = fixture();
    await request(s.app).post('/api/upgrade/apply/retry').set('X-API-Key', 'synthetic').send(BASE).expect(403);
    expect(s.authenticate).not.toHaveBeenCalled();
    const unavailable = fixture({ signInAvailable: false });
    expect((await request(unavailable.app).post('/api/upgrade/apply/cancel').send(BASE).expect(503)).body.code)
      .toBe('UPGRADE_SIGN_IN_UNAVAILABLE');
  });

  test('the default apply limiter allows 10 a minute across both routes, counted before authentication', async () => {
    expect(upgradeApplyActionLimiterConfig).toMatchObject({ windowMs: 60_000, max: 10 });
    const app = express();
    app.use(express.json());
    const authenticate = jest.fn((_req, res) => res.status(401).json({ error: 'Authentication required' }));
    app.use('/api/upgrade', createUpgradeRouter({ getStatus: () => ({}), getState: () => ({ signInAvailable: true }),
      applyActions: { cancel: jest.fn(), retry: jest.fn() }, authenticate, limiter: pass }));
    for (let attempt = 0; attempt < 10; attempt += 1) {
      await request(app).post(attempt % 2 ? '/api/upgrade/apply/cancel' : '/api/upgrade/apply/retry').send(BASE).expect(401);
    }
    await request(app).post('/api/upgrade/apply/cancel').send(BASE).expect(429);
    expect(authenticate).toHaveBeenCalledTimes(10);
  });

  test('without apply actions the routes are not served', async () => {
    const app = express();
    app.use('/api/upgrade', createUpgradeRouter({ getStatus: () => ({}), getState: () => ({ signInAvailable: true }),
      authenticate: pass, limiter: pass }));
    await request(app).post('/api/upgrade/apply/retry').send(BASE).expect(404);
  });

  test('in upgrade maintenance, a cookie session needs the CSRF header for apply actions', async () => {
    const s = fixture();
    const app = createUpgradeApp({ database: { query: jest.fn() }, authRouter: express.Router(),
      getState: () => ({ reasons: ['operator_confirmation_required'], signInAvailable: true }),
      upgradeRouter: createUpgradeRouter({ getStatus: () => ({}), getState: () => ({ signInAvailable: true }),
        applyActions: s.applyActions, authenticate: s.authenticate, limiter: pass, applyLimiter: pass }) });
    const cookie = 'access_token=session; classifarr_csrf_token=csrf-test';
    expect((await request(app).post('/api/upgrade/apply/retry').set('Cookie', cookie).send(BASE)).status).toBe(403);
    expect(s.applyActions.retry).not.toHaveBeenCalled();
    expect((await request(app).post('/api/upgrade/apply/retry').set('Cookie', cookie).set('x-csrf-token', 'csrf-test').send(BASE)).status)
      .toBe(200);
    expect(s.applyActions.retry).toHaveBeenCalledTimes(1);
  });
});
