/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, test } from '@jest/globals';
import { chooseTestedTitles, collectReplayTitles } from '../../services/libraryContentsReplaySample.mjs';

const contents = (genresFrom = 'names') => ({ genres: [18], genresFrom });
const entry = (key, libraryId, change = {}) => ({ key, libraryId, contents: contents(), descriptionHash: `hash of ${key}`,
  identity: { imdbId: null, tvdbId: null, sourceKey: null }, ...change });
const library = (libraryId, size, start = 0) => Array.from({ length: size }, (_, index) => entry(`movie:${start + index + 1}`, libraryId));
const sizeOf = (titles, libraryId) => titles.filter(({ libraryIds }) => libraryIds.includes(libraryId)).length;

describe('collectReplayTitles', () => {
  test('makes one title of its copies and takes the copy that TMDB described', () => {
    const catalogue = contents('catalogue');
    expect(collectReplayTitles([entry('movie:1', 1), entry('movie:1', 2, { contents: catalogue, descriptionHash: 'other' }), entry('movie:1', 2)]))
      .toEqual([{ key: 'movie:1', group: expect.any(String), libraryIds: [1, 2], hashes: ['hash of movie:1', 'other'],
        contents: catalogue, draw: expect.any(Number), fold: expect.any(Number) }]);
  });

  test('keeps copies under other IDs apart but in one fold', () => {
    const identity = { imdbId: 'tt1', tvdbId: null, sourceKey: null };
    const [first, second] = collectReplayTitles([entry('movie:1', 1, { identity }), entry('source:a', 2, { identity })]);
    expect([first.libraryIds, second.libraryIds]).toEqual([[1], [2]]);
    expect([second.group, second.fold]).toEqual([first.group, first.fold]);
  });

  test('a title keeps its fold and its place in the draw when other titles come and go', () => {
    const all = new Map(collectReplayTitles(library(1, 500)).map(title => [title.key, title]));
    for (const title of collectReplayTitles(library(1, 500).filter((_, index) => index % 3 === 0))) expect(title).toEqual(all.get(title.key));
    expect(new Set([...all.values()].map(({ fold }) => fold))).toEqual(new Set([0, 1, 2, 3, 4]));
  });
});

describe('chooseTestedTitles', () => {
  test('tests every title while there are few enough', () => {
    const titles = collectReplayTitles([...library(1, 900), ...library(2, 20, 900)]);
    const { share, tested } = chooseTestedTitles(titles);
    expect(share).toBe(1);
    expect(tested).toHaveLength(920);
    expect(tested.every(({ common }) => common)).toBe(true);
  });

  test('with too many titles it covers small libraries completely and takes the same share of each for comparisons', () => {
    const titles = collectReplayTitles([...library(1, 9000), ...library(2, 900, 9000), ...library(3, 40, 9900)]);
    const { share, sizes, tested } = chooseTestedTitles(titles, { maximum: 2000 });
    expect([...sizes]).toEqual([[1, 9000], [2, 900], [3, 40]]);
    expect(tested.length).toBeGreaterThan(1800);
    expect(tested.length).toBeLessThan(2100);
    expect(sizeOf(tested, 3)).toBe(40);
    // A sixth of the maximum is guaranteed to each library.
    expect(sizeOf(tested, 2)).toBeGreaterThanOrEqual(333);
    const common = tested.filter(title => title.common);
    expect(share).toBeLessThan(0.2);
    expect(sizeOf(common, 1) / 9000).toBeCloseTo(share, 1);
    expect(sizeOf(common, 2) / 900).toBeCloseTo(share, 1);
  });

  test('stays within its maximum with many libraries, also when titles are in several', () => {
    const entries = Array.from({ length: 64 }, (_, index) => library(index + 1, 200, index * 150)).flat();
    const { tested } = chooseTestedTitles(collectReplayTitles(entries), { maximum: 1500 });
    expect(tested.length).toBeLessThan(1600);
    for (let id = 1; id <= 64; id++) expect(sizeOf(tested, id)).toBeGreaterThanOrEqual(11);
  });

  test('compares 500 million pairs at most', () => {
    const { tested } = chooseTestedTitles(collectReplayTitles(library(1, 50_000)));
    expect(tested.length).toBeGreaterThan(9500);
    expect(tested.length).toBeLessThan(10_500);
  });
});
