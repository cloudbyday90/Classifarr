/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { jest } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import { createUpgradeApp } from '../bootstrap/createUpgradeApp.mjs';

function setup({ reasons = ['postgres_version_unsupported'], signInAvailable = true } = {}) {
  const database = { query: jest.fn().mockResolvedValue({ rows: [] }) };
  const state = { reasons, signInAvailable };
  const authRouter = express.Router().use((req, res) => res.json({ allowed: req.path }));
  return { database, state, app: createUpgradeApp({ database, authRouter, getState: () => state }) };
}

test('health reports maintenance with workers off, and 503 without detail when the database is down', async () => {
  const { app, database } = setup();
  const health = await request(app).get('/health');
  expect(health.status).toBe(200);
  expect(health.body).toEqual({ status: 'maintenance', operatingMode: 'upgrade', workersActive: false });
  database.query.mockRejectedValueOnce(new Error('sensitive database detail'));
  const failed = await request(app).get('/health');
  expect(failed.status).toBe(503);
  expect(failed.body).toEqual({ status: 'unhealthy', operatingMode: 'upgrade' });
});

test('unauthenticated setup status discloses only the mode and the fixed reason ids', async () => {
  const { app, state, database } = setup();
  const status = await request(app).get('/api/setup/status');
  expect(status.status).toBe(200);
  expect(status.headers['cache-control']).toBe('no-store');
  expect(status.body).toEqual({ setupRequired: false, operatingMode: 'upgrade', upgradeReasons: ['postgres_version_unsupported'] });
  state.reasons = ['dump_required', 'reconcile_incomplete'];
  expect((await request(app).get('/api/setup/status')).body.upgradeReasons).toEqual(['dump_required', 'reconcile_incomplete']);
  expect(database.query).not.toHaveBeenCalled();
});

test.each([['post', '/api/auth/login'], ['post', '/api/auth/refresh'], ['post', '/api/auth/logout'], ['get', '/api/auth/me']])(
  'sign-in subset %s %s is delegated when an administrator exists', async (method, url) => {
    const response = await request(setup().app)[method](url);
    expect(response.status).toBe(200);
    expect(response.body.allowed).toBeDefined();
    expect(response.headers['cache-control']).toBe('no-store');
  });

test.each([['post', '/api/auth/login'], ['get', '/api/auth/me']])('sign-in %s %s is unavailable without an administrator', async (method, url) => {
  const response = await request(setup({ signInAvailable: false }).app)[method](url);
  expect(response.status).toBe(503);
  expect(response.body.code).toBe('UPGRADE_SIGN_IN_UNAVAILABLE');
});

test.each([
  ['get', '/api/queue/status'], ['post', '/api/webhook'], ['put', '/api/settings'], ['get', '/api/system/status'],
  ['get', '/api/upgrade/status'], ['post', '/api/auth/register'], ['post', '/api/auth/change-password'],
  ['post', '/api/setup/create-admin'], ['get', '/api/backup/runtime'], ['post', '/api/backup/import'], ['get', '/api/docs'],
])('maintenance fences %s %s before any handler or query', async (method, url) => {
  const { app, database } = setup();
  const response = await request(app)[method](url);
  expect(response.status).toBe(503);
  expect(response.body.code).toBe('UPGRADE_MAINTENANCE_ACTIVE');
  expect(response.headers['cache-control']).toBe('no-store');
  expect(database.query).not.toHaveBeenCalled();
});

test('with the status router, upgrade status is the one other reachable path and the rest of /api stays fenced', async () => {
  const database = { query: jest.fn() };
  const upgradeRouter = express.Router().get('/status', (_req, res) => res.json({ served: true }));
  const app = createUpgradeApp({ database, authRouter: express.Router(), getState: () => ({ reasons: ['dump_required'], signInAvailable: true }), upgradeRouter });
  const status = await request(app).get('/api/upgrade/status');
  expect(status.status).toBe(200);
  expect(status.body).toEqual({ served: true });
  expect(status.headers['cache-control']).toBe('no-store');
  for (const [method, url] of [['get', '/api/upgrade'], ['post', '/api/upgrade/cancel'], ['post', '/api/upgrade/retry'],
    ['post', '/api/upgrade/status'], ['get', '/api/upgrade/work'], ['get', '/api/system/status'], ['get', '/api/queue/status']]) {
    const response = await request(app)[method](url).set('x-csrf-token', 'csrf-test').set('Cookie', 'classifarr_csrf_token=csrf-test');
    expect([url, response.status, response.body.code]).toEqual([url, 503, 'UPGRADE_MAINTENANCE_ACTIVE']);
  }
  expect(database.query).not.toHaveBeenCalled();
});

test('cookie-authenticated sign-in calls still need the CSRF header; the root opens the upgrade view', async () => {
  const { app } = setup();
  const cookie = 'access_token=session; classifarr_csrf_token=csrf-test';
  expect((await request(app).post('/api/auth/logout').set('Cookie', cookie)).status).toBe(403);
  expect((await request(app).post('/api/auth/logout').set('Cookie', cookie).set('x-csrf-token', 'csrf-test')).status).toBe(200);
  const root = await request(app).get('/');
  expect(root.headers.location).toBe('/upgrade');
  expect(root.headers['content-security-policy']).toBeDefined();
});
