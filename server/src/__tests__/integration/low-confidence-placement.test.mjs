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
const { clarificationService } = await import('../../services/clarificationService.mjs');
const { classificationService } = await import('../../services/classification.mjs');
const { classificationRetryService } = await import('../../services/classificationRetryService.mjs');
const { discordBotService } = await import('../../services/discordBot.mjs');
const { discordDelivery } = await import('../../services/discordDelivery.mjs');
const { createDiscordDeliveryRepository } = await import('../../services/discordDeliveryRepository.mjs');
const { createDiscordDeliveryService } = await import('../../services/discordDeliveryService.mjs');
const { QueueService } = await import('../../services/queueService.mjs');
const { automaticPlacementSql, firstLibraryOfPlacementSql, placementStateSql } = await import('../../services/automaticPlacements.mjs');

// An operator may let a library take titles with a lower confidence than the one that History calls finished.
const [title, other] = GENERATED_SETUPS.different_contents(3).titles;
const body = { ...toRequestBody(title), keywords: ['invented marker'] };
let shelf;

beforeAll(async () => {
  shelf = await createPolicyEngineIntegrationFixture(db, {
    libraryName: 'Invented Shelf', libraryExternalIdPrefix: 'low-confidence', presetKeyPrefix: 'low_confidence',
    presetSignals: { keywords: { require_any: ['invented marker'], weight: 1 }, vote_average: { min: 5, weight: 1 } },
    policyValues: { auto_classify_threshold: 50, prompt_threshold: 40, trust_patterns: false, trust_rag: false, trust_history: false,
      preset_weight: 1, pattern_weight: 0, rag_weight: 0, history_weight: 0 },
  });
});
beforeEach(() => jest.spyOn(classificationService, 'routeToArr').mockResolvedValue({ attempted: true, routed: true }));
afterEach(async () => {
  jest.restoreAllMocks();
  // An answered title is remembered, and would be sent to the same library in the next test.
  for (const table of ['task_queue', 'classification_history', 'app_notifications', 'classification_evidence', 'learned_corrections']) await db.query(`DELETE FROM ${table}`); // sql-interpolation: the fixed list above
});

const readRow = async id => (await db.query(`SELECT h.*, metadata #>> '{classification_details,routing}' AS routing, ${automaticPlacementSql('h')} AS automatic,
  ${firstLibraryOfPlacementSql('h')} AS first, ${placementStateSql('h')} AS state FROM classification_history h WHERE id = $1`, [id])).rows[0];
const readNotices = async () => (await db.query("SELECT is_read, read_at, data->>'classificationId' AS id FROM app_notifications ORDER BY id")).rows;

test('a title that was sent below the general confidence keeps the library it was sent to, and waits for nobody', async () => {
  const { classification_id: id } = await classificationService.classify(body);
  expect(classificationService.routeToArr).toHaveBeenCalledTimes(1);
  const row = await readRow(id);
  expect(Number(row.confidence)).toBeLessThan(70);
  expect(row).toMatchObject({ method: 'policy_auto', status: 'routed', routing: 'routed',
    library_id: shelf.libraryId, library_name: 'Invented Shelf', pending_reason: null, policy_question: null, pending_identity_key: null });
  expect(row).toMatchObject({ automatic: true, first: shelf.libraryId, state: 'unreviewed' });
  expect(await readNotices()).toEqual([{ id: String(id), is_read: true, read_at: expect.any(Date) }]);
});

test('a title that could not be sent keeps waiting', async () => {
  classificationService.routeToArr.mockResolvedValue({ attempted: true, routed: false, reason: 'arr_add_failed', error: 'Invented refusal' });
  const { classification_id: id } = await classificationService.classify(body);
  expect(await readRow(id)).toMatchObject({ status: 'awaiting_decision', routing: 'arr_add_failed', library_id: null, pending_reason: expect.any(String), pending_identity_key: expect.any(String) });
  expect(await readNotices()).toEqual([{ id: String(id), is_read: false, read_at: null }]);
});

test('a library that an operator chose while the title was being sent is kept', async () => {
  const { rows: [{ id: chosen }] } = await db.query("INSERT INTO libraries (name, external_id, media_type, is_active) VALUES ('Invented Choice', 'choice', 'movie', true) RETURNING id");
  classificationService.routeToArr.mockImplementation(async () => {
    await db.query("UPDATE classification_history SET status = 'completed', library_id = $1, library_name = 'Invented Choice', method = 'manual_classification'", [chosen]);
    return { attempted: true, routed: true };
  });
  const { classification_id: id } = await classificationService.classify(body);
  expect(await readRow(id)).toMatchObject({ status: 'routed', library_id: chosen, library_name: 'Invented Choice', automatic: false });
  await db.query('DELETE FROM classification_history');
  await db.query('DELETE FROM libraries WHERE id = $1', [chosen]);
});

test('a title whose library was deleted while it was being sent is still saved as sent', async () => {
  const gone = await createPolicyEngineIntegrationFixture(db, { libraryName: 'Invented Gone', libraryExternalIdPrefix: 'low-gone', presetKeyPrefix: 'low_gone',
    presetSignals: { keywords: { require_any: ['other marker'], weight: 1 }, vote_average: { min: 5, weight: 1 } },
    policyValues: { auto_classify_threshold: 50, prompt_threshold: 40, trust_patterns: false, trust_rag: false, trust_history: false,
      preset_weight: 1, pattern_weight: 0, rag_weight: 0, history_weight: 0 } });
  classificationService.routeToArr.mockImplementation(async () => { await gone.cleanup(); return { attempted: true, routed: true }; });
  const { classification_id: id } = await classificationService.classify({ ...toRequestBody(other), keywords: ['other marker'] });
  expect(await readRow(id)).toMatchObject({ status: 'routed', routing: 'routed', library_id: null, library_name: 'Invented Gone', pending_reason: null, automatic: true, first: null });
});

describe('a title from the queue, which sends only what was saved as finished', () => {
  const discordId = '222222222222222222';
  let worker, running, client, discordMessages;

  beforeEach(async () => {
    await db.query('DELETE FROM notification_config');
    await db.query("INSERT INTO notification_config (type, enabled, bot_token, channel_id) VALUES ('discord', true, 'invented', $1)", [discordId]);
    discordMessages = [];
    // Everything of the delivery but the call to Discord itself.
    const delivery = createDiscordDeliveryService(createDiscordDeliveryRepository(db), async (_input, payload) => {
      discordMessages.push(payload);
      return { id: '333333333333333333' };
    });
    jest.spyOn(discordDelivery, 'send').mockImplementation(input => delivery.send(input));
    jest.replaceProperty(discordBotService, 'isInitialized', true);
    jest.replaceProperty(discordBotService, 'channelId', discordId);
    jest.replaceProperty(discordBotService, 'client', { user: { id: '111111111111111111' }, token: 'invented', channels: { fetch: async () => ({ id: discordId }) } });

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.user = { id: 1, username: 'operator', role: 'admin' }; next(); });
    registerPendingRoutes(app, { db, clarificationService, classificationService, logger: createMockLogger() });
    app.use(errorHandler);
    client = request(app);

    worker = new QueueService({ db, logger: createMockLogger(), resourceAdmission: resourceAdmissionFixture(),
      aiRouterService: { checkAvailability: async () => true }, queueMaintenanceService: { backgroundDrainIfBloated: async () => {} } });
    running = worker.startWorker();
  });
  afterEach(async () => {
    worker.stopWorker();
    await running;
    await db.query('DELETE FROM notification_config');
  });

  /** Lets the worker handle a task until it is over, without the wait before another try, and at most three times. */
  const handle = async (id) => {
    const deadline = Date.now() + 15_000;
    for (;;) {
      const { rows: [task] } = await db.query('SELECT status, attempts, error_message, routing_classification_id AS admitted FROM task_queue WHERE id = $1', [id]);
      if (task.attempts > 2 || !['pending', 'processing'].includes(task.status) || Date.now() > deadline) return task;
      await db.query("UPDATE task_queue SET next_retry_at = NOW() WHERE id = $1 AND status = 'pending'", [id]);
      await waitFor(20);
    }
  };
  const FINISHED = { status: 'completed', attempts: 0, error_message: null, admitted: null };
  const readRows = async () => (await db.query("SELECT id, status, metadata #>> '{classification_details,routing}' AS routing FROM classification_history ORDER BY id")).rows;
  const answer = async ({ id, policy_question_answer: contract }) => client.post(`/pending/${id}/resolve`).send({ contract_version: contract.version,
    contract_fingerprint: contract.fingerprint, action_id: 'confirm_destination', destination_library_id: shelf.libraryId }).expect(200);
  const listWaiting = async () => (await client.get('/pending').expect(200)).body.items;

  test('waits with one question, and its answer sends it once', async () => {
    expect(await handle(await worker.enqueue('classification', body))).toEqual(FINISHED);
    expect(classificationService.routeToArr).not.toHaveBeenCalled();

    const [{ id }] = await readRows();
    expect(await readRows()).toEqual([{ id, status: 'awaiting_decision', routing: 'low_confidence' }]);
    expect(await readRow(id)).toMatchObject({ confidence: '65.00', method: 'policy_auto', library_id: null, library_name: null,
      pending_reason: 'Classifarr is not sure enough about this title to place it without asking.', policy_question: { question: expect.any(String) } });
    expect(await readNotices()).toEqual([{ id: String(id), is_read: false, read_at: null }]);
    expect(discordMessages).toHaveLength(1);

    const [item, ...others] = await listWaiting();
    expect(others).toEqual([]);
    expect(item).toMatchObject({ id, policy_question_answer: { freshness: { status: 'current' } } });
    await answer(item);
    expect(classificationService.routeToArr.mock.calls.map(([, library]) => library.id)).toEqual([shelf.libraryId]);
    expect(await readRows()).toEqual([{ id, status: 'routed', routing: expect.any(String) }]);
    expect(await listWaiting()).toEqual([]);
  });

  test('gets its question as well when an operator tries it again after an earlier version left it without one', async () => {
    classificationService.routeToArr.mockResolvedValueOnce({ attempted: true, routed: false, reason: 'arr_add_failed' });
    const { classification_id: old } = await classificationService.classify(body);
    classificationService.routeToArr.mockClear();
    expect(await listWaiting()).toMatchObject([{ id: old, policy_question: null, policy_question_answer: null }]);

    const { taskId } = await classificationRetryService.retrySingle({ classificationId: old, actor: 'operator' });
    expect(await handle(taskId)).toEqual(FINISHED);
    expect(classificationService.routeToArr).not.toHaveBeenCalled();
    const rows = await readRows();
    expect(rows).toMatchObject([{ id: old, status: 'reclassified' }, { status: 'awaiting_decision', routing: 'low_confidence' }]);
    expect(await listWaiting()).toMatchObject([{ id: rows[1].id, policy_question: { question: expect.any(String) }, policy_question_answer: { freshness: { status: 'current' } } }]);
  });
});
