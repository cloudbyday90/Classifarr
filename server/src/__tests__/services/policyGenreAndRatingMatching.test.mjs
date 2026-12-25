/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, test } from '@jest/globals';
import { evaluateSignalConstraint } from '../../services/policyConstraintSemantics.mjs';
import { evaluateNativePolicyIntent } from '../../services/policyNativeIntentRuntimeEvaluator.mjs';
import { applySpecializedDestinationIdentityEvidence } from '../../services/policySpecializedDestinationIdentityEvidence.mjs';
import { evaluatePolicy } from '../../services/policyEngineEvaluation.mjs';
import { scorePresets } from '../../services/policyEngineSourceScoring.mjs';
import { projectPolicyCandidateDecision } from '../../services/policyCandidateDecisionProjection.mjs';
import { isComparablePolicyCandidate } from '../../services/policyInferredPurposeAdmission.mjs';
import { needsOperatorDecision } from '../../services/policyCandidateViability.mjs';
import { purposeMatchFixture } from '../fixtures/purposeMatchEvidenceFixture.mjs';

const film = changes => ({ media_type: 'movie', tmdb_id: 42, title: 'Invented', genres: ['Drama'], genre_ids: [18], ...changes });
const series = changes => film({ media_type: 'tv', ...changes });
const hard = (signalType, config, item) => {
  const { outcome, reason_code } = evaluateSignalConstraint(signalType, { ...config, strict: true }, item);
  return [outcome, reason_code];
};

describe('hard age-rating limits', () => {
  const upToTeen = { mode: 'max', max: 'PG-13' };
  const noAdults = { mode: 'exclude', exclude: ['R', 'NC-17'] };
  const family = { mode: 'include', include: ['G', 'PG'] };

  test.each([
    ['PG-13', undefined, 'pass'], ['R', undefined, 'fail'], ['12', 'DE', 'pass'], ['16', 'DE', 'fail'],
    ['L', 'BR', 'pass'], ['18', 'BR', 'fail'], ['12A', 'GB', 'pass'], ['gb/18', undefined, 'fail'],
  ])('a US maximum reads %s from %s as %s', (certification, certification_country, outcome) => {
    expect(hard('certifications', upToTeen, film({ certification, certification_country }))[0]).toBe(outcome);
  });

  test('a US film maximum also holds for US television ratings', () => {
    expect(hard('certifications', upToTeen, series({ certification: 'TV-G' }))[0]).toBe('pass');
    expect(hard('certifications', upToTeen, series({ certification: 'TV-MA' }))).toEqual(['fail', 'certification_above_max']);
  });

  test.each(['NR', 'Unrated', 'IIB', 'something else'])('an unreadable rating %j passes no hard limit', (certification) => {
    for (const limit of [upToTeen, noAdults, family]) {
      expect(hard('certifications', limit, film({ certification }))).toEqual(['unknown', 'certification_unresolved']);
    }
  });

  test.each([
    [film, '18', 'DE', ['R', 'NC-17', '16'], 'fail'],
    [film, '18', 'DE', ['16', 'NC-17', 'R'], 'fail'],
    [film, '18', 'DE', ['PG-13', 'TV-MA'], 'fail'],
    [series, '18', 'DE', ['R', '16', 'NC-17'], 'fail'],
    [film, '12', 'DE', ['R', 'NC-17', '16'], 'pass'],
    [film, 'R', 'US', ['NC-17', '17'], 'fail'], [film, 'R', 'US', ['NC-17', '16'], 'unknown'],
    [film, 'R', 'US', ['NC-17', 'mystery rating'], 'unknown'],
    // A list that names both US systems judges a US title by the title's own system.
    [film, 'NC-17', 'US', ['R', 'TV-MA'], 'pass'], [film, 'R', 'US', ['NC-17', 'TV-MA'], 'pass'],
    [film, 'PG-13', 'US', ['R', 'NC-17', 'TV-14', 'TV-MA'], 'pass'],
    [series, 'TV-14', 'US', ['R', 'TV-MA'], 'pass'], [series, 'TV-14', 'US', ['R', 'NC-17', 'TV-MA'], 'pass'],
    [series, 'TV-MA', 'US', ['TV-14', 'R'], 'pass'], [series, 'TV-MA', 'US', ['TV-14', 'PG-13'], 'pass'],
    // A list that names only the other US system is weighed by age.
    [film, 'TV-MA', 'US', ['R', 'NC-17'], 'fail'], [series, 'TV-MA', 'US', ['R', 'NC-17'], 'fail'],
    [film, '18', 'DE', ['16'], 'pass'],
  ])('%p rated %s (%s) against a mixed exclusion %j: %s', (title, certification, certification_country, exclude, outcome) => {
    const reason = { fail: 'certification_excluded', unknown: 'certification_unresolved', pass: null }[outcome];
    expect(hard('certifications', { mode: 'exclude', exclude }, title({ certification, certification_country }))).toEqual([outcome, reason]);
  });

  test.each([
    [film, '6', 'DE', ['G', 'PG', '0'], 'pass'],
    [film, '16', 'DE', ['G', 'PG', '12'], 'fail'],
    [film, '15', 'GB', ['PG-13', '12'], 'unknown'],
    [film, 'R', 'US', ['PG-13', '16'], 'unknown'], [film, 'R', 'US', ['PG-13', '12'], 'fail'],
    [series, 'TV-MA', 'US', ['TV-14', 'PG-13'], 'fail'], [series, 'TV-MA', 'US', ['TV-14', 'R'], 'fail'],
    [film, 'TV-MA', 'US', ['R', 'NC-17'], 'pass'],
    [series, 'TV-PG', 'US', ['TV-G', 'mystery rating'], 'unknown'],
  ])('%p rated %s (%s) against a mixed list of allowed ratings %j: %s', (title, certification, certification_country, include, outcome) => {
    const reason = { fail: 'certification_include_mismatch', unknown: 'certification_unresolved', pass: null }[outcome];
    expect(hard('certifications', { mode: 'include', include }, title({ certification, certification_country }))).toEqual([outcome, reason]);
  });

  test('a missing rating keeps its own reason, and an unreadable limit is never waved through', () => {
    expect(hard('certifications', upToTeen, film())).toEqual(['unknown', 'certification_missing']);
    expect(hard('certifications', { mode: 'max', max: 'mystery' }, film({ certification: 'R' }))[0]).toBe('unknown');
  });

  test('an operator who allows unrated titles still gets them', () => {
    const allowed = { mode: 'include', include: ['PG', 'NR'] };
    expect(hard('certifications', allowed, film({ certification: 'NR' }))[0]).toBe('pass');
    expect(hard('certifications', { mode: 'include', include: [] }, film({ certification: 'NR' }))[0]).toBe('pass');
  });
});

describe('hard genre limits', () => {
  test('compares by TMDB ID in any language', () => {
    const item = film({ genres: ['Horreur'], genre_ids: [27] });
    expect(hard('genres', { require_any: ['Horror'] }, item)[0]).toBe('pass');
    expect(hard('genres', { exclude: ['Terror'] }, item)).toEqual(['fail', 'genres_excluded']);
    expect(hard('genres', { require_any: ['Komödie'] }, item)).toEqual(['fail', 'genres_require_any_mismatch']);
  });

  test('a combined series genre meets a requirement but leaves an exclusion undecided', () => {
    const item = series({ genres: ['Sci-Fi & Fantasy'], genre_ids: [10765] });
    expect(hard('genres', { require_any: ['Science Fiction'] }, item)[0]).toBe('pass');
    expect(hard('genres', { exclude: ['Science Fiction'] }, item)).toEqual(['unknown', 'genres_unresolved']);
    expect(hard('genres', { exclude: ['War'] }, item)[0]).toBe('pass');
  });

  test('a required list that series cannot meet at all does not apply', () => {
    for (const config of [{ require_any: ['Horror', 'Thriller'] }, { require_all: ['Horror', 'Thriller'] },
      { require_any: ['Horror'], require_all: ['Drama'] }, { require_any: ['Horror'], exclude: ['Comedy'] }]) {
      expect(hard('genres', config, series())).toEqual(['not_applicable', 'genres_not_checkable']);
    }
    expect(hard('genres', { require_any: ['Horror'], require_all: ['Comedy'] }, series())[0]).toBe('fail');
    expect(hard('genres', { require_any: ['Horror'], exclude: ['Drama'] }, series())).toEqual(['fail', 'genres_excluded']);
  });

  test('a list that series can meet in part is never read as met', () => {
    expect(hard('genres', { require_all: ['Horror', 'Drama'] }, series())).toEqual(['unknown', 'genres_unresolved']);
    expect(hard('genres', { require_all: ['Horror', 'Crime'] }, series())[0]).toBe('fail');
    expect(hard('genres', { require_any: ['Horror', 'Crime'] }, series())[0]).toBe('fail');
    expect(hard('genres', { require_any: ['Horror', 'Drama'] }, series())[0]).toBe('pass');
  });

  test('a required name nobody recognises is unknown, unless the title carries it', () => {
    for (const title of [film, series]) {
      expect(hard('genres', { require_any: ['Cosy evenings'] }, title())).toEqual(['unknown', 'genres_unresolved']);
      expect(hard('genres', { require_all: ['Cosy evenings'] }, title())).toEqual(['unknown', 'genres_unresolved']);
      expect(hard('genres', { require_all: ['Cosy evenings', 'Drama'] }, title())[0]).toBe('unknown');
      expect(hard('genres', { require_any: ['Cosy evenings'] }, title({ genres: ['cosy evenings'], genre_ids: undefined }))[0]).toBe('pass');
      // A readable genre in the same list still decides.
      expect(hard('genres', { require_any: ['Cosy evenings', 'Drama'] }, title())[0]).toBe('pass');
      expect(hard('genres', { require_any: ['Cosy evenings', 'Comedy'] }, title())[0]).toBe('fail');
      expect(hard('genres', { require_all: ['Cosy evenings', 'Comedy'] }, title())[0]).toBe('fail');
    }
    expect(hard('genres', { require_any: ['Cosy evenings', 'Horror'] }, series())[0]).toBe('unknown');
  });

  test('an excluded name nobody recognises is unknown only when the genres of the title are not all known', () => {
    for (const exclude of [['Cosy evenings'], ['Cosy evenings', 'Comedy'], ['Horror']]) {
      expect(hard('genres', { exclude }, series())).toEqual(['pass', null]);
      expect(hard('genres', { exclude }, series({ genres: ['Dramat'], genre_ids: [18] }))[0]).toBe('pass');
      expect(hard('genres', { exclude }, series({ genres: ['Drama', 'Eigenes Genre'], genre_ids: undefined })))
        .toEqual(['unknown', 'genres_unresolved']);
      expect(hard('genres', { exclude }, series({ genres: [], genre_ids: [] }))).toEqual(['unknown', 'genres_missing']);
    }
    expect(hard('genres', { exclude: ['Cosy evenings'] }, film({ genres: ['Cosy Evenings'], genre_ids: undefined })))
      .toEqual(['fail', 'genres_excluded']);
  });

  test('genres that are missing or unreadable are unknown', () => {
    expect(hard('genres', { require_any: ['Drama'] }, film({ genres: [], genre_ids: [] }))).toEqual(['unknown', 'genres_missing']);
    expect(hard('genres', { exclude: ['Drama'] }, { media_type: 'movie', genres: ['Eigenes Genre'] }))
      .toEqual(['unknown', 'genres_unresolved']);
  });
});

const deps = scores => ({ scorePresets, scoreProfileWithDiagnostics: async () => ({ score: scores.profile ?? 0 }),
  scoreRAGWithDiagnostics: async () => ({ score: 0 }), scoreHistory: async () => 0 });
const rule = (signal_type, operator, terms, semantics = 'identity') => ({ intent_role: 'purpose', signal_type, operator,
  values: { [operator]: terms }, semantics, constraint_mode: 'advisory', source: 'operator_declared_intent', inference_state: 'inferred' });
function nativePolicy({ id = 14, mediaType = 'movie', purpose, hardLimits = [], avoid = [], mode = 'best_match' }) {
  const { policy } = purposeMatchFixture({ mode });
  Object.assign(policy, { id, library_id: id, library_media_type: mediaType, auto_classify_threshold: 70, prompt_threshold: 40 });
  Object.assign(policy.policy_intent_contract, { policy_id: id, library_id: id, purpose, hard_limits: hardLimits, avoid });
  return policy;
}
async function decide(policies, item, scores = {}) {
  const evaluations = (await Promise.all(policies.map(policy => evaluatePolicy(policy, item, {}, [], deps(scores)))))
    .filter(isComparablePolicyCandidate);
  const candidates = applySpecializedDestinationIdentityEvidence({ evaluations, policies, item });
  return projectPolicyCandidateDecision({ ranked: candidates.sort((a, b) => b.score - a.score) });
}

describe('library purpose', () => {
  test('a purpose in one language places a title described in another', async () => {
    const policy = nativePolicy({ purpose: [rule('genres', 'require_any', ['Horror'])] });
    expect((await decide([policy], film({ genres: ['Terror'], genre_ids: [27] }))).action).toBe('auto_classify');
    expect((await decide([policy], film())).action).toBe('manual');
  });

  test('a purpose no series can meet does not exclude the library, and never places a title by itself', async () => {
    const policy = nativePolicy({ mediaType: 'tv', purpose: [rule('genres', 'require_any', ['Horror', 'Thriller'])] });
    const runtime = evaluateNativePolicyIntent(policy, series());
    expect(runtime).toMatchObject({ statusId: 'native_intent_runtime_active', eligible: true, score: 0, purposeScore: 50,
      purposeEvidence: { declaredMatch: 'not_evaluated' } });
    const decision = await decide([policy], series(), { profile: 90 });
    expect(decision.top.library_id).toBe(14);
    expect(decision).toMatchObject({ action: 'prompt_select', decisionDiagnostics: { requires_manual_review: true } });
  });

  test.each([['best_match', 80], ['average', 65], ['weighted_average', 65], ['require_all', 65]])(
    'the rules that can be checked still decide (%s)', (mode, purposeScore) => {
    const purpose = [rule('genres', 'require_any', ['Horror']), rule('keywords', 'require_any', ['haunted house'])];
    const policy = nativePolicy({ mediaType: 'tv', purpose, mode });
    expect(evaluateNativePolicyIntent(policy, series({ keywords: ['haunted house'] }))).toMatchObject({ eligible: true, purposeScore });
    expect(evaluateNativePolicyIntent(policy, series({ keywords: ['cooking'] })))
      .toMatchObject({ eligible: false, statusId: 'native_intent_runtime_purpose_not_matched' });
  });

  test.each([
    ['needs an unavailable genre as well', rule('genres', 'require_all', ['Horror', 'Drama']), 50],
    ['prefers an unavailable genre', rule('genres', 'prefer', ['Horror'], 'compatibility'), 50],
    ['asks for a name nobody recognises', rule('genres', 'require_any', ['Cosy evenings']), 0],
    ['needs a name nobody recognises as well', rule('genres', 'require_all', ['Cosy evenings', 'Drama']), 0],
  ])('a rule that %s does not admit the title', async (_name, purpose, purposeScore) => {
    const policy = nativePolicy({ mediaType: 'tv', purpose: [purpose] });
    expect(evaluateNativePolicyIntent(policy, series())).toMatchObject({ eligible: false, purposeScore });
    expect(await decide([policy], series(), { profile: 90 })).toMatchObject({ action: 'manual', ranked: [] });
  });

  test('a name nobody recognises still fits a title that carries it', () => {
    const policy = nativePolicy({ mediaType: 'tv', purpose: [rule('genres', 'require_any', ['Cosy evenings'])] });
    expect(evaluateNativePolicyIntent(policy, series({ genres: ['Cosy Evenings'] }))).toMatchObject({ eligible: true, purposeScore: 80 });
  });

  test('two spellings of one genre are shared evidence, not two unique signals', async () => {
    const policies = [nativePolicy({ id: 14, purpose: [rule('genres', 'require_any', ['Sci-Fi'])] }),
      nativePolicy({ id: 15, purpose: [rule('genres', 'require_any', ['Ciencia ficción'])] })];
    const item = film({ genres: ['Science Fiction'], genre_ids: [878] });
    const { ranked } = await decide(policies, item);
    expect(ranked.map(entry => entry.candidate_diagnostics.identity_evidence.status_id))
      .toEqual(['broad_compatibility_overlap', 'broad_compatibility_overlap']);
  });

  test('a combined series genre does not separate the libraries for its parts', async () => {
    const policies = [nativePolicy({ id: 14, mediaType: 'tv', purpose: [rule('genres', 'require_any', ['Science Fiction'])] }),
      nativePolicy({ id: 15, mediaType: 'tv', purpose: [rule('genres', 'require_any', ['Fantasy'])] })];
    const { action, ranked } = await decide(policies, series({ genres: ['Sci-Fi & Fantasy'], genre_ids: [10765] }));
    expect(action).toBe('manual');
    expect(ranked.map(entry => entry.candidate_diagnostics.identity_evidence.unique_signal_count)).toEqual([0, 0]);
  });
});

describe('a hard limit that cannot be checked', () => {
  const limit = { signal_type: 'certifications', values: { mode: 'max', max: 'PG' }, constraint_mode: 'strict' };
  const purpose = [rule('genres', 'require_any', ['Drama'])];

  test('keeps the title out of a library with its own rules', () => {
    const policy = nativePolicy({ purpose, hardLimits: [limit] });
    const statusFor = item => evaluateNativePolicyIntent(policy, item).statusId;
    expect(statusFor(film({ certification: 'NR' }))).toBe('native_intent_runtime_hard_limit_unknown');
    expect(statusFor(film({ certification: 'R' }))).toBe('native_intent_runtime_hard_limit_failed');
    expect(statusFor(film({ certification: '6', certification_country: 'DE' }))).toBe('native_intent_runtime_active');
  });

  test('an avoid rule with an unknown answer adds no penalty', () => {
    const avoid = [{ signal_type: 'certifications', operator: 'exclude', values: { mode: 'exclude', exclude: ['R'] } }];
    const penaltyFor = item => evaluateNativePolicyIntent(nativePolicy({ purpose, avoid }), item).avoidPenalty;
    expect(penaltyFor(film({ certification: 'NR' }))).toBe(0);
    expect(penaltyFor(film({ certification: 'R' }))).toBe(15);
  });

  const presetPolicy = (strict = true) => ({ id: 3, library_id: 3, library_media_type: 'movie',
    auto_classify_threshold: 60, prompt_threshold: 30, combination_mode: 'best_match', presets: [{ signals: {
      genres: { require_any: ['Drama'], semantics: 'identity' }, certifications: { mode: 'max', max: 'PG', strict } } }] });

  test.each(['NR', undefined])('makes a preset library ask first when the rating is %j', async (certification) => {
    const decision = await decide([presetPolicy()], film({ certification }));
    expect(decision).toMatchObject({ action: 'prompt_select', decisionDiagnostics: { requires_manual_review: true } });
    expect(needsOperatorDecision(decision.top.candidate_diagnostics)).toBe(true);
    expect((await decide([presetPolicy()], film({ certification: 'PG' }))).action).toBe('auto_classify');
  });

  test('holds even with a very low automatic threshold', () => {
    const candidate = suppression_reasons => ({ policy_id: 3, library_id: 3, score: 30, auto_classify_threshold: 20,
      prompt_threshold: 10, candidate_diagnostics: { primary_viability: 'identity_evidence',
        primary_anchor_eligible: suppression_reasons.length === 0, suppression_reasons } });
    expect(projectPolicyCandidateDecision({ ranked: [candidate(['policy_constraint_unknown'])] }))
      .toMatchObject({ action: 'prompt_select', decisionDiagnostics: { requires_manual_review: true } });
    expect(projectPolicyCandidateDecision({ ranked: [candidate([])] }).action).toBe('auto_classify');
  });

  test('a preference does not hold a title back', async () => {
    const decision = await decide([presetPolicy(false)], film({ certification: 'NR' }));
    expect(decision.action).toBe('auto_classify');
    expect(needsOperatorDecision(decision.top.candidate_diagnostics)).toBe(false);
  });
});