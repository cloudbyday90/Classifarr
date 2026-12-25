/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, test } from '@jest/globals';
import { learnInventoryProfiles } from '../../services/inventoryLearnedProfiles.mjs';
import { scoreInventoryProfileFields } from '../../services/inventoryProfileScoring.mjs';
import { describeContentsValues, learnLibraryContents, scoreContentsField } from '../../services/libraryContentsProfiles.mjs';
import { CONTENTS_FIELDS, projectLibraryContents, projectRequestContents } from '../../services/libraryContentsProjection.mjs';
import { canonicalGenreName } from '../../utils/tmdbGenres.mjs';
import { GENERATED_SETUPS, toLibraryRow, toRequestMetadata } from '../fixtures/generatedInstallations.mjs';

const COMEDY = 35, DRAMA = 18, HORROR = 27, ROMANCE = 10749;
let nextKey = 0;
/** `count` different titles with the same contents in one library. */
const titles = (count, libraryId, row) => Array.from({ length: count }, () => ({ key: `movie:${++nextKey}`, libraryId,
  contents: projectLibraryContents({ media_type: 'movie', ...row }) }));
const learn = (entries, libraryIds = [1, 2]) => learnLibraryContents({ entries, libraryIds, mediaType: 'movie' });
const requested = metadata => projectRequestContents({ media_type: 'movie', ...metadata });
const scores = (profiles, contents, field, libraryIds = [1, 2]) => libraryIds.map(id => scoreContentsField(profiles, id, contents, field));
const ids = (...genre_ids) => ({ tmdb_id: 7, metadata: { inventory_tmdb: { version: 1, tmdb_id: 7, media_type: 'movie', keywords: [],
  original_language: null, genre_ids } } });

test('with everything known, the terms are those of scoreInventoryProfileFields', () => {
  const { titles: all, libraryIds } = GENERATED_SETUPS.different_contents(1);
  const entries = all.map(title => ({ key: title.key, libraryId: title.libraryIds[0],
    contents: projectLibraryContents(toLibraryRow(title, title.libraryIds[0])) }));
  const profiles = learn(entries, libraryIds);
  const documents = entries.map(({ key, libraryId }) => ({ key, hash: key, type: 'movie', libraryIds: [libraryId] }));
  const plain = learnInventoryProfiles(documents, new Map(entries.map(({ key, contents }) => [key, contents])),
    libraryIds.map(id => ({ id, media_type: 'movie' })), new Set(), { fields: CONTENTS_FIELDS });

  for (const title of all.slice(0, 150)) {
    const contents = projectRequestContents(toRequestMetadata(title));
    for (const id of libraryIds) {
      const expected = scoreInventoryProfileFields(plain, id, contents, CONTENTS_FIELDS);
      for (const field of CONTENTS_FIELDS) {
        const actual = scoreContentsField(profiles, id, contents, field);
        if (expected[field] === null) expect(actual).toBeNull();
        else expect(actual).toBeCloseTo(expected[field], 10);
      }
    }
  }
});

test('the order of the items changes nothing', () => {
  const { titles: all, libraryIds } = GENERATED_SETUPS.new_50_per_library(1);
  const entries = all.map(title => ({ key: title.key, libraryId: title.libraryIds[0],
    contents: projectLibraryContents(toLibraryRow(title, title.libraryIds[0])) }));
  const [forward, backward] = [learn(entries, libraryIds), learn(entries.toReversed(), libraryIds)];
  for (const title of all) {
    const contents = projectRequestContents(toRequestMetadata(title));
    for (const field of CONTENTS_FIELDS) {
      expect(scores(backward, contents, field, libraryIds)).toEqual(scores(forward, contents, field, libraryIds)
        .map(score => (score === null ? null : expect.closeTo(score, 10))));
    }
  }
});

describe('genres while TMDB IDs are still arriving', () => {
  const request = requested({ genres: ['Romance'], genre_ids: [ROMANCE] });

  test('names that can be read count like IDs', () => {
    const named = genres => genres.map(id => canonicalGenreName(id));
    const kinds = [[1, [COMEDY, ROMANCE]], [1, [COMEDY]], [2, [HORROR]], [2, [ROMANCE, HORROR]]];
    const withIds = learn(kinds.flatMap(([library, genres], n) => titles(20 + n, library, ids(...genres))));
    const mixed = learn(kinds.flatMap(([library, genres], n) => [
      ...titles(9, library, { genres: named(genres) }), ...titles(11 + n, library, ids(...genres))]));
    expect(scores(mixed, request, 'genres')).toEqual(scores(withIds, request, 'genres').map(score => expect.closeTo(score, 10)));
  });

  test('a library whose word for a genre cannot be read is not taken to lack that genre', () => {
    // Both libraries hold the same titles; the second one's word for romance is in no list.
    const profiles = learn([
      ...titles(50, 1, ids(ROMANCE)), ...titles(50, 1, ids(COMEDY)),
      ...titles(50, 2, { genres: ['Unread word'] }), ...titles(25, 2, { genres: ['Comedy'] }), ...titles(25, 2, { genres: ['Comedy', 'Unread word'] }),
    ]);
    expect(scores(profiles, request, 'genres')).toEqual([null, null]);
    const comedy = scores(profiles, requested({ genre_ids: [COMEDY] }), 'genres');
    expect(comedy[1]).toBeGreaterThan(comedy[0]);
  });

  test('a genre that the library does show by name is counted, whatever else could not be read', () => {
    const profiles = learn([
      ...titles(40, 1, ids(ROMANCE)), ...titles(40, 1, ids(COMEDY)),
      ...titles(5, 2, { genres: ['Romance'] }), ...titles(75, 2, { genres: ['Horror', 'Unread word'] }),
    ]);
    const [first, second] = scores(profiles, request, 'genres');
    expect(first).toBeGreaterThan(0);
    expect(second).toBeLessThan(0);
  });

  test('the first IDs of such a library are used without waiting for the rest', () => {
    const profiles = learn([
      ...titles(40, 1, ids(DRAMA)), ...titles(20, 2, ids(ROMANCE)), ...titles(20, 2, { genres: ['Unread word'] }),
    ]);
    const [first, second] = scores(profiles, request, 'genres');
    expect(second).toBeGreaterThan(0);
    expect(first).toBeLessThan(0);
  });

  test('a genre nobody has shown yet tells nothing', () => {
    const profiles = learn([...titles(40, 1, { genres: ['Comedy'] }), ...titles(40, 2, { genres: ['Horror'] })]);
    expect(scores(profiles, request, 'genres')).toEqual([null, null]);
    // The genre that is known still counts.
    expect(scores(profiles, requested({ genre_ids: [COMEDY, ROMANCE] }), 'genres'))
      .toEqual(scores(profiles, requested({ genre_ids: [COMEDY] }), 'genres'));
  });
});

describe('ratings with and without a country', () => {
  const rated = (count, library, content_rating, ratingCountry) => Array.from({ length: count }, () => ({ key: `movie:${++nextKey}`,
    libraryId: library, contents: projectLibraryContents({ media_type: 'movie', content_rating }, { ratingCountry }) }));
  const german = projectRequestContents({ media_type: 'movie', certification: '16', certification_country: 'DE' }, { ratingCountry: 'DE' });

  test('items without a country count as ratings of the country the installation uses', () => {
    const prefixed = learn([...rated(30, 1, 'DE-16'), ...rated(30, 2, 'DE-6')]);
    const mixed = learn([...rated(15, 1, 'DE-16', 'DE'), ...rated(15, 1, '16', 'DE'), ...rated(10, 2, 'FSK 6', 'DE'), ...rated(20, 2, '6', 'DE')]);
    expect(scores(mixed, german, 'rating')).toEqual(scores(prefixed, german, 'rating'));
    expect(scores(mixed, german, 'rating')[0]).toBeGreaterThan(0);
  });

  test('a library rated in another country is not taken to lack the rating', () => {
    const profiles = learn([...rated(30, 1, 'DE-16'), ...rated(30, 2, 'DE-6'), ...rated(60, 3, 'R'), ...rated(60, 3, 'PG')], [1, 2, 3]);
    const [first, second, third] = scores(profiles, german, 'rating', [1, 2, 3]);
    expect(first).toBeGreaterThan(0);
    expect(second).toBeLessThan(0);
    expect(third).toBeNull();
  });

  test('a request rated in a country that no library uses tells nothing', () => {
    const profiles = learn([...rated(30, 1, 'R'), ...rated(30, 2, 'G')]);
    expect(scores(profiles, german, 'rating')).toEqual([null, null]);
  });

  test('a number that belongs to no known country is left out', () => {
    const profiles = learn([...rated(30, 1, '16', 'US'), ...rated(30, 1, 'R', 'US'), ...rated(30, 2, 'G', 'US')]);
    expect(profiles.model.profiles.get(1).fields['rating:US'].total).toBe(30);
  });
});

describe('copies of one title in several libraries', () => {
  const copies = (...rows) => rows.map((row, index) => ({ key: 'movie:copy', libraryId: index + 1,
    contents: projectLibraryContents({ media_type: 'movie', ...row }) }));

  test('are one title, held by each of them', () => {
    const profiles = learn([...copies({ genres: ['Comedy'] }, { genres: ['Comedy'] }), ...titles(3, 1, { genres: ['Comedy'] })]);
    expect([...profiles.itemCounts]).toEqual([[1, 4], [2, 1]]);
    expect(profiles.model.background.get('movie')['genre:35'].total).toBe(4);
  });

  test('share what only one of them knows', () => {
    const { model } = learn([...copies({ genres: ['Unread word'] }, ids(COMEDY)), ...titles(1, 1, ids(DRAMA))]);
    expect(model.profiles.get(1).fields['genre:35'].counts.get('yes')).toBe(0.5);
    expect(model.profiles.get(1).fields['genre:18'].counts.get('no')).toBe(0.5);
  });

  test('say nothing about a field in which they contradict each other', () => {
    const { model } = learn(copies({ content_rating: 'R', year: 1999 }, { content_rating: 'PG', year: 1999 }));
    expect(Object.keys(model.profiles.get(1).fields)).not.toContain('rating:US');
    expect(model.profiles.get(1).fields.decade.total).toBe(0.5);
  });
});

describe('limits', () => {
  test('too many libraries is a state, not an error', () => {
    const libraryIds = Array.from({ length: 65 }, (_, index) => index + 1);
    const profiles = learn(titles(3, 1, { genres: ['Comedy'] }), libraryIds);
    expect(profiles).toMatchObject({ status: 'over_limit', limit: 'inventory_profile_budget', model: null });
    expect(profiles.itemCounts.get(1)).toBe(3);
    expect(scores(profiles, requested({ genre_ids: [COMEDY] }), 'genres')).toEqual([null, null]);
    expect(describeContentsValues(profiles, 1, requested({ genre_ids: [COMEDY] }), 'genres')).toEqual([]);
  });

  test('too many different values is one as well', () => {
    const contents = projectRequestContents({ media_type: 'movie' });
    const entries = Array.from({ length: 260 }, (_, n) => ({ key: `movie:${n}`, libraryId: 1,
      contents: { ...contents, keywords: Array.from({ length: 500 }, (_unused, k) => `word ${n} ${k}`) } }));
    expect(learn(entries)).toMatchObject({ status: 'over_limit', limit: 'inventory_profile_feature_budget' });
  });

  test('any other error is thrown', () => {
    expect(() => learn([{ key: 'movie:1', libraryId: 1, contents: null }])).toThrow(TypeError);
  });
});

test('describes the values that set a library apart', () => {
  const profiles = learn([...titles(30, 1, ids(COMEDY)), ...titles(10, 1, ids(DRAMA)), ...titles(40, 2, ids(DRAMA))]);
  const values = libraryId => describeContentsValues(profiles, libraryId, requested({ genre_ids: [COMEDY] }), 'genres');
  expect(values(1)).toEqual([{ value: COMEDY, score: expect.any(Number), insideShare: 0.75, elsewhereShare: 0 }]);
  expect(values(2)).toEqual([{ value: COMEDY, score: expect.any(Number), insideShare: 0, elsewhereShare: 0.75 }]);
  expect(values(1)[0].score).toBeGreaterThan(0);
  expect(values(2)[0].score).toBeLessThan(0);
});
