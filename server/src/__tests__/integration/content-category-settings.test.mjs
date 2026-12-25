/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import { createIntegrationDatabaseModuleMock } from './setup.mjs';

const db = createIntegrationDatabaseModuleMock();
const { createGeneralSettingsHandlers } = await import('../../routes/helpers/generalSettingsHandlers.mjs');
const { createConfidenceSettingsHandlers } = await import('../../routes/helpers/confidenceSettingsHandlers.mjs');
const { readContentCategorySettings } = await import('../../services/contentCategorySettings.mjs');
const { asyncHandler } = await import('../../utils/asyncHandler.mjs');
const { errorHandler } = await import('../../middleware/errorHandler.mjs');

const PATH = '/content-categories';
const DEFAULTS = { enabled: true, include_supporting: false, in_ai_prompts: false };
let userId;
const general = createGeneralSettingsHandlers({ db, runtimeSettings: { refreshFromDatabase: jest.fn() } });
const confidence = createConfidenceSettingsHandlers({ db, logger: { info: jest.fn(), warn: jest.fn() }, autoLearningService: null });
const app = express();
app.use(express.json(), (req, _res, next) => { req.user = { id: userId }; next(); });
app.get(PATH, general.getContentCategorySettings);
app.put(PATH, general.updateContentCategorySettings);
app.get(`${PATH}/report`, general.getContentCategoryReport);
app.get('/history', asyncHandler(confidence.getHistory));
app.post('/revert/:auditId', asyncHandler(confidence.revertSetting));
app.use(errorHandler);
const http = request(app);
const username = `operator-${randomUUID()}`;

const clear = async () => {
  await db.query('DELETE FROM classification_history');
  await db.query('DELETE FROM media_server_items');
  await db.query("DELETE FROM settings WHERE key LIKE 'content\\_%'");
  await db.query("DELETE FROM confidence_settings_audit WHERE setting_key LIKE 'content\\_%'");
};
beforeEach(async () => {
  await clear();
  userId = (await db.query(`INSERT INTO users (username, password_hash, role)
    VALUES ($1, 'not-a-hash', 'admin') RETURNING id`, [username])).rows[0].id;
});
afterEach(async () => {
  await clear();
  await db.query('DELETE FROM users WHERE id = $1', [userId]);
});

describe('the content category settings', () => {
  test('have defaults without any stored row, and the prompt line is off', async () => {
    expect((await http.get(PATH).expect('Cache-Control', 'no-store').expect(200)).body).toEqual(DEFAULTS);
  });

  test('change one at a time, with one audit entry for each real change', async () => {
    expect((await http.put(PATH).send({ in_ai_prompts: true }).expect(200)).body).toEqual({ ...DEFAULTS, in_ai_prompts: true });
    await http.put(PATH).send({ in_ai_prompts: true, include_supporting: true }).expect(200);
    expect(await readContentCategorySettings(db)).toEqual({ enabled: true, include_supporting: true, in_ai_prompts: true });

    const history = (await http.get('/history').expect(200)).body;
    expect(history).toHaveLength(2);
    expect(history).toEqual(expect.arrayContaining([
      expect.objectContaining({ setting_key: 'content_categories_in_ai_prompts', old_value: 'false', new_value: 'true',
        changed_by_username: username, ip_address: expect.any(String) }),
      expect.objectContaining({ setting_key: 'content_analysis_min_confidence', old_value: '75', new_value: '60' }),
    ]));
  });

  test('go back to the earlier value from the change history, which records that too', async () => {
    await http.put(PATH).send({ in_ai_prompts: true }).expect(200);
    const [{ id }] = (await http.get('/history').expect(200)).body;
    await http.post(`/revert/${id}`).expect(200);
    expect((await http.get(PATH).expect(200)).body).toEqual(DEFAULTS);
    expect((await http.get('/history').expect(200)).body).toHaveLength(2);
  });

  test.each([{}, [], { in_ai_prompts: 'true' }, { enabled: null }, { include_supporting: 1 }, { other: true },
    { enabled: false, in_ai_prompts: 'yes' }])('refuse %j and change nothing', async body => {
    await http.put(PATH).send(body).expect(400);
    expect(await readContentCategorySettings(db)).toEqual(DEFAULTS);
    expect((await http.get('/history').expect(200)).body).toEqual([]);
  });
});

describe('the content category report', () => {
  const AT = '2026-01-02T03:04:05.000Z';
  const LATER = '2026-01-02T04:00:00.000Z';
  const found = (types, evidence = {}) => ({ content_categories: { version: 1, status: types.length ? 'detected' : 'none', types,
    detections: [], input: 'catalogue', detected_at: AT, evidence_available: evidence } });
  const addLibrary = async (name, items) => {
    const { id } = (await db.query(`INSERT INTO libraries (name, external_id, media_type) VALUES ($1, $2, 'movie') RETURNING id`,
      [name, randomUUID()])).rows[0];
    for (const metadata of items) {
      await db.query(`INSERT INTO media_server_items (external_id, title, library_id, media_type, metadata)
        VALUES ($1, 'An Invented Evening', $2, 'movie', $3)`, [randomUUID(), id, metadata]);
    }
    return id;
  };
  const addRequest = (contentAnalysis, { age = '1 day', clarification = null } = {}) => db.query(`INSERT INTO classification_history
    (title, media_type, method, status, metadata, clarification_status, created_at)
    VALUES ('An Invented Evening', 'movie', 'policy_auto', 'awaiting_decision', $1::jsonb, $2, NOW() - $3::interval)`,
  [JSON.stringify({ contentAnalysis }), clarification, age]);
  const report = async () => (await http.get(`${PATH}/report`).expect('Cache-Control', 'no-store').expect(200)).body;

  test('is empty on an installation that has evaluated nothing', async () => {
    expect(await report()).toEqual({
      libraries: [],
      evidence: { evaluated: 0, genre_ids: 0, keywords: 0, original_language: 0, certificate_band: 0 },
      requests: { window_days: 30, evaluated: 0, with_categories: 0, failed: 0 },
      last_evaluation: null,
    });
  });

  test('counts titles for each library, the evidence there was, and failures that are still open', async () => {
    const first = await addLibrary('Fixture A', [
      found(['anime', 'holiday'], { genre_ids: true, keywords: true, original_language: true }),
      found(['anime'], { genre_ids: true }),
      found([]),
      {},
      { content_categories_failed_at: AT },
      { ...found(['holiday']), content_categories_failed_at: LATER },
      { content_analysis: { source: 'metadata_enrichment', type: 'movie' } },
    ]);
    const second = await addLibrary('Fixture B', [found([], { certificate_band: true })]);
    try {
      const { libraries, evidence, last_evaluation: last } = await report();
      expect(libraries).toEqual([
        { id: first, name: 'Fixture A', media_type: 'movie', items: 7, evaluated: 4, failed: 2, categories: { anime: 2, holiday: 2 } },
        { id: second, name: 'Fixture B', media_type: 'movie', items: 1, evaluated: 1, failed: 0, categories: {} },
      ]);
      expect(evidence).toEqual({ evaluated: 5, genre_ids: 2, keywords: 1, original_language: 1, certificate_band: 1 });
      expect(last).toEqual({ at: LATER, status: 'failed' });
    } finally {
      await db.query('DELETE FROM media_server_items');
      await db.query('DELETE FROM libraries WHERE id = ANY($1::int[])', [[first, second]]);
    }
  });

  test('counts recent requests that had a category, that had none and that could not be evaluated', async () => {
    const detected = { analyzed: true, status: 'detected', detections: [{ type: 'concert', strength: 'strong', evidence: [] }] };
    await addRequest(detected);
    await addRequest(detected, { age: '29 days' });
    await addRequest({ analyzed: true, status: 'none', detections: [] });
    await addRequest({ analyzed: false, status: 'error', error: 'synthetic outage' }, { age: '1 hour' });
    // Not evaluated, too old, or replaced by a newer decision.
    await addRequest(undefined);
    await addRequest(detected, { age: '31 days' });
    await addRequest(detected, { clarification: 'superseded' });

    const body = await report();
    expect(body.requests).toEqual({ window_days: 30, evaluated: 3, with_categories: 2, failed: 1 });
    expect(body.last_evaluation.status).toBe('failed');
    expect(JSON.stringify(body)).not.toContain('synthetic outage');

    await addRequest({ analyzed: true, status: 'none', detections: [] }, { age: '1 minute' });
    expect((await report()).last_evaluation.status).toBe('completed');
  });
});