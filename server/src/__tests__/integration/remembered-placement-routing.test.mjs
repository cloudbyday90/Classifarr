/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { randomUUID } from 'node:crypto';
import { afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import { createMockLogger } from '../helpers/mockFactory.mjs';
import { createIntegrationDatabaseModuleMock } from './setup.mjs';

jest.unstable_mockModule('../../config/database.mjs', () => createIntegrationDatabaseModuleMock());

const { default: db } = await import('../../config/database.mjs');
const { classificationService } = await import('../../services/classification.mjs');
const { clarificationService } = await import('../../services/clarificationService.mjs');
const { classificationEvidenceService } = await import('../../services/classificationEvidenceService.mjs');
const { classificationLearnedCorrectionsService } = await import('../../services/classificationLearnedCorrectionsService.mjs');
const { reclassificationService } = await import('../../services/reclassificationService.mjs');
const { registerPendingRoutes } = await import('../../routes/classificationRoutePending.mjs');
const { registerCorrectionRoutes } = await import('../../routes/classificationRouteCorrections.mjs');
const { errorHandler } = await import('../../middleware/errorHandler.mjs');

const SETTING = 'require_all_confirmations';
let first, second, tmdbId = 7_310_000;
let routeToArr;

const history = async id => (await db.query('SELECT * FROM classification_history WHERE id = $1', [id])).rows[0];
const routingOf = row => row.metadata.classification_details.routing;
const askFirst = value => db.query(`INSERT INTO settings (key, value) VALUES ($1, $2)
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [SETTING, value]);
const payload = (overrides = {}) => ({ media_type: 'tv', tmdb_id: tmdbId, title: `Invented Series ${tmdbId}`, year: 2020,
  overview: 'Synthetic overview.', genres: ['Drama'], ...overrides });
const remember = (libraryId, options = {}) => classificationEvidenceService.rememberExactMatch({
  tmdbId, mediaType: 'tv', libraryId, createdBy: 'operator', conflictMode: 'replace_destination', ...options });
const recall = () => classificationEvidenceService.findExactMatch({ tmdbId, mediaType: 'tv' });
const recordMove = async (libraryId, when = 'NOW()') => {
  const { rows: [row] } = await db.query(`INSERT INTO classification_history (tmdb_id, media_type, title, library_id, method, status, metadata)
    VALUES ($1, 'tv', 'Moved earlier', $2, 'policy_auto', 'reclassified', '{}') RETURNING id`, [tmdbId, libraryId]);
  await db.query(`INSERT INTO classification_corrections (classification_id, corrected_library_id, corrected_by, created_at)
    VALUES ($1, $2, 'operator', ${when})`, [row.id, libraryId]);
  return row.id;
};

function http() {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = { id: 1, username: 'operator', role: 'admin' }; next(); });
  registerPendingRoutes(app, { db, clarificationService, classificationService, logger: createMockLogger() });
  registerCorrectionRoutes(app, { db, reclassificationService, logger: createMockLogger(), requireReadWrite: (_q, _s, next) => next() });
  app.use(errorHandler);
  return request(app);
}

beforeAll(async () => {
  const { rows } = await db.query(`INSERT INTO libraries (name, external_id, media_type, is_active, priority)
    VALUES ('Invented Shelf One', 'remembered-one', 'tv', true, 2), ('Invented Shelf Two', 'remembered-two', 'tv', true, 1) RETURNING id, name`);
  [first, second] = rows;
});

beforeEach(async () => {
  tmdbId += 1;
  await askFirst('false');
  await db.query('UPDATE libraries SET is_active = true WHERE id = ANY($1)', [[first.id, second.id]]);
  routeToArr = jest.spyOn(classificationService, 'routeToArr').mockResolvedValue({ attempted: true, routed: true });
});

afterEach(() => { jest.restoreAllMocks(); });

describe('a title an operator already placed', () => {
  test('is sent to the same library and saved as sent', async () => {
    await remember(second.id);

    const result = await classificationService.classify(payload());

    expect(result).toMatchObject({ method: 'exact_match', library: second.name, routingOutcome: { shouldRoute: true, reason: 'remembered_placement' } });
    expect(routeToArr).toHaveBeenCalledTimes(1);
    expect(routeToArr.mock.calls[0][1]).toMatchObject({ id: second.id });
    expect(await history(result.classification_id)).toMatchObject({ status: 'routed', library_id: second.id, method: 'exact_match', policy_question: null });
  });

  test('is sent from an earlier operator correction, but not from one media sync wrote', async () => {
    await db.query(`INSERT INTO learned_corrections (tmdb_id, media_type, corrected_library_id, title, corrected_by)
      VALUES ($1, 'tv', $2, 'Invented', 'operator')`, [tmdbId, second.id]);
    const sent = await classificationService.classify(payload());
    expect(sent).toMatchObject({ method: 'manual_correction', routingOutcome: { shouldRoute: true, reason: 'remembered_placement' } });

    await db.query("UPDATE learned_corrections SET corrected_by = 'plex_reconciliation' WHERE tmdb_id = $1", [tmdbId]);
    const scored = await classificationService.classify(payload());
    expect(scored.method).not.toBe('manual_correction');
    expect(routeToArr).toHaveBeenCalledTimes(1);
  });

  test('passes requested seasons on, and is sent only once for one queue task', async () => {
    await remember(first.id);
    const { rows: [task] } = await db.query(`INSERT INTO task_queue (task_type, payload, status, claim_token, visible_at)
      VALUES ('classification', '{}', 'processing', $1, NOW() + INTERVAL '10 minutes') RETURNING *`, [randomUUID()]);
    try {
      const result = await classificationService.classifyQueueTask(task, payload({ requested_seasons: [3] }));
      expect(result.routingOutcome).toMatchObject({ shouldRoute: true, routeResult: { routed: true } });
      const replay = await classificationService.classifyQueueTask(task, payload({ requested_seasons: [3] }));

      expect(replay).toMatchObject({ recovered: true, classification_id: result.classification_id });
      expect(routeToArr).toHaveBeenCalledTimes(1);
      expect((await db.query('SELECT count(*)::int AS n FROM classification_history WHERE tmdb_id = $1', [tmdbId])).rows[0].n).toBe(1);
    } finally {
      await db.query('DELETE FROM task_queue WHERE id = $1', [task.id]);
    }
  });

  test('keeps the reason a provider refused it instead of looking sent', async () => {
    await remember(first.id);
    routeToArr.mockResolvedValue({ attempted: true, routed: false, reason: 'arr_add_failed', error: 'Synthetic refusal' });

    const result = await classificationService.classify(payload());

    const saved = await history(result.classification_id);
    expect(saved.status).toBe('completed');
    expect(saved.metadata.classification_details).toMatchObject({ routing: 'arr_add_failed', routing_error: 'Synthetic refusal' });
  });

  test('is scored normally when its library is inactive', async () => {
    await remember(second.id);
    await db.query('UPDATE libraries SET is_active = false WHERE id = $1', [second.id]);

    const result = await classificationService.classify(payload());

    expect(result.method).not.toBe('exact_match');
    expect(routeToArr).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ id: second.id }));
  });

  test('is scored normally when its library was deleted', async () => {
    const { rows: [gone] } = await db.query(`INSERT INTO libraries (name, external_id, media_type, is_active)
      VALUES ('Invented Shelf Gone', 'remembered-gone', 'tv', true) RETURNING id`);
    await remember(gone.id);
    await db.query('DELETE FROM libraries WHERE id = $1', [gone.id]);

    const result = await classificationService.classify(payload());

    expect(result).toMatchObject({ success: true });
    expect(result.method).not.toBe('exact_match');
  });

  test('stops with a truthful reason when the title is already in a library', async () => {
    await remember(second.id);
    const { rows: [server] } = await db.query(`INSERT INTO media_server (type, name, url, api_key)
      VALUES ('plex', 'Synthetic server', 'http://127.0.0.1:1', 'synthetic') RETURNING id`);
    try {
      await db.query(`INSERT INTO media_server_items (media_server_id, library_id, external_id, title, media_type, tmdb_id)
        VALUES ($1, $2, 'remembered-item', 'Invented', 'tv', $3)`, [server.id, first.id, tmdbId]);

      for (const value of ['false', 'true']) {
        await askFirst(value);
        const result = await classificationService.classify(payload({ requested_seasons: [4] }));
        const saved = await history(result.classification_id);
        expect(saved).toMatchObject({ method: 'existing_media', status: 'completed', policy_question: null });
        expect(routingOf(saved)).toBe('already_in_library');
      }
      expect(routeToArr).not.toHaveBeenCalled();
    } finally {
      await db.query('DELETE FROM media_server_items WHERE external_id = $1', ['remembered-item']);
      await db.query('DELETE FROM media_server WHERE id = $1', [server.id]);
    }
  });
});

describe('with "ask before every placement" on', () => {
  test('asks a real question about a remembered title and sends it once confirmed', async () => {
    await remember(second.id);
    await askFirst('true');

    const result = await classificationService.classify(payload());

    expect(routeToArr).not.toHaveBeenCalled();
    const held = await history(result.classification_id);
    expect(held).toMatchObject({ status: 'awaiting_decision', library_id: null, method: 'exact_match', pending_reason: 'Administrative confirmation required' });
    expect(held.metadata.classification_details.route_safety.blocking_gates.map(gate => gate.id))
      .toEqual(['administrative_confirmation_required']);
    expect(held.policy_question.question).toEqual(expect.any(String));

    const client = http();
    const { body } = await client.get('/pending').expect(200);
    const item = body.items.find(row => String(row.id) === String(held.id));
    expect(item.policy_question_answer).toBeTruthy();
    expect(JSON.stringify(item.policy_question)).toContain(second.name);
    await client.post(`/pending/${held.id}/resolve`).send({
      contract_version: item.policy_question_answer.version, contract_fingerprint: item.policy_question_answer.fingerprint,
      action_id: 'confirm_destination', destination_library_id: second.id,
    }).expect(200);

    expect(routeToArr).toHaveBeenCalledTimes(1);
    expect(routeToArr.mock.calls[0][1]).toMatchObject({ id: second.id });
    expect(await history(held.id)).toMatchObject({ status: 'routed', library_id: second.id });
  });

  test('puts a placement back into review when the setting is switched on before it is sent', async () => {
    await remember(second.id);
    const save = classificationService.logClassification.bind(classificationService);
    jest.spyOn(classificationService, 'logClassification').mockImplementation(async (...input) => {
      const id = await save(...input);
      expect((await history(id)).status).toBe('completed');
      await askFirst('true');
      return id;
    });

    const result = await classificationService.classify(payload());

    expect(result.routingOutcome).toMatchObject({ shouldRoute: false, reason: 'confirmation_required' });
    expect(routeToArr).not.toHaveBeenCalled();
    const held = await history(result.classification_id);
    expect(held).toMatchObject({ status: 'awaiting_decision', library_id: null, pending_reason: 'Administrative confirmation required' });
    expect(routingOf(held)).toBe('confirmation_required');
    expect(held.policy_question.question).toEqual(expect.any(String));
  });
});

describe('the newest operator decision', () => {
  test('replaces an earlier one, and reports when nothing changed', async () => {
    await remember(first.id);
    expect(await remember(first.id)).toBeNull();
    expect(await remember(second.id)).toMatchObject({ library_id: second.id });
    expect(await recall()).toMatchObject({ libraryId: second.id, provenance: 'human_confirmed' });

    // Restoring a backup keeps the older rule: it never overwrites a decision already saved.
    expect(await remember(first.id, { conflictMode: 'do_nothing' })).toBeNull();
    expect(await recall()).toMatchObject({ libraryId: second.id });
  });

  test('from Correct in History is where the title is sent next time', async () => {
    await remember(first.id);
    const sent = await classificationService.classify(payload());
    await http().post('/corrections').send({ classification_id: sent.classification_id, corrected_library_id: second.id }).expect(200);

    const again = await classificationService.classify(payload());

    expect(again).toMatchObject({ method: 'exact_match', library: second.name, routingOutcome: { shouldRoute: true } });
  });

  test('from a later move stops an older memory, until the title is placed again', async () => {
    await remember(first.id);
    await recordMove(second.id, "NOW() + INTERVAL '1 second'");
    expect(await recall()).toBeNull();
    expect((await classificationService.classify(payload())).method).not.toBe('exact_match');

    await recordMove(first.id, "NOW() + INTERVAL '2 seconds'");
    expect(await recall()).toMatchObject({ libraryId: first.id });

    await recordMove(second.id, "NOW() + INTERVAL '3 seconds'");
    // The same library again is a new decision here, because a move had overruled it.
    expect(await remember(first.id)).toMatchObject({ library_id: first.id });
  });

  test('wins over an older correction and an archived memory does not come back', async () => {
    await db.query(`INSERT INTO learned_corrections (tmdb_id, media_type, corrected_library_id, title, corrected_by, created_at)
      VALUES ($1, 'tv', $2, 'Invented', 'operator', NOW() - INTERVAL '90 days')`, [tmdbId, first.id]);
    await db.query(`INSERT INTO learning_patterns (tmdb_id, media_type, library_id, pattern_type, confidence, updated_at)
      VALUES ($1, 'tv', $2, 'exact_match', 100, NOW() - INTERVAL '90 days')`, [tmdbId, first.id]);
    const correction = () => classificationLearnedCorrectionsService.checkLearnedCorrections(tmdbId, 'tv');
    expect(await correction()).toMatchObject({ corrected_library_id: first.id });
    expect(await recall()).toMatchObject({ libraryId: first.id, source: 'learning_patterns' });

    await remember(second.id);
    expect(await correction()).toBeNull();
    expect(await recall()).toMatchObject({ libraryId: second.id, source: 'classification_evidence' });

    await db.query("UPDATE classification_evidence SET status = 'archived' WHERE tmdb_id = $1", [tmdbId]);
    expect(await recall()).toBeNull();

    await recordMove(second.id);
    expect(await correction()).toBeNull();
  });
});
