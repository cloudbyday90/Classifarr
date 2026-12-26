/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import { createMockLogger } from '../helpers/mockFactory.mjs';
import { createIntegrationDatabaseModuleMock } from './setup.mjs';

jest.unstable_mockModule('../../config/database.mjs', () => createIntegrationDatabaseModuleMock());

const { default: db } = await import('../../config/database.mjs');
const { classificationService } = await import('../../services/classification.mjs');
const { clarificationService } = await import('../../services/clarificationService.mjs');
const { classificationAiService } = await import('../../services/classificationAiService.mjs');
const { policyEngine } = await import('../../services/policyEngine.mjs');
const { registerPendingRoutes } = await import('../../routes/classificationRoutePending.mjs');
const { errorHandler } = await import('../../middleware/errorHandler.mjs');

const shelves = {};
let routeToArr, aiClassify, tmdbId = 7_410_000;

beforeAll(async () => {
  for (const mediaType of ['movie', 'tv']) {
    shelves[mediaType] = (await db.query(`INSERT INTO libraries (name, external_id, media_type, is_active, priority)
      SELECT 'Invented ' || $1::text || ' shelf ' || n, 'comparison-' || $1::text || '-' || n, $1::text, true, n
      FROM generate_series(1, 2) n RETURNING *`, [mediaType])).rows.sort((a, b) => a.priority - b.priority);
  }
});

beforeEach(async () => {
  tmdbId += 1;
  await saveProvider('ollama');
  routeToArr = jest.spyOn(classificationService, 'routeToArr').mockResolvedValue({ attempted: true, routed: true });
});

afterEach(async () => {
  jest.restoreAllMocks();
  await saveProvider('none');
});

async function saveProvider(provider) {
  await db.query(`INSERT INTO ai_provider_config (id, primary_provider) VALUES (1, $1)
    ON CONFLICT (id) DO UPDATE SET primary_provider = EXCLUDED.primary_provider`, [provider]);
}

/** Two close libraries, and a local model that clearly picks the second one. */
function compare(mediaType, policy) {
  const libraries = shelves[mediaType], second = libraries[1];
  const ranked = libraries.map((library, index) => ({ policy_id: library.id, library_id: library.id, library_name: library.name,
    score: policy.score - index, auto_classify_threshold: 85, prompt_threshold: 60 }));
  jest.spyOn(policyEngine, 'evaluateItem').mockResolvedValue({ action: policy.action, confidence: policy.score,
    decisionDiagnostics: policy.diagnostics ?? null, ranked });
  aiClassify = jest.spyOn(classificationAiService, 'aiClassify').mockResolvedValue({ library: second, format: 'confident', confidence: 99,
    ai_authority: { version: 'ai.provider_authority.v1', providerId: 'ollama', model: 'test:latest', effectiveMode: 'proposal',
      isFallback: false, downgraded: false, sideEffects: { canRoute: false } } });
  return second;
}

function http() {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = { id: 1, username: 'operator', role: 'admin' }; next(); });
  registerPendingRoutes(app, { db, clarificationService, classificationService, logger: createMockLogger() });
  app.use(errorHandler);
  return request(app);
}

const closeScores = { action: 'prompt_select', score: 88 };
const weakOverlap = { action: 'manual', score: 45,
  diagnostics: { requires_manual_review: true, reason_code: 'weak_evidence_overlap' } };

describe('a comparison of close libraries', () => {
  test.each([['movie', closeScores], ['tv', closeScores], ['movie', weakOverlap], ['tv', weakOverlap]])(
    'asks the operator about a %s and sends it only after they answer: %j', async (mediaType, policy) => {
      const second = compare(mediaType, policy);

      const result = await classificationService.classify({ media_type: mediaType, tmdb_id: tmdbId,
        title: `Invented ${tmdbId}`, year: 2020, overview: 'Synthetic overview.', genres: ['Drama'] });

      expect(aiClassify).toHaveBeenCalledTimes(1);
      expect(aiClassify.mock.calls[0][3]).toMatchObject({ mode: 'adjudicate' });
      expect(result).toMatchObject({ method: 'policy_candidate_adjudication', routingOutcome: { shouldRoute: false } });
      expect(routeToArr).not.toHaveBeenCalled();
      const { rows: [saved] } = await db.query('SELECT * FROM classification_history WHERE id = $1', [result.classification_id]);
      expect(saved).toMatchObject({ status: 'awaiting_decision', library_id: null, method: 'policy_candidate_adjudication' });

      const client = http();
      const item = (await client.get('/pending').expect(200)).body.items.find(row => String(row.id) === String(saved.id));
      expect(JSON.stringify(item.policy_question)).toContain(second.name);
      await client.post(`/pending/${saved.id}/resolve`).send({ contract_version: item.policy_question_answer.version,
        contract_fingerprint: item.policy_question_answer.fingerprint, action_id: 'confirm_destination',
        destination_library_id: second.id }).expect(200);

      expect(routeToArr).toHaveBeenCalledTimes(1);
      expect(routeToArr.mock.calls[0][1]).toMatchObject({ id: second.id });
    });
});
