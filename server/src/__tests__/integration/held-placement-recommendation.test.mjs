/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import { GENERATED_SETUPS } from '../fixtures/generatedInstallations.mjs';
import { toRequestBody } from '../fixtures/libraryContentsDatabase.mjs';
import { createMockLogger } from '../helpers/mockFactory.mjs';
import { createPolicyEngineIntegrationFixture } from '../setup/createPolicyEngineIntegrationFixture.mjs';
import { createIntegrationDatabaseModuleMock } from './setup.mjs';

jest.unstable_mockModule('../../config/database.mjs', () => createIntegrationDatabaseModuleMock());
const deliver = jest.fn(async () => ({ sent: true }));
jest.unstable_mockModule('../../services/discordDelivery.mjs', () => ({ discordDelivery: { send: deliver } }));

const { default: db } = await import('../../config/database.mjs');
const { errorHandler } = await import('../../middleware/errorHandler.mjs');
const { registerPendingRoutes } = await import('../../routes/classificationRoutePending.mjs');
const { isPlacementPaused } = await import('../../services/automaticPlacementPause.mjs');
const { clarificationService } = await import('../../services/clarificationService.mjs');
const { classificationService } = await import('../../services/classification.mjs');
const { ClassificationRoutingMetadataPersistenceService } = await import('../../services/classificationRoutingMetadataPersistence.mjs');
const { sendPendingDecisionNotification } = await import('../../services/discordPendingNotification.mjs');
const { applyPolicyManualCorrectionLifecycle } = await import('../../services/policyManualCorrectionExecutionLifecycle.mjs');

/** The media-server library that the operator assigned to the last shelf. A title from it goes there without a score. */
const ASSIGNED = 'invented-assigned-source';
const { titles } = GENERATED_SETUPS.different_contents(5);
const shelves = [];
let client, assigned, nextTitle = 0, savedThreshold;

beforeAll(async () => {
  await db.query('DELETE FROM ai_provider_config');
  // Every shelf accepts the titles of these tests, and the first one clearly most.
  for (const n of [1, 2, 3]) {
    shelves.push({ name: `Invented Shelf ${n}`, ...await createPolicyEngineIntegrationFixture(db, {
      libraryName: `Invented Shelf ${n}`, libraryExternalIdPrefix: `held-recommendation-${n}`, presetKeyPrefix: `held_recommendation_${n}`,
      presetSignals: { keywords: { require_any: ['invented marker'], weight: 1 }, vote_average: { min: 5, weight: (n - 1) * 0.4 } },
      policyValues: { auto_classify_threshold: 70, prompt_threshold: 40, trust_patterns: false, trust_rag: false, trust_history: false,
        preset_weight: 1, pattern_weight: 0, rag_weight: 0, history_weight: 0 },
    }) });
  }
  assigned = shelves[2];
  await db.query('UPDATE library_policies SET source_library_ids = to_jsonb(ARRAY[$2::text]) WHERE id = $1', [assigned.policyId, ASSIGNED]);
  savedThreshold = (await db.query("SELECT setting_value FROM confidence_settings WHERE setting_key = 'policy_auto_classify_threshold'")).rows[0].setting_value;
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = { id: 1, username: 'operator', role: 'admin' }; next(); });
  registerPendingRoutes(app, { db, clarificationService, classificationService, logger: createMockLogger() });
  app.use(errorHandler);
  client = request(app);
});
beforeEach(() => { jest.spyOn(classificationService, 'routeToArr').mockResolvedValue({ attempted: true, routed: true }); });
afterEach(async () => {
  jest.restoreAllMocks();
  for (const table of ['classification_history', 'app_notifications', 'learned_corrections', 'classification_evidence', 'settings']) {
    await db.query(`DELETE FROM ${table}`); // sql-interpolation: the fixed list above
  }
  await db.query('UPDATE libraries SET is_active = true');
  await setThreshold(savedThreshold);
});

const setThreshold = value => db.query("UPDATE confidence_settings SET setting_value = $1 WHERE setting_key = 'policy_auto_classify_threshold'", [value]);
const readRow = async id => (await db.query('SELECT * FROM classification_history WHERE id = $1', [id])).rows[0];
const markerOf = row => row.metadata.classification_details.held_recommendation ?? null;
const itemOf = async id => (await client.get('/pending').expect(200)).body.items.find(item => String(item.id) === String(id));
const classify = (change = {}) => classificationService.classify({ ...toRequestBody(titles[nextTitle++]), keywords: ['invented marker'], ...change });
const fromAssigned = { source_library_id: ASSIGNED };
const confirm = (id, contract, libraryId) => client.post(`/pending/${id}/resolve`).send({ contract_version: contract.version,
  contract_fingerprint: contract.fingerprint, action_id: 'confirm_destination', destination_library_id: libraryId });

const pauseIsUnreadable = () => jest.replaceProperty(classificationService, 'db', { ...db, query: (sql, values) => (
  sql.includes('automatic_placement_resumed_at') ? Promise.reject(new Error('invented outage')) : db.query(sql, values)) });
const askAlways = () => db.query(`INSERT INTO settings (key, value) VALUES ('require_all_confirmations', 'true')
  ON CONFLICT (key) DO UPDATE SET value = 'true'`);
/** Three of the last placements were corrected. */
const pause = async (shelf) => {
  for (const tmdbId of [900001, 900002, 900003]) {
    const { rows: [{ id }] } = await db.query(`INSERT INTO classification_history (title, tmdb_id, media_type, library_id, method, status, metadata, recorded_at)
      VALUES ('Invented earlier title', $1, 'movie', $2, 'policy_auto', 'completed', '{}', statement_timestamp()) RETURNING id`, [tmdbId, shelf.libraryId]);
    await new ClassificationRoutingMetadataPersistenceService({ db }).persistSent({ classificationId: id, library: { id: shelf.libraryId, name: shelf.name } });
    await db.withTransaction(async (transaction) => {
      expect(await applyPolicyManualCorrectionLifecycle({ client: transaction, classificationId: id, destinationLibraryId: shelves[0].libraryId, actorId: 'operator' }))
        .toMatchObject({ ok: true });
    });
  }
  expect(await isPlacementPaused(db, shelf.libraryId)).toBe(true);
};
/** The buttons and the question of the Discord message that is sent once the title is held. */
const announce = async (row) => {
  const metadata = structuredClone(row.metadata);
  delete metadata.classification_details.held_recommendation;
  await sendPendingDecisionNotification(metadata, { ...row, classification_id: row.id }, { client: { channels: { fetch: async () => ({}) } },
    channelId: 'invented', config: { enabled: true }, warnFn: ({ category }) => { throw new Error(category); } });
  const { payload } = deliver.mock.calls.at(-1)[0];
  return { buttons: payload.components.flatMap(list => list.toJSON().components),
    question: payload.embeds[0].toJSON().fields.find(({ name }) => name === 'Question').value };
};

describe('a title that was held after its library was chosen', () => {
  test.each([
    ['library_paused', () => pause(assigned)],
    ['confirmation_required', askAlways],
    ['placement_pause_unknown', pauseIsUnreadable],
  ])('names that library, and one answer places it there: %s', async (holdReason, hold) => {
    await hold();
    const { classification_id: id, routingOutcome } = await classify(fromAssigned);
    expect(routingOutcome).toMatchObject({ shouldRoute: false, reason: holdReason });
    expect(classificationService.routeToArr).not.toHaveBeenCalled();
    const row = await readRow(id);
    expect(markerOf(row)).toEqual({ version: 1, libraryId: assigned.libraryId, holdReason });
    expect(row).toMatchObject({ status: 'awaiting_decision', library_id: null });

    const { policy_question_answer: contract, policy_question_reason: reason } = await itemOf(id);
    expect(contract.recommendation).toMatchObject({ source: 'held_placement', status_id: 'leading_candidate_available',
      leading_destination: { library_id: assigned.libraryId, library_name: assigned.name }, why_not_automatic: { reason_id: holdReason } });
    expect(reason.reason).toBe(holdReason === 'placement_pause_unknown' ? 'source_failed' : holdReason);

    const { buttons, question } = await announce(row);
    expect(question).toBe(`Classifarr was going to place this in ${assigned.name}. Confirm it or choose a different destination.`);
    for (const { custom_id: button } of buttons) expect(button.endsWith(`_${contract.fingerprint}`)).toBe(true);

    await confirm(id, contract, assigned.libraryId).expect(200);
    expect(classificationService.routeToArr.mock.calls.map(([, library]) => library.id)).toEqual([assigned.libraryId]);
    expect(await readRow(id)).toMatchObject({ status: 'routed', library_id: assigned.libraryId, method: 'manual_classification' });
    if (holdReason === 'library_paused') {
      expect(await isPlacementPaused(db, assigned.libraryId)).toBe(true);
      expect((await db.query('SELECT automatic_placement_resumed_at AS resumed FROM libraries WHERE id = $1', [assigned.libraryId])).rows).toEqual([{ resumed: null }]);
    }
  });

  test.each([['automatic_threshold_unknown', 'not a number'], ['below_automatic_threshold', '95']])(
    'names it as well when only the threshold stopped it: %s', async (holdReason, threshold) => {
      await setThreshold(threshold);
      const { classification_id: id, routingOutcome } = await classify();
      expect(routingOutcome).toMatchObject({ shouldRoute: false, reason: holdReason });
      expect(markerOf(await readRow(id))).toEqual({ version: 1, libraryId: shelves[0].libraryId, holdReason });
      const { policy_question_answer: contract } = await itemOf(id);
      expect(contract.recommendation.leading_destination).toMatchObject({ library_id: shelves[0].libraryId });
      await confirm(id, contract, shelves[0].libraryId).expect(200);
      expect(classificationService.routeToArr.mock.calls.map(([, library]) => library.id)).toEqual([shelves[0].libraryId]);
    });

  test('names it also when the scores of the question say something else', async () => {
    await askAlways();
    const { classification_id: id } = await classify(fromAssigned);
    const { policy_question: question } = await readRow(id);
    question.meta.candidates = shelves.map(({ libraryId }, index) => ({ library_id: libraryId, score: 80 - index * 10 }));
    await db.query('UPDATE classification_history SET policy_question = $2 WHERE id = $1', [id, question]);
    const { policy_question_answer: { recommendation } } = await itemOf(id);
    expect(recommendation).toMatchObject({ leading_destination: { library_id: assigned.libraryId }, policy_destination: { library_id: shelves[0].libraryId, evidence_score: 80 } });
    expect(recommendation.leading_destination).not.toHaveProperty('evidence_score');
  });
});

describe('no library is named', () => {
  test('once it was switched off, and the question cannot be answered with it', async () => {
    await askAlways();
    const { classification_id: id } = await classify(fromAssigned);
    const before = (await itemOf(id)).policy_question_answer;
    await db.query('UPDATE libraries SET is_active = false WHERE id = $1', [assigned.libraryId]);
    const { policy_question_answer: after } = await itemOf(id);
    expect(after?.recommendation?.leading_destination ?? null).toBeNull();
    expect((await confirm(id, before, assigned.libraryId)).status).toBeGreaterThanOrEqual(400);
    expect(classificationService.routeToArr).not.toHaveBeenCalled();
  });

  test('when the question does not offer it', async () => {
    await askAlways();
    const { classification_id: id } = await classify(fromAssigned);
    await db.query(`UPDATE classification_history SET metadata = jsonb_set(metadata, '{classification_details,held_recommendation,libraryId}', '2147483647') WHERE id = $1`, [id]);
    expect((await itemOf(id)).policy_question_answer.recommendation).toMatchObject({ status_id: 'manual_destination_selection_required', leading_destination: null });
  });

  test('when a library was left out because its limit cannot be read', async () => {
    const limited = await createPolicyEngineIntegrationFixture(db, { libraryName: 'Invented Limited Shelf', libraryExternalIdPrefix: 'held-recommendation-limit', presetKeyPrefix: 'held_recommendation_limit' });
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
        SELECT id, 1, 'valid', 'held-recommendation-fixture', 0, 0, '[]', '[]' FROM intent`, [limited.policyId, limited.libraryId]);
    try {
      const { classification_id: id, routingOutcome } = await classify({ content_rating: 'NR' });
      expect(routingOutcome.reason).toBe('hard_limit_unreadable');
      const { policy_question_answer: contract, policy_question_reason: reason } = await itemOf(id);
      expect(contract.recommendation).toMatchObject({ status_id: 'manual_destination_selection_required', leading_destination: null,
        policy_destination: { library_id: shelves[0].libraryId }, why_not_automatic: { reason_id: 'hard_limit_unreadable' } });
      expect(reason.reason).toBe('hard_limit_unreadable');
      const { buttons, question } = await announce(await readRow(id));
      expect(question).toBe('Choose a destination for this item.');
      for (const { custom_id: button } of buttons) expect(button.endsWith(`_${contract.fingerprint}`)).toBe(true);
      // The library with the best score can still be chosen, like any other.
      await confirm(id, contract, shelves[0].libraryId).expect(200);
    } finally {
      await db.query('DELETE FROM classification_history');
      await limited.cleanup();
    }
  });
});

test('a question from before held titles had a recommendation keeps its fingerprint when it is answered', async () => {
  await askAlways();
  const { classification_id: id } = await classify(fromAssigned);
  await db.query(`UPDATE classification_history SET metadata = metadata #- '{classification_details,held_recommendation}' WHERE id = $1`, [id]);
  const { policy_question_answer: contract } = await itemOf(id);
  expect(contract.recommendation).toMatchObject({ status_id: 'manual_destination_selection_required', leading_destination: null });
  expect(contract.recommendation).not.toHaveProperty('source');
  const { buttons } = await announce(await readRow(id));
  for (const { custom_id: button } of buttons) expect(button.endsWith(`_${contract.fingerprint}`)).toBe(true);
  await confirm(id, contract, assigned.libraryId).expect(200);
  expect(await readRow(id)).toMatchObject({ status: 'routed', library_id: assigned.libraryId });
});

test('a title that an operator placed before is recommended for the same library from the start', async () => {
  await askAlways();
  const title = titles[nextTitle];
  await db.query("INSERT INTO learned_corrections (tmdb_id, media_type, corrected_library_id, title, corrected_by) VALUES ($1, 'movie', $2, 'Invented', 'operator')", [title.tmdbId, assigned.libraryId]);
  const { classification_id: id } = await classify();
  const row = await readRow(id);
  expect(row).toMatchObject({ method: 'manual_correction', status: 'awaiting_decision' });
  expect(markerOf(row)).toEqual({ version: 1, libraryId: assigned.libraryId, holdReason: 'confirmation_required' });
  const { policy_question_answer: contract, policy_question_reason: reason } = await itemOf(id);
  expect(contract.recommendation).toMatchObject({ source: 'held_placement', leading_destination: { library_id: assigned.libraryId } });
  expect(reason.reason).toBe('confirmation_required');
  const { buttons } = await announce(row);
  for (const { custom_id: button } of buttons) expect(button.endsWith(`_${contract.fingerprint}`)).toBe(true);
  await confirm(id, contract, assigned.libraryId).expect(200);
  expect(await readRow(id)).toMatchObject({ status: 'routed', library_id: assigned.libraryId });
});
