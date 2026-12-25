/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, test } from '@jest/globals';
import { projectRequestContents } from '../../services/libraryContentsProjection.mjs';
import { canonicalGenreName, listTmdbGenres } from '../../utils/tmdbGenres.mjs';
import { GENERATED_SETUPS, generateInstallation, toLibraryRow, toRequestMetadata } from '../fixtures/generatedInstallations.mjs';
import { judgeReplay, replayInstallation, rescoreReplay, shareRight } from '../fixtures/libraryContentsReplay.mjs';

const SEED = 7;
const SETUPS = Object.keys(GENERATED_SETUPS);
const replays = new Map();
/** Each setup is replayed once, with what the replay learned applied to every title. */
function replay(name) {
  if (!replays.has(name)) replays.set(name, judgeReplay(replayInstallation(GENERATED_SETUPS[name](SEED))));
  return replays.get(name);
}
const strongIn = name => replay(name).filter(({ match }) => match.strong);
const results = outcomes => outcomes.map(({ result }) => result);
const unlisted = genres => genres.map(id => `unread ${id}`);

test('a seed always gives the same installation, another seed gives another one', () => {
  for (const make of Object.values(GENERATED_SETUPS)) expect(make(SEED)).toEqual(make(SEED));
  expect(GENERATED_SETUPS.different_contents(1)).not.toEqual(GENERATED_SETUPS.different_contents(2));
});

describe('strong matches', () => {
  test.each(['different_contents', 'one_dominant_several_tiny', 'split_by_language', 'split_by_rating'])('are found in %s', (name) => {
    expect(strongIn(name).length).toBeGreaterThan(100);
  });

  test.each(['same_contents_halves', 'same_contents_80_20', 'twins', 'different_contents_each_halved'])(
    'U2: are never found in %s, because the libraries cannot be told apart', (name) => {
      expect(strongIn(name)).toEqual([]);
      for (const { match } of replay(name)) expect(match.reasons).toContain('not_separable');
    });

  test.each([0.8, 0.97])('U2: nor when one of them holds %p of thousands of titles', (share) => {
    const outcomes = judgeReplay(replayInstallation(generateInstallation({ seed: 2, titles: 3000,
      place: (_, random) => [random.chance(share) ? 1 : 2] })));
    for (const { match } of outcomes) expect(match.reasons).toContain('not_separable');
  });

  test('U3: never go to a library with fewer than 30 titles', () => {
    for (const name of ['new_5_per_library', 'new_20_per_library']) {
      for (const { match } of replay(name)) expect(match).toMatchObject({ strong: false, reasons: expect.arrayContaining(['small_library']) });
    }
    for (const name of SETUPS) {
      for (const { result } of strongIn(name)) expect(result.candidates[0].itemCount).toBeGreaterThanOrEqual(30);
    }
  });

  test('are not found where a library is too small to reach a verified level', () => {
    expect(strongIn('new_50_per_library')).toEqual([]);
    for (const { match } of replay('new_50_per_library')) expect(match.reasons).toContain('no_verified_level');
  });

  test.each(SETUPS)('U4: in %s, at least 95 in 100 belong to that library', (name) => {
    const strong = strongIn(name);
    if (strong.length > 0) expect(shareRight(strong)).toBeGreaterThanOrEqual(0.95);
  });

  test('with one library per media type there is no choice to judge', () => {
    for (const { match, result } of replay('one_library_per_media_type')) {
      expect(match.reasons).toEqual(['one_candidate']);
      expect(result.ranking).toHaveLength(1);
    }
  });
});

describe('U5: a source that is missing or fails', () => {
  const withoutField = field => ({ contents }) => ({ contents: { ...contents, [field]: Array.isArray(contents[field]) ? [] : null } });
  const cases = [
    ...['genres', 'studio', 'rating', 'keywords', 'language', 'decade', 'category'].map(field => [`no ${field}`, withoutField(field), [field]]),
    ['no description', () => ({ similarTitles: { status: 'missing' } }), ['neighborMax', 'neighborShare']],
    ['a failed comparison of descriptions', () => ({ similarTitles: { status: 'failed' } }), ['neighborMax', 'neighborShare']],
    ['a failed category detection', ({ contents }) => ({ contents: { ...contents, category: [], failed: ['category'] } }), ['category']],
    ['libraries too large to learn from', ({ profiles }) => ({ profiles: { ...profiles, status: 'over_limit', limit: 'a limit', model: null } }),
      ['genres', 'studio', 'rating', 'keywords', 'language', 'decade', 'category']],
  ];

  // Four libraries, so that every candidate is described.
  test.each(cases)('%s takes away its own evidence and nothing else', (_, change, terms) => {
    const before = replay('different_contents');
    rescoreReplay(before, change).forEach(({ result }, index) => {
      const full = new Map(before[index].result.candidates.map(candidate => [candidate.libraryId, candidate]));
      for (const { libraryId, evidence } of result.candidates) {
        const { evidence: all, contributions } = full.get(libraryId);
        expect(evidence).toBeCloseTo(terms.reduce((sum, term) => sum - (contributions[term] ?? 0), all), 8);
      }
    });
  });
});

describe('names that the other side does not know', () => {
  test.each(SETUPS)('U6: in %s, requests with unknown genre names lose at most 3 points', (name) => {
    const before = replay(name);
    const after = rescoreReplay(before, (_, title) => ({
      contents: projectRequestContents(toRequestMetadata(title, { genreIds: false, genreNames: unlisted }), { ratingCountry: 'US' }) }));
    for (const { result } of after) expect(result.candidates[0].contributions.genres).toBeNull();
    expect(shareRight(after)).toBeGreaterThanOrEqual(shareRight(before) - 0.03);
  });

  test('U6: neither do libraries with unknown genre names', () => {
    const installation = GENERATED_SETUPS.different_contents(SEED);
    const after = replayInstallation(installation, { row: (title, id) => toLibraryRow(title, id, { genreIds: false, genreNames: unlisted }) });
    expect(shareRight(after)).toBeGreaterThanOrEqual(shareRight(replay('different_contents')) - 0.03);
  });
});

describe('while TMDB genre IDs are still arriving', () => {
  const installation = GENERATED_SETUPS.different_contents(SEED);
  const hasId = title => title.tmdbId % 3 === 0;

  test('names that can be read give the result that IDs give', () => {
    const mixed = replayInstallation(installation, { row: (title, id) => toLibraryRow(title, id, { genreIds: hasId(title) }) });
    expect(results(mixed)).toEqual(results(replay('different_contents')));
  });

  test.each([0, 0.3])('a library with partly unreadable names is not held back, with IDs for %p of its titles', (share) => {
    const partly = genres => genres.map(id => (id % 3 === 0 ? `unread ${id}` : canonicalGenreName(id)));
    const mixed = replayInstallation(installation, { row: (title, id) => toLibraryRow(title, id,
      id === 1 && title.tmdbId % 10 >= share * 10 ? { genreIds: false, genreNames: partly } : {}) });
    const evidence = outcomes => outcomes.reduce((sum, { result }) =>
      sum + (result.candidates.find(({ libraryId }) => libraryId === 1).contributions.genres ?? 0), 0) / outcomes.length;
    const own = outcomes => outcomes.filter(({ title }) => title.libraryIds.includes(1));
    expect(evidence(own(mixed))).toBeGreaterThan(evidence(own(replay('different_contents'))) - 0.2);
    expect(shareRight(mixed)).toBeGreaterThanOrEqual(shareRight(replay('different_contents')) - 0.03);
  });
});

describe('P9: renaming everything in the same way', () => {
  const genres = listTmdbGenres('movie').map(({ id }) => id);
  const renamedGenre = id => genres[(genres.indexOf(id) + 5) % genres.length];
  const german = { G: '0', PG: '6', 'PG-13': '12', R: '16' };
  const renamedLibrary = id => 50 - id;
  const rename = title => ({ ...title, genres: title.genres.map(renamedGenre), libraryIds: title.libraryIds.map(renamedLibrary),
    rating: title.rating && { country: 'DE', code: german[title.rating.code] } });
  const { titles } = GENERATED_SETUPS.different_contents(SEED);
  const request = title => toRequestMetadata(title, { genreNames: unlisted });
  const comparable = (outcomes, name = id => id) => outcomes.map(({ result }) => result.ranking.map(({ libraryId, evidence, score }) => (
    { libraryId: name(libraryId), evidence: expect.closeTo(evidence, 5), score: expect.closeTo(score, 3) })));
  const before = () => replay('different_contents');

  test.each([
    ['with the country beside every rating', ({ code }) => `DE-${code}`],
    ['with the country beside some ratings', ({ code }, title) => (title.tmdbId % 2 ? `FSK ${code}` : code)],
  ])('changes nothing, %s', (_, certificate) => {
    const renamed = replayInstallation({ titles: titles.map(rename) }, { request, ratingCountry: 'DE',
      row: (title, id) => toLibraryRow(title, id, { genreNames: unlisted, certificate: rating => certificate(rating, title) }) });
    expect(renamed.map(({ result }) => result.ranking.map(({ libraryId, evidence, score }) => ({ libraryId, evidence, score }))))
      .toEqual(comparable(before(), renamedLibrary));
  });
});
