/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import { createMockLogger } from '../helpers/mockFactory.mjs';
import { createIntegrationDatabaseModuleMock } from './setup.mjs';

jest.unstable_mockModule('../../config/database.mjs', () => createIntegrationDatabaseModuleMock());

const { default: db } = await import('../../config/database.mjs');
const { aiRouterService } = await import('../../services/aiRouter.mjs');
const { classificationService } = await import('../../services/classification.mjs');
const { classificationAiService } = await import('../../services/classificationAiService.mjs');
const { classificationPolicyPathService } = await import('../../services/classificationPolicyPathService.mjs');
const { classificationRetryService } = await import('../../services/classificationRetryService.mjs');
const { clarificationService } = await import('../../services/clarificationService.mjs');
const { policyEngine } = await import('../../services/policyEngine.mjs');
const { registerPendingRoutes } = await import('../../routes/classificationRoutePending.mjs');
const { errorHandler } = await import('../../middleware/errorHandler.mjs');

const NO_PROVIDER = { primary_provider: 'none' };
const PROVIDER = { primary_provider: 'openai', api_key: 'synthetic', model: 'invented' };
const PAUSED = { ...PROVIDER, monthly_budget_usd: 1, current_month_usage_usd: 5, pause_on_budget_exhausted: true };
const DECISION = { prompt_confirm: { action: 'prompt_confirm' }, prompt_select: { action: 'prompt_select' }, manual: { action: 'manual' } };
const shelves = {};
let routeToArr, client, tmdbId = 7_620_000;

beforeAll(async () => {
  for (const mediaType of ['movie', 'tv']) {
    shelves[mediaType] = (await db.query(`INSERT INTO libraries (name, external_id, media_type, is_active, priority)
      SELECT 'Invented ' || $1::text || ' shelf ' || n, 'no-ai-' || $1::text || '-' || n, $1::text, true, n
      FROM generate_series(1, 4) n RETURNING *`, [mediaType])).rows.sort((a, b) => a.priority - b.priority);
    await db.query("INSERT INTO library_policies (library_id, name, auto_classify_threshold) SELECT unnest($1::integer[]), 'Invented rules', 85",
      [shelves[mediaType].map(({ id }) => id)]);
  }
});
beforeEach(() => {
  routeToArr = jest.spyOn(classificationService, 'routeToArr').mockResolvedValue({ attempted: true, routed: true });
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = { id: 1, username: 'operator', role: 'admin' }; next(); });
  registerPendingRoutes(app, { db, clarificationService, classificationService, logger: createMockLogger() });
  app.use(errorHandler);
  client = request(app);
});
afterEach(async () => {
  jest.restoreAllMocks();
  await db.query('DELETE FROM task_queue');
  await db.query('DELETE FROM classification_history');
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

function scored({ action, score = 75, count = 2, library = true, diagnostics = null }, mediaType = 'movie') {
  const ranked = shelves[mediaType].slice(0, count).map((shelf, index) => ({ policy_id: shelf.id, library_id: shelf.id, library_name: shelf.name,
    policy_name: `Rules of ${shelf.name}`, score: Math.max(score - index, 0), auto_classify_threshold: 85, prompt_threshold: 60 }));
  jest.spyOn(policyEngine, 'evaluateItem').mockResolvedValue({ action, confidence: score, decisionDiagnostics: diagnostics, ranked,
    ...(library ? { library: ranked[0] } : {}) });
}

const payload = (mediaType = 'movie') => ({ media_type: mediaType, tmdb_id: ++tmdbId, title: `Invented ${tmdbId}`, year: 2020,
  overview: 'Synthetic overview.', genres: ['Drama'] });
const rowOf = async id => (await db.query('SELECT * FROM classification_history WHERE id = $1', [id])).rows[0];
const classify = async mediaType => rowOf((await classificationService.classify(payload(mediaType))).classification_id);
const itemOf = async id => (await client.get('/pending').expect(200)).body.items.find(item => String(item.id) === String(id));

function expectPlainQuestion(row) {
  expect(row).toMatchObject({ status: 'awaiting_decision', method: 'policy_engine', library_id: null, retry_after: null, retry_failure_code: null });
  const { classification_details: details } = row.metadata;
  expect(details.deterministic_ai_mode).toMatchObject({ mode: 'abstain', invoked: false, reason_code: 'ai_provider_absent' });
  expect(details.provider_recovery ?? null).toBeNull();
  expect(JSON.stringify([row.reason, row.pending_reason, row.policy_question, details.route_safety])).not.toMatch(/\bAI\b|provider|retry|unavailable/i);
}

describe('without an AI provider', () => {
  test.each(['movie', 'tv'].flatMap(mediaType => Object.keys(DECISION).map(action => [mediaType, action])))(
    'a %s that current scoring calls %s is asked about at once, and sent when that is answered', async (mediaType, action) => {
      await configure(NO_PROVIDER);
      scored(DECISION[action], mediaType);
      const saved = await classify(mediaType);
      expectPlainQuestion(saved);
      expect(routeToArr).not.toHaveBeenCalled();

      const item = await itemOf(saved.id);
      expect(item.policy_question_reason).toMatchObject({ source: 'current_scoring', failed: [], try_again_first: false,
        reason: expect.stringMatching(/^(not_strong_enough|close_candidates|too_little_evidence)$/), headline: expect.any(String) });
      const [, second] = shelves[mediaType], contract = item.policy_question_answer;
      expect(contract.candidate_destinations.map(({ library_id: id }) => id)).toContain(second.id);
      await client.post(`/pending/${saved.id}/resolve`).send({ contract_version: contract.version, contract_fingerprint: contract.fingerprint,
        action_id: 'confirm_destination', destination_library_id: second.id }).expect(200);
      expect(routeToArr).toHaveBeenCalledTimes(1);
      expect(routeToArr.mock.calls[0][1]).toMatchObject({ id: second.id });
    });

  test('it is the question that is asked when no model looks at the title', async () => {
    const ask = async () => { const { policy_question: question, pending_reason: reason, confidence, method } = await classify();
      return JSON.parse(JSON.stringify({ question, reason, confidence, method }).replaceAll(String(tmdbId), 'T')); };
    scored({ action: 'prompt_select', score: 75, count: 2 });
    await configure(NO_PROVIDER);
    const without = await ask();
    // With a provider, and a comparison that is not allowed: current scoring abstains from AI.
    await configure(PROVIDER);
    jest.spyOn(classificationPolicyPathService.policyCandidateShortlistService, 'build').mockResolvedValue({ valid: false });
    const abstained = await ask();
    for (const { question } of [without, abstained]) for (const field of ['id', 'context_version', 'created_at', 'generated_at']) delete question[field];
    expect(without).toEqual(abstained);
  });

  test('a title that already waits for a retry gets its question in its next run', async () => {
    await configure(NO_PROVIDER);
    scored(DECISION.prompt_confirm);
    // As it was saved before: no provider was treated as a provider that is out of reach.
    const before = jest.spyOn(classificationPolicyPathService, 'isAiProviderAbsent').mockResolvedValue(false);
    const waiting = await classify();
    expect(waiting).toMatchObject({ status: 'pending_retry', method: 'queued_for_retry', retry_count: 1 });
    before.mockRestore();
    await db.query("UPDATE classification_history SET retry_count = max_retries - 1, retry_after = NOW() - INTERVAL '1 minute' WHERE id = $1", [waiting.id]);

    const queued = await classificationRetryService.retrySingle({ classificationId: waiting.id, actor: 'scheduler', taskSource: 'retry_queue' });
    expect(queued).toMatchObject({ queued: true });
    const { rows: [task] } = await db.query(`UPDATE task_queue SET status = 'processing', claim_token = gen_random_uuid(),
      started_at = NOW(), visible_at = NOW() + INTERVAL '10 minutes' WHERE id = $1 RETURNING *`, [queued.taskId]);
    const { classification_id: id } = await classificationService.classifyQueueTask(task, { ...task.payload, taskId: task.id }, { checkMediaType: true });
    expectPlainQuestion(await rowOf(id));
    expect(await itemOf(id)).toMatchObject({ policy_question_reason: { reason: 'not_strong_enough' } });
    expect((await db.query("SELECT count(*)::integer AS n FROM classification_history WHERE status IN ('failed', 'pending_retry')")).rows).toEqual([{ n: 0 }]);
    expect(routeToArr).not.toHaveBeenCalled();
  });
});

describe('a provider that is set up', () => {
  const OUTAGES = [
    ['is out of reach', PROVIDER, () => jest.spyOn(classificationAiService, 'aiClassify')
      .mockRejectedValue(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }))],
    ['refuses the request', PROVIDER, () => jest.spyOn(classificationAiService, 'aiClassify').mockRejectedValue(new Error('invalid key'))],
    ['is paused by its budget', PAUSED, () => {}],
  ];
  const kept = ({ status, method, reason, pending_reason: pendingReason, retry_count: count, retry_failure_code: code, metadata }) => ({
    status, method, reason, pendingReason, count, code, mode: metadata.classification_details.deterministic_ai_mode ?? null,
    recovery: metadata.classification_details.provider_recovery ?? null, routing: metadata.classification_details.routing });

  test.each(OUTAGES.flatMap(([name, config, fail]) => [45, 75].map(score => [name, score, config, fail])))(
    'and %s is treated as before (score %i)', async (_name, score, config, fail) => {
      await configure(config);
      fail();
      scored({ action: 'prompt_confirm', score });
      const now = kept(await classify());
      jest.spyOn(classificationPolicyPathService, 'isAiProviderAbsent').mockResolvedValue(false);
      expect(now).toEqual(kept(await classify()));
      expect(now.mode?.reason_code ?? null).not.toBe('ai_provider_absent');
      expect(routeToArr).not.toHaveBeenCalled();
    });

  test('a budget pause still plans a retry', async () => {
    await configure(PAUSED);
    scored(DECISION.prompt_confirm);
    expect(await classify()).toMatchObject({ status: 'pending_retry', method: 'queued_for_retry' });
  });

  test('a configuration that cannot be read is an outage, also for an installation without a provider', async () => {
    await configure(NO_PROVIDER);
    scored({ action: 'prompt_confirm', score: 45 });
    await db.query('ALTER TABLE ai_provider_config RENAME TO ai_provider_config_unreadable');
    try {
      expect(await classify()).toMatchObject({ status: 'pending_retry', method: 'queued_for_retry' });
    } finally { await db.query('ALTER TABLE ai_provider_config_unreadable RENAME TO ai_provider_config'); }
    expectPlainQuestion(await classify());
  });
});

describe('what is placed automatically', () => {
  const held = { requires_manual_review: true, reason_code: 'weak_evidence_overlap' };
  const OUTCOMES = ['auto_classify', 'prompt_confirm', 'prompt_select', 'manual', 'a later action', null].flatMap(action =>
    [[45, 1], [75, 2], [97, 2], [97, 4]].flatMap(([score, count]) => [{ action, score, count }, { action, score, count, diagnostics: held },
      { action, score, count, library: false }]));

  test('is the same without a provider as before, and as with a provider that agrees with everything', async () => {
    const place = async (config, outcome, aiClassify) => {
      await configure(config);
      scored(outcome);
      if (aiClassify) jest.spyOn(classificationAiService, 'aiClassify').mockImplementation(aiClassify);
      const { status } = await classify(), placed = routeToArr.mock.calls.map(([, library]) => library.id);
      jest.restoreAllMocks();
      routeToArr = jest.spyOn(classificationService, 'routeToArr').mockResolvedValue({ attempted: true, routed: true });
      return { status, placed };
    };
    const agree = async (_metadata, libraries) => ({ library: libraries[0], format: 'confident', confidence: 99, verified_by_ai: true });
    const neverAsked = jest.fn(async () => { throw new Error('AI was asked'); });
    let placements = 0;
    for (const outcome of OUTCOMES) {
      const without = await place(NO_PROVIDER, outcome, neverAsked);
      const present = await place(PROVIDER, outcome, agree);
      jest.spyOn(classificationPolicyPathService, 'isAiProviderAbsent').mockResolvedValue(false);
      const before = await place(NO_PROVIDER, outcome);
      expect({ outcome, placed: without.placed }).toEqual({ outcome, placed: present.placed });
      expect({ outcome, placed: without.placed }).toEqual({ outcome, placed: before.placed });
      if (outcome.action !== 'auto_classify') expect(without.placed).toEqual([]);
      expect(without.status).toBe(without.placed.length > 0 ? 'routed' : 'awaiting_decision');
      placements += without.placed.length;
    }
    expect(neverAsked).not.toHaveBeenCalled();
    expect(placements).toBeGreaterThan(0);
  });
});