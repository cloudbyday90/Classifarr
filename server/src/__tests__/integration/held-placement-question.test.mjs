/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { afterEach, beforeAll, beforeEach, expect, jest, test } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import { GENERATED_SETUPS } from '../fixtures/generatedInstallations.mjs';
import { toRequestBody } from '../fixtures/libraryContentsDatabase.mjs';
import { createMockLogger } from '../helpers/mockFactory.mjs';
import { createPolicyEngineIntegrationFixture } from '../setup/createPolicyEngineIntegrationFixture.mjs';
import { createIntegrationDatabaseModuleMock } from './setup.mjs';

jest.unstable_mockModule('../../config/database.mjs', () => createIntegrationDatabaseModuleMock());

const { default: db } = await import('../../config/database.mjs');
const { errorHandler } = await import('../../middleware/errorHandler.mjs');
const { registerPendingRoutes } = await import('../../routes/classificationRoutePending.mjs');
const { clarificationService } = await import('../../services/clarificationService.mjs');
const { classificationService } = await import('../../services/classification.mjs');

const { titles } = GENERATED_SETUPS.different_contents(5);
const shelves = [];
let client, nextTitle = 0;

beforeAll(async () => {
  await db.query('DELETE FROM ai_provider_config');
  for (const n of [1, 2, 3]) {
    shelves.push({ name: `Invented Shelf ${n}`, ...await createPolicyEngineIntegrationFixture(db, {
      libraryName: `Invented Shelf ${n}`, libraryExternalIdPrefix: `held-${n}`, presetKeyPrefix: `held_${n}`,
      presetSignals: { keywords: { require_any: ['invented marker'], weight: 1 } },
      policyValues: { auto_classify_threshold: 70, trust_patterns: false, trust_rag: false, trust_history: false,
        preset_weight: 1, pattern_weight: 0, rag_weight: 0, history_weight: 0 },
    }) });
  }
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
  await db.query('DELETE FROM classification_history');
});

/** Every shelf accepts the title, and the first one clearly most. With a low score its row is saved as waiting from the start. */
const acceptEverywhere = async (isLow) => {
  for (const [index, { policyId, presetId }] of shelves.entries()) {
    await db.query('UPDATE library_policies SET auto_classify_threshold = $2, prompt_threshold = 40 WHERE id = $1', [policyId, isLow ? 50 : 70]);
    await db.query(`UPDATE content_presets SET signals = signals || jsonb_build_object('vote_average', jsonb_build_object('min', 5, 'weight', $2::numeric)) WHERE id = $1`,
      [presetId, index * 0.4 + (isLow ? 0.8 : 0)]);
  }
};
/** Classifies one title while the state of the pause is what `answer` gives. */
const requestHeld = async (title, answer) => {
  jest.replaceProperty(classificationService, 'db', { ...db, query: (sql, values) => (
    sql.includes('automatic_placement_resumed_at') ? answer() : db.query(sql, values)) });
  const { classification_id: id } = await classificationService.classify({ ...toRequestBody(title), keywords: ['invented marker'] });
  expect(classificationService.routeToArr).not.toHaveBeenCalled();
  return id;
};
const itemOf = async id => (await client.get('/pending').expect(200)).body.items.find(item => String(item.id) === String(id));

const paused = async () => ({ rows: [{ resumed_at: null, placements: 20, corrected: 5 }] });
const unreadable = async () => { throw new Error('invented outage'); };
const PAUSED = { reason: 'library_paused', headline: 'Automatic placement into Invented Shelf 1 is paused, so Classifarr is asking.', detail: null };
const UNKNOWN = { reason: 'source_failed', headline: expect.stringContaining("couldn't finish checking"), try_again_first: true,
  detail: "It couldn't tell whether automatic placement into Invented Shelf 1 is paused." };

test.each([
  ['is paused', paused, PAUSED, false], ['is paused', paused, PAUSED, true],
  ['may be paused', unreadable, UNKNOWN, false], ['may be paused', unreadable, UNKNOWN, true],
])('a question that offers several libraries names the one that %s', async (_state, answer, expected, isLow) => {
  await acceptEverywhere(isLow);
  const id = await requestHeld(titles[nextTitle++], answer);
  const { rows: [{ decision }] } = await db.query(`SELECT metadata #> '{classification_details,destination_decision}' AS decision FROM classification_history WHERE id = $1`, [id]);
  expect(decision.libraryId).toBe(isLow ? null : shelves[0].libraryId);
  const { policy_question_answer: contract, policy_question_reason: reason } = await itemOf(id);
  expect(contract.candidate_destinations).toHaveLength(3);
  expect(reason).toMatchObject(expected);
});

test('also when the question recommends none of them, like one from an earlier release', async () => {
  await acceptEverywhere(false);
  const id = await requestHeld(titles[nextTitle++], paused);
  const { rows: [{ metadata, policy_question: question }] } = await db.query('SELECT metadata, policy_question FROM classification_history WHERE id = $1', [id]);
  delete metadata.classification_details.held_recommendation;
  const level = value => (Array.isArray(value) ? value.map(level) : value && typeof value === 'object'
    ? Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, key === 'score' && typeof inner === 'number' ? 80 : level(inner)])) : value);
  await db.query('UPDATE classification_history SET metadata = $2, policy_question = $3 WHERE id = $1', [id, level(metadata), level(question)]);
  const { policy_question_answer: contract, policy_question_reason: reason } = await itemOf(id);
  expect(contract.candidate_destinations).toHaveLength(3);
  expect(contract.recommendation?.leading_destination ?? null).toBeNull();
  expect(reason).toMatchObject(PAUSED);
});
