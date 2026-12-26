/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, test } from '@jest/globals';
import { CONTENTS_DECISION_BASIS_IDS } from '../../services/contentsPlacementIds.mjs';
import { POLICY_SIDE_IDS, combinePlacementDecision, decideKnownTitle, listPossibleLibraries } from '../../services/placementDecisionCombiner.mjs';
import { QUESTION_REASON_IDS } from '../../services/placementQuestionReason.mjs';
import { createRandom } from '../fixtures/generatedInstallations.mjs';
import { contentsAnswer, noAnswer, placementEntry, tieRule } from '../fixtures/placementCombination.mjs';
import { NOT_SEPARABLE, contentsRecord, learnedAbout, learnedAboutPair } from '../fixtures/placementQuestion.mjs';

const RUNS = 50_000;
/** Enough of them where every example needs a comparison of its own. */
const SOME = 3000;
const EXCLUSIONS = ['hard_limit', 'hard_limit_unknown', 'avoid_rule', 'rules_not_valid', 'not_evaluated'];

/** Any situation that a title can be in, and some that it can't, such as a leader that is no candidate. */
function situation(random) {
  const count = random.pick([1, 2, 2, 3, 3, 5]), libraryIds = Array.from({ length: count }, (_, index) => index + 1);
  const excluded = [], candidates = [];
  for (const libraryId of libraryIds) {
    if (random.chance(0.25)) excluded.push({ libraryId, reason: random.pick(EXCLUSIONS) });
    else candidates.push({ libraryId, declared: random.pick([null, null, null, 'match', 'conflict']) });
  }
  const kind = random.pick([...Object.values(POLICY_SIDE_IDS), POLICY_SIDE_IDS.AUTOMATIC, POLICY_SIDE_IDS.ASKS, POLICY_SIDE_IDS.ASKS]);
  const isKnown = random.chance(0.95);
  const policy = { kind, libraryId: random.pick(libraryIds), candidates: isKnown ? candidates : null, excluded: isKnown ? excluded : null,
    uncheckedLibraryIds: libraryIds.filter(() => random.chance(0.05)), canBeMoved: random.chance(0.9) };

  const isShared = count > 1 && random.chance(0.3), leader = random.pick(isShared ? [45, 50, 55, 60] : [60, 84.9, 85, 92, 96, 99, 100]);
  const second = isShared ? Math.min(leader, random.pick([24, 30, 40, 45])) : (100 - leader) / Math.max(1, count - 1);
  const rest = (100 - leader - second) / Math.max(1, count - 2);
  const record = contentsRecord({ shares: libraryIds.map((_, index) => [leader, second][index] ?? rest),
    declared: libraryIds.map(id => candidates.find(({ libraryId }) => libraryId === id)?.declared ?? null), items: libraryIds.map(() => (random.chance(0.95) ? 200 : 12)),
    ...(random.chance(0.05) ? { failed: ['rating'] } : {}), status: random.chance(0.95) ? 'scored' : 'too_little_evidence' });
  // Only a candidate is compared. One that was left out can be the other library of a pair.
  if (random.chance(0.5) && candidates.length > 0) {
    for (const field of ['ranking', 'candidates']) record.result[field] = record.result[field].filter(({ libraryId }) => candidates.some(entry => entry.libraryId === libraryId));
    if (record.result.candidates.length === 0) record.result.candidates = record.result.ranking = [{ ...contentsRecord().result.candidates[0], libraryId: candidates[0].libraryId }];
  }
  const thresholds = new Map(libraryIds.filter(() => random.chance(0.95)).map(id => [id, random.pick([70, 85, 85, 90, 98])]));
  const learned = random.pick([learnedAbout(count), learnedAbout(count), learnedAbout(count), learnedAbout(count, NOT_SEPARABLE), null,
    ...[85, 85, 90, null].map(level => learnedAboutPair(count, level))]);
  const contents = random.pick([null, noAnswer(), ...Array.from({ length: 6 }, () => contentsAnswer(record, { learned }))]);

  const rule = () => tieRule(random.pick(['always', 'by_request_quality', 'by_request_quality']), { chosenLibraryId: random.pick([1, 2]) });
  const tieRules = random.pick([[], [rule()], [rule()], [rule()], [tieRule('always', { libraryIds: [1, 3] })], [tieRule('always', { libraryIds: [1, 3] }), rule()], null]);
  const placementState = new Map(libraryIds.flatMap((id) => {
    const state = random.pick(['off', 'in_use', 'in_use', 'in_use', 'not_in_use', 'unknown']);
    const pair = id < 3 && tieRules?.length !== 0 ? { withLibraryId: 3 - id } : null;
    return state === 'off' ? [] : [[id, { enabled: true, state, neededShare: random.pick([85, 90, 95, 98, null]), pair }]];
  }));
  return { policy, contents, placementState, thresholds, possibleLibraryIds: listPossibleLibraries({ libraries: libraryIds.map(id => ({ id })), ...policy }),
    tieRules, requestQuality: random.pick(['4k', 'standard', 'unknown', null]) };
}

/** The library that a rule for the libraries 1 and 2 sends the request to. */
function ruledLibrary({ tieRules, requestQuality }) {
  const rule = tieRules?.find(({ libraryIds }) => String(libraryIds) === '1,2');
  if (!rule) return null;
  return { always: rule.chosenLibraryId, '4k': rule.chosenLibraryId, standard: 3 - rule.chosenLibraryId }[rule.rule === 'always' ? 'always' : requestQuality] ?? null;
}

describe('for any title', () => {
  const all = (() => {
    const random = createRandom(20261227);
    return Array.from({ length: RUNS }, () => {
      const input = situation(random), before = structuredClone(input);
      return { input, before, decided: combinePlacementDecision(input) };
    });
  })();
  const actions = action => all.filter(({ decided }) => decided.action === action);
  const placements = actions('place_from_contents');
  const isInUse = ({ placementState }, id) => placementState.get(id)?.state === 'in_use';

  test('the examples reach every outcome', () => {
    const seen = new Set(all.map(({ decided }) => decided.basis));
    expect([...seen].sort()).toEqual(Object.values(CONTENTS_DECISION_BASIS_IDS).sort());
    for (const action of ['keep_policy', 'place_from_contents', 'ask']) expect(actions(action).length).toBeGreaterThan(100);
  });

  test('without any switch nothing changes', () => {
    for (const { input } of all.slice(0, SOME)) {
      expect(combinePlacementDecision({ ...input, placementState: new Map() })).toMatchObject({ action: 'keep_policy', libraryId: null, method: null });
    }
  });

  test('a title is placed only in a candidate whose own switch is on', () => {
    for (const { input, decided } of placements) {
      expect(input.policy.candidates.map(({ libraryId }) => libraryId)).toContain(decided.libraryId);
      expect(input.placementState.get(decided.libraryId)).toMatchObject({ enabled: true });
      expect(input.placementState.get(decided.libraryId).state).not.toBe('unknown');
      expect(input.policy.uncheckedLibraryIds).not.toContain(decided.libraryId);
      expect(input.policy.canBeMoved).toBe(true);
    }
  });

  test('a title is placed for its contents only with a strong match that reaches every threshold, in a library that is in use', () => {
    const byContents = placements.filter(({ decided }) => decided.method === 'library_contents');
    expect(byContents.length).toBeGreaterThan(100);
    for (const { input: { contents, thresholds, placementState }, input, decided } of byContents) {
      expect(contents).toMatchObject({ status: 'strong', libraryId: decided.libraryId });
      expect(isInUse(input, decided.libraryId)).toBe(true);
      const needed = Math.max(85, thresholds.get(decided.libraryId), placementState.get(decided.libraryId).neededShare);
      expect(contents.score).toBeGreaterThanOrEqual(needed);
      expect(decided.confidence).toBe(Math.floor(contents.score * 100) / 100);
    }
  });

  test('a title without a choice is placed only when nothing else could take it', () => {
    const only = placements.filter(({ decided }) => decided.method === 'only_possible_library');
    expect(only.length).toBeGreaterThan(50);
    for (const { input: { possibleLibraryIds }, decided } of only) expect([possibleLibraryIds, decided.confidence]).toEqual([[decided.libraryId], 100]);
    expect(new Set(placements.map(({ decided }) => decided.method))).toEqual(new Set(['library_contents', 'only_possible_library', 'library_tie_rule']));
  });

  test('a rule places a title only within its pair, in the library that it chooses, when both hold enough of it together', () => {
    const byRule = placements.filter(({ decided }) => decided.method === 'library_tie_rule');
    expect(byRule.length).toBeGreaterThan(100);
    for (const { input: { policy, contents, thresholds, placementState }, input, decided } of byRule) {
      expect(decided).toMatchObject({ basis: 'tie_rule', libraryId: ruledLibrary(input) });
      expect(contents.knowledge.separablePairs.get('1:2')).toBe(false);
      const [first, second, ...others] = contents.result.candidates;
      expect([first.libraryId, second.libraryId]).toEqual([1, 2]);
      expect(isInUse(input, decided.libraryId)).toBe(true);
      const level = contents.knowledge.pairLevels[0].levels.find(({ titles, agreed }) => titles === agreed).level;
      expect(first.score + second.score).toBeGreaterThanOrEqual(Math.max(level, thresholds.get(decided.libraryId), placementState.get(decided.libraryId).neededShare));
      expect(decided.confidence).toBe(Math.floor((first.score + second.score) * 100) / 100);
      expect(Math.min(first.itemCount, second.itemCount)).toBeGreaterThanOrEqual(30);
      expect(others.some(({ itemCount, score }) => itemCount < 30 && score >= 5)).toBe(false);
      expect(contents.result).toMatchObject({ status: 'scored', failed: [] });
      expect(policy.candidates.filter(({ libraryId, declared }) => libraryId > 2 && declared === 'match')).toEqual([]);
      if (policy.kind === POLICY_SIDE_IDS.AUTOMATIC) expect([1, 2]).toContain(policy.libraryId);
    }
  });

  test('a title that a rule sends to another library is never placed by its share', () => {
    const byContents = placements.filter(({ input, decided }) => decided.method === 'library_contents' && input.contents.knowledge.separablePairs.get('1:2') === false &&
      decided.libraryId < 3);
    expect(byContents.length).toBeGreaterThan(0);
    for (const { input, decided } of byContents) {
      if (input.tieRules?.some(({ libraryIds }) => String(libraryIds) === '1,2')) expect(ruledLibrary(input)).toBe(decided.libraryId);
      expect(input.tieRules).not.toBeNull();
    }
  });

  test('without a rule for the two libraries that lead, everything is as without any rule', () => {
    const isAboutPair = ({ libraryIds }) => String(libraryIds) === '1,2';
    for (const { input, decided } of all.filter(({ input: { tieRules } }) => tieRules !== null && !tieRules.some(isAboutPair)).slice(0, SOME)) {
      expect(combinePlacementDecision({ ...input, tieRules: [], requestQuality: null })).toEqual(decided);
    }
  });

  test('a stop, a known title and a threshold that nobody could read never become a placement', () => {
    const actionsFor = (...kinds) => new Set(all.filter(({ input }) => kinds.includes(input.policy.kind)).map(({ decided }) => decided.action));
    expect([...actionsFor(POLICY_SIDE_IDS.STOP, POLICY_SIDE_IDS.KNOWN)]).toEqual(['keep_policy']);
    expect([...actionsFor(POLICY_SIDE_IDS.THRESHOLD_UNKNOWN)].sort()).toEqual(['ask', 'keep_policy']);
  });

  test('a title is never placed elsewhere than current scoring places it, except by a rule in the other library of its pair', () => {
    for (const { input: { policy }, decided } of placements) {
      if (policy.kind !== POLICY_SIDE_IDS.AUTOMATIC || decided.libraryId === policy.libraryId) continue;
      expect(decided.method).toBe('library_tie_rule');
      expect([policy.libraryId, decided.libraryId].sort()).toEqual([1, 2]);
    }
  });

  test('current scoring places a title in a library in use only when nothing else could take it', () => {
    const kept = actions('keep_policy').filter(({ input }) => input.policy.kind === POLICY_SIDE_IDS.AUTOMATIC && input.placementState.has(input.policy.libraryId) &&
      input.placementState.get(input.policy.libraryId).state !== 'not_in_use');
    expect(kept.length).toBeGreaterThan(10);
    for (const { decided } of kept) expect(decided.basis).toBe('only_possible_library');
  });

  test('a question has a reason, and concerns a library whose switch is on or cannot be read', () => {
    for (const { input: { contents, placementState }, decided } of actions('ask').slice(0, SOME)) {
      expect(Object.values(QUESTION_REASON_IDS)).toContain(decided.reason);
      expect(decided).toMatchObject({ method: null, confidence: null, libraryId: expect.any(Number) });
      expect([decided.libraryId, decided.otherLibraryId, contents?.libraryId].some(id => placementState.has(id))).toBe(true);
    }
  });

  test('the same situation gives the same answer, and is not changed by it', () => {
    for (const { input, before, decided } of all.slice(0, SOME)) {
      expect(input).toEqual(before);
      expect(combinePlacementDecision(before)).toEqual(decided);
    }
  });
});

describe('a rule between two libraries that hold the same', () => {
  const pair = { withLibraryId: 0 };
  const inUse = (neededShare = 85) => placementEntry('in_use', { neededShare, pair });
  /** A title that belongs to the libraries 1 and 2 together with 95 of 100. */
  const input = ({ record = {}, learned = learnedAboutPair(3), policy = {}, states = {}, thresholds = {}, ...change } = {}) => ({
    policy: { kind: POLICY_SIDE_IDS.ASKS, libraryId: 1, candidates: [1, 2, 3].map(libraryId => ({ libraryId, declared: null })), excluded: [],
      uncheckedLibraryIds: [], canBeMoved: true, ...policy },
    contents: contentsAnswer(contentsRecord({ shares: [55, 40, 5], ...record }), { learned }), possibleLibraryIds: [1, 2, 3],
    placementState: new Map(Object.entries({ 1: inUse(), 2: inUse(), 3: inUse(), ...states }).filter(([, entry]) => entry).map(([id, entry]) => [Number(id), entry])),
    thresholds: new Map(Object.entries({ 1: 85, 2: 85, 3: 85, ...thresholds }).filter(([, value]) => value).map(([id, value]) => [Number(id), value])),
    tieRules: [tieRule('by_request_quality')], requestQuality: '4k', ...change });
  const decide = change => combinePlacementDecision(input(change));
  const automatic = libraryId => ({ kind: POLICY_SIDE_IDS.AUTOMATIC, libraryId });
  const place = libraryId => ({ action: 'place_from_contents', basis: 'tie_rule', method: 'library_tie_rule', confidence: 95, reason: 'library_tie_rule', libraryId });

  test.each([
    ['always', '4k', 2], ['always', 'standard', 2], ['always', 'unknown', 2], ['always', null, 2],
    ['by_request_quality', '4k', 2], ['by_request_quality', 'standard', 1],
  ])('%s, for a request of the quality %s, places it in library %i, whichever of the two current scoring chose', (rule, requestQuality, libraryId) => {
    for (const policy of [{}, { libraryId: 3 }, { libraryId: null }, automatic(1), automatic(2)]) {
      expect(decide({ policy, tieRules: [tieRule(rule)], requestQuality })).toMatchObject(place(libraryId));
    }
  });

  test('the library that receives it is the one whose switch counts', () => {
    expect(decide({ states: { 1: undefined } })).toMatchObject(place(2));
    expect(decide({ states: { 2: undefined }, requestQuality: 'standard' })).toMatchObject(place(1));
    expect(decide({ states: { 1: undefined }, policy: automatic(1) })).toMatchObject(place(2));
  });

  const evidenceForThird = () => {
    const record = contentsRecord({ shares: [55, 40, 5] });
    record.result.candidates[2].contributions = { genres: 9, rating: null, neighborMax: 9, neighborShare: 9 };
    return { candidates: record.result.candidates };
  };
  const otherPair = learnedAbout(3);
  otherPair.separablePairs.set('1:3', false);
  /** Each is the title from above without one of the conditions. */
  test.each([
    ['another library is second', { learned: { ...otherPair, pairLevels: [{ libraryIds: [1, 3], levels: learnedAboutPair(3).pairLevels[0].levels }] },
      tieRules: [tieRule('by_request_quality', { libraryIds: [1, 3] })] }],
    ['the two can be told apart by now', { learned: { ...learnedAboutPair(3), separablePairs: learnedAbout(3).separablePairs } }],
    ['nobody knows whether they can be told apart', { learned: { ...learnedAboutPair(3), separablePairs: new Map() } }],
    ['there is too little evidence', { record: { status: 'too_little_evidence' } }],
    ['a source did not answer', { record: { failed: ['rating'] } }],
    ['the first library is too small', { record: { items: [12] } }],
    ['the second library is too small', { record: { items: [200, 12] } }],
    ['a third library is too small to compare with', { record: { items: [200, 200, 12] } }],
    ['the evidence favours a third library', { record: evidenceForThird() }],
    ['both together hold less than 85', { record: { shares: [50, 34.9, 15.1] } }],
    ['both together hold less than their level', { learned: learnedAboutPair(3, 98) }],
    ['they have no level', { learned: learnedAboutPair(3, null) }],
    ['both together hold less than the automatic threshold of the library that would receive it', { thresholds: { 2: 96 } }],
    ['that threshold could not be read', { thresholds: { 2: undefined } }],
    ['both together hold less than that library needs', { states: { 2: inUse(96) } }],
    ['a rule for a third library matches', { policy: { candidates: [{ libraryId: 1, declared: null }, { libraryId: 2, declared: null }, { libraryId: 3, declared: 'match' }] },
      record: { declared: [null, null, 'match'] } }],
    ['the rule of that library does not match the title', { policy: { candidates: [{ libraryId: 1, declared: null }, { libraryId: 2, declared: 'conflict' }, { libraryId: 3, declared: null }] } }],
    ['the switch of that library is off', { states: { 2: undefined } }],
    ['that library is switched on and not in use', { states: { 2: placementEntry('not_in_use', { pair }) } }],
    ['the request does not say its quality', { requestQuality: 'unknown' }],
    ['the title says nothing about its request', { requestQuality: null }],
    ['there is no rule', { tieRules: [] }],
    ['the rules could not be read', { tieRules: null }],
  ])('leads to a question when %s', (_name, change) => {
    for (const libraryId of [1, 2]) {
      const wanted = combinePlacementDecision({ ...input(change), policy: { ...input(change).policy, libraryId } });
      expect(wanted.action).not.toBe('place_from_contents');
    }
    // Where current scoring would place it in a library that is in use, nothing confirms that.
    expect(decide({ ...change, policy: { ...change.policy, ...automatic(1) } })).toMatchObject({ action: 'ask', reason: expect.any(String) });
  });

  test('never stands against current scoring, which would place it in a third library', () => {
    const third = { policy: automatic(3) };
    expect(decide({ ...third, states: { 3: undefined } })).toMatchObject({ action: 'ask', basis: 'sources_disagree', reason: 'sources_disagree', libraryId: 3, otherLibraryId: 2 });
    expect(decide({ ...third, states: { 3: undefined }, requestQuality: 'unknown' })).toMatchObject({ action: 'ask', reason: 'sources_disagree', otherLibraryId: 1 });
    const candidates = [{ libraryId: 1, declared: null }, { libraryId: 2, declared: null }, { libraryId: 3, declared: 'match' }];
    expect(decide({ policy: { ...automatic(3), candidates }, states: { 3: undefined } })).toMatchObject({ action: 'ask', reason: 'declared_vs_observed', libraryId: 2, otherLibraryId: 3 });
    // The pair would not have received the title, so it says nothing against the third library, which is not in use.
    expect(decide({ ...third, states: { 3: undefined, 2: undefined } })).toMatchObject({ action: 'keep_policy' });
  });

  test('leaves a title alone that current scoring places in a library that is not in use, when the rule does not decide', () => {
    for (const change of [{ requestQuality: 'unknown' }, { record: { shares: [50, 30, 20] } }, { tieRules: [] }]) {
      expect(decide({ ...change, policy: automatic(1), states: { 1: undefined } })).toMatchObject({ action: 'keep_policy' });
    }
  });

  test('names what is missing and both libraries, the one that the rule chooses first', () => {
    const asked = { action: 'ask', basis: 'tie_rule', reason: 'not_separable' };
    expect(decide({ states: { 2: undefined } })).toMatchObject({ ...asked, libraryId: 2, otherLibraryId: 1, detail: null });
    expect(decide({ requestQuality: 'unknown' })).toMatchObject({ ...asked, libraryId: 1, otherLibraryId: 2, detail: 'quality_unknown' });
    expect(decide({ tieRules: null })).toMatchObject({ ...asked, reason: 'source_failed', libraryId: 1, otherLibraryId: 2, detail: 'tie_rules_not_read' });
  });

  test('a series without a TVDB ID and a library with an unchecked rule are asked about', () => {
    expect(decide({ policy: { canBeMoved: false } })).toMatchObject({ action: 'ask', reason: 'not_strong_enough', detail: 'no_tvdb_id', libraryId: 2 });
    expect(decide({ policy: { uncheckedLibraryIds: [2] } })).toMatchObject({ action: 'ask', reason: 'not_strong_enough', detail: 'rule_not_checked', libraryId: 2 });
  });

  test('comes after the only possible library', () => {
    const only = { possibleLibraryIds: [1], contents: null };
    expect(decide(only)).toMatchObject({ action: 'place_from_contents', method: 'only_possible_library', libraryId: 1 });
  });

  describe('of which the other one was left out for this title', () => {
    // Library 1 leads alone, because library 2, which holds the same, is no candidate.
    const alone = change => {
      const given = input({ policy: { candidates: [{ libraryId: 1, declared: null }, { libraryId: 3, declared: null }], excluded: [{ libraryId: 2, reason: 'hard_limit' }] },
        possibleLibraryIds: [1, 3], ...change });
      const record = contentsRecord({ shares: [96, 0, 4] });
      for (const field of ['ranking', 'candidates']) record.result[field] = record.result[field].filter(({ libraryId }) => libraryId !== 2);
      return { ...given, contents: contentsAnswer(record, { learned: learnedAboutPair(3) }) };
    };
    test.each([
      ['4k', { action: 'ask', basis: 'tie_rule', reason: 'not_separable', libraryId: 1, otherLibraryId: 2, detail: 'ruled_library_excluded' }],
      ['unknown', { action: 'ask', basis: 'tie_rule', reason: 'not_separable', libraryId: 1, otherLibraryId: 2, detail: 'quality_unknown' }],
      ['standard', { action: 'place_from_contents', method: 'library_contents', libraryId: 1, confidence: 96 }],
    ])('a request of the quality %s', (requestQuality, expected) => {
      for (const kind of [POLICY_SIDE_IDS.ASKS, POLICY_SIDE_IDS.AUTOMATIC]) {
        const given = alone({ requestQuality });
        expect(combinePlacementDecision({ ...given, policy: { ...given.policy, kind } })).toMatchObject(expected);
      }
    });

    test('rules that could not be read', () => {
      expect(combinePlacementDecision(alone({ tieRules: null }))).toMatchObject({ action: 'ask', reason: 'source_failed', detail: 'tie_rules_not_read' });
    });
  });
});

describe('a request for 4K of a title that is known', () => {
  const pairOf = (change = {}) => ({ libraryIds: [1, 2], notSeparable: true, rule: { rule: 'by_request_quality', chosenLibraryId: 2 }, ...change });
  const decide = change => decideKnownTitle({ knownIds: [1], holderIds: [1], pairs: [pairOf()], isOn: () => true, canBeMoved: true,
    ruleAnswers: new Map([[2, 'allowed'], [3, 'allowed']]), ...change });
  const placed = { action: 'place_from_contents', basis: 'tie_rule', method: 'library_tie_rule', libraryId: 2, confidence: 100 };

  test('goes to the library for 4K', () => {
    expect(decide()).toMatchObject(placed);
    // No test has to show anything about the two, and a third library that holds the title changes nothing.
    expect(decide({ pairs: [pairOf({ notSeparable: null })] })).toMatchObject(placed);
    expect(decide({ knownIds: [1, 3], holderIds: [1, 3] })).toMatchObject(placed);
    expect(decide({ holderIds: [] })).toMatchObject(placed);
  });

  test.each([
    ['its library for 4K holds it already', { holderIds: [1, 2] }],
    ['only the library for 4K holds it', { knownIds: [2], holderIds: [2] }],
    ['another library holds it', { knownIds: [3], holderIds: [3] }],
    ['the switch is off', { isOn: () => false }],
    ['there is no rule', { pairs: [pairOf({ rule: null })] }],
    ['the rule sends every title to one library', { pairs: [pairOf({ rule: { rule: 'always', chosenLibraryId: 2 } })] }],
    ['the rule is no longer needed', { pairs: [pairOf({ notSeparable: false })] }],
    ['two rules name different libraries', { pairs: [pairOf(), pairOf({ libraryIds: [1, 3], rule: { rule: 'by_request_quality', chosenLibraryId: 3 } })] }],
  ])('stays as it is when %s', (_name, change) => { expect(decide(change)).toBeNull(); });

  test('is asked about when a rule of the library for 4K keeps it out, or could not be checked', () => {
    expect(decide({ ruleAnswers: new Map([[2, 'excluded']]) })).toMatchObject({ action: 'ask', basis: 'tie_rule', reason: 'not_separable', libraryId: 1, otherLibraryId: 2,
      detail: 'ruled_library_excluded' });
    for (const ruleAnswers of [new Map([[2, 'not_checked']]), new Map()]) {
      expect(decide({ ruleAnswers })).toMatchObject({ action: 'ask', basis: 'tie_rule', reason: 'not_strong_enough', libraryId: 2, detail: 'rule_not_checked' });
    }
  });

  test('is asked about when it could not be moved afterwards', () => {
    expect(decide({ canBeMoved: false })).toMatchObject({ action: 'ask', reason: 'not_strong_enough', detail: 'no_tvdb_id', libraryId: 2 });
  });
});

describe('which libraries can take a title', () => {
  const libraries = [1, 2, 3].map(id => ({ id }));
  test('is not known without an answer for each of them', () => {
    expect(listPossibleLibraries({ libraries, candidates: null, excluded: null })).toBeNull();
    expect(listPossibleLibraries({ libraries, candidates: [{ libraryId: 1 }], excluded: [{ libraryId: 2, reason: 'hard_limit' }] })).toBeNull();
    expect(listPossibleLibraries({ libraries, candidates: [{ libraryId: 1 }], excluded: [{ libraryId: 2, reason: 'hard_limit' }, { libraryId: 3, reason: 'hard_limit' }] })).toEqual([1]);
  });
});
