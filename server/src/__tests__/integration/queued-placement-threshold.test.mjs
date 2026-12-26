/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { setTimeout as waitFor } from 'node:timers/promises';
import express from 'express';
import request from 'supertest';
import { GENERATED_SETUPS } from '../fixtures/generatedInstallations.mjs';
import { toRequestBody } from '../fixtures/libraryContentsDatabase.mjs';
import { createMockLogger } from '../helpers/mockFactory.mjs';
import { resourceAdmissionFixture } from '../helpers/resourceAdmissionFixture.mjs';
import { createPolicyEngineIntegrationFixture } from '../setup/createPolicyEngineIntegrationFixture.mjs';
import { createIntegrationDatabaseModuleMock } from './setup.mjs';

jest.unstable_mockModule('../../config/database.mjs', () => createIntegrationDatabaseModuleMock());

const { default: db } = await import('../../config/database.mjs');
const { errorHandler } = await import('../../middleware/errorHandler.mjs');
const { registerPendingRoutes } = await import('../../routes/classificationRoutePending.mjs');
const { createConfidenceSettingsHandlers } = await import('../../routes/helpers/confidenceSettingsHandlers.mjs');
const { aiRouterService } = await import('../../services/aiRouter.mjs');
const { clarificationService } = await import('../../services/clarificationService.mjs');
const { classificationService } = await import('../../services/classification.mjs');
const { policyEngine } = await import('../../services/policyEngine.mjs');
const { readAutomaticThresholdDetails } = await import('../../services/automaticPlacementThreshold.mjs');
const { applyPolicyManualCorrectionLifecycle } = await import('../../services/policyManualCorrectionExecutionLifecycle.mjs');
const { QueueService } = await import('../../services/queueService.mjs');

const NO_PROVIDER = { primary_provider: 'none' };
const PROVIDER = { primary_provider: 'openai', api_key: 'synthetic', model: 'invented' };
const { titles } = GENERATED_SETUPS.different_contents(3);
const FINISHED = { status: 'completed', attempts: 0, error_message: null };
const BELOW = 'The confidence for this title is below the threshold for automatic placement.';
const UNKNOWN = 'Classifarr could not read the threshold for automatic placement.';

let shelf, client, worker, running, confidences, nextTitle;

beforeAll(async () => {
  await db.query("INSERT INTO users (id, username, password_hash, role) VALUES (1, 'operator', 'invented', 'admin') ON CONFLICT DO NOTHING");
  shelf = await createPolicyEngineIntegrationFixture(db, {
    libraryName: 'Invented Shelf', libraryExternalIdPrefix: 'queued-threshold', presetKeyPrefix: 'queued_threshold',
    presetSignals: { keywords: { require_any: ['invented marker'], weight: 1 } },
    policyValues: { trust_patterns: false, trust_rag: false, trust_history: false, preset_weight: 1, pattern_weight: 0, rag_weight: 0, history_weight: 0 },
  });
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = { id: 1, username: 'operator', role: 'admin' }; next(); });
  app.put('/confidence', createConfidenceSettingsHandlers({ db, logger: createMockLogger() }).updateSettings);
  registerPendingRoutes(app, { db, clarificationService, classificationService, logger: createMockLogger() });
  app.use(errorHandler);
  client = request(app);
});
beforeEach(async () => {
  await configure(NO_PROVIDER);
  [confidences, nextTitle] = [new Map(), 0];
  jest.spyOn(classificationService, 'routeToArr').mockResolvedValue({ attempted: true, routed: true });
  // Everything but how well the rules match is real: the policies, their thresholds, the settings, the router and the queue.
  jest.spyOn(policyEngine, 'scorePresets').mockImplementation(async (_presets, item) => confidences.get(Number(item.tmdb_id)));
});
afterEach(async () => {
  worker?.stopWorker();
  await running;
  worker = null;
  jest.restoreAllMocks();
  for (const table of ['task_queue', 'classification_history', 'app_notifications', 'classification_evidence', 'learned_corrections', 'settings', "libraries WHERE name = 'Invented Other'"]) await db.query(`DELETE FROM ${table}`); // sql-interpolation: the fixed list above
  await saveSetting('85');
  await configure(null);
});

async function configure(config) {
  await db.query('DELETE FROM ai_provider_config');
  aiRouterService.clearCache();
  if (config) {
    await db.query(`INSERT INTO ai_provider_config (id, ${Object.keys(config).join(', ')})
      VALUES (1, ${Object.keys(config).map((_, index) => `$${index + 1}`).join(', ')})`, Object.values(config));
  }
}

/** The threshold as it is stored, or no row for null. */
async function saveSetting(value) {
  await db.query("DELETE FROM confidence_settings WHERE setting_key = 'policy_auto_classify_threshold'");
  if (value !== null) await db.query("INSERT INTO confidence_settings (setting_key, setting_value) VALUES ('policy_auto_classify_threshold', $1)", [value]);
}
const savePolicy = threshold => db.query('UPDATE library_policies SET auto_classify_threshold = $1 WHERE id = $2', [threshold, shelf.policyId]);
/** Saves the slider the way the page does. */
const moveSlider = value => client.put('/confidence').send({ policy_auto_classify_threshold: value }).expect(200);

const startWorker = () => {
  worker = new QueueService({ db, logger: createMockLogger(), resourceAdmission: resourceAdmissionFixture(), aiRouterService,
    queueMaintenanceService: { backgroundDrainIfBloated: async () => {} } });
  running = worker.startWorker();
};
const enqueue = async (confidence, title = titles[nextTitle++]) => {
  confidences.set(title.tmdbId, confidence);
  const { rows: [{ id }] } = await db.query(`INSERT INTO task_queue (task_type, payload, status, created_at, next_retry_at)
    VALUES ('classification', $1, 'pending', NOW() - INTERVAL '400 days', NOW() - INTERVAL '400 days') RETURNING id`,
  [{ ...toRequestBody(title), keywords: ['invented marker'] }]);
  return { id, title };
};

/** What the worker made of a title, once it is over. It may try at most three times. */
async function outcomeOf({ id, title }) {
  // Long enough for a busy machine. It ends as soon as the title is decided.
  const deadline = Date.now() + 60_000;
  let task;
  do {
    await waitFor(20);
    ({ rows: [task] } = await db.query('SELECT status, attempts, error_message, routing_classification_id AS admitted FROM task_queue WHERE id = $1', [id]));
    await db.query("UPDATE task_queue SET next_retry_at = NOW() WHERE id = $1 AND status = 'pending'", [id]);
  } while (task.attempts < 3 && ['pending', 'processing'].includes(task.status) && Date.now() < deadline);
  expect(task).toMatchObject(FINISHED);

  const { rows } = await db.query(`SELECT id, status, confidence::float8 AS confidence, library_id, pending_reason, policy_question,
    metadata #>> '{classification_details,routing}' AS routing FROM classification_history WHERE tmdb_id = $1 ORDER BY id`, [title.tmdbId]);
  const sent = classificationService.routeToArr.mock.calls.filter(([metadata]) => Number(metadata.tmdb_id) === title.tmdbId).map(([, library]) => library.id);
  const row = rows.at(-1);
  if (sent.length > 0) {
    expect(sent).toEqual([shelf.libraryId]);
    expect(row).toMatchObject({ status: 'routed', library_id: shelf.libraryId, routing: 'routed', pending_reason: null, policy_question: null });
    expect(String(task.admitted)).toBe(String(row.id));
    return 'sent';
  }
  expect(rows).toHaveLength(1);
  expect(task.admitted).toBeNull();
  expect(row).toMatchObject({ status: 'awaiting_decision', library_id: null, confidence: confidences.get(title.tmdbId),
    pending_reason: expect.any(String), policy_question: { question: expect.any(String) } });
  const { rows: notices } = await db.query("SELECT is_read FROM app_notifications WHERE data->>'classificationId' = $1", [String(row.id)]);
  expect(notices).toEqual([{ is_read: false }]);
  const waiting = (await client.get('/pending').expect(200)).body.items.filter(({ tmdb_id: tmdbId }) => Number(tmdbId) === title.tmdbId);
  expect(waiting).toMatchObject([{ id: row.id, policy_question_answer: { freshness: { status: 'current' } } }]);
  return { routing: row.routing, pending: row.pending_reason, reason: waiting[0].policy_question_reason };
}

/** Puts titles with these confidences in the queue before the worker starts, and tells what became of each. */
async function run(...values) {
  const tasks = [];
  for (const value of values) tasks.push(await enqueue(value));
  if (!worker) startWorker();
  const outcomes = [];
  for (const task of tasks) outcomes.push(await outcomeOf(task));
  return outcomes;
}
const asked = { routing: 'below_automatic_threshold', pending: BELOW, reason: { reason: 'not_strong_enough', try_again_first: false } };
const notRead = { routing: 'automatic_threshold_unknown', pending: UNKNOWN, reason: { reason: 'source_failed', try_again_first: true,
  detail: "It couldn't read the threshold for automatic placement. Check it in Settings → Classification → Confidence." } };

describe('titles that waited in the queue of an installation without an AI provider', () => {
  test('are sent only when the policy and Settings both accept their confidence', async () => {
    await savePolicy(85);
    const outcomes = await run(86, 84, 92, 85, 84.99);
    expect(outcomes).toMatchObject(['sent', expect.anything(), 'sent', 'sent', expect.anything()]);
    for (const index of [1, 4]) expect(outcomes[index]).toMatchObject({ pending: expect.any(String), reason: { reason: 'not_strong_enough' } });
  });

  test('are asked about below the slider in Settings, until the operator lowers it', async () => {
    await savePolicy(80);
    await moveSlider(95);
    expect(await run(90, 90)).toMatchObject([asked, asked]);
    await moveSlider(85);
    expect(await run(90, 84)).toMatchObject(['sent', asked]);
  });

  test('are asked about below the threshold of the policy, whatever Settings says', async () => {
    await savePolicy(90);
    const outcomes = await run(88, 91);
    expect(outcomes).toMatchObject([{ routing: expect.any(String), reason: { reason: 'not_strong_enough' } }, 'sent']);
  });

  test('are asked about when the policy calls a title automatic that does not reach its threshold', async () => {
    await savePolicy(90);
    const evaluate = policyEngine.evaluateItem.bind(policyEngine);
    jest.spyOn(policyEngine, 'evaluateItem').mockImplementation(async (...input) => {
      const result = await evaluate(...input);
      return { ...result, action: 'auto_classify', library: result.ranked[0] };
    });
    expect(await run(88, 91)).toMatchObject([asked, 'sent']);
  });

  test.each([['is missing', null], ['is empty', ''], ['is not a number', 'high'], ['is out of range', '850'], ['is a fraction of one', '0.85']])(
    'are asked about when the saved threshold %s', async (_name, value) => {
      await savePolicy(85);
      await saveSetting(value);
      expect(await run(86, 95)).toMatchObject([notRead, notRead]);
      await saveSetting('85');
      expect(await run(86)).toEqual(['sent']);
    });

  test('are asked about when the saved threshold cannot be read', async () => {
    await savePolicy(85);
    await db.query('ALTER TABLE confidence_settings RENAME TO confidence_settings_unreadable');
    try { expect(await run(86, 95)).toMatchObject([notRead, notRead]); } finally {
      await db.query('ALTER TABLE confidence_settings_unreadable RENAME TO confidence_settings');
    }
  });

  test('are all asked about when the operator wants to be asked before every placement', async () => {
    await savePolicy(85);
    await db.query("INSERT INTO settings (key, value) VALUES ('require_all_confirmations', 'true') ON CONFLICT (key) DO UPDATE SET value = 'true'");
    const outcomes = await run(86, 95, 84);
    expect(outcomes).not.toContain('sent');
    for (const { routing } of outcomes) expect(['confirmation_required', 'not_final']).toContain(routing);
  });

  test('are all asked about when the library is paused', async () => {
    await savePolicy(85);
    expect(await run(86, 86, 86)).toEqual(['sent', 'sent', 'sent']);
    const { rows: [{ id: other }] } = await db.query("INSERT INTO libraries (name, external_id, media_type, is_active) VALUES ('Invented Other', 'queued-other', 'movie', true) RETURNING id");
    for (const { id } of (await db.query('SELECT id FROM classification_history')).rows) {
      expect(await db.withTransaction(transaction => applyPolicyManualCorrectionLifecycle({ client: transaction, classificationId: id, destinationLibraryId: other, actorId: 'operator' }))).toMatchObject({ ok: true });
    }
    const paused = { routing: 'library_paused', pending: 'Automatic placement into the suggested library is paused.', reason: { reason: 'library_paused' } };
    expect(await run(86, 95)).toMatchObject([paused, paused]);
  });

  test('are sent to the library that the operator chose for them before', async () => {
    await savePolicy(85);
    await saveSetting('95');
    const [title] = titles;
    expect(await run(86)).toMatchObject([asked]);
    const { body: { items: [{ id, policy_question_answer: contract }] } } = await client.get('/pending').expect(200);
    await client.post(`/pending/${id}/resolve`).send({ contract_version: contract.version, contract_fingerprint: contract.fingerprint,
      action_id: 'confirm_destination', destination_library_id: shelf.libraryId }).expect(200);
    classificationService.routeToArr.mockClear();
    expect(await outcomeOf(await enqueue(86, title))).toBe('sent');
    expect(await run(86)).toMatchObject([asked]);
  });
});

test('titles in the queue of an installation with an AI provider need the same', async () => {
  await configure(PROVIDER);
  await savePolicy(80);
  await saveSetting('90');
  expect(await run(88, 91)).toMatchObject([asked, 'sent']);
  await saveSetting(null);
  expect(await run(91)).toMatchObject([notRead]);
});

describe.each([['with', PROVIDER], ['without', NO_PROVIDER]])('requests outside the queue of an installation %s an AI provider', (_name, provider) => {
  const classify = async (confidence) => {
    const title = titles[nextTitle++];
    confidences.set(title.tmdbId, confidence);
    const { routingOutcome, classification_id: id } = await classificationService.classify({ ...toRequestBody(title), keywords: ['invented marker'] });
    const { rows: [row] } = await db.query('SELECT status, library_id, pending_reason FROM classification_history WHERE id = $1', [id]);
    return { reason: routingOutcome.reason, sent: classificationService.routeToArr.mock.calls.length, ...row };
  };

  test('need the same', async () => {
    await configure(provider);
    await savePolicy(80);
    await saveSetting('90');
    expect(await classify(88)).toEqual({ reason: 'below_automatic_threshold', sent: 0, status: 'awaiting_decision', library_id: null, pending_reason: BELOW });
    expect(await classify(91)).toEqual({ reason: 'policy_auto', sent: 1, status: 'routed', library_id: shelf.libraryId, pending_reason: null });
    await saveSetting(null);
    expect(await classify(91)).toEqual({ reason: 'automatic_threshold_unknown', sent: 1, status: 'awaiting_decision', library_id: null, pending_reason: UNKNOWN });
  });
});

test('a policy with a saved purpose is held to the threshold that the policy engine takes from it', async () => {
  await savePolicy(80);
  const read = async source => (await readAutomaticThresholdDetails(source, [shelf.libraryId])).get(shelf.libraryId);
  expect(await read(db)).toEqual({ settings: 85, policy: 80, automatic: 85 });
  await expect(db.withTransaction(async (transaction) => {
    await transaction.query(`INSERT INTO policy_intents (policy_id, library_id, schema_version, intent_version, active, source, inference_state, review_behavior, validation_status)
      VALUES ($1, $2, 1, 1, true, 'native_intent', 'inferred', '{"auto_classify_threshold":92,"prompt_threshold":60}', 'valid')`, [shelf.policyId, shelf.libraryId]);
    expect(await read(transaction)).toEqual({ settings: 85, policy: 92, automatic: 92 });
    await transaction.query('UPDATE policy_intents SET active = false WHERE policy_id = $1', [shelf.policyId]);
    expect(await read(transaction)).toEqual({ settings: 85, policy: 80, automatic: 85 });
    throw new Error('undo');
  })).rejects.toThrow('undo');
});
