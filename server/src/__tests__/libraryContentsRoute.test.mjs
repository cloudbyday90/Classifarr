/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { expect, jest, test } from '@jest/globals';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import request from 'supertest';
import { requireAdmin } from '../middleware/apiKeyAuth.mjs';
import { registerLibraryContentsRoutes } from '../routes/statsRouteLibraryContents.mjs';
import { reportInventoryDescriptionProgress } from '../services/inventoryDescriptionRefreshProgress.mjs';

const PATH = '/api/stats/library-contents';

function setUp() {
  const now = new Date('2027-01-02T12:00:00.000Z');
  const client = { query: jest.fn(async sql => ({ rows: sql.startsWith('SELECT now()') ? [{ now }]
    : sql.includes('FROM libraries') ? [{ id: 4, name: 'Library', media_type: 'tv' }] : [] })) };
  const db = { withTransaction: jest.fn(callback => callback(client)) }, app = express(), router = express.Router();
  app.use((req, _res, next) => { req.user = { role: req.get('x-test-role') || 'viewer' }; next(); });
  registerLibraryContentsRoutes(router, { db, requireAdmin, rateLimit });
  app.use('/api/stats', router);
  return { app, client, db };
}

test('gives administrators what was saved, and reads nothing for anybody else', async () => {
  const { app, client, db } = setUp();
  expect((await request(app).get(PATH).expect(403)).headers['cache-control']).toBe('no-store');
  await request(app).get(`${PATH}?run=true`).set('x-test-role', 'admin').expect(400);
  expect(db.withTransaction).not.toHaveBeenCalled();

  const { body, headers } = await request(app).get(PATH).set('x-test-role', 'admin').expect(200);
  expect(headers['cache-control']).toBe('no-store');
  expect(body).toMatchObject({ version: 'library_contents_self_check_status.v1', checkedAt: '2027-01-02T12:00:00.000Z', mediaTypes: [
    { mediaType: 'movie', status: 'not_possible', reason: 'no_libraries' }, { mediaType: 'tv', status: 'never_run', libraries: [{ id: 4, name: 'Library' }] }] });
  expect(db.withTransaction.mock.calls[0][1]).toMatchObject({ readOnly: true, timeoutMs: 5000 });
  expect(client.query.mock.calls.every(([sql]) => !/\b(INSERT|UPDATE|DELETE)\b/.test(sql))).toBe(true);
  await request(app).post(PATH).set('x-test-role', 'admin').expect(404);
});

test('says how many descriptions are prepared for finding similar titles, and nothing before the first count', async () => {
  const { app } = setUp();
  const read = async () => (await request(app).get(PATH).set('x-test-role', 'admin').expect(200)).body.similarTitleData;
  expect(await read()).toBeNull();
  reportInventoryDescriptionProgress({ eligibleDescriptions: 97300, remainingDescriptions: 56100 });
  expect(await read()).toEqual({ prepared: 41200, total: 97300, countedAt: expect.stringMatching(/^\d{4}-.*Z$/) });
  reportInventoryDescriptionProgress(null);
  expect(await read()).toBeNull();
});

test('hides why the results cannot be read, and refuses to be registered unprotected', async () => {
  const { app, db } = setUp();
  db.withTransaction.mockRejectedValue(new Error('PRIVATE'));
  expect((await request(app).get(PATH).set('x-test-role', 'admin').expect(503)).body).toEqual({ error: 'Library contents results are unavailable' });
  expect(() => registerLibraryContentsRoutes(express.Router(), { db })).toThrow('protected');
});
