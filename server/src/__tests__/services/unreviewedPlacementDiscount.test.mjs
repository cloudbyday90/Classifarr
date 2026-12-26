/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, jest, test } from '@jest/globals';
import { readContentsCandidates } from '../../services/libraryContentsCandidates.mjs';
import { buildPolicyCandidateAdjudicationContract } from '../../services/policyCandidateAdjudicationContract.mjs';
import { projectPolicyCandidateDecision } from '../../services/policyCandidateDecisionProjection.mjs';
import { policyDecisionBuilder } from '../../services/policyDecisionBuilder.mjs';
import { policyEngine } from '../../services/policyEngine.mjs';
import { getLivePolicyEvaluationCapture } from '../../services/policyEvaluationCapture.mjs';
import { buildCandidates } from '../../services/policyQuestionBuilderQueries.mjs';
import { readLivePolicyRecoveryReference } from '../../services/policyRecoverySuggestionLiveReference.mjs';
import { mapSearchResults } from '../../services/ragRetrieverQuery.mjs';
import { assessRagEvidenceMatch, scoreRagEvidenceForLibrary } from '../../services/ragEvidenceQualityGate.mjs';
import { createRandom, GENERATED_SETUPS } from '../fixtures/generatedInstallations.mjs';
import { compareScoring, createPolicy, scoreRequest } from '../fixtures/generatedPolicyScoring.mjs';

const REASON = 'unreviewed_automatic_placement';
const similar = (change = {}) => ({ libraryId: 1, libraryName: 'Library 1', title: 'Invented title', status: 'routed', method: 'policy_auto', similarity: 0.8, ...change });
const lowered = match => ({ ...match, unreviewedAutomaticPlacement: true });

describe('one similar title', () => {
  test('counts as little as an untrusted outcome while nobody reviewed its placement', () => {
    const untrusted = assessRagEvidenceMatch(similar({ status: 'awaiting_decision' }));
    expect(assessRagEvidenceMatch(lowered(similar()))).toMatchObject({
      quality_multiplier: untrusted.quality_multiplier, quality_score: untrusted.quality_score, reasons: [REASON], trusted_outcome: false });
    expect(assessRagEvidenceMatch(similar())).toMatchObject({ quality_multiplier: 1, quality_score: 80, reasons: [], trusted_outcome: true });
  });

  test('is lowered once, by the strongest reason', () => {
    const profileDiagnostics = { available: true, final_score: 0 };
    expect(assessRagEvidenceMatch(lowered(similar({ status: 'pending_retry' })), { profileDiagnostics })).toMatchObject({
      quality_multiplier: 0.4, reasons: ['untrusted_outcome', REASON, 'profile_incompatible'] });
    expect(assessRagEvidenceMatch(lowered(similar({ libraryName: null }))).quality_multiplier).toBe(0.25);
  });

  test('gives way to a reviewed one of the same library, and is still reported', () => {
    const { score, diagnostics } = scoreRagEvidenceForLibrary({ libraryId: 1, matches: [lowered(similar({ similarity: 0.95 })), similar({ similarity: 0.75 })] });
    expect(score).toBe(75);
    expect(diagnostics).toMatchObject({ considered_count: 2, eligible_count: 1, reasons: [REASON] });
  });

  test('carries the mark from the search only when the row has it', () => {
    const row = { classification_id: 1, title: 'Invented title', library_id: 1, library_name: 'Library 1', similarity: 0.9, combined_similarity: 0.9 };
    const map = found => mapSearchResults([found], { textWeight: 1, imageWeight: 0, threshold: 0.7, applyThreshold: true }).matches[0];
    const before = map(row);
    for (const value of [false, null]) expect(map({ ...row, [REASON]: value })).toEqual(before);
    expect(map({ ...row, [REASON]: true })).toEqual({ ...before, unreviewedAutomaticPlacement: true });
  });
});

const scoresOf = ranked => new Map(ranked.map(({ library_id: id, score }) => [id, score]));
const placedIn = ({ action, library }) => (action === 'auto_classify' ? library.library_id : null);

/** Lowering may turn a placement into a question. It never places a title that would be asked about, or places it elsewhere. */
function expectNoNewPlacement({ before, after }) {
  if (placedIn(after) !== null) expect(placedIn(after)).toBe(placedIn(before));
}

test.each([1, 2, 50])('lowering raises no score and places nothing new, with %i libraries and any rules', async (libraries) => {
  const random = createRandom(libraries), count = libraries > 2 ? 8 : 150;
  for (let round = 0; round < count; round += 1) {
    const sources = new Map(Array.from({ length: libraries }, (_, index) => [index + 1,
      { pattern: random.chance(0.4) ? random.next() * 95 : 0, history: random.chance(0.4) ? random.next() * 95 : 0, rating: random.chance(0.6) ? random.next() * 100 : 0 }]));
    const policies = [...sources.keys()].map(id => createPolicy(id, 'movie', {
      preset_weight: random.next(), profile_weight: random.next(), pattern_weight: random.next(), rag_weight: random.next(), history_weight: random.next(),
      trust_patterns: random.chance(0.7), trust_rag: random.chance(0.9), trust_history: random.chance(0.7),
      auto_classify_threshold: 40 + random.next() * 55, prompt_threshold: random.next() * 40,
      presets: random.chance(0.5) ? [{ weight: 1, signals: { genres: { require_any: [random.pick(['Drama', 'Comedy'])], weight: 1 } } }] : [] }));
    const matches = Array.from({ length: Math.floor(random.next() * 6) }, () => {
      const id = 1 + Math.floor(random.next() * libraries);
      return similar({ libraryId: id, libraryName: random.chance(0.1) ? null : `Library ${id}`, similarity: 0.01 + random.next() * 0.99,
        status: random.pick(['completed', 'routed', 'verified', 'awaiting_decision', null]) });
    });
    const score = (found, onRanking) => scoreRequest({ metadata: { title: 'Invented title', media_type: 'movie', genres: ['Drama'], certification: 'PG' }, policies, matches: found, onRanking,
      profileOf: id => ({ rating_distribution: { PG: sources.get(id).rating }, genre_distribution: {}, keyword_distribution: {} }),
      scorePatterns: id => sources.get(id).pattern, scoreHistory: id => sources.get(id).history });
    const rankings = [];
    const before = await score(matches);
    const after = await score(matches.map(match => (random.chance(0.5) ? lowered(match) : match)), ranked => rankings.push(ranked));
    expectNoNewPlacement({ before, after });
    if (rankings.length === 0) continue;
    const old = scoresOf(before.ranked), low = scoresOf(rankings[0]);
    expect([...low.keys()].sort()).toEqual([...old.keys()].sort());
    for (const [id, value] of low) expect(value).toBeLessThanOrEqual(old.get(id));
  }
});

test.each(Object.keys(GENERATED_SETUPS))('no title is placed that would be asked about without lowering: %s', async (setup) => {
  const results = await compareScoring(GENERATED_SETUPS[setup](7), { seed: 7, declared: true, requests: 40, unreviewed: 0.5, wrong: 0.1 });
  expect(results.length).toBeGreaterThan(0);
  results.forEach(expectNoNewPlacement);
});

describe('a placement that lowered titles had a part in', () => {
  const metadata = { title: 'Invented title', media_type: 'movie', genres: ['Drama'] };
  const presets = [{ weight: 1, signals: { genres: { require_any: ['Drama'], weight: 1 } } }];
  const FULL = [90.89, 84], LOWERED = [84, 76.16];

  /** Every library asks for the genre of the title. `pattern` is its other score, `similar` how alike its marked title is. */
  const installation = (libraries) => {
    const ids = Object.keys(libraries).map(Number);
    const policies = ids.map(id => createPolicy(id, 'movie', { presets, trust_history: false, auto_classify_threshold: 80 }));
    const matches = ids.filter(id => libraries[id].similar).map(id => lowered(similar({ libraryId: id, libraryName: `Library ${id}`, similarity: libraries[id].similar })));
    return { metadata, policies, matches, scorePatterns: id => libraries[id].pattern };
  };
  const decide = async (setup, change = {}) => {
    const rankings = [];
    const result = await scoreRequest({ ...setup, onRanking: ranked => rankings.push(ranked.map(({ score }) => score)), ...change });
    return { result, rankings };
  };
  const withoutMarks = ({ matches, ...setup }) => ({ ...setup, matches: matches.map(({ unreviewedAutomaticPlacement: _mark, ...match }) => match) });

  test('stands with its lowered score when the full scores name the same library', async () => {
    const setup = installation({ 1: { pattern: 95, similar: 0.95 }, 2: { pattern: 20 } });
    const { result, rankings } = await decide(setup);
    expect(rankings).toHaveLength(2);
    expect(result).toMatchObject({ action: 'auto_classify', library: { library_id: 1 }, confidence: rankings[0][0] });
    expect(rankings[0][0]).toBeLessThan(rankings[1][0]);
  });

  test('becomes exactly the question that is asked without lowering', async () => {
    const setup = installation({ 1: { pattern: 80 }, 2: { pattern: 56, similar: 0.8 } });
    const { result, rankings } = await decide(setup);
    const { result: today } = await decide(withoutMarks(setup));
    expect(rankings).toHaveLength(2);
    expect(today.action).toBe('prompt_select');
    expect({ ...result, ragCache: null }).toEqual({ ...today, ragCache: null });
  });

  test('becomes a question between both libraries when the full scores name another one', async () => {
    const { result, rankings } = await decide(installation({ 1: { pattern: 80 }, 2: { pattern: 70, similar: 0.95 } }));
    expect(rankings).toEqual([LOWERED, FULL]);
    expect(result).toMatchObject({ action: 'prompt_select', confidence: FULL[0], decisionDiagnostics: null,
      ranked: [{ library_id: 2, score: FULL[0] }, { library_id: 1, score: FULL[1] }] });
    expect(result).not.toHaveProperty('library');
  });

  test('offers both libraries even when others score between them', async () => {
    const setup = installation({ 1: { pattern: 80 }, 2: { pattern: 74, similar: 0.95 }, 3: { pattern: 68, similar: 0.95 }, 4: { pattern: 66, similar: 0.95 }, 5: { pattern: 0 } });
    const { result } = await decide(setup);
    expect(result.action).toBe('prompt_select');
    expect(result.ranked.map(({ library_id: id }) => id)).toEqual([2, 3, 1]);
    const libraries = [5, 4, 3, 2, 1].map(id => ({ id, name: `Library ${id}`, media_type: 'movie' }));
    expect(buildCandidates(result, libraries, null, 3).map(({ library }) => library.id)).toEqual([2, 3, 1]);
    expect(buildPolicyCandidateAdjudicationContract({ policyResult: result, libraries, mediaType: 'movie' }).candidates.map(({ libraryId }) => libraryId)).toEqual([2, 3, 1]);
  });

  test.each([
    ['no title is marked', withoutMarks(installation({ 1: { pattern: 80, similar: 0.95 }, 2: { pattern: 20 } })), 'auto_classify'],
    ['the lowered scores ask', installation({ 1: { pattern: 80, similar: 0.95 }, 2: { pattern: 20 } }), 'prompt_confirm'],
  ])('is scored once when %s', async (_name, setup, action) => {
    const { result, rankings } = await decide(setup);
    expect(result.action).toBe(action);
    expect(rankings).toHaveLength(1);
  });

  test('reads every other source once, and leaves the similar titles as they were', async () => {
    const setup = installation({ 1: { pattern: 80 }, 2: { pattern: 70, similar: 0.95 } });
    const matches = Object.freeze(setup.matches.map(Object.freeze));
    const scorePatterns = jest.fn(setup.scorePatterns);
    const { result, rankings } = await decide({ ...setup, matches, scorePatterns });
    expect(rankings).toHaveLength(2);
    expect(scorePatterns).toHaveBeenCalledTimes(2);
    expect(result.ragCache.matches).toBe(matches);
  });

  test.each([
    ['the lowered', { 1: { pattern: 95, similar: 0.95 }, 2: { pattern: 20 } }, 0],
    ['the full', { 1: { pattern: 80 }, 2: { pattern: 70, similar: 0.95 } }, 1],
  ])('is recorded once, with %s scores that decided', async (_name, libraries, deciding) => {
    const setup = installation(libraries), stages = [], counted = [];
    const capture = () => ({ start: jest.fn(), record: jest.fn(), finish: jest.fn(result => result) });
    const hooks = { capturePolicyEvaluation: capture(), captureCandidatePurpose: capture(), captureRecoveryReference: capture() };
    const state = { set stageId(id) { stages.push(id); } };
    const determineAction = (ranked) => { counted.push(ranked); return policyDecisionBuilder.buildPolicyDecision(projectPolicyCandidateDecision({ ranked })); };
    const { result, rankings } = await decide(setup, { ...hooks, determineAction, options: { heldOutSemanticStudyPolicyEvaluationStageState: state } });

    expect(rankings).toHaveLength(2);
    expect(counted.length).toBeLessThanOrEqual(1);
    expect(stages).toEqual(['ranked_policy_decision']);
    for (const { start, record, finish } of Object.values(hooks)) {
      for (const calls of [start, finish]) expect(calls).toHaveBeenCalledTimes(1);
      expect(record).toHaveBeenCalledTimes(setup.policies.length);
      expect(finish.mock.calls[0][0]).toBe(result);
    }
    const recorded = hooks.capturePolicyEvaluation.record.mock.calls.map(([evaluation]) => evaluation);
    expect(recorded.map(({ policy_id: id }) => id)).toEqual(setup.policies.map(({ id }) => id));
    expect(recorded.map(({ score }) => score).sort()).toEqual([...rankings[deciding]].sort());
    expect(hooks.captureRecoveryReference.record.mock.calls).toEqual(setup.policies.map((policy, index) => [policy, recorded[index]]));
  });

  test('leaves one complete record of the evaluation in the running engine', async () => {
    const { policies, matches, scorePatterns } = installation({ 1: { pattern: 80 }, 2: { pattern: 70, similar: 0.95 } });
    const [source, status] = ['compatibility_bridge', 'compatibility_bridge_fallback'];
    const stored = policies.map(policy => ({ ...policy, policy_runtime_authority: { sourceId: source, statusId: status },
      policy_intent_read_trace: { source, status, policy_id: policy.id, intent_version: null } }));
    const item = { ...metadata, tmdb_id: 1 }, stubs = { getActivePolicies: async () => stored, checkAuthoritativeSignals: async () => null, scorePatterns,
      scoreProfileWithDiagnostics: async () => ({ score: 0, diagnostics: null }) };
    for (const [name, stub] of Object.entries(stubs)) jest.spyOn(policyEngine, name).mockImplementation(stub);
    try {
      const result = await policyEngine.evaluateItem(item, { ragCache: { matches, timestamp: 1 }, relatedEvidence: [] });
      expect(result).toMatchObject({ action: 'prompt_select', confidence: FULL[0] });
      expect(readContentsCandidates({ policyResult: result }, item)).toEqual({ excluded: [], candidates: [{ libraryId: 1, declared: null }, { libraryId: 2, declared: null }] });
      const { reasonId, payload } = getLivePolicyEvaluationCapture(result);
      expect([reasonId, payload.candidates.map(({ rawScore }) => rawScore)]).toEqual(['complete', [FULL[1], FULL[0]]]);
      expect(readLivePolicyRecoveryReference(result, item)).not.toBeNull();
    } finally {
      jest.restoreAllMocks();
    }
  });
});
