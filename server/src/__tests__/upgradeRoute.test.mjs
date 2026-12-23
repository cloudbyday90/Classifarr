/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { jest } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import { errorHandler } from '../middleware/errorHandler.mjs';
import { createUpgradeRouter } from '../routes/upgrade.mjs';

const ADMIN = { id: 1, role: 'admin', type: 'access' };
const STATUS = Object.freeze({ mode: 'upgrade', state: 'held', reasons: [{ id: 'postgres_version_unsupported',
  postgres: { versionNum: 170004, major: 17, minimumMajor: 18, supported: false } }], rerun: 'supervisor' });

function fixture({ user = ADMIN, signInAvailable = true, limiter } = {}) {
  const getStatus = jest.fn(() => STATUS);
  // Stands in for token verification: no user means no session.
  const authenticate = jest.fn((req, res, next) => {
    if (!user) return res.status(401).json({ error: 'Authentication required' });
    req.user = user;
    return next();
  });
  const app = express();
  app.use('/api/upgrade', createUpgradeRouter({ getStatus, getState: () => ({ reasons: ['postgres_version_unsupported'], signInAvailable }),
    authenticate, ...(limiter ? { limiter } : {}) }));
  app.use(errorHandler);
  return { app, getStatus, authenticate };
}

test('an administrator access session reads the coordinator status, never cached', async () => {
  const { app, getStatus } = fixture();
  const response = await request(app).get('/api/upgrade/status').expect(200);
  expect(response.body).toEqual(STATUS);
  expect(response.headers['cache-control']).toBe('no-store');
  expect(getStatus).toHaveBeenCalledTimes(1);
});

test('without a session the route refuses and reveals nothing', async () => {
  const { app, getStatus } = fixture({ user: null });
  const response = await request(app).get('/api/upgrade/status').expect(401);
  expect(response.headers['cache-control']).toBe('no-store');
  expect(response.body).toEqual({ error: 'Authentication required' });
  expect(getStatus).not.toHaveBeenCalled();
});

test.each([
  { role: 'viewer', type: 'access' }, { role: 'admin', type: 'refresh' }, { role: 'admin', type: 'access', token_use: 'scoped' },
])('rejects authority other than an administrator access session %p', async user => {
  const { app, getStatus } = fixture({ user });
  const response = await request(app).get('/api/upgrade/status').expect(403);
  expect(response.headers['cache-control']).toBe('no-store');
  expect(getStatus).not.toHaveBeenCalled();
});

test('API keys are refused before any session check; query parameters and other methods are refused', async () => {
  const { app, getStatus, authenticate } = fixture();
  await request(app).get('/api/upgrade/status').set('X-API-Key', 'synthetic').expect(403);
  expect(authenticate).not.toHaveBeenCalled();
  await request(app).get('/api/upgrade/status?detail=all').expect(400);
  await request(app).post('/api/upgrade/status').expect(404);
  await request(app).post('/api/upgrade/cancel').expect(404);
  expect(getStatus).not.toHaveBeenCalled();
});

test('without an administrator in the database the route answers like sign-in does', async () => {
  const { app, authenticate, getStatus } = fixture({ signInAvailable: false });
  const response = await request(app).get('/api/upgrade/status').expect(503);
  expect(response.body).toEqual({ error: 'Sign-in is unavailable until the database update is applied.', code: 'UPGRADE_SIGN_IN_UNAVAILABLE' });
  expect(response.headers['cache-control']).toBe('no-store');
  expect(authenticate).not.toHaveBeenCalled();
  expect(getStatus).not.toHaveBeenCalled();
});

test('the default limiter allows 20 requests a minute per client, counted before authentication', async () => {
  const { app, authenticate } = fixture({ user: null });
  for (let attempt = 0; attempt < 20; attempt += 1) await request(app).get('/api/upgrade/status').expect(401);
  const limited = await request(app).get('/api/upgrade/status').expect(429);
  expect(limited.headers['cache-control']).toBe('no-store');
  expect(authenticate).toHaveBeenCalledTimes(20);
});
