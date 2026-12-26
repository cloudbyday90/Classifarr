/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { afterEach, beforeAll, beforeEach, expect, jest, test } from '@jest/globals';
import express from 'express';
import { setTimeout as wait } from 'node:timers/promises';
import request from 'supertest';
import { GENERATED_SETUPS } from '../fixtures/generatedInstallations.mjs';
import { storeInstallation, toRequestBody } from '../fixtures/libraryContentsDatabase.mjs';
import { createMockLogger } from '../helpers/mockFactory.mjs';
import { createIntegrationDatabaseModuleMock } from './setup.mjs';

jest.unstable_mockModule('../../config/database.mjs', () => createIntegrationDatabaseModuleMock());

const { default: db } = await import('../../config/database.mjs');
const { classificationService } = await import('../../services/classification.mjs');
const { clarificationService } = await import('../../services/clarificationService.mjs');
const { startContentsRequestScoring } = await import('../../services/libraryContentsRequestRuntime.mjs');
const { pruneContentsScores } = await import('../../services/libraryContentsScoreRepository.mjs');
const { createContentsScoreWorker } = await import('../../services/libraryContentsScoreWorker.mjs');
const { createSelfCheck } = await import('../../services/libraryContentsSelfCheck.mjs');
const { registerPendingRoutes } = await import('../../routes/classificationRoutePending.mjs');
const { errorHandler } = await import('../../middleware/errorHandler.mjs');

// Two libraries that hold the same kind of titles, on an installation without an AI provider and without embeddings.
const held = GENERATED_SETUPS.same_contents_halves(9);
const requested = held.titles.splice(0, 8);
const admission = { tryAcquire: () => ({ allowed: true, release() {} }) };
let installation, logger, scoring, client;

const row = async id => (await db.query('SELECT * FROM classification_contents_scores WHERE classification_id = $1', [id])).rows[0];
const itemOf = async id => (await client.get('/pending').expect(200)).body.items.find(item => String(item.id) === String(id));
const score = () => createContentsScoreWorker({ database: db, logger, admission }).run();

/** A question as an operator gets it: asked by a request, with its comparison noted and not made yet. */
async function ask(title) {
  const { classification_id: id } = await classificationService.classify(toRequestBody(title));
  for (let attempt = 0; attempt < 100 && !await row(id); attempt++) await wait(50);
  expect(await row(id)).toMatchObject({ status: 'pending' });
  return id;
}

beforeAll(async () => {
  await db.query('DELETE FROM ai_provider_config');
  installation = await storeInstallation(db, held);
});
beforeEach(() => {
  logger = createMockLogger();
  jest.spyOn(classificationService, 'routeToArr').mockResolvedValue({ attempted: true, routed: true });
  // The comparison is made by the tests themselves, so that they can look before and after it.
  scoring = startContentsRequestScoring({ database: db, logger, admission: { tryAcquire: () => ({ allowed: false }) } });
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = { id: 1, username: 'operator', role: 'admin' }; next(); });
  registerPendingRoutes(app, { db, clarificationService, classificationService, logger });
  app.use(errorHandler);
  client = request(app);
});
afterEach(async () => {
  jest.restoreAllMocks();
  await scoring.stop();
  for (const table of ['classification_history', 'ai_provider_config', 'library_contents_self_checks']) await db.query(`DELETE FROM ${table}`);
});

test('the reason follows the comparison when it arrives, and an answer that was read before it still counts', async () => {
  const id = await ask(requested[0]);
  const before = await itemOf(id);
  expect(before.policy_question_reason).toMatchObject({ version: 'placement_question_reason.v1', source: 'current_scoring', score_state: 'waiting' });
  expect(before.policy_question_reason.candidates.every(({ share }) => share === null)).toBe(true);

  await score();
  const after = await itemOf(id);
  expect(after.policy_question_reason).toMatchObject({ source: 'library_contents', score_state: 'scored' });
  expect(after.policy_question_reason.candidates.every(({ share }) => share > 0)).toBe(true);
  expect(after.policy_question_reason.candidates.flatMap(({ supports, against }) => [...supports, ...against]).length).toBeGreaterThan(0);
  expect(after.policy_question_answer).toEqual(before.policy_question_answer);

  const [{ library_id: libraryId }] = before.policy_question_answer.candidate_destinations;
  await client.post(`/pending/${id}/resolve`).send({ contract_version: before.policy_question_answer.version,
    contract_fingerprint: before.policy_question_answer.fingerprint, action_id: 'confirm_destination', destination_library_id: libraryId }).expect(200);
  expect(classificationService.routeToArr).toHaveBeenCalledTimes(1);
  expect(classificationService.routeToArr.mock.calls[0][1]).toMatchObject({ id: libraryId });
});

test.each([
  ['no AI provider was ever set up', null],
  ['the operator switched embeddings off', { rag_enabled: false, embedding_provider_mode: 'separate_ollama', embedding_ollama_model: 'invented:latest' }],
  ['descriptions are compared by a remote provider', { rag_enabled: true, embedding_provider_mode: 'same', primary_provider: 'openai' }],
])('nothing has failed when %s', async (_name, config) => {
  if (config) {
    await db.query(`INSERT INTO ai_provider_config (id, ${Object.keys(config).join(', ')})
      VALUES (1, ${Object.keys(config).map((_, index) => `$${index + 1}`).join(', ')})`, Object.values(config));
  }
  const ids = [];
  for (const title of requested.slice(1, 4)) ids.push(await ask(title));
  const blocks = async () => Promise.all(ids.map(async id => (await itemOf(id)).policy_question_reason));
  for (const block of await blocks()) expect(block).toMatchObject({ failed: [], try_again_first: false });
  await score();
  for (const block of await blocks()) {
    expect(block).toMatchObject({ source: 'library_contents', failed: [], try_again_first: false, missing: expect.arrayContaining(['similar titles']) });
    expect(block.reason).not.toBe('source_failed');
    expect(JSON.stringify(block)).not.toMatch(/couldn't finish|didn't answer/);
  }
  expect(logger.warn).not.toHaveBeenCalled();
});

test('a library that was left out for an unreadable limit is named', async () => {
  const id = await ask(requested[4]);
  const [first, second] = installation.libraryIds;
  await db.query(`UPDATE classification_contents_scores SET request = request || jsonb_build_object(
    'candidates', jsonb_build_array(jsonb_build_object('libraryId', $2::integer, 'declared', NULL)),
    'excluded', jsonb_build_array(jsonb_build_object('libraryId', $3::integer, 'reason', 'hard_limit_unknown'))) WHERE classification_id = $1`, [id, first, second]);
  await score();
  const { result } = await row(id);
  expect(result.ranking.map(({ libraryId }) => libraryId)).toEqual([first]);
  expect(result.unreadable).toEqual([{ libraryId: second, share: expect.any(Number), standing: expect.stringMatching(/^(leads|close)$/) }]);

  const { rows: [{ name }] } = await db.query('SELECT name FROM libraries WHERE id = $1', [second]);
  const { policy_question_reason: block } = await itemOf(id);
  expect(block).toMatchObject({ reason: 'hard_limit_unreadable', headline: expect.stringContaining(`a limit of ${name} for`) });
  expect(block.candidates.find(({ library_id: libraryId }) => libraryId === second) ?? { share: null, not_compared: 'hard_limit_unknown' })
    .toMatchObject({ share: null, not_compared: 'hard_limit_unknown' });
});

test('libraries that hold the same are called that once Classifarr has tested itself, also for a question that waits for months', async () => {
  const id = await ask(requested[5]);
  await score();
  const worker = createSelfCheck(db, 'movie', { withAdmission: (callback, { signal }) => callback(signal) });
  try { expect(await worker.run()).toEqual({ status: 'evaluated' }); } finally { worker.stop(); }

  const read = async () => (await itemOf(id)).policy_question_reason;
  const block = await read();
  expect(block).toMatchObject({ reason: 'not_separable', source: 'library_contents', separating: null });
  const { rows } = await db.query('SELECT name FROM libraries WHERE id = ANY($1)', [installation.libraryIds]);
  for (const { name } of rows) expect(block.headline).toContain(name);

  await db.query("UPDATE classification_history SET created_at = created_at - INTERVAL '90 days' WHERE id = $1", [id]);
  await db.query(`UPDATE classification_contents_scores SET decided_at = decided_at - INTERVAL '90 days', expires_at = expires_at - INTERVAL '90 days'
    WHERE classification_id = $1`, [id]);
  expect(await pruneContentsScores(db)).toBe(0);
  expect(await read()).toEqual(block);
});

test('a configuration restore leaves the question with the reason of current scoring', async () => {
  const id = await ask(requested[6]);
  await score();
  const before = await itemOf(id);
  await db.query('DELETE FROM classification_contents_scores');
  const after = await itemOf(id);
  expect(after.policy_question_reason).toMatchObject({ source: 'current_scoring', score_state: 'none' });
  expect(after.policy_question_answer).toEqual(before.policy_question_answer);
});
