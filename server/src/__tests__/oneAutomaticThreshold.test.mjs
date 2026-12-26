/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, jest, test } from '@jest/globals';
import { decidePlacementBefore } from './fixtures/placementDecisionBefore.mjs';
import { buildPolicyRecheckCandidate, resolveSecondLookConfidence } from '../services/classificationRagLoopServiceShared.mjs';
import { ClassificationService } from '../services/classificationServiceCore.mjs';
import { issueRememberedPlacementReceipt } from '../services/rememberedPlacementReceipt.mjs';

const metadata = { title: 'Invented Title', tmdb_id: 4101, media_type: 'movie' };
const PATHS = [true, false].flatMap(isQueued => [true, false].map(hasAiProvider => ({ isQueued, hasAiProvider })));

/** An installation with one policy threshold, one value in Settings, and an AI provider or none. */
function createDatabase({ policy, settings, hasAiProvider }) {
  const answer = (sql) => {
    if (sql.includes('automatic_placement_resumed_at')) return [{ corrected: 0, placements: 0, resumed_at: null }];
    if (sql.includes('ai_provider_config')) return [{ primary_provider: hasAiProvider ? 'openai' : 'none', ollama_fallback_enabled: false }];
    if (sql.includes('library_policies')) return [{ library_id: 6, auto_classify_threshold: policy, prompt_threshold: 0, setting_value: settings }];
    if (sql.includes('policy_auto_classify_threshold')) return [{ setting_value: settings }];
    throw new Error(`A placement does not depend on this: ${sql}`);
  };
  return { query: jest.fn(async sql => ({ rows: answer(sql) })) };
}

/** What the policy engine says about library 6, with its own score there when it has one. */
const scored = ({ method = 'policy_auto', confidence, score = confidence, policy = 85, ...others }) => ({
  library: { id: 6 }, confidence, method,
  policyResult: { action: method === 'policy_auto' ? 'auto_classify' : 'route', library: { library_id: 6 },
    ranked: [{ library_id: 6, score, auto_classify_threshold: policy, prompt_threshold: 0 }] }, ...others });

async function decide(db, result, { isQueued }) {
  const admit = jest.fn(async () => {}), send = jest.fn(async () => ({ attempted: true, routed: true }));
  const service = Object.assign(Object.create(ClassificationService.prototype), { db, routeToArr: send,
    ensureDecisionQuestion: async () => {}, logger: { debug: () => {}, warn: () => {} } });
  const { shouldRoute, reason } = await service.routeClassificationResult(null, metadata, { ...result }, false, isQueued ? admit : undefined);
  expect(send).toHaveBeenCalledTimes(shouldRoute ? 1 : 0);
  expect(admit).toHaveBeenCalledTimes(shouldRoute && isQueued ? 1 : 0);
  return shouldRoute ? 'placed' : reason;
}

describe('the same titles are asked about on every path', () => {
  test.each([
    ['policy_auto', 85, '90', 85, 85, 'below_automatic_threshold'],
    ['policy_auto', 85, '90', 90, 90, 'placed'],
    ['signal_calculation', 85, '90', 89, 89, 'below_automatic_threshold'],
    ['signal_calculation', 85, '90', 90, 90, 'placed'],
    ['policy_auto', 80, '85', 82, 82, 'below_automatic_threshold'],
    ['policy_auto', 85, '70', 85, 85, 'placed'],
    ['signal_calculation', 85, '70', 78, 78, 'below_automatic_threshold'],
    ['policy_auto', 85, '85', 95, 80, 'below_automatic_threshold'],
    ['policy_auto', 60, '60', 65, 65, 'low_confidence'],
    ['policy_auto', 60, '60', 90, 65, 'below_automatic_threshold'],
    ['policy_auto', 85, 'high', 100, 100, 'automatic_threshold_unknown'],
    ['policy_auto', null, '85', 100, 100, 'automatic_threshold_unknown'],
    ['rag_improved', 85, '85', 100, 100, 'threshold_not_met'],
    ['a_later_method', 0, '1', 100, 100, 'threshold_not_met'],
  ])('%s, policy %j, Settings %j, confidence %d, own score %d: %s', async (method, policy, settings, confidence, score, expected) => {
    for (const path of PATHS) {
      expect(await decide(createDatabase({ policy, settings, ...path }), scored({ method, confidence, score, policy }), path)).toBe(expected);
    }
  });

  const recovered = { provider_recovery: { mode: 'review_required' } }, advised = { ai_authority: { sideEffects: { canRoute: false } } };
  test.each([['provider_recovery_required', recovered], ['ai_authority_advisory', advised]])(
    'a score that is high enough does not lift %s', async (expected, marks) => {
      const path = { isQueued: false, hasAiProvider: true };
      expect(await decide(createDatabase({ policy: 85, settings: '85', ...path }), scored({ confidence: 100, method: 'signal_calculation', ...marks }), path)).toBe(expected);
    });
});

describe('what an operator or a media server already decided has no score to compare', () => {
  const authoritative = { library: { id: 6 }, confidence: 100, method: 'policy_auto',
    policyResult: { action: 'auto_classify', method: 'authoritative_source_library', library: { library_id: 6 }, ranked: [{ library_id: 6 }] } };
  const remembered = issueRememberedPlacementReceipt({ library: { id: 6 }, confidence: 100, method: 'exact_match' }, metadata);

  test.each([
    ['a title from a media-server library that is assigned to it', authoritative, 'policy_auto', true],
    ['a title that the operator placed before', remembered, 'remembered_placement', true],
    ['a title that is already there', { library: { id: 6 }, confidence: 100, method: 'existing_media' }, 'already_in_library', false],
  ])('%s', async (_name, result, reason, isSent) => {
    for (const [policy, settings] of [[95, '100'], [null, null]]) {
      const db = createDatabase({ policy, settings });
      const service = Object.assign(Object.create(ClassificationService.prototype), { db, logger: { debug: () => {}, warn: () => {} } });
      expect(await service.decideAutoRoute({ metadata, result, requireAllConfirmations: false })).toEqual({ shouldRoute: isSent, reason });
      expect(db.query.mock.calls.filter(([sql]) => sql.includes('policy_auto_classify_threshold'))).toEqual([]);
    }
  });
});

describe('compared with how it was decided before', () => {
  const POLICIES = [0, 60, 70, 80, 85, 90, 95, null], SETTINGS = ['1', '60', '70', '85', '90', '95', '100', null, 'high'];
  const CONFIDENCES = [65, 69.9, 70, 78, 84.9, 85, 90, 95, 100];
  const METHODS = ['policy_auto', 'signal_calculation', 'rag_improved'];

  async function compare({ policies, settings, scoresOf = confidence => [confidence], isPossible = () => true }) {
    const outcomes = [];
    for (const policy of policies) for (const setting of settings) for (const path of PATHS) {
      const db = createDatabase({ policy, settings: setting, ...path });
      for (const confidence of CONFIDENCES) for (const score of scoresOf(confidence)) for (const method of METHODS) {
        if (!isPossible({ method, score, policy })) continue;
        const result = scored({ method, confidence, score, policy });
        const before = await decidePlacementBefore(db, { metadata, result, isQueued: path.isQueued, hadAiProvider: path.hasAiProvider });
        const after = await decide(db, result, path);
        outcomes.push({ policy, setting, ...path, confidence, score, method, before: before.shouldRoute, after: after === 'placed' });
      }
    }
    return outcomes;
  }

  test('a title is placed exactly when it reaches the higher threshold, and never when it was asked about before', async () => {
    const outcomes = await compare({ policies: POLICIES, settings: SETTINGS, scoresOf: confidence => [confidence, 80, 60] });
    const isEnough = ({ policy, setting, confidence, score, method }) => method !== 'rag_improved' && policy !== null && Number(setting) >= 1
      && Math.min(confidence, score) >= Math.max(70, policy, Number(setting));

    expect(outcomes.filter(outcome => outcome.after !== isEnough(outcome))).toEqual([]);
    expect(outcomes.filter(({ before, after }) => after && !before)).toEqual([]);
    expect(outcomes.some(({ after }) => after)).toBe(true);
    expect(outcomes.some(({ before, after }) => before && !after)).toBe(true);
  });

  // The policy engine places by itself only what reaches the policy, and only its own scores are compared here.
  const isPossible = ({ method, score, policy }) => method === 'signal_calculation' || (method === 'policy_auto' && score >= policy);
  test.each([['both as installed', [85], ['85']], ['Settings below the policy', [85, 90], ['70', '85']]])(
    'nothing changes with %s', async (_name, policies, settings) => {
      const outcomes = await compare({ policies, settings, isPossible });
      expect(outcomes.filter(({ before, after }) => before !== after)).toEqual([]);
      expect(outcomes.some(({ after }) => after)).toBe(true);
    });
});

describe('a second look that names another library', () => {
  const libraries = [{ id: 5, name: 'First' }, { id: 6, name: 'Second' }];
  const firstLook = { library: libraries[0], confidence: 96, method: 'policy_recheck' };

  test('is not placed with the confidence that the first look had in the first library', async () => {
    const { policyResult } = scored({ confidence: 82, policy: 80 });
    const candidate = buildPolicyRecheckCandidate({ baselineResult: firstLook, libraries, policyResult: { ...policyResult, confidence: 82 } });
    expect(candidate).toMatchObject({ library: libraries[1], method: 'policy_auto', confidence: 82 });
    for (const path of PATHS) {
      expect(await decide(createDatabase({ policy: 80, settings: '85', ...path }), candidate, path)).toBe('below_automatic_threshold');
    }
  });

  test.each([
    ['another library', libraries[1], 60, 60], ['the same library', libraries[0], 60, 96], ['the same library, with more', { id: '5' }, 98, 98],
    ['a library that cannot be told apart', null, 60, 60], ['another library, without any score', libraries[1], undefined, 0],
  ])('has for %s only what speaks for it', (_name, library, confidence, expected) => {
    expect(resolveSecondLookConfidence({ baselineResult: firstLook, library, confidence })).toBe(expected);
  });
});
