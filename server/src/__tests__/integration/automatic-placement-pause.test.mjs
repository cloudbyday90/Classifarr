/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { GENERATED_SETUPS, createRandom } from '../fixtures/generatedInstallations.mjs';
import { toRequestBody } from '../fixtures/libraryContentsDatabase.mjs';
import { createMockLogger } from '../helpers/mockFactory.mjs';
import { createPolicyEngineIntegrationFixture } from '../setup/createPolicyEngineIntegrationFixture.mjs';
import { createIntegrationDatabaseModuleMock } from './setup.mjs';

jest.unstable_mockModule('../../config/database.mjs', () => createIntegrationDatabaseModuleMock());

const { default: db } = await import('../../config/database.mjs');
const { errorHandler } = await import('../../middleware/errorHandler.mjs');
const { registerPendingRoutes } = await import('../../routes/classificationRoutePending.mjs');
const { registerPlacementPauseRoutes } = await import('../../routes/librariesRoutePlacementPause.mjs');
const { isPlacementPaused, readPlacementPauses, resumeAutomaticPlacement } = await import('../../services/automaticPlacementPause.mjs');
const { clarificationService } = await import('../../services/clarificationService.mjs');
const { classificationService } = await import('../../services/classification.mjs');
const { ClassificationRoutingMetadataPersistenceService } = await import('../../services/classificationRoutingMetadataPersistence.mjs');
const { applyPolicyManualCorrectionLifecycle } = await import('../../services/policyManualCorrectionExecutionLifecycle.mjs');

const ADMINISTRATOR = { id: 1, username: 'operator', role: 'admin', type: 'access' };
const { titles } = GENERATED_SETUPS.different_contents(5);
// A corrected title is remembered, so no two tests may request the same one.
let nextTitle = 0;
let shelf, other, user, client;

// The rules here make the policy 80 sure, and the operator lets that be enough.
beforeAll(async () => {
  await db.query("UPDATE confidence_settings SET setting_value = '70' WHERE setting_key = 'policy_auto_classify_threshold'");
  await db.query('DELETE FROM ai_provider_config');
  await db.query("INSERT INTO users (id, username, password_hash, role) VALUES (1, 'operator', 'invented', 'admin') ON CONFLICT DO NOTHING");
  const addShelf = (libraryName, marker) => createPolicyEngineIntegrationFixture(db, {
    libraryName, libraryExternalIdPrefix: 'placement-pause', presetKeyPrefix: 'placement_pause',
    presetSignals: { keywords: { require_any: [marker], weight: 1 } },
    policyValues: { auto_classify_threshold: 70, trust_patterns: false, trust_rag: false, trust_history: false,
      preset_weight: 1, pattern_weight: 0, rag_weight: 0, history_weight: 0 },
  });
  [shelf, other] = [await addShelf('Invented Shelf', 'invented marker'), await addShelf('Invented Other Shelf', 'another marker')];
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = user; next(); });
  registerPlacementPauseRoutes(app, { db });
  registerPendingRoutes(app, { db, clarificationService, classificationService, logger: createMockLogger() });
  app.use(errorHandler);
  client = request(app);
});
beforeEach(() => {
  user = ADMINISTRATOR;
  jest.spyOn(classificationService, 'routeToArr').mockResolvedValue({ attempted: true, routed: true });
});
afterEach(async () => {
  jest.restoreAllMocks();
  for (const table of ['task_queue', 'classification_history', 'app_notifications', 'audit_log', 'classification_evidence', 'learned_corrections', 'settings', 'ai_provider_config']) {
    await db.query(`DELETE FROM ${table}`); // sql-interpolation: the fixed list above
  }
  await db.query('UPDATE libraries SET automatic_placement_resumed_at = NULL');
});

const readRow = async id => (await db.query('SELECT * FROM classification_history WHERE id = $1', [id])).rows[0];
const routingOf = row => row.metadata.classification_details.routing;
const itemOf = async id => (await client.get('/pending').expect(200)).body.items.find(item => String(item.id) === String(id));
const sentTo = () => classificationService.routeToArr.mock.calls.map(([, library]) => library.id);

/** A request for a title that the shelf's own rule sends there without asking. */
const bodyOf = title => ({ ...toRequestBody(title), keywords: ['invented marker'] });
const requestNext = async () => {
  const title = titles[nextTitle++];
  return { title, result: await classificationService.classify(bodyOf(title)) };
};
/** What an operator's correction leaves behind, without moving files. */
const correct = (id, target = other.libraryId) => db.withTransaction(async (transaction) => {
  expect(await applyPolicyManualCorrectionLifecycle({ client: transaction, classificationId: id, destinationLibraryId: target, actorId: 'operator' })).toMatchObject({ ok: true });
});
const pauseShelf = async () => {
  for (let count = 0; count < 3; count++) await correct((await requestNext()).result.classification_id);
  expect(await isPlacementPaused(db, shelf.libraryId)).toBe(true);
  classificationService.routeToArr.mockClear();
};

/** A History row as the server leaves it once a title was sent. */
const place = async ({ libraryId = shelf.libraryId, tmdbId = 1, days = 0, status = 'completed', sent = true, method = 'policy_auto', recorded = true } = {}, database = db) => {
  const { rows: [{ id }] } = await database.query(`INSERT INTO classification_history (title, tmdb_id, media_type, library_id, method, status, metadata, created_at, recorded_at)
    VALUES ('Invented title', $1, 'movie', $2, $3, $4, '{}', LOCALTIMESTAMP - $5::float8 * INTERVAL '1 day',
      CASE WHEN $6 THEN statement_timestamp() - $5::float8 * INTERVAL '1 day' END) RETURNING id`, [tmdbId, libraryId, method, status, days, recorded]);
  if (sent) await new ClassificationRoutingMetadataPersistenceService({ db: database }).persistSent({ classificationId: id, library: { id: libraryId, name: 'Invented' } });
  return id;
};
const placeMany = async (count, options) => {
  const ids = [];
  for (let index = 0; index < count; index++) ids.push(await place(options));
  return ids;
};
const pauseOf = async (libraryId = shelf.libraryId, database = db) => (await readPlacementPauses(database, { libraryIds: [libraryId] })).get(libraryId);
const resume = (libraryId = shelf.libraryId) => client.post(`/${libraryId}/placement-pause/resume`);

describe('when a library is paused', () => {
  test('after more than two corrections in its last twenty placements, and not before', async () => {
    const ids = await placeMany(20);
    expect(await pauseOf()).toEqual({ paused: false, corrected: 0, placements: 20, resumedAt: null });
    await correct(ids[0]); await correct(ids[19]);
    expect(await pauseOf()).toMatchObject({ paused: false, corrected: 2, placements: 20 });
    await correct(ids[10]);
    expect(await pauseOf()).toMatchObject({ paused: true, corrected: 3, placements: 20 });
    expect(await pauseOf(other.libraryId)).toMatchObject({ paused: false, corrected: 0, placements: 0 });
  });

  test('also with fewer than twenty placements, but never because of an older one', async () => {
    const [oldest, ...rest] = await placeMany(3);
    for (const id of [oldest, ...rest]) await correct(id);
    expect(await pauseOf()).toMatchObject({ paused: true, corrected: 3, placements: 3 });
    await placeMany(17);
    expect(await pauseOf()).toMatchObject({ paused: true, corrected: 3, placements: 20 });
    await place();
    expect(await pauseOf()).toMatchObject({ paused: false, corrected: 2, placements: 20 });
  });

  test('not by a correction into the same library, a title that was moved back, or a title that was not sent on its own', async () => {
    const [same, back, ...rest] = await placeMany(4);
    await correct(same, shelf.libraryId);
    await correct(back); await correct(back, shelf.libraryId);
    for (const id of [await place({ sent: false }), await place({ method: 'exact_match' }), await place({ method: 'manual_classification' })]) await correct(id);
    expect(await pauseOf()).toMatchObject({ paused: false, corrected: 0, placements: 4 });
    for (const id of rest) await correct(id);
    expect(await pauseOf()).toMatchObject({ paused: false, corrected: 2 });
  });

  test('by titles whose new library was deleted since', async () => {
    const gone = (await db.query("INSERT INTO libraries (name, external_id, media_type, is_active) VALUES ('Invented Gone', 'gone', 'movie', true) RETURNING id")).rows[0].id;
    for (const id of await placeMany(3)) await correct(id, gone);
    // Rows from before the decision was kept with them know their first library only from the correction, which goes too.
    await db.query(`UPDATE classification_history SET metadata = jsonb_set(metadata, '{classification_details,destination_decision}',
      jsonb_build_object('libraryId', $1::integer))`, [shelf.libraryId]);
    expect(await pauseOf()).toMatchObject({ paused: true, corrected: 3 });
    await db.query('DELETE FROM libraries WHERE id = $1', [gone]);
    expect(await pauseOf()).toMatchObject({ paused: true, corrected: 3 });
    expect(await pauseOf(gone)).toBeUndefined();
    expect(await isPlacementPaused(db, gone)).toBe(false);
  });

  test.each(['UTC', 'Pacific/Kiritimati', 'Pacific/Pago_Pago'])('counting from the resume whatever the time zone of the database is, here %s', async (zone) => {
    await expect(db.withTransaction(async (transaction) => {
      await transaction.query(`SET LOCAL TIME ZONE '${zone}'`); // sql-interpolation: the fixed list above
      const saved = [];
      for (const recorded of [true, false]) {
        const before = await place({ recorded, days: 0.01 }, transaction);
        await transaction.query("UPDATE libraries SET automatic_placement_resumed_at = clock_timestamp() - INTERVAL '5 minutes' WHERE id = $1", [shelf.libraryId]);
        const after = await place({ recorded, days: 0.001 }, transaction);
        saved.push((await pauseOf(shelf.libraryId, transaction)).placements);
        await transaction.query('DELETE FROM classification_history WHERE id = ANY($1::bigint[])', [[before, after]]);
      }
      throw Object.assign(new Error('undo'), { saved });
    })).rejects.toMatchObject({ message: 'undo', saved: [1, 1] });
  });
});

describe('a title for a paused library', () => {
  test('waits with a question that can be answered, and the answer is sent there', async () => {
    await pauseShelf();
    const { result } = await requestNext();
    expect(result).toMatchObject({ confidence: 80, routingOutcome: { shouldRoute: false, reason: 'library_paused', routeResult: { attempted: false, routed: false } } });
    expect(sentTo()).toEqual([]);

    const row = await readRow(result.classification_id);
    expect(row).toMatchObject({ status: 'awaiting_decision', library_id: null, library_name: null, confidence: '80.00', method: 'policy_auto',
      pending_reason: expect.stringContaining('is paused'), policy_question: { question: expect.any(String) } });
    expect(routingOf(row)).toBe('library_paused');
    const notices = (await db.query("SELECT message, is_read FROM app_notifications WHERE data->>'classificationId' = $1", [String(row.id)])).rows;
    expect(notices).toEqual([{ is_read: false, message: row.pending_reason }]);

    const { policy_question_answer: contract, policy_question_reason: reason } = await itemOf(row.id);
    expect(reason).toMatchObject({ reason: 'library_paused', headline: expect.stringContaining('is paused, so Classifarr is asking.') });
    await client.post(`/pending/${row.id}/resolve`).send({ contract_version: contract.version, contract_fingerprint: contract.fingerprint,
      action_id: 'confirm_destination', destination_library_id: shelf.libraryId }).expect(200);
    expect(sentTo()).toEqual([shelf.libraryId]);
    expect(await readRow(row.id)).toMatchObject({ status: 'routed', library_id: shelf.libraryId, method: 'manual_classification' });
    // The operator chose it, so it is no automatic placement and does not count.
    expect(await pauseOf()).toMatchObject({ paused: true, corrected: 3, placements: 3 });
  });

  test('is sent all the same when an operator already chose that library for it', async () => {
    await pauseShelf();
    const { title, result } = await requestNext();
    const { policy_question_answer: contract } = await itemOf(result.classification_id);
    await client.post(`/pending/${result.classification_id}/resolve`).send({ contract_version: contract.version, contract_fingerprint: contract.fingerprint,
      action_id: 'confirm_destination', destination_library_id: shelf.libraryId }).expect(200);
    await db.query(`INSERT INTO learned_corrections (tmdb_id, media_type, corrected_library_id, title, corrected_by) VALUES ($1, 'movie', $2, 'Invented', 'operator')
      ON CONFLICT DO NOTHING`, [title.tmdbId, shelf.libraryId]);
    classificationService.routeToArr.mockClear();
    const again = await classificationService.classify(bodyOf(title));
    expect(again.routingOutcome).toMatchObject({ shouldRoute: true, reason: 'remembered_placement', routeResult: { routed: true } });
    expect(sentTo()).toEqual([shelf.libraryId]);
  });

  test('has one open question, however often it is requested', async () => {
    await pauseShelf();
    const { title, result: first } = await requestNext();
    const second = await classificationService.classify(bodyOf(title));
    expect(second.routingOutcome.reason).toBe('library_paused');
    expect(await readRow(first.classification_id)).toMatchObject({ status: 'reclassified', clarification_status: 'superseded', policy_question: null });
    expect(await readRow(second.classification_id)).toMatchObject({ status: 'awaiting_decision', policy_question: { question: expect.any(String) } });
    const { body: { items } } = await client.get('/pending').expect(200);
    expect(items.map(({ id }) => id)).toEqual([second.classification_id]);
    const { rows } = await db.query("SELECT data->>'classificationId' AS id, is_read FROM app_notifications ORDER BY id");
    expect(rows).toEqual([{ id: String(first.classification_id), is_read: true }, { id: String(second.classification_id), is_read: false }]);
    expect(sentTo()).toEqual([]);
  });

  test('is held again when its queue task is repeated, and never holds a place in the queue', async () => {
    await pauseShelf();
    // With an AI provider, only the policy decides which confidence is enough.
    await db.query("INSERT INTO ai_provider_config (id, primary_provider) VALUES (1, 'openai')");
    const body = bodyOf(titles[nextTitle++]);
    const { rows: [task] } = await db.query(`INSERT INTO task_queue (task_type, payload, status, claim_token, visible_at)
      VALUES ('classification', '{}', 'processing', $1, NOW() + INTERVAL '10 minutes') RETURNING *`, [randomUUID()]);
    const admitted = async () => (await db.query('SELECT routing_classification_id AS id FROM task_queue WHERE id = $1', [task.id])).rows[0].id;
    for (let attempt = 0; attempt < 3; attempt++) {
      const result = await classificationService.classifyQueueTask(task, body);
      expect(result).toMatchObject({ success: true, routingOutcome: { shouldRoute: false, reason: 'library_paused' } });
      expect(await admitted()).toBeNull();
    }
    expect(sentTo()).toEqual([]);
    expect((await client.get('/pending/count').expect(200)).body).toEqual({ count: 1 });

    await resume().expect(200);
    const { routingOutcome, classification_id: id } = await classificationService.classifyQueueTask(task, body);
    expect(routingOutcome).toMatchObject({ shouldRoute: true, reason: 'policy_auto', routeResult: { routed: true } });
    expect(String(await admitted())).toBe(String(id));
    expect(sentTo()).toEqual([shelf.libraryId]);
  });

  test('gets its question, also when it was saved as waiting for its low confidence', async () => {
    await pauseShelf();
    await db.query("UPDATE content_presets SET signals = signals || '{\"vote_average\":{\"min\":5,\"weight\":1}}' WHERE id = $1", [shelf.presetId]);
    await db.query('UPDATE library_policies SET auto_classify_threshold = 50, prompt_threshold = 40 WHERE id = $1', [shelf.policyId]);
    try {
      const { result } = await requestNext();
      expect(result).toMatchObject({ confidence: 65, routingOutcome: { reason: 'library_paused' } });
      const row = await readRow(result.classification_id);
      expect(row).toMatchObject({ status: 'awaiting_decision', library_id: null, policy_question: { question: expect.any(String) }, pending_reason: expect.stringContaining('is paused') });
      expect((await itemOf(row.id)).policy_question_answer.freshness.status).toBe('current');
      expect((await db.query('SELECT count(*)::integer AS count FROM app_notifications')).rows).toEqual([{ count: 1 }]);
      expect(sentTo()).toEqual([]);
    } finally {
      await db.query("UPDATE content_presets SET signals = signals - 'vote_average' WHERE id = $1", [shelf.presetId]);
      await db.query('UPDATE library_policies SET auto_classify_threshold = 70, prompt_threshold = 60 WHERE id = $1', [shelf.policyId]);
    }
  });

  test('waits as well when the pause cannot be read, and says that', async () => {
    jest.replaceProperty(classificationService, 'db', { ...db, query: (sql, values) => (
      sql.includes('automatic_placement_resumed_at') ? Promise.reject(new Error('invented outage')) : db.query(sql, values)) });
    const { result } = await requestNext();
    expect(result.routingOutcome).toMatchObject({ shouldRoute: false, reason: 'placement_pause_unknown' });
    expect(sentTo()).toEqual([]);
    expect(await readRow(result.classification_id)).toMatchObject({ status: 'awaiting_decision', library_id: null,
      policy_question: { question: expect.any(String) }, pending_reason: expect.stringContaining('could not check') });
  });
});

describe('a library that was left out because its limit cannot be checked', () => {
  let limited;
  beforeEach(async () => {
    limited = await createPolicyEngineIntegrationFixture(db, { libraryName: 'Invented Limited Shelf', libraryExternalIdPrefix: 'placement-limit', presetKeyPrefix: 'placement_limit' });
    await db.query(`WITH intent AS (
        INSERT INTO policy_intents (policy_id, library_id, schema_version, intent_version, active, source, inference_state, review_behavior, validation_status)
        VALUES ($1, $2, 1, 1, true, 'native_intent', 'inferred', '{"combination_mode":"best_match"}', 'valid') RETURNING id
      ), rules AS (
        INSERT INTO policy_intent_rules (intent_id, intent_role, collection, signal_type, operator, values, constraint_mode, semantics, source, inference_state)
        SELECT id, role, collection, signal, operator, values::jsonb, mode, semantics, 'native_intent', 'inferred' FROM intent CROSS JOIN (VALUES
          ('purpose', 'purpose', 'genres', 'require_any', '{"require_any":["Invented genre"]}', 'advisory', 'identity'),
          ('hard_limit', 'hard_limits', 'certifications', 'max', '{"mode":"max","max":"PG"}', 'strict', 'compatibility')
        ) AS rule(role, collection, signal, operator, values, mode, semantics)
      ) INSERT INTO policy_intent_validation_status (intent_id, schema_version, status, validator_version, error_count, warning_count, errors, warnings)
        SELECT id, 1, 'valid', 'placement-limit-fixture', 0, 0, '[]', '[]' FROM intent`, [limited.policyId, limited.libraryId]);
  });
  afterEach(async () => { await db.query('DELETE FROM classification_history'); await limited.cleanup(); });
  const requestRated = async rating => classificationService.classify({ ...bodyOf(titles[nextTitle++]), content_rating: rating });

  test('makes the title a question, and a rating that can be read does not', async () => {
    const held = await requestRated('NR');
    expect(held.routingOutcome).toMatchObject({ shouldRoute: false, reason: 'hard_limit_unreadable' });
    expect(sentTo()).toEqual([]);
    const row = await readRow(held.classification_id);
    expect(row).toMatchObject({ status: 'awaiting_decision', library_id: null, confidence: '80.00', pending_reason: expect.stringContaining('limits could not be checked') });
    expect(routingOf(row)).toBe('hard_limit_unreadable');
    const { policy_question_answer: contract } = await itemOf(row.id);
    expect(contract.freshness.status).toBe('current');
    expect(contract.allowed_actions).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'change_destination', available: true })]));

    for (const rating of ['G', 'R']) {
      expect((await requestRated(rating)).routingOutcome).toMatchObject({ shouldRoute: true, reason: 'policy_auto' });
    }
    expect(sentTo()).toEqual([shelf.libraryId, shelf.libraryId]);
  });

  test('is named first when the chosen library is paused as well', async () => {
    await db.query('UPDATE libraries SET is_active = false WHERE id = $1', [limited.libraryId]);
    await pauseShelf();
    await db.query('UPDATE libraries SET is_active = true WHERE id = $1', [limited.libraryId]);
    expect((await requestRated('NR')).routingOutcome.reason).toBe('hard_limit_unreadable');
    expect((await requestRated('G')).routingOutcome.reason).toBe('library_paused');
    expect(sentTo()).toEqual([]);
  });
});

describe('letting a library receive automatic placements again', () => {
  test('starts the count over, once, and leaves waiting questions as they are', async () => {
    await pauseShelf();
    const { result } = await requestNext();
    const before = await itemOf(result.classification_id);
    const updated = async () => (await db.query('SELECT updated_at FROM libraries WHERE id = $1', [shelf.libraryId])).rows[0].updated_at;
    const settingsChanged = await updated();

    expect((await client.get('/placement-pauses').expect(200)).body).toEqual({ version: 'placement_pauses.v1', limit: { corrected: 2, of: 20 }, libraries: [
      { library_id: shelf.libraryId, library_name: 'Invented Shelf', media_type: 'movie', paused: true, corrected: 3, placements: 3, resumed_at: null }] });
    const { body: resumed, headers } = await resume().expect(200);
    expect(resumed).toEqual({ library_id: shelf.libraryId, library_name: 'Invented Shelf', media_type: 'movie', paused: false, corrected: 0, placements: 0, resumed_at: expect.any(String) });
    expect(headers['cache-control']).toBe('no-store');
    expect((await client.get('/placement-pauses').expect(200)).body.libraries).toEqual([resumed]);

    // Nothing about the library's settings changed, so the open question is as current as before and is not run again.
    expect(await updated()).toEqual(settingsChanged);
    expect((await itemOf(result.classification_id)).policy_question_answer).toEqual(before.policy_question_answer);

    const placed = [];
    for (let count = 0; count < 3; count++) placed.push((await requestNext()).result);
    for (const { routingOutcome } of placed) expect(routingOutcome.reason).toBe('policy_auto');
    for (const { classification_id: id } of placed.slice(0, 2)) await correct(id);
    // A second press, or one from an old page, does not drop the corrections that were made since.
    expect((await resume().expect(200)).body).toEqual({ ...resumed, corrected: 2, placements: 3 });
    await correct(placed[2].classification_id);
    expect(await pauseOf()).toMatchObject({ paused: true, corrected: 3, placements: 3 });
    expect((await db.query("SELECT user_id, action, metadata FROM audit_log WHERE action = 'automatic_placement_resumed'")).rows)
      .toEqual([{ user_id: 1, action: 'automatic_placement_resumed', metadata: { library_id: shelf.libraryId, corrected: 3, placements: 3 } }]);
  });

  test('happens once when two administrators press at the same time', async () => {
    await pauseShelf();
    const outcomes = await Promise.all([1, 2].map(() => resumeAutomaticPlacement(db, { libraryId: shelf.libraryId, actorId: 1 })));
    expect(outcomes.map(({ resumed }) => resumed).sort()).toEqual([false, true]);
    expect(outcomes[0].pause).toEqual(outcomes[1].pause);
  });

  test('changes nothing for a library that was never paused, and still marks a change of its settings', async () => {
    expect((await resume(other.libraryId).expect(200)).body).toMatchObject({ paused: false, resumed_at: null });
    const read = async () => (await db.query('SELECT updated_at, automatic_placement_resumed_at AS resumed FROM libraries WHERE id = $1', [other.libraryId])).rows[0];
    const before = await read();
    await db.query('UPDATE libraries SET priority = COALESCE(priority, 0) + 1 WHERE id = $1', [other.libraryId]);
    expect((await read()).updated_at.getTime()).toBeGreaterThan(before.updated_at.getTime());
    expect(before.resumed).toBeNull();
    await resume(2147483647).expect(404);
  });

  test('is for an administrator who is signed in', async () => {
    await pauseShelf();
    for (const refused of [null, { ...ADMINISTRATOR, role: 'user' }, { ...ADMINISTRATOR, type: 'refresh' }, { ...ADMINISTRATOR, token_use: 'scoped' }]) {
      user = refused;
      await resume().expect(403);
    }
    user = ADMINISTRATOR;
    await resume().set('X-API-Key', 'invented').expect(403);
    expect(await pauseOf()).toMatchObject({ paused: true });
  });
});

test('a library with one wrong placement in ten is paused, and no title is sent into it until it is resumed', async () => {
  const { chance } = createRandom(20);
  let pausedAt = null;
  for (let count = 0; count < 200; count++) {
    const { result } = await requestNext();
    const sent = result.routingOutcome.routeResult.routed;
    if (sent && chance(0.1)) await correct(result.classification_id);
    if (pausedAt === null && !sent) pausedAt = count;
    expect({ count, sent }).toEqual({ count, sent: pausedAt === null });
  }
  expect(pausedAt).toBeGreaterThan(2);
  expect(sentTo()).toHaveLength(pausedAt);
  expect((await client.get('/pending/count').expect(200)).body).toEqual({ count: 200 - pausedAt });

  await resume().expect(200);
  expect((await requestNext()).result.routingOutcome).toMatchObject({ shouldRoute: true, routeResult: { routed: true } });
});
