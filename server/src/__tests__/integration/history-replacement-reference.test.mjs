/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { expect, jest, test } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import { createIntegrationDatabaseModuleMock, createIntegrationTestApp } from './setup.mjs';

jest.unstable_mockModule('../../config/database.mjs', () => createIntegrationDatabaseModuleMock());

const { default: db } = await import('../../config/database.mjs');
const { authenticateToken, requireAdmin } = await import('../../middleware/auth.mjs');
const { generateAccessToken } = await import('../../services/auth.mjs');
const { registerHistoryRoutes } = await import('../../routes/classificationRouteHistory.mjs');

test('reads exact legacy replacement IDs in row metadata and individual events without changing storage', async () => {
  const router = express.Router();
  registerHistoryRoutes(router, { db });
  const http = request(createIntegrationTestApp({
    basePath: '/api/classification', router, middleware: [authenticateToken, requireAdmin],
  }));
  const admin = await generateAccessToken({ id: 1, username: 'replacement-reader', role: 'admin' });
  const authorization = `Bearer ${admin}`;
  const specimens = [
    { id: 41, group: 900001, stored: '9007199254740992', wire: '9007199254740992' },
    { id: 42, group: 900001, stored: '9007199254740993', wire: '9007199254740993' },
    { id: 43, stored: '9223372036854775807', wire: '9223372036854775807' },
    { id: 44, stored: '"9223372036854775807"', wire: '9223372036854775807' },
    { id: 45, stored: '9007199254740991', wire: Number.MAX_SAFE_INTEGER },
    { id: 46, stored: '"41"', wire: '41' },
    { id: 47, stored: '9223372036854775808', wire: Number('9223372036854775808') },
    { id: 48, stored: '9007199254740993.0', wire: Number('9007199254740993') },
    { id: 49, stored: '"00041"', wire: '00041' },
    { id: 50, stored: '{"id":"9007199254740993"}', wire: { id: '9007199254740993' } },
    { id: 51, stored: 'null', wire: null },
    { id: 52, stored: null, wire: undefined },
  ];
  const readSavedMetadata = async () => (await db.query(`SELECT id, metadata::text AS metadata FROM classification_history
    WHERE id = ANY($1::bigint[]) ORDER BY id`, [specimens.map(({ id }) => id)])).rows;
  for (const { id, group, stored } of specimens) {
    await db.query(`INSERT INTO classification_history(id,title,tmdb_id,media_type,method,status,created_at,metadata)
      VALUES($1,$2,$3,'movie','policy_engine','reclassified','2026-12-01T00:00:00',
        jsonb_build_object('retained', 'metadata', 'classification_details', jsonb_build_object(
          'retained', 'details', 'outcome_link',
          jsonb_build_object('type', 'reclassified', 'source', 'synthetic') ||
            CASE WHEN $4::text IS NULL THEN '{}'::jsonb
              ELSE jsonb_build_object('replacement_classification_id', $4::jsonb, 'replacement_task_id', $4::jsonb) END)))`,
    [id, `Legacy replacement example ${id}`, group ?? null, stored]);
  }
  const savedMetadata = await readSavedMetadata();

  const list = await http.get('/api/classification/history').set('Authorization', authorization)
    .query({ search: 'Legacy replacement example' }).expect('Cache-Control', 'no-store').expect(200);
  expect(list.body.data).toHaveLength(specimens.length - 1);
  expect(list.body.data.find(({ id }) => id === 41)).toBeUndefined();
  expect(list.body.data.find(({ id }) => id === 42).history_events).toHaveLength(2);

  for (const specimen of specimens) {
    const detail = await http.get(`/api/classification/history/${specimen.id}`).set('Authorization', authorization)
      .expect('Cache-Control', 'no-store').expect(200);
    const item = list.body.data.find(({ id }) => id === (specimen.id === 41 ? 42 : specimen.id));
    const event = item.history_events.find(({ id }) => id === specimen.id);
    const outcome = {
      type: 'reclassified',
      source: 'synthetic',
      ...(specimen.wire !== undefined && {
        replacement_classification_id: specimen.wire,
        replacement_task_id: specimen.wire,
      }),
    };
    const metadata = { retained: 'metadata', classification_details: { retained: 'details', outcome_link: outcome } };
    expect(event.outcome).toStrictEqual(outcome);
    expect(detail.body.metadata).toStrictEqual(metadata);
    expect(detail.body).not.toHaveProperty('history_replacement_references');
    if (item.id === specimen.id) {
      expect(item.metadata).toStrictEqual(metadata);
      expect(item).not.toHaveProperty('history_replacement_references');
    }
  }
  expect(await readSavedMetadata()).toEqual(savedMetadata);

  const nonObjectOutcomes = [
    { id: 61, outcome: undefined },
    { id: 62, outcome: null },
    { id: 63, outcome: 'legacy status' },
    { id: 64, outcome: [false, 'legacy status'] },
  ];
  for (const { id, outcome } of nonObjectOutcomes) {
    await db.query(`INSERT INTO classification_history (id,title,media_type,status,metadata)
      VALUES($1,$2,'movie','failed',$3)`, [id, `Replacement container ${id}`, {
      classification_details: outcome === undefined ? {} : { outcome_link: outcome },
    }]);
  }
  const otherList = await http.get('/api/classification/history').set('Authorization', authorization)
    .query({ search: 'Replacement container' }).expect(200);
  const events = new Map(otherList.body.data.map(({ id, history_events }) => [id, history_events[0].outcome]));
  expect(events).toEqual(new Map(nonObjectOutcomes.map(({ id, outcome }) => [id, outcome ?? null])));
});
