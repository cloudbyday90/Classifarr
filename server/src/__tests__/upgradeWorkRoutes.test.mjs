/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, jest, test } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import { errorHandler } from '../middleware/errorHandler.mjs';
import { createUpgradeRouter } from '../routes/upgrade.mjs';
import { registerUpgradeWorkRoutes } from '../routes/systemRouteUpgradeWork.mjs';
import { createReconcileRegistry } from '../services/uuidReconcile/registry.mjs';

const ADMIN = { id: 1, role: 'admin', type: 'access' };
const ACTION = Object.freeze({ workKind: 'key_backfill', workKey: 'parents.id', revision: 3 });
const WORK = Object.freeze({ workKind: 'key_backfill', workKey: 'parents.id', status: 'paused', revision: 4 });
const pass = (_req, _res, next) => next();

function upgradeFixture({ user = ADMIN, outcome = { outcome: 'changed', work: WORK }, signInAvailable = true, actionLimiter = pass } = {}) {
  const pauseWork = jest.fn().mockResolvedValue(outcome);
  const resumeWork = jest.fn().mockResolvedValue(outcome);
  const authenticate = jest.fn((req, res, next) => {
    if (!user) return res.status(401).json({ error: 'Authentication required' });
    req.user = user;
    return next();
  });
  const app = express();
  app.use(express.json());
  app.use('/api/upgrade', createUpgradeRouter({ getStatus: () => ({}), getState: () => ({ reasons: [], signInAvailable }),
    pauseWork, resumeWork, authenticate, limiter: pass, actionLimiter }));
  app.use(errorHandler);
  return { app, pauseWork, resumeWork, authenticate };
}

describe('upgrade maintenance pause and resume', () => {
  test.each(['pause', 'resume'])('%s passes the named work and revision to the coordinator, never cached', async action => {
    const s = upgradeFixture();
    const response = await request(s.app).post(`/api/upgrade/work/${action}`).send(ACTION).expect(200);
    expect(response.body).toEqual({ accepted: true, changed: true, work: WORK });
    expect(response.headers['cache-control']).toBe('no-store');
    expect((action === 'pause' ? s.pauseWork : s.resumeWork)).toHaveBeenCalledWith(ACTION);
  });

  test.each([
    [{ outcome: 'unchanged', work: WORK }, 200, { accepted: true, changed: false, work: WORK }],
    [{ outcome: 'conflict', work: WORK }, 409, { accepted: false, code: 'UPGRADE_WORK_REVISION_CONFLICT', work: WORK }],
    [{ outcome: 'not_found', work: null }, 404, { accepted: false, code: 'UPGRADE_WORK_NOT_FOUND', work: null }],
    [{ outcome: 'unavailable', work: null }, 409, { accepted: false, code: 'UPGRADE_WORK_ACTION_UNAVAILABLE', work: null }],
  ])('a %j result answers %s', async (outcome, status, body) => {
    const response = await request(upgradeFixture({ outcome }).app).post('/api/upgrade/work/pause').send(ACTION).expect(status);
    expect(response.body).toMatchObject(body);
  });

  test.each([
    [{ ...ACTION, revision: '3' }], [{ ...ACTION, workKind: 'contract_gate' }], [{ ...ACTION, extra: true }], [{ workKind: 'key_backfill' }],
  ])('refuses the body %j before the coordinator', async body => {
    const s = upgradeFixture();
    await request(s.app).post('/api/upgrade/work/pause').send(body).expect(400);
    await request(s.app).post('/api/upgrade/work/pause?force=1').send(ACTION).expect(400);
    expect(s.pauseWork).not.toHaveBeenCalled();
  });

  test.each([
    [null, 401], [{ role: 'viewer', type: 'access' }, 403], [{ role: 'admin', type: 'refresh' }, 403], [{ role: 'admin', type: 'access', token_use: 'scoped' }, 403],
  ])('refuses %j with %s', async (user, status) => {
    const s = upgradeFixture({ user });
    await request(s.app).post('/api/upgrade/work/pause').send(ACTION).expect(status);
    expect(s.pauseWork).not.toHaveBeenCalled();
  });

  test('refuses API keys before authentication, and answers like sign-in without an administrator', async () => {
    const s = upgradeFixture();
    await request(s.app).post('/api/upgrade/work/pause').set('X-API-Key', 'synthetic').send(ACTION).expect(403);
    expect(s.authenticate).not.toHaveBeenCalled();
    const unavailable = upgradeFixture({ signInAvailable: false });
    expect((await request(unavailable.app).post('/api/upgrade/work/resume').send(ACTION).expect(503)).body.code).toBe('UPGRADE_SIGN_IN_UNAVAILABLE');
  });

  test('the default action limiter allows 10 a minute, counted before authentication', async () => {
    const app = express();
    app.use(express.json());
    const authenticate = jest.fn((_req, res) => res.status(401).json({ error: 'Authentication required' }));
    app.use('/api/upgrade', createUpgradeRouter({ getStatus: () => ({}), getState: () => ({ signInAvailable: true }),
      pauseWork: jest.fn(), resumeWork: jest.fn(), authenticate, limiter: pass }));
    for (let attempt = 0; attempt < 10; attempt += 1) await request(app).post('/api/upgrade/work/pause').send(ACTION).expect(401);
    await request(app).post('/api/upgrade/work/pause').send(ACTION).expect(429);
    expect(authenticate).toHaveBeenCalledTimes(10);
  });

  test('without coordinator actions the routes are not served', async () => {
    const app = express();
    app.use('/api/upgrade', createUpgradeRouter({ getStatus: () => ({}), getState: () => ({ signInAvailable: true }), authenticate: pass, limiter: pass }));
    await request(app).post('/api/upgrade/work/pause').send(ACTION).expect(404);
  });
});

describe('normal runtime upgrade work routes', () => {
  const REGISTRY = createReconcileRegistry([
    { referenceId: 'parents.id', domain: 'fixture', mode: 'fill_own_uid', table: 'parents', keyColumns: ['id'], uidColumn: 'uid', createdAt: null },
  ]);
  const savedRow = { work_kind: 'key_backfill', work_key: 'parents.id', domain: 'fixture', status: 'running', rows_total: 4, rows_done: 1,
    rows_unresolved: 0, reason_id: null, attempts: 0, revision: 3, verified_at: null, started_at: null, updated_at: null, completed_at: null };

  function systemFixture({ user = ADMIN, apiKey = false } = {}) {
    const client = { query: jest.fn(async text => (text.startsWith('UPDATE')
      ? { rows: [{ ...savedRow, status: 'paused', reason_id: 'paused_by_administrator', revision: 4 }] } : { rows: [] })) };
    const db = {
      query: jest.fn(async text => (text.includes('to_regclass') ? { rows: [{ present: true }] } : { rows: [savedRow] })),
      withTransaction: jest.fn(async fn => fn(client)),
    };
    const router = express.Router();
    router.use((req, _res, next) => { req.user = user; if (apiKey) req.apiKey = { id: 1 }; next(); });
    registerUpgradeWorkRoutes(router, { db, registry: REGISTRY, limiter: pass, actionLimiter: pass });
    const app = express();
    app.use(express.json());
    app.use('/api/system', router);
    app.use(errorHandler);
    return { app, db, client };
  }

  test('an administrator reads saved work and the reconcile step, never cached', async () => {
    const s = systemFixture();
    const response = await request(s.app).get('/api/system/upgrade-work').expect(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body.work).toEqual([expect.objectContaining({ workKey: 'parents.id', status: 'running', revision: 3, actions: { pause: true, resume: false } })]);
    expect(response.body.step).toMatchObject({ id: 'reconcile', status: 'running', progress: { done: 1, total: 4 } });
    await request(s.app).get('/api/system/upgrade-work?all=1').expect(400);
  });

  test('pause changes the named revision only', async () => {
    const s = systemFixture();
    const response = await request(s.app).post('/api/system/upgrade-work/pause').send(ACTION).expect(200);
    expect(response.body).toMatchObject({ accepted: true, changed: true, work: { status: 'paused', revision: 4 } });
    expect(s.client.query.mock.calls.find(([text]) => text.startsWith('UPDATE'))[1].slice(0, 4)).toEqual(['key_backfill', 'parents.id', 3, true]);
    await request(s.app).post('/api/system/upgrade-work/resume').send({ ...ACTION, revision: -1 }).expect(400);
  });

  test.each([
    [{ role: 'viewer', type: 'access' }, false], [ADMIN, true], [{ role: 'admin', type: 'access', token_use: 'scoped' }, false],
  ])('refuses %j (API key %s) for reads and actions', async (user, apiKey) => {
    const s = systemFixture({ user, apiKey });
    await request(s.app).get('/api/system/upgrade-work').expect(403);
    await request(s.app).post('/api/system/upgrade-work/pause').send(ACTION).expect(403);
    expect(s.db.query).not.toHaveBeenCalled();
    expect(s.db.withTransaction).not.toHaveBeenCalled();
  });
});
