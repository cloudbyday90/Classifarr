/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { afterEach, beforeAll, beforeEach, expect, jest, test } from '@jest/globals';
import { createPolicyEngineIntegrationFixture } from '../setup/createPolicyEngineIntegrationFixture.mjs';
import { createIntegrationDatabaseModuleMock } from './setup.mjs';

jest.unstable_mockModule('../../config/database.mjs', () => createIntegrationDatabaseModuleMock());
const analyze = jest.fn();
jest.unstable_mockModule('../../services/contentTypeAnalyzer.mjs', () => ({
  contentTypeAnalyzer: { analyze, forBatch: async () => analyze }, createContentTypeAnalyzer: () => ({ analyze }),
}));

const { default: db } = await import('../../config/database.mjs');
const { classificationService } = await import('../../services/classification.mjs');
const { CONTENT_CATEGORY_DEFINITIONS } = await import('../../services/contentCategoryDefinitions.mjs');

const detected = strength => {
  const detections = CONTENT_CATEGORY_DEFINITIONS.map(({ type, suggestedLabels }) => ({
    type, strength, evidence: [{ kind: 'keyword', value: type }], suggestedLabels }));
  return { analyzed: true, status: 'detected', detections, definitionsVersion: 1,
    bestMatch: { type: detections[0].type, strength, confidence: strength === 'strong' ? 90 : 60, reasoning: [], suggestedLabels: [] } };
};
const ANSWERS = {
  'switched off': { analyzed: false, status: 'disabled' },
  'nothing found': { analyzed: true, status: 'none', detections: [], bestMatch: null, definitionsVersion: 1 },
  'a failed evaluation': { analyzed: false, status: 'error', error: 'synthetic outage' },
  'every category, strongly': detected('strong'),
  'every category, weakly': detected('supporting'),
};
const PROMPT_SWITCH = 'content_categories_in_ai_prompts';
let fixture, routeToArr, tmdbId = 8_420_000;

beforeAll(async () => {
  fixture = await createPolicyEngineIntegrationFixture(db, {
    libraryName: 'Invented Shelf', libraryExternalIdPrefix: 'category-routing', presetKeyPrefix: 'category_routing',
    presetSignals: { genres: { require_all: ['Action'], weight: 2 }, keywords: { require_any: ['chase'], weight: 1 } },
    policyValues: { trust_patterns: false, trust_rag: false, trust_history: false,
      preset_weight: 1, pattern_weight: 0, rag_weight: 0, history_weight: 0 },
    presetLinkWeight: 2,
  });
});
beforeEach(() => {
  routeToArr = jest.spyOn(classificationService, 'routeToArr').mockResolvedValue({ attempted: true, routed: true });
});
afterEach(async () => {
  jest.restoreAllMocks();
  await db.query('DELETE FROM settings WHERE key = $1', [PROMPT_SWITCH]);
});

async function outcomeOf(title, answer, inPrompts) {
  tmdbId += 1;
  routeToArr.mockClear();
  analyze.mockReset().mockResolvedValue(answer);
  await db.query(`INSERT INTO settings (key, value) VALUES ($1, $2)
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [PROMPT_SWITCH, String(inPrompts)]);

  const result = await classificationService.classify({ media_type: 'movie', tmdb_id: tmdbId, year: 2020, overview: 'Synthetic overview.', ...title });
  expect(analyze).toHaveBeenCalledTimes(1);
  expect(result.bestMatch).toEqual(answer.bestMatch);
  expect(result.contentCategories).toEqual(answer.detections?.map(({ type, strength }) => ({ type, strength })));
  const { rows: [saved] } = await db.query(`SELECT status, method, library_id, confidence, reason, pending_reason,
    policy_question - 'generated_at' AS policy_question,
    metadata->'contentAnalysis'->>'status' AS category_status FROM classification_history WHERE id = $1`, [result.classification_id]);
  const { category_status: categoryStatus, ...decision } = saved;
  return { categoryStatus, decision: { ...decision, routing: result.routingOutcome, sentTo: routeToArr.mock.calls.map(([, library]) => library.id) } };
}

test.each([
  ['placed automatically', { title: 'An Invented Pursuit', genres: ['Action'], keywords: ['chase'] }, decision => {
    expect(decision).toMatchObject({ method: 'policy_auto', status: 'routed', library_id: fixture.libraryId, sentTo: [fixture.libraryId] });
  }],
  ['put to the operator', { title: 'An Invented Afternoon', genres: ['Romance'], keywords: ['letters'] }, decision => {
    expect(decision).toMatchObject({ status: 'awaiting_decision', sentTo: [] });
  }],
])('a request that is %s has the same outcome whatever the categories say', async (_outcome, title, check) => {
  const { decision: expected } = await outcomeOf(title, ANSWERS['switched off'], false);
  check(expected);
  for (const [name, answer] of Object.entries(ANSWERS)) {
    for (const inPrompts of [false, true]) {
      const { decision, categoryStatus } = await outcomeOf(title, answer, inPrompts);
      expect({ name, inPrompts, decision }).toEqual({ name, inPrompts, decision: expected });
      expect(categoryStatus).toBe(answer.status === 'disabled' ? null : answer.status);
    }
  }
});