/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, test } from '@jest/globals';
import {
  assessLibraryPair, assessStrongMatch, countAtLevels, findVerifiedLevel, findWeaknesses, libraryPairKey,
} from '../../services/libraryContentsStrength.mjs';

const nothing = { genres: null, studio: null, rating: null, keywords: null, language: null, decade: null, category: null, neighborMax: null, neighborShare: null };
const candidate = (libraryId, score, contributions, change = {}) => (
  { libraryId, score, itemCount: 100, declared: null, contributions: { ...nothing, ...contributions }, ...change });
const leader = candidate(1, 96, { genres: 1, keywords: 1, neighborMax: 2.4, neighborShare: 0.8 });
const runnerUp = candidate(2, 3, { genres: -0.5, keywords: 0.2, neighborMax: 1.8, neighborShare: 0.2 });
const third = candidate(3, 1, { neighborMax: 0, neighborShare: 0 });
const result = (candidates = [leader, runnerUp, third], change = {}) => (
  { status: 'scored', failed: [], candidates, ranking: candidates.map(({ libraryId, score, declared }) => ({ libraryId, score, declared })), ...change });
const learned = { verifiedLevels: new Map([[1, 90]]), separablePairs: new Map([['1:2', true], ['1:3', true]]) };
const reasons = (value, change = {}) => assessStrongMatch(value, { ...learned, ...change }).reasons;

describe('a strong match', () => {
  test('meets every condition', () => {
    expect(assessStrongMatch(result(), learned)).toEqual({ strong: true, reasons: [], libraryId: 1, score: 96, verifiedLevel: 90 });
  });

  test.each([
    ['a single candidate', result([leader]), 'one_candidate'],
    ['too little evidence', result(undefined, { status: 'too_little_evidence' }), 'too_little_evidence'],
    ['a source that failed', result(undefined, { failed: ['similar_titles'] }), 'source_failed'],
    ['a leader with few titles', result([{ ...leader, itemCount: 29 }, runnerUp]), 'small_library'],
    ['a small library with a share of the score', result([{ ...leader, score: 93 }, { ...runnerUp, itemCount: 29, score: 5 }]), 'small_competitor'],
    ['fields that favour the other library', result([{ ...leader, contributions: { ...leader.contributions, genres: -2 } }, runnerUp]), 'evidence_disagrees'],
    ['similar titles that favour the other library', result([{ ...leader, contributions: { ...leader.contributions, neighborMax: 0.5 } }, runnerUp]), 'evidence_disagrees'],
  ])('is not reached with %s', (_, value, reason) => {
    expect(findWeaknesses(value)).toEqual([reason]);
    expect(reasons(value)).toEqual([reason]);
  });

  test('needs the floor and the level this library was verified at', () => {
    const at = score => result([{ ...leader, score }, runnerUp]);
    expect(reasons(at(89.9))).toEqual(['below_verified_level']);
    expect(reasons(at(90))).toEqual([]);
    expect(reasons(at(84.9), { verifiedLevels: new Map([[1, 85]]) })).toEqual(['below_floor', 'below_verified_level']);
    expect(reasons(at(96), { verifiedLevels: new Map([[2, 85]]) })).toEqual(['no_verified_level']);
  });

  test("needs the operator's own threshold as well", () => {
    expect(reasons(result(), { automaticThresholds: new Map([[1, 97]]) })).toEqual(['below_operator_threshold']);
    expect(reasons(result(), { automaticThresholds: new Map([[1, 96], [2, 100]]) })).toEqual([]);
  });

  test('without similar titles needs two fields in favour', () => {
    const alone = (libraryId, score, contributions) => candidate(libraryId, score, contributions);
    expect(reasons(result([alone(1, 96, { genres: 1, keywords: 1 }), alone(2, 4, { genres: 0.5 })]))).toEqual([]);
    expect(reasons(result([alone(1, 96, { genres: 3, keywords: 1 }), alone(2, 4, { keywords: 1 })]))).toEqual(['evidence_disagrees']);
  });

  test('needs a runner-up that was shown to be separable', () => {
    expect(reasons(result(), { separablePairs: new Map([['1:3', true]]) })).toEqual(['not_separable']);
    expect(reasons(result(), { separablePairs: new Map([['1:2', false]]) })).toEqual(['not_separable']);
  });

  test('is not reached when any candidate cannot be told apart from the leader', () => {
    expect(reasons(result(), { separablePairs: new Map([['1:2', true], ['1:3', false]]) })).toEqual(['not_separable']);
    expect(reasons(result(), { separablePairs: new Map([['1:2', true]]) })).toEqual([]);
  });

  test("yields to the operator's own rules", () => {
    const declared = (...values) => result([leader, runnerUp, third].map((entry, index) => ({ ...entry, declared: values[index] ?? null })));
    expect(reasons(declared('match'))).toEqual([]);
    expect(reasons(declared('match', 'match'))).toEqual([]);
    expect(reasons(declared(null, null, 'match'))).toEqual(['declared_elsewhere']);
    expect(reasons(declared('conflict'))).toEqual(['declared_elsewhere']);
    expect(reasons(declared(null, 'conflict'))).toEqual([]);
  });

  test('is never found without candidates', () => {
    expect(assessStrongMatch(result([]), learned)).toEqual({ strong: false, reasons: ['one_candidate'], libraryId: null, score: 0, verifiedLevel: null });
  });
});

describe('the verified level of a library', () => {
  const outcomes = (count, score, wrong = 0) => Array.from({ length: count }, (_, index) => ({ score, agreed: index >= wrong }));

  test('counts the titles that reached each level', () => {
    expect(countAtLevels([...outcomes(3, 85, 1), ...outcomes(2, 97.5), ...outcomes(4, 60)])).toEqual([
      { level: 85, titles: 5, agreed: 4 }, { level: 90, titles: 2, agreed: 2 }, { level: 95, titles: 2, agreed: 2 },
      { level: 98, titles: 0, agreed: 0 }, { level: 99, titles: 0, agreed: 0 },
    ]);
  });

  test('without a mistake takes 52 titles', () => {
    expect(findVerifiedLevel(countAtLevels(outcomes(52, 86)))).toMatchObject({ status: 'verified', level: 85, titles: 52, agreed: 52, lowerBound: expect.closeTo(0.9505, 4) });
    expect(findVerifiedLevel(countAtLevels(outcomes(51, 86)))).toMatchObject({ status: 'not_reliable', level: null, titles: 51, lowerBound: expect.closeTo(0.9496, 4) });
  });

  test('is the lowest one that is reliable', () => {
    expect(findVerifiedLevel(countAtLevels([...outcomes(60, 86, 20), ...outcomes(100, 96)]))).toMatchObject({ level: 90, titles: 100, agreed: 100 });
  });

  test('says how many titles there are when there are too few', () => {
    expect(findVerifiedLevel(countAtLevels(outcomes(29, 99)))).toMatchObject({ status: 'too_few_titles', level: null, titles: 29 });
    expect(findVerifiedLevel(countAtLevels([]))).toEqual({ status: 'too_few_titles', level: null, titles: 0, agreed: 0, lowerBound: 0 });
  });

  test('does not depend on the order of the counts', () => {
    const counts = countAtLevels(outcomes(80, 99));
    expect(findVerifiedLevel(counts.toReversed())).toEqual(findVerifiedLevel(counts));
  });
});

describe('a pair of libraries', () => {
  const side = (titles, correct) => ({ titles, correct });

  test('is separable when enough titles of both libraries were ordered correctly', () => {
    // The two lower bounds are 0.7030 and 0.6240.
    expect(assessLibraryPair([side(60, 48), side(40, 30)])).toEqual({ separable: true, lowerBound: expect.closeTo(0.6635, 3) });
    expect(assessLibraryPair([side(60, 48), side(40, 27)]).separable).toBe(false);
    expect(assessLibraryPair([side(500, 250), side(500, 260)]).separable).toBe(false);
  });

  test('is not separable because the larger library is ahead most of the time', () => {
    expect(assessLibraryPair([side(2900, 2800), side(100, 12)]).separable).toBe(false);
    expect(assessLibraryPair([side(100, 12), side(2900, 2800)]).separable).toBe(false);
    expect(assessLibraryPair([side(2900, 2800), side(100, 85)]).separable).toBe(true);
  });

  test('is not separable when one library mostly holds copies from the other', () => {
    expect(assessLibraryPair([side(1500, 1000), side(550, 50)]).separable).toBe(false);
  });

  test('is judged by the established library while the other has fewer than 30 titles', () => {
    const alone = assessLibraryPair([side(500, 480)]);
    expect(alone.separable).toBe(true);
    for (const small of [side(0, 0), side(1, 0), side(29, 0)]) {
      expect(assessLibraryPair([side(500, 480), small])).toEqual(alone);
      expect(assessLibraryPair([small, side(500, 480)])).toEqual(alone);
    }
    expect(assessLibraryPair([side(500, 480), side(30, 0)]).separable).toBe(false);
    expect(assessLibraryPair([side(500, 250), side(0, 0)]).separable).toBe(false);
    expect(assessLibraryPair([side(29, 29), side(29, 0)]).separable).toBe(false);
  });

  test('without titles was never told apart', () => {
    expect(assessLibraryPair([side(0, 0), side(0, 0)])).toEqual({ separable: false, lowerBound: 0 });
  });

  test('has one key in either order', () => {
    expect(libraryPairKey(12, 3)).toBe('3:12');
    expect(libraryPairKey(3, 12)).toBe('3:12');
  });
});
