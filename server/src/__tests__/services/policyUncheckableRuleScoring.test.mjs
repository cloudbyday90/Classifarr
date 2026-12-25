/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, test } from '@jest/globals';
import { evaluateNativePolicyIntent } from '../../services/policyNativeIntentRuntimeEvaluator.mjs';
import { readNativeIntentContribution } from '../../services/policyNativeIntentContribution.mjs';
import { applySpecializedDestinationIdentityEvidence } from '../../services/policySpecializedDestinationIdentityEvidence.mjs';
import { evaluatePolicy } from '../../services/policyEngineEvaluation.mjs';
import { scorePresets } from '../../services/policyEngineSourceScoring.mjs';
import { projectPolicyCandidateDecision } from '../../services/policyCandidateDecisionProjection.mjs';
import { projectRankedPolicyCandidates } from '../../services/policyCandidateRankingProjection.mjs';
import { purposeMatchFixture } from '../fixtures/purposeMatchEvidenceFixture.mjs';

const MODES = ['best_match', 'average', 'weighted_average', 'require_all'];
const series = { media_type: 'tv', tmdb_id: 42, title: 'Invented', genres: ['Drama'], genre_ids: [18], keywords: ['harbour'] };

const rule = (values, { signal = 'genres', semantics = 'identity', source = 'operator_declared_intent' } = {}) => ({
  intent_role: 'purpose', signal_type: signal, operator: Object.keys(values)[0], values, semantics,
  constraint_mode: 'advisory', source, inference_state: 'inferred' });

function policyWith(purpose, mode, { hints = [], hardLimits = [], auto = 1 } = {}) {
  const { policy } = purposeMatchFixture({ mode });
  Object.assign(policy, { library_media_type: 'tv', auto_classify_threshold: auto, prompt_threshold: 0 });
  Object.assign(policy.policy_intent_contract, { purpose, helpful_hints: hints, hard_limits: hardLimits });
  return policy;
}
function measure(purpose, mode, options) {
  const policy = policyWith(purpose, mode, options);
  const runtime = evaluateNativePolicyIntent(policy, series);
  return { eligible: runtime.eligible, purposeScore: runtime.purposeScore, score: runtime.score,
    contribution: readNativeIntentContribution(runtime, policy, series).score, declaredMatch: runtime.purposeEvidence.declaredMatch };
}
/** The whole path from a policy to the decision, with a strong library profile beside the rules. */
async function decide(policy, item = series, profile = 90) {
  const evaluation = await evaluatePolicy(policy, item, {}, [], { scorePresets, scoreHistory: async () => 0,
    scoreProfileWithDiagnostics: async () => ({ score: profile }), scoreRAGWithDiagnostics: async () => ({ score: 0 }) });
  const direct = projectPolicyCandidateDecision({ ranked: [evaluation] });
  const ranked = projectRankedPolicyCandidates(
    applySpecializedDestinationIdentityEvidence({ evaluations: [evaluation], policies: [policy], item }));
  return { direct, ranked: projectPolicyCandidateDecision({ ranked }) };
}

// A rule about something else that this title neither shows nor contradicts.
const neutral = (weight, source) => rule({ prefer: ['lighthouse'], ...weight }, { signal: 'keywords', semantics: 'compatibility', source });

// Lists that only ask for genres TMDB never gives a series: the one exception.
const unavailable = Object.entries({
  'require_any': [{ require_any: ['Horror', 'Thriller'] }],
  'require_all': [{ require_all: ['Horror', 'Thriller'] }],
  'include': [{ include: ['Horror'] }],
  'require_any as a hint of the content': [{ require_any: ['Horror'] }, { semantics: 'compatibility' }],
  'require_any beside a preference that matches': [{ require_any: ['Horror'], prefer: ['Drama'] }],
  'require_any from a rule of an older policy': [{ require_any: ['Horror'] }, { source: 'migrated_policy' }],
});
// Everything else that cannot be checked gets no exception.
const others = Object.entries({
  'a preference for a genre series do not have': [{ prefer: ['Horror'] }, { semantics: 'compatibility' }],
  'the same preference as an identity': [{ prefer: ['Horror'] }],
  'an unrecognised name': [{ require_any: ['Cosy evenings'] }],
  'an unrecognised name in a list that needs all': [{ require_all: ['Drama', 'Cosy evenings'] }],
  'an unrecognised preference': [{ prefer: ['Cosy evenings'] }, { semantics: 'compatibility' }],
  'an unrecognised name beside an unavailable genre': [{ require_any: ['Horror', 'Cosy evenings'] }],
  'a list that is only partly available': [{ require_all: ['Drama', 'Horror'] }],
  'an unavailable list whose exclusion applies': [{ require_any: ['Horror'], exclude: ['Drama'] }],
});
const companions = [
  rule({ require_all: ['Drama'] }), rule({ require_any: ['Drama'], weight: 3 }), rule({ prefer: ['Drama', 'Comedy'] }),
  rule({ require_any: ['harbour'] }, { signal: 'keywords' }), rule({ require_any: ['Comedy'] }), neutral({}),
];
const companionSets = [[], ...companions.map(one => [one]),
  ...companions.flatMap((one, index) => companions.slice(index + 1).map(two => [one, two]))];
const placements = [];
for (const set of companionSets) for (const mode of MODES) for (const weight of [{}, { weight: 4 }]) {
  for (let position = 0; position <= set.length; position += 1) placements.push({ set, mode, weight, position });
}
const compare = ([values, options]) => placements.map(({ set, mode, weight, position }) => {
  const at = entry => measure(set.toSpliced(position, 0, entry), mode);
  return { mode, rest: set, label: JSON.stringify({ mode, weight, position, rest: set.map(entry => entry.values) }),
    actual: at(rule({ ...values, ...weight }, options)), baseline: at(neutral(weight, options?.source)), alone: measure(set, mode) };
});

describe('a rule that cannot be checked is never better than a neutral one', () => {
  test.each(others)('%s', (_name, definition) => {
    for (const { label, actual, baseline } of compare(definition)) {
      const worse = ['eligible', 'purposeScore', 'score', 'contribution'].filter(key => Number(actual[key]) > Number(baseline[key]));
      expect({ label, worse }).toEqual({ label, worse: [] });
    }
  });

  test.each(unavailable)('a required list series cannot meet only stops counting against the library: %s', (_name, definition) => {
    for (const { label, mode, rest, actual, baseline, alone } of compare(definition)) {
      if (mode === 'require_all' || rest.length === 0) {
        // The other rules decide whether the library is considered; this rule can only lower their score.
        expect({ label, eligible: actual.eligible }).toEqual({ label, eligible: rest.length === 0 || alone.eligible });
        expect(actual.purposeScore).toBeLessThanOrEqual(Math.max(50, alone.purposeScore));
        expect(actual.contribution).toBeLessThanOrEqual(alone.contribution);
        // Only the operator's own rules are reported as matched, and never when one of them was not checked.
        if (!definition[1]?.source) expect(actual.declaredMatch).not.toBe('matched');
      } else {
        const { eligible, purposeScore, score } = baseline;
        expect({ label, ...actual }).toMatchObject({ label, eligible, purposeScore, score });
        expect(actual.contribution).toBeLessThanOrEqual(baseline.contribution);
      }
    }
  });

  test.each(MODES)('a helpful hint has no exception (%s)', (mode) => {
    const purpose = [rule({ require_any: ['Drama'] })];
    const matched = { ...rule({ require_any: ['harbour'] }, { signal: 'keywords' }), intent_role: 'helpful_hint' };
    const boost = hint => measure(purpose, mode, { hints: [matched, { ...hint, intent_role: 'helpful_hint' }] }).score;
    expect(boost(rule({ require_any: ['Horror'] }))).toBeLessThanOrEqual(boost(neutral({})));
  });
});

describe('a library that is only considered because a rule could not be checked', () => {
  const horror = rule({ require_any: ['Horror'] });
  const drama = rule({ require_any: ['Drama'] });
  const held = { action: 'prompt_select', decisionDiagnostics: { requires_manual_review: true } };
  const reasons = decision => decision.top.candidate_diagnostics.suppression_reasons;

  test.each([
    ...MODES.map(mode => [`its only rule, ${mode}`, [horror], mode]),
    ...MODES.map(mode => [`two such rules, ${mode}`, [horror, rule({ require_all: ['Thriller', 'Romance'] })], mode]),
    ['every rule must match, and the other one does', [horror, drama], 'require_all'],
  ])('is never placed automatically: %s', async (_name, purpose, mode) => {
    // Thresholds and profile scores down to the lowest that can still place a title.
    for (const auto of [0, 1, 20, 40]) for (const profile of [5, 30, 90]) {
      const decision = await decide(policyWith(purpose, mode, { auto }), series, profile);
      for (const { action } of Object.values(decision)) expect({ auto, profile, action }).not.toMatchObject({ action: 'auto_classify' });
      expect(reasons(decision.ranked)).toContain('policy_rule_not_checkable');
    }
    expect(await decide(policyWith(purpose, mode))).toMatchObject({ direct: held, ranked: held });
  });

  test.each(['best_match', 'average', 'weighted_average'])('does not hold back a library its other rules support (%s)', async (mode) => {
    const { ranked } = await decide(policyWith([horror, drama], mode));
    expect(ranked.action).toBe('auto_classify');
    expect(reasons(ranked)).toEqual([]);
  });

  test('needs a match from the other rules where there are any', () => {
    for (const mode of MODES) {
      expect(measure([horror, rule({ require_any: ['Comedy'] })], mode).eligible).toBe(false);
      expect(measure([horror, neutral({})], mode).eligible).toBe(false);
    }
  });

  test('is held as well when the rule is a hard limit', async () => {
    const limit = values => ({ signal_type: 'genres', values, constraint_mode: 'strict' });
    const withLimit = values => policyWith([drama], 'best_match', { hardLimits: [limit(values)] });
    expect(await decide(withLimit({ require_any: ['Horror'] }))).toMatchObject({ direct: held, ranked: held });
    expect((await decide(withLimit({ require_any: ['Drama'] }))).ranked.action).toBe('auto_classify');
    expect((await decide(withLimit({ exclude: ['Horror'] }))).ranked.action).toBe('auto_classify');

    const preset = genres => ({ id: 3, library_id: 3, library_media_type: 'tv', auto_classify_threshold: 1, prompt_threshold: 0,
      combination_mode: 'best_match', presets: [{ signals: { genres, keywords: { require_any: ['harbour'], semantics: 'identity' } } }] });
    expect(await decide(preset({ require_any: ['Horror'], strict: true }))).toMatchObject({ direct: held, ranked: held });
    expect((await decide(preset({ require_any: ['Drama'], strict: true }))).ranked.action).toBe('auto_classify');
  });
});
