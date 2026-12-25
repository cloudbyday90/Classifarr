/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, test } from '@jest/globals';
import { learnLibraryContents } from '../../services/libraryContentsProfiles.mjs';
import { projectLibraryContents, projectRequestContents } from '../../services/libraryContentsProjection.mjs';
import { LIBRARY_CONTENTS_SCORE_VERSION, combineContentsTerms, scoreLibraryContents } from '../../services/libraryContentsScore.mjs';
import { createRandom } from '../fixtures/generatedInstallations.mjs';

const TRIALS = 20000;
const FIELD_TERMS = ['genres', 'studio', 'rating', 'keywords', 'language', 'decade', 'category'];
const TERMS = [...FIELD_TERMS, 'neighborMax', 'neighborShare'];
const scoreOf = (result, libraryId) => result.ranking.find(entry => entry.libraryId === libraryId).score;
const order = result => result.ranking.map(({ libraryId }) => libraryId);
const combine = terms => combineContentsTerms(terms.map((values, index) => ({ libraryId: index + 1, terms: values })));

describe('the formula', () => {
  test('gives the worked examples of the design', () => {
    const a = { genres: 0.8, rating: 0.4, keywords: 0.6 }, b = { genres: -0.5, rating: -0.3, keywords: -0.2 };
    const withSimilarTitles = combine([{ ...a, neighborMax: 0.81, neighborShare: 0.8 }, { ...b, neighborMax: 0.7, neighborShare: 0.2 }]);
    expect(withSimilarTitles.ranking.map(({ evidence }) => evidence)).toEqual([expect.closeTo(4.43, 10), expect.closeTo(1.7, 10)]);
    expect(withSimilarTitles.ranking.map(({ score }) => score)).toEqual([expect.closeTo(93.9, 1), expect.closeTo(6.1, 1)]);
    expect(combine([a, b]).ranking.map(({ score }) => score)).toEqual([expect.closeTo(85.8, 1), expect.closeTo(14.2, 1)]);
    expect(combine([{ keywords: 3.1 }, { keywords: 2.9 }, { keywords: 1 }]).ranking.map(({ score }) => score))
      .toEqual([expect.closeTo(51.5, 1), expect.closeTo(42.2, 1), expect.closeTo(6.3, 1)]);
  });

  test('weighs each term as designed', () => {
    const weights = { genres: 0.5, studio: 0.5, rating: 0.5, keywords: 1, language: 0.5, decade: 0.5, category: 0.75, neighborMax: 3, neighborShare: 1 };
    expect(combine([Object.fromEntries(TERMS.map(term => [term, 1]))]).ranking[0].contributions).toEqual(weights);
  });

  test('without enough evidence nobody gets a score', () => {
    expect(combine([{}, {}])).toMatchObject({ status: 'too_little_evidence', ranking: [{ score: 0 }, { score: 0 }] });
    expect(combine([{ genres: -1 }, { genres: -2 }]).status).toBe('too_little_evidence');
    expect(combine([{ genres: 0.01 }, {}]).status).toBe('scored');
    expect(combine([{ keywords: 0.99 }])).toMatchObject({ status: 'too_little_evidence', ranking: [{ score: 0 }] });
    expect(combine([{ keywords: 1 }])).toMatchObject({ status: 'scored', ranking: [{ score: 100 }] });
    expect(combine([])).toEqual({ status: 'too_little_evidence', ranking: [] });
  });
});

describe('properties, on random evidence', () => {
  const random = createRandom(20261225);
  const term = name => (random.chance(0.3) ? null : name.startsWith('neighbor') ? random.next() : random.next() * 6 - 3);
  const candidate = () => Object.fromEntries(TERMS.map(name => [name, term(name)]));
  const pool = (minimum = 2) => Array.from({ length: minimum + Math.floor(random.next() * 5) }, candidate);
  const withoutRounding = 1e-4;

  test('P1: more evidence never lowers a candidate', () => {
    for (let trial = 0; trial < TRIALS; trial++) {
      const terms = pool(), index = Math.floor(random.next() * terms.length) , name = random.pick(TERMS);
      const before = combine(terms);
      terms[index] = { ...terms[index], [name]: (terms[index][name] ?? 0) + random.next() * 2 };
      const after = combine(terms);
      if (scoreOf(after, index + 1) < scoreOf(before, index + 1) || order(after).indexOf(index + 1) > order(before).indexOf(index + 1)) {
        throw new Error(`trial ${trial}: ${name} lowered candidate ${index + 1}`);
      }
    }
  });

  test('P2: weak support never ranks below no information', () => {
    for (let trial = 0; trial < TRIALS; trial++) {
      const shared = { ...candidate(), [random.pick(TERMS)]: 1 }, name = random.pick(TERMS);
      const result = combine([{ ...shared, [name]: null }, { ...shared, [name]: 0.001 + random.next() * 0.01 }]);
      if (order(result)[0] !== 2) throw new Error(`trial ${trial}: weak ${name} ranked below a missing one`);
    }
  });

  test('P3: a source nobody has changes no ranking', () => {
    for (let trial = 0; trial < TRIALS; trial++) {
      const terms = pool(), name = random.pick(TERMS), value = random.next();
      const [none, same] = [null, value].map(shared => combine(terms.map(values => ({ ...values, [name]: shared }))));
      const evidence = new Map(none.ranking.map(entry => [entry.libraryId, entry.evidence]));
      if (same.ranking.some((entry, index) => index > 0 &&
          evidence.get(entry.libraryId) > evidence.get(same.ranking[index - 1].libraryId) + 1e-9)) {
        throw new Error(`trial ${trial}: ${name} changed the order`);
      }
    }
  });

  test('P6: removing the last candidate keeps the order of the rest', () => {
    for (let trial = 0; trial < TRIALS; trial++) {
      const terms = pool(3), all = order(combine(terms)), last = all.at(-1);
      const rest = combineContentsTerms(terms.map((values, index) => ({ libraryId: index + 1, terms: values }))
        .filter(({ libraryId }) => libraryId !== last));
      if (order(rest).join() !== all.slice(0, -1).join()) throw new Error(`trial ${trial}`);
    }
  });

  test('P8: scores add up to at most 100, and nearly to 100 when there is a leader', () => {
    for (let trial = 0; trial < TRIALS; trial++) {
      const { status, ranking } = combine(pool());
      const total = ranking.reduce((sum, { score }) => sum + score, 0);
      const expected = status === 'scored' ? 100 : 0;
      if (total > 100 || Math.abs(total - expected) > withoutRounding * (ranking.length + 1)) throw new Error(`trial ${trial}: ${total}`);
    }
  });
});

const row = (genres, change = {}) => projectLibraryContents({ media_type: 'movie', genres, content_rating: 'PG', year: 1994, ...change });
const entries = (count, libraryId, contents, from) => Array.from({ length: count }, (_, n) => ({ key: `movie:${from + n}`, libraryId, contents }));
const profiles = learnLibraryContents({ mediaType: 'movie', libraryIds: [1, 2, 3], entries: [
  ...entries(60, 1, row(['Comedy'], { studio: 'Studio One' }), 0),
  ...entries(40, 2, row(['Horror'], { studio: 'Studio Two', content_rating: 'R' }), 100),
  ...entries(10, 3, row(['Horror', 'Comedy']), 200),
] });
const similarTitles = { status: 'available', items: [
  { libraryIds: [1], similarity: 0.8 }, { libraryIds: [1, 3], similarity: 0.7 }, { libraryIds: [2], similarity: 0.6 },
  { libraryIds: [1], similarity: 0.5 }, { libraryIds: [1], similarity: 0.4 },
] };
const comedy = { media_type: 'movie', genres: ['Comedy'], genre_ids: [35], certification: 'PG', certification_country: 'US', year: '1995', studio: 'Studio One' };
const candidates = [1, 2, 3].map(libraryId => ({ libraryId }));
const score = (change = {}, metadata = comedy) => scoreLibraryContents({ contents: projectRequestContents(metadata), profiles, similarTitles, candidates, ...change });

describe('the result', () => {
  test('ranks the candidates and explains them', () => {
    const result = score({ candidates: [{ libraryId: 1, declared: 'match' }, { libraryId: 2, declared: 'conflict' }, { libraryId: 3 }] });
    expect(result).toMatchObject({
      version: LIBRARY_CONTENTS_SCORE_VERSION, status: 'scored', limit: null,
      failed: [], missing: ['keywords', 'language', 'category'], unusable: ['decade'],
      ranking: [{ libraryId: 1, declared: 'match' }, { libraryId: 3, declared: null }, { libraryId: 2, declared: 'conflict' }],
    });
    const [first, second, third] = result.candidates;
    expect(first).toMatchObject({ libraryId: 1, itemCount: 60, evidenceKind: 'both', contributions: { neighborMax: 2.4000000000000004, neighborShare: 0.8, keywords: null } });
    expect(first.supports.slice(0, 3)).toEqual([{ code: 'declared_rule_match' }, { code: 'similar_titles_share', count: 4, of: 5 },
      { code: 'similar_title_closeness', similarity: 0.8 }]);
    expect(first.supports).toContainEqual({ code: 'value_typical', field: 'genres', value: 35, insideShare: 1, elsewhereShare: 0.2 });
    expect(first.against).toEqual([]);
    expect(second.against).toContainEqual({ code: 'library_size', count: 10, of: 30 });
    expect(second.evidenceKind).toBe('contents');
    expect(third).toMatchObject({ libraryId: 2, evidenceKind: 'none' });
    expect(third.against[0]).toEqual({ code: 'declared_rule_conflict' });
    expect(third.against).toContainEqual({ code: 'value_atypical', field: 'genres', value: 35, insideShare: 0, elsewhereShare: 1 });
  });

  test('names the terms that separate the first two', () => {
    const { separating, candidates: [first, second] } = score();
    expect(separating).toHaveLength(3);
    const differences = separating.map(({ difference }) => Math.abs(difference));
    expect(differences).toEqual(differences.toSorted((a, b) => b - a));
    for (const { term, difference } of separating) {
      expect(difference).toBeCloseTo((first.contributions[term] ?? 0) - (second.contributions[term] ?? 0), 5);
    }
    expect(score({ candidates: [{ libraryId: 1 }] }).separating).toEqual([]);
    expect(score({ candidates: [{ libraryId: 8 }, { libraryId: 9 }], similarTitles: { status: 'missing' } }).separating).toEqual([]);
  });

  test('describes at most four candidates, with a bounded number of facts, and ranks all of them', () => {
    const result = score({ candidates: Array.from({ length: 64 }, (_, index) => ({ libraryId: index + 1 })) });
    expect(result.ranking).toHaveLength(64);
    expect(result.candidates).toHaveLength(4);
    for (const { supports, against } of result.candidates) expect(Math.max(supports.length, against.length)).toBeLessThanOrEqual(6);
    expect(JSON.stringify(result).length).toBeLessThan(16384);
  });

  test('is the same for the same inputs, and changes none of them', () => {
    const input = { contents: projectRequestContents(comedy), profiles, similarTitles, candidates };
    const before = structuredClone(input);
    expect(scoreLibraryContents(input)).toEqual(scoreLibraryContents(input));
    expect(input).toEqual(before);
  });

  test('without candidates there is nothing to rank', () => {
    expect(score({ candidates: [] })).toMatchObject({ status: 'too_little_evidence', ranking: [], candidates: [], separating: [] });
  });
});

describe('similar titles', () => {
  test('a similarity below zero counts as none', () => {
    const [first] = score({ similarTitles: { status: 'available', items: [{ libraryIds: [1], similarity: -0.2 }] } }).candidates;
    expect(first.contributions).toMatchObject({ neighborMax: 0, neighborShare: 0.2 });
  });

  test('only the five nearest count, in whatever order they come', () => {
    const items = [...similarTitles.items, { libraryIds: [2], similarity: 0.1 }, { libraryIds: [2], similarity: 0.2 }];
    expect(score({ similarTitles: { status: 'available', items: items.toReversed() } })).toEqual(score());
  });

  test('a small installation still divides by five', () => {
    const [first] = score({ similarTitles: { status: 'available', items: [{ libraryIds: [1], similarity: 0.5 }] } }).candidates;
    expect(first.contributions.neighborShare).toBe(0.2);
  });
});

describe('what is missing, what failed and what is unknown', () => {
  test('P4: a source that failed is told apart from a title without a value', () => {
    expect(score({ similarTitles: { status: 'failed' } })).toMatchObject({ failed: ['similar_titles'], missing: expect.not.arrayContaining(['similar_titles']) });
    expect(score({ similarTitles: { status: 'missing' } })).toMatchObject({ failed: [], missing: expect.arrayContaining(['similar_titles']) });
    expect(score({ similarTitles: { status: 'available', items: [] } })).toMatchObject({ failed: [], unusable: expect.arrayContaining(['similar_titles']) });
    const failed = score({}, { ...comedy, contentAnalysis: { analyzed: false, status: 'error' } });
    expect(failed).toMatchObject({ failed: ['category'], missing: ['keywords', 'language'] });
    expect(failed.ranking).toEqual(score().ranking);
  });

  test('P5: a value that no library has shown is unknown, not a mismatch', () => {
    const known = score();
    expect(score({}, { ...comedy, genre_ids: [35, 424242], keywords: ['never seen'], original_language: 'eo',
      contentAnalysis: { status: 'detected', detections: [{ type: 'never-seen', strength: 'strong' }] } }))
      .toEqual({ ...known, missing: [], unusable: ['keywords', 'language', 'decade', 'category'] });
    expect(score({}, { ...comedy, certification: '16', certification_country: 'DE' })).toMatchObject({ unusable: expect.arrayContaining(['rating']) });
  });

  test('libraries too large to learn from are reported, and similar titles still count', () => {
    const overLimit = learnLibraryContents({ mediaType: 'movie', entries: [], libraryIds: Array.from({ length: 65 }, (_, index) => index + 1) });
    expect(score({ profiles: overLimit })).toMatchObject({ status: 'scored', failed: ['library_profiles'], limit: 'inventory_profile_budget',
      ranking: [{ libraryId: 1 }, { libraryId: 3 }, { libraryId: 2 }] });
  });

  test.each(FIELD_TERMS)('a title without %s loses that term only', (field) => {
    const full = projectRequestContents({ ...comedy, keywords: ['x'], original_language: 'en' });
    const [all, without] = [full, { ...full, [field]: Array.isArray(full[field]) ? [] : null }].map(contents => score({ contents }));
    for (const candidate of without.candidates) {
      const before = all.candidates.find(({ libraryId }) => libraryId === candidate.libraryId);
      expect(candidate.evidence).toBeCloseTo(before.evidence - (before.contributions[field] ?? 0), 10);
      expect(candidate.contributions).toEqual({ ...before.contributions, [field]: null });
    }
    expect(without.missing).toContain(field);
  });
});

test('P7: the number of titles in a library is a fact beside the score, not a part of it', () => {
  const grown = { ...profiles, itemCounts: new Map([[1, 1], [2, 100000], [3, 50]]) };
  expect(score({ profiles: grown }).ranking).toEqual(score().ranking);
});
