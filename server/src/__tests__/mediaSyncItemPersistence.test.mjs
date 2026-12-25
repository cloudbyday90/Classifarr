/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { jest } from '@jest/globals';
import { persistSyncedMediaItem } from '../services/mediaSyncItemPersistence.mjs';
import { createTmdbIdentityOrigin } from '../services/mediaSourceIdentity.mjs';

const item = () => ({ external_id: 'key', media_type: 'movie', title: 'Source', year: 2001,
  genres: ['Drama'], tags: [], collections: [], metadata: { summary: 'Original' } });
const analyze = jest.fn().mockResolvedValue({ analyzed: false });
beforeEach(() => analyze.mockClear());

test('recomputes from a concurrent resolution instead of erasing it', async () => {
  const resolved = { ...item(), media_server_id: 1, tmdb_id: 42, source_revision: '22' };
  resolved.metadata.tmdb_identity_origin = createTmdbIdentityOrigin(resolved, 42, 'queue_resolution');
  const query = jest.fn().mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rowCount: 0 })
    .mockResolvedValueOnce({ rows: [resolved] }).mockResolvedValueOnce({ rowCount: 1 });
  expect(await persistSyncedMediaItem(1, 2, item(), { query, analyze })).toBe('synced');
  expect(query.mock.calls[1][1][3]).toBeNull();
  expect(query.mock.calls[3][1][3]).toBe(42);
  expect(query.mock.calls[3][1][17]).toBe('22');
  // Categories follow the current row, so they are evaluated again with it.
  expect(analyze).toHaveBeenCalledTimes(2);
});

test('bounds contention without an unconditional overwrite', async () => {
  const query = jest.fn().mockImplementation(async sql => sql.startsWith('SELECT') ? { rows: [] } : { rowCount: 0 });
  expect(await persistSyncedMediaItem(1, 2, item(), { query, analyze })).toBe('concurrent_source_change');
  expect(query).toHaveBeenCalledTimes(6);
});

const detection = type => ({ type, strength: 'strong', evidence: [{ kind: 'keyword', value: type }] });
const found = (...types) => ({ analyzed: true, status: 'detected', detections: types.map(detection) });
const nothing = { analyzed: true, status: 'none', detections: [] };
const failed = { analyzed: false, status: 'error', error: 'synthetic failure' };

test('captures caller input and strips forged provenance before analysis', async () => {
  const incoming = item();
  incoming.metadata.tmdb_identity_origin = { version: 1 };
  const before = structuredClone(incoming);
  const query = jest.fn().mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rowCount: 1 });
  const analyzeItem = jest.fn().mockImplementation(async () => {
    incoming.title = 'Changed'; incoming.genres.push('Action'); incoming.metadata.summary = 'Changed';
    return found('concert');
  });
  expect(await persistSyncedMediaItem(1, 2, incoming, { query, analyze: analyzeItem })).toBe('synced');
  const values = query.mock.calls[1][1];
  expect(values[6]).toBe(before.title);
  expect(values[10]).toEqual(['Drama']);
  expect(JSON.parse(values[16])).toEqual({ summary: 'Original', content_categories: expect.objectContaining({
    status: 'detected', types: ['concert'], input: 'media_server', detected_at: expect.any(String) }) });
  expect(incoming.metadata.content_categories).toBeUndefined();
});

const MARKER = { type: 'movie', confidence: 100, method: 'source_library', source: 'metadata_enrichment' };
const CATALOGUE = { version: 1, status: 'detected', types: ['anime'], input: 'catalogue' };
const FROM_SOURCE = { version: 1, status: 'detected', types: ['holiday'], input: 'media_server' };
const TMDB = { version: 1, tmdb_id: 42, media_type: 'movie', keywords: ['anime'], original_language: 'ja', genre_ids: [16] };
const EARLIER = '2026-01-01T00:00:00.000Z';

const sync = async (analysis, { stored = {}, storedItem = {}, incoming = item() } = {}) => {
  const current = { ...item(), media_server_id: 1, tmdb_id: null, source_revision: '7', ...storedItem, metadata: stored };
  const query = jest.fn().mockResolvedValueOnce({ rows: [current] }).mockResolvedValueOnce({ rowCount: 1 });
  const evaluate = jest.fn(async () => analysis);
  await persistSyncedMediaItem(1, 2, incoming, { query, analyze: evaluate });
  return { metadata: JSON.parse(query.mock.calls[1][1][16]), evaluated: evaluate.mock.calls[0][0] };
};
const withTmdb = (incoming = {}) => ({ storedItem: { tmdb_id: 42 }, incoming: { ...item(), tmdb_id: 42, ...incoming } });

test('a detected category never replaces the enrichment marker', async () => {
  const { metadata } = await sync(found('standup', 'documentary'), { stored: { content_analysis: MARKER, omdb: {} } });
  expect(metadata.content_analysis).toEqual(MARKER);
  expect(metadata.content_categories.types).toEqual(['standup', 'documentary']);
});

test('an evaluation that failed keeps the stored result and records when it failed', async () => {
  for (const previous of [FROM_SOURCE, CATALOGUE]) {
    const { metadata } = await sync(failed, { stored: { content_categories: previous } });
    expect(metadata.content_categories).toEqual(previous);
    expect(Date.parse(metadata.content_categories_failed_at)).toBeGreaterThan(Date.parse(EARLIER));
  }
  const { metadata } = await sync(failed);
  expect(metadata).toEqual({ summary: 'Original', content_categories_failed_at: expect.any(String) });
});

test('the next completed evaluation clears the failure, also when the stored result stays', async () => {
  for (const previous of [FROM_SOURCE, CATALOGUE]) {
    const { metadata } = await sync(found('concert'), { stored: { content_categories: previous, content_categories_failed_at: EARLIER } });
    expect(metadata).not.toHaveProperty('content_categories_failed_at');
  }
});

test('an evaluation that did not run changes nothing', async () => {
  const stored = { content_categories: FROM_SOURCE, content_categories_failed_at: EARLIER };
  expect((await sync({ analyzed: false }, { stored })).metadata).toEqual({ summary: 'Original', ...stored });
  expect((await sync({ analyzed: false })).metadata).toEqual({ summary: 'Original' });
});

test('stored TMDB facts for the same title take part in the evaluation', async () => {
  const { metadata, evaluated } = await sync(found('anime'), { ...withTmdb(), stored: { inventory_tmdb: TMDB, content_categories: CATALOGUE } });
  expect(evaluated).toMatchObject({ title: 'Source', overview: 'Original', keywords: ['anime'], original_language: 'ja', genre_ids: [16] });
  expect(metadata.content_categories).toMatchObject({ input: 'catalogue', types: ['anime'],
    evidence_available: { genre_ids: true, keywords: true, original_language: true, certificate_band: false } });
});

test.each([['something', found('concert')], ['nothing', nothing]])(
  'a sync without TMDB facts that finds %s does not replace categories found with them', async (_what, analysis) => {
    expect((await sync(analysis, { stored: { content_categories: CATALOGUE } })).metadata.content_categories).toEqual(CATALOGUE);
    expect((await sync(analysis, { stored: { content_categories: FROM_SOURCE } })).metadata.content_categories)
      .toMatchObject({ input: 'media_server', types: analysis.detections.map(({ type }) => type) });
  });

test.each([
  ['title', withTmdb({ title: 'Another title' })],
  ['TMDB identity', withTmdb({ tmdb_id: 43 })],
  ['media type', withTmdb({ media_type: 'tv' })],
])('a changed %s starts again without the marker, the TMDB facts and the categories', async (_what, options) => {
  const { metadata, evaluated } = await sync(nothing, { ...options, stored: {
    content_analysis: MARKER, content_categories: CATALOGUE, inventory_tmdb: TMDB, content_categories_failed_at: EARLIER } });
  expect(evaluated).not.toHaveProperty('keywords');
  expect(metadata).toEqual({ summary: 'Original', content_categories: expect.objectContaining({ status: 'none', input: 'media_server' }) });
});

test('a media server cannot supply the marker, the categories or a failure', async () => {
  const incoming = item();
  Object.assign(incoming.metadata, { content_analysis: MARKER, content_categories: CATALOGUE, content_categories_failed_at: EARLIER });
  expect((await sync({ analyzed: false }, { incoming })).metadata).toEqual({ summary: 'Original' });
});
test.each([{ tmdb_id: '12bad' }, { imdb_id: 'wrong' }, { media_type: 'person' },
  { media_type: 'music' }, { media_type: 'album' }, { media_type: 'track' },
  { external_id: '' }, { external_id: 42 }, { provider_identity_invalid: true }])('skips invalid source input: %j', patch => {
  const query = jest.fn();
  return expect(persistSyncedMediaItem(1, 2, { ...item(), ...patch }, { query, analyze }))
    .resolves.toBe('invalid_source_identity').then(() => {
      expect(query).not.toHaveBeenCalled(); expect(analyze).not.toHaveBeenCalled();
    });
});

test('rejects invalid server IDs and propagates database failures', async () => {
  const query = jest.fn().mockRejectedValue(new Error('offline'));
  expect(await persistSyncedMediaItem(0, 2, item(), { query, analyze })).toBe('invalid_source_identity');
  await expect(persistSyncedMediaItem(1, 2, item(), { query, analyze })).rejects.toThrow('offline');
});
