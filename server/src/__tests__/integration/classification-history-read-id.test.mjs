/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { beforeAll, expect, jest, test } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import { createIntegrationDatabaseModuleMock, createIntegrationTestApp } from './setup.mjs';

jest.unstable_mockModule('../../config/database.mjs', () => createIntegrationDatabaseModuleMock());

const { default: db } = await import('../../config/database.mjs');
const { authenticateToken, requireAdmin } = await import('../../middleware/auth.mjs');
const { generateAccessToken } = await import('../../services/auth.mjs');
const { registerHistoryRoutes } = await import('../../routes/classificationRouteHistory.mjs');

const fixtures = [
  { id: 41, title: 'Safe History ID', profile: { totalItems: 4 } },
  { id: Number.MAX_SAFE_INTEGER, title: 'Largest safe History ID', profile: { totalItems: 8 } },
  { id: '9007199254740992', title: 'Adjacent History A', profile: { totalItems: 5 } },
  { id: '9007199254740993', title: 'Adjacent History B', profile: { totalItems: 6 } },
  { id: '9223372036854775807', title: 'Maximum History ID', profile: { totalItems: 7 } },
];
const listPath = '/api/classification/history';
const finalId = '9007199254740993';
const finalOutcome = { type: 'resolved', source: 'synthetic', classification_id: finalId };
const detailPath = id => `/api/classification/history/${encodeURIComponent(id)}`;
const profilePath = id => `${detailPath(id)}/profile`;

const query = jest.fn((sql, values) => db.query(sql, values));
const router = express.Router();
registerHistoryRoutes(router, { db: { query } });
const http = request(createIntegrationTestApp({
  basePath: '/api/classification', router, middleware: [authenticateToken, requireAdmin],
}));
let adminToken;
let memberToken;

beforeAll(async () => {
  adminToken = await generateAccessToken({ id: 1, username: 'history-test-admin', role: 'admin' });
  memberToken = await generateAccessToken({ id: 2, username: 'history-test-member', role: 'user' });
  for (const { id, title, profile } of fixtures) {
    const status = id === finalId || id === '9007199254740992' ? 'corrected' : 'failed';
    const createdAt = id === '9223372036854775807' ? '2026-12-01T00:00:00' : '2026-12-02T00:00:00';
    const metadata = id === finalId ? { classification_details: { outcome_link: finalOutcome } } : null;
    await db.query(`INSERT INTO classification_history
      (id, title, media_type, tmdb_id, method, status, created_at, profile_snapshot, metadata)
      VALUES ($1, $2, 'movie', 901451, 'policy_engine', $3, $4, $5, $6)`,
    [id, title, status, createdAt, profile, metadata]);
    await db.query(`INSERT INTO classification_corrections (classification_id, corrected_by)
      VALUES ($1, $2)`, [id, title]);
  }
  await db.query(`INSERT INTO classification_history (id, title, media_type, status)
    VALUES (42, 'History without profile', 'movie', 'failed')`);
});

test.each(fixtures)('reads only History $id and its profile and corrections', async ({ id, title, profile }) => {
  const detail = await http.get(detailPath(id)).set('Authorization', `Bearer ${adminToken}`)
    .expect('Cache-Control', 'no-store').expect(200);
  expect(detail.body).toMatchObject({ id, title });
  expect(detail.body.corrections).toEqual([expect.objectContaining({ classification_id: id, corrected_by: title })]);

  const snapshot = await http.get(profilePath(id)).set('Authorization', `Bearer ${adminToken}`)
    .expect('Cache-Control', 'no-store').expect(200);
  expect(snapshot.body).toEqual(profile);
});

test('lists exact timeline IDs with the original chronology and final outcome', async () => {
  await http.get(listPath).expect(401);
  await http.get(listPath).set('Authorization', `Bearer ${memberToken}`).expect(403);
  const response = await http.get(listPath).set('Authorization', `Bearer ${adminToken}`)
    .query({ search: 'Adjacent History B', limit: 1 }).expect('Cache-Control', 'no-store').expect(200);

  expect(response.body.pagination).toEqual({ page: 1, limit: 1, total: 1, totalPages: 1 });
  expect(response.body.data).toHaveLength(1);
  const [item] = response.body.data;
  expect(item).toMatchObject({ id: finalId, history_event_count: fixtures.length });
  expect(item.history_events.map(({ id, is_final, outcome }) => ({ id, is_final, outcome }))).toEqual([
    { id: '9223372036854775807', is_final: false, outcome: null },
    { id: 41, is_final: false, outcome: null },
    { id: Number.MAX_SAFE_INTEGER, is_final: false, outcome: null },
    { id: '9007199254740992', is_final: false, outcome: null },
    { id: finalId, is_final: true, outcome: finalOutcome },
  ]);
});

test.each([detailPath, profilePath])('refuses unauthorized reads and malformed IDs before querying History', async path => {
  query.mockClear();
  await http.get(path('invalid')).expect(401);
  await http.get(path('invalid')).set('Authorization', `Bearer ${memberToken}`).expect(403);

  for (const id of ['invalid', '0', '-41', '+41', '041', '41 ', '41\n', '9223372036854775808']) {
    const response = await http.get(path(id)).set('Authorization', `Bearer ${adminToken}`)
      .expect('Cache-Control', 'no-store').expect(400);
    expect(response.body).toEqual({ error: 'Invalid classification id' });
  }
  expect(query).not.toHaveBeenCalled();
});

test('distinguishes a missing row and a missing profile from malformed IDs', async () => {
  for (const path of [detailPath(43), profilePath(43)]) {
    const response = await http.get(path).set('Authorization', `Bearer ${adminToken}`)
      .expect('Cache-Control', 'no-store').expect(404);
    expect(response.body.error).toBe('Classification not found');
  }
  const response = await http.get(profilePath(42)).set('Authorization', `Bearer ${adminToken}`)
    .expect('Cache-Control', 'no-store').expect(404);
  expect(response.body.error).toBe('Classification has no stored profile snapshot');
});
