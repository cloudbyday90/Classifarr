/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import { projectLibraryContents } from '../../services/libraryContentsProjection.mjs';
import { learnForRequests } from '../../services/libraryContentsRequestLearning.mjs';
import { createContentsRequestScorer } from '../../services/libraryContentsRequestScoring.mjs';
import { GENERATED_SETUPS, toLibraryRow, toRequestMetadata } from '../fixtures/generatedInstallations.mjs';

const { titles, libraryIds } = GENERATED_SETUPS.different_contents(5);
const [requested, ...held] = titles;
const entries = held.flatMap(title => title.libraryIds.map(libraryId => ({ key: title.key, libraryId, descriptionHash: null,
  contents: projectLibraryContents(toLibraryRow(title, libraryId), { ratingCountry: 'US' }), identity: {} })));
const inventory = { libraryIds, ratingCountry: 'US', revision: 'a'.repeat(64), entries };
const { signal } = new AbortController();
const request = (id, extra = {}) => ({ classificationId: id, mediaType: 'movie', tmdbId: requested.tmdbId, failed: [],
  candidates: libraryIds.map(libraryId => ({ libraryId, declared: null })), ...extra,
  metadata: { ...toRequestMetadata(requested), overview: 'Made-up.', ...extra.metadata } });
const query = jest.fn(async () => ({ rows: [] }));
let transaction, learn, find, score, current;

beforeEach(() => {
  current = inventory;
  transaction = jest.fn(callback => callback({ query }));
  learn = jest.fn(async input => learnForRequests(input));
  find = jest.fn(async () => ({ status: 'available', reason: null, described: 9, compared: 9, items: [{ libraryIds: [1], similarity: 0.5 }] }));
  const scoreRequests = createContentsRequestScorer({ withTransaction: transaction }, { readInventory: async () => current, learn, createFinder: () => find });
  score = async (requests) => {
    const all = [];
    for await (const scored of scoreRequests({ mediaType: 'movie', requests, embeddingConfig: null, signal })) all.push(scored);
    return all;
  };
});

test('gives each request its score, its weaknesses and the state of the similar titles', async () => {
  const [scored] = await score([request('1')]);
  expect(scored).toMatchObject({ classificationId: '1', inventoryRevision: inventory.revision, result: { status: 'scored',
    version: 'library_contents_score_v1', weaknesses: expect.any(Array), similarTitles: { status: 'available', reason: null, described: 9, compared: 9 } } });
  expect(scored.result.similarTitles).not.toHaveProperty('items');
  expect(find).toHaveBeenCalledWith({ overview: 'Made-up.', sameTitleKeys: [] });
  expect(query).toHaveBeenCalledWith('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
});

test('learns once for the same state of the libraries, and again after a change', async () => {
  const [first] = await score([request('1')]);
  const [second] = await score([request('2')]);
  expect(second.result).toEqual(first.result);
  expect(learn.mock.calls.map(([{ sharedKnown }]) => sharedKnown)).toEqual([false, true]);
  current = { ...inventory, revision: 'b'.repeat(64) };
  await score([request('3')]);
  expect(learn.mock.calls.at(-1)[0].sharedKnown).toBe(false);
});

test('a title that has been added to a library in the meantime gets the same score', async () => {
  const [before] = await score([request('1')]);
  current = { ...inventory, revision: 'c'.repeat(64), entries: [...entries, ...libraryIds.map(libraryId => ({ key: requested.key, libraryId,
    descriptionHash: null, contents: projectLibraryContents(toLibraryRow(requested, libraryId), { ratingCountry: 'US' }), identity: {} }))] };
  const [after] = await score([request('2')]);
  expect(after.result).toEqual(before.result);
  expect(find).toHaveBeenLastCalledWith({ overview: 'Made-up.', sameTitleKeys: [requested.key] });
});

test('a title without a TMDB ID is recognised by its other IDs', async () => {
  current = { ...inventory, entries: [...entries, { ...entries[0], key: 'source:known', identity: { imdbId: 'tt0000009' } }] };
  await score([request('1', { tmdbId: null, metadata: { imdb_id: 'tt0000009' } })]);
  expect(find).toHaveBeenLastCalledWith(expect.objectContaining({ sameTitleKeys: ['source:known'] }));
});

test('tells a rating that could not be looked up from a title without one', async () => {
  const metadata = { certification: 'NR', certification_country: undefined };
  const [unrated, failed, rated] = await score([request('1', { metadata }), request('2', { metadata, failed: ['rating'] }),
    request('3', { metadata: { certification: 'PG', certification_country: 'US' }, failed: ['rating'] })]);
  expect(unrated.result.failed).not.toContain('rating');
  expect(failed.result.failed).toContain('rating');
  expect(failed.result.weaknesses).toContain('source_failed');
  expect(rated.result.failed).not.toContain('rating');
});

test('a request whose candidate library is gone gets a reason instead of another comparison', async () => {
  current = { ...inventory, libraryIds: libraryIds.slice(1) };
  expect(await score([request('1')])).toEqual([{ classificationId: '1', reasonCode: 'libraries_changed' }]);
  expect(learn).not.toHaveBeenCalled();
});

describe('a library left out for a limit that could not be checked', () => {
  const leaveOut = (libraryId, reason = 'hard_limit_unknown') => ({
    candidates: libraryIds.filter(id => id !== libraryId).map(id => ({ libraryId: id, declared: null })), excluded: [{ libraryId, reason }] });

  // Three invented installations; in each, many titles lose each of their libraries once to an unreadable limit.
  test.each([['different_contents', 5], ['same_contents_halves', 6], ['different_contents_each_halved', 7]])('%s: says whether it would lead', async (setup, seed) => {
    const installation = GENERATED_SETUPS[setup](seed);
    const asked = installation.titles.splice(0, 40);
    current = { libraryIds: installation.libraryIds, ratingCountry: 'US', revision: 'd'.repeat(64), entries: installation.titles.flatMap(title =>
      title.libraryIds.map(libraryId => ({ key: title.key, libraryId, descriptionHash: null, identity: {},
        contents: projectLibraryContents(toLibraryRow(title, libraryId), { ratingCountry: 'US' }) }))) };
    find.mockResolvedValue({ status: 'missing', reason: 'no_description' });
    const requests = excludes => asked.flatMap(title => installation.libraryIds.map(left => ({
      classificationId: `${title.key}/${left}`, mediaType: 'movie', tmdbId: title.tmdbId, failed: [], metadata: toRequestMetadata(title),
      candidates: installation.libraryIds.filter(id => id !== left).map(libraryId => ({ libraryId, declared: null })),
      excluded: excludes ? [{ libraryId: left, reason: 'hard_limit_unknown' }] : [] })));
    const withLimit = await score(requests(true)), without = await score(requests(false));

    const standings = {};
    withLimit.forEach(({ result: { unreadable, ...real } }, index) => {
      const { unreadable: none, ...expected } = without[index].result;
      expect(JSON.stringify(real)).toBe(JSON.stringify(expected));
      expect(none).toEqual([]);
      expect(unreadable).toHaveLength(1);
      standings[unreadable[0].standing] = (standings[unreadable[0].standing] ?? 0) + 1;
    });
    expect(Object.keys(standings).sort()).toEqual(['behind', 'close', 'leads']);
  });

  test('is ignored when it was left out for another reason, or is gone by now', async () => {
    const [last] = libraryIds.slice(-1);
    const [ruledOut] = await score([request('1', leaveOut(last, 'hard_limit'))]);
    expect(ruledOut.result.unreadable).toEqual([]);
    current = { ...inventory, revision: 'e'.repeat(64), libraryIds: libraryIds.slice(0, -1), entries: entries.filter(({ libraryId }) => libraryId !== last) };
    const [gone] = await score([request('2', leaveOut(last))]);
    expect(gone.result).toMatchObject({ status: 'scored', unreadable: [] });
  });

  test('is behind when nothing says where the title belongs', async () => {
    find.mockResolvedValue({ status: 'missing', reason: 'no_description' });
    const bare = { media_type: 'movie', genres: [], genre_ids: [], keywords: [], production_companies: [], original_language: null, year: null,
      certification: 'NR', certification_country: undefined, contentAnalysis: { detections: [] } };
    const [scored] = await score([request('1', { ...leaveOut(libraryIds[0]), metadata: bare })]);
    expect(scored.result).toMatchObject({ status: 'too_little_evidence', unreadable: [{ libraryId: libraryIds[0], share: 0, standing: 'behind' }] });
  });
});

test('a request whose comparison fails is reported and does not stop the others', async () => {
  const error = new Error('connection lost');
  find.mockRejectedValueOnce(error);
  const [first, second] = await score([request('1'), request('2')]);
  expect(first).toEqual({ classificationId: '1', error });
  expect(second.result.status).toBe('scored');
});

test('an unreadable request is reported and does not stop the others', async () => {
  const broken = request('1', { metadata: { contentAnalysis: { get detections() { throw new Error('PRIVATE'); } } } });
  const [first, second] = await score([broken, request('2')]);
  expect(first).toEqual({ classificationId: '1', reasonCode: 'request_unreadable' });
  expect(second.result.status).toBe('scored');
  learn.mockClear();
  expect(await score([broken])).toHaveLength(1);
  expect(learn).not.toHaveBeenCalled();
});
