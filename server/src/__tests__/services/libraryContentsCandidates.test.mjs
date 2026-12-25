/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, test } from '@jest/globals';
import { createContentsEvaluationCollector, readContentsCandidates } from '../../services/libraryContentsCandidates.mjs';
import { POLICY_NATIVE_INTENT_RUNTIME_STATUS_IDS as RUNTIME } from '../../services/policyNativeIntentRuntimeEvaluator.mjs';

const item = { media_type: 'movie', genres: ['Horror'], keywords: [], original_language: 'en' };
const evaluated = (limits = {}, runtime) => ({
  candidate_diagnostics: { policy_constraints: { failed: false, unknown_count: 0, ...limits } },
  ...(runtime ? { native_intent_runtime: runtime } : {}) });
const native = (statusId, declaredMatch) => ({ statusId, purposeEvidence: { declaredMatch } });
const avoidHorror = { avoid: [{ signal_type: 'genres', operator: 'exclude', values: { exclude: ['Horror'] } }] };

function evaluate(policies, result = { action: 'prompt_select' }) {
  const collector = createContentsEvaluationCollector(item);
  policies.forEach(([evaluation, policy], index) => collector.record({ id: 10 + index, library_id: 1 + index, ...policy }, evaluation));
  return collector.attachTo(result);
}
const read = (policies, result) => readContentsCandidates({ method: 'policy_engine', policyResult: evaluate(policies, result) }, {});

describe('readContentsCandidates', () => {
  test("takes over what each library's own rules say about the title", () => {
    expect(read([
      [evaluated({}, native(RUNTIME.ACTIVE, 'matched'))],
      [evaluated({}, native(RUNTIME.PURPOSE_NOT_MATCHED, 'not_matched'))],
      [evaluated({}, native(RUNTIME.PURPOSE_NOT_MATCHED, 'unknown'))],
      [evaluated({}, native(RUNTIME.NO_PURPOSE))],
      [evaluated()],
    ])).toEqual({ excluded: [], candidates: [{ libraryId: 1, declared: 'match' }, { libraryId: 2, declared: 'conflict' },
      { libraryId: 3, declared: null }, { libraryId: 4, declared: null }, { libraryId: 5, declared: null }] });
  });

  test.each([
    ['without an evaluation', {}, {}, 'not_evaluated'],
    ['with a hard limit that rules the title out', evaluated({ failed: true }), {}, 'hard_limit'],
    ['with declared contents that are not valid', evaluated({}, native(RUNTIME.AUTHORITY_BLOCKED)), {}, 'rules_not_valid'],
    ['with declared contents and a hard limit that cannot be checked', evaluated({ unknown_count: 1 }, native(RUNTIME.HARD_LIMIT_UNKNOWN)), {},
      'hard_limit_unknown'],
    ['with an avoid rule for the title', evaluated({}, native(RUNTIME.NO_PURPOSE)), { policy_intent_contract: avoidHorror }, 'avoid_rule'],
  ])('leaves out a library %s, and says why', (_name, evaluation, policy, reason) => {
    expect(read([[evaluation, policy], [evaluated()]])).toEqual({ candidates: [{ libraryId: 2, declared: null }], excluded: [{ libraryId: 1, reason }] });
  });

  test('a library without declared contents stays when a hard limit cannot be checked, as it does today', () => {
    expect(read([[evaluated({ unknown_count: 1 })]]).candidates).toEqual([{ libraryId: 1, declared: null }]);
  });

  test('a conflict that the comparison of all libraries found counts as a hard limit', () => {
    expect(read([[evaluated()], [evaluated()], [evaluated()]], { action: 'prompt_select', constraintConflicts: [{ policy_id: 10 }],
      languageConflicts: [{ policy_id: 12 }] })).toEqual({ candidates: [{ libraryId: 2, declared: null }],
      excluded: [{ libraryId: 1, reason: 'hard_limit' }, { libraryId: 3, reason: 'hard_limit' }] });
  });

  test('finds the evaluation wherever the decision carries it, also after the result was copied', () => {
    const policyResult = { ...evaluate([[evaluated()]]) };
    const expected = { candidates: [{ libraryId: 1, declared: null }], excluded: [] };
    expect(readContentsCandidates({ policyResult }, {})).toEqual(expected);
    expect(readContentsCandidates({ signalContext: { policyResult } }, {})).toEqual(expected);
    expect(readContentsCandidates({}, { policyResult })).toEqual(expected);
  });

  test('a title that was already known has no candidates, and a failed evaluation leaves them unknown', () => {
    for (const method of ['exact_match', 'manual_correction', 'existing_media', 'source_library']) {
      expect(readContentsCandidates({ method }, {})).toEqual({ unknown: 'known_title' });
    }
    expect(read([], { action: 'auto_classify' })).toEqual({ unknown: 'known_title' });
    expect(readContentsCandidates({ method: 'policy_engine' }, {})).toEqual({ unknown: 'candidates_unknown' });
    expect(readContentsCandidates({ method: 'policy_engine', policyResult: { action: 'prompt_select' } }, {})).toEqual({ unknown: 'candidates_unknown' });
  });

  test('no evaluated library at all gives an empty list', () => {
    expect(read([])).toEqual({ candidates: [], excluded: [] });
  });
});

test('collecting is invisible in the stored result and leaves a frozen or missing result alone', () => {
  const result = { action: 'prompt_select', ranked: [] };
  expect(JSON.stringify(evaluate([[evaluated()]], result))).toBe('{"action":"prompt_select","ranked":[]}');
  expect(Object.keys(result)).toEqual(['action', 'ranked']);
  const frozen = Object.freeze({ action: 'prompt_select' });
  expect(evaluate([[evaluated()]], frozen)).toBe(frozen);
  expect(createContentsEvaluationCollector(item).attachTo(null)).toBeNull();
  const evaluation = evaluated();
  expect(createContentsEvaluationCollector(item).record({}, evaluation)).toBe(evaluation);
});
