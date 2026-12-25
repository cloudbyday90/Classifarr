/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { expect, jest, test } from '@jest/globals';
import {
  describeAvailableEvidence, evaluateInventoryCategories, keepsCatalogueCategories,
} from '../services/contentCategoryRecord.mjs';
import { detectContentCategories } from '../services/contentCategoryDetector.mjs';
import { STRONG_RULE_FIXTURES } from './fixtures/contentCategoryFixtures.mjs';

const now = new Date('2026-12-24T10:00:00.000Z');
const analyze = metadata => ({ analyzed: true, ...detectContentCategories(metadata) });
const observation = fields => ({ version: 1, tmdb_id: 42, media_type: 'tv', keywords: [], original_language: null, ...fields });
const item = (fields = {}) => ({ title: 'An Invented Title', media_type: 'tv', tmdb_id: 42, genres: ['Animation'],
  content_rating: 'TV-MA', metadata: { summary: 'A stand-up comes home.' }, ...fields });

test('a library item without TMDB facts is evaluated on what the media server supplied', async () => {
  const seen = jest.fn(analyze);
  expect(await evaluateInventoryCategories(item(), seen, now)).toEqual({ content_categories: {
    version: 1, status: 'detected', types: ['adultAnimation', 'standup'],
    detections: [{ type: 'adultAnimation', strength: 'strong', evidence: ['genre+certification'] },
      { type: 'standup', strength: 'supporting', evidence: ['text'] }],
    input: 'media_server', detected_at: '2026-12-24T10:00:00.000Z',
    evidence_available: { genre_ids: false, keywords: false, original_language: false, certificate_band: true },
  } });
  expect(seen).toHaveBeenCalledWith({ title: 'An Invented Title', overview: 'A stand-up comes home.', genres: ['Animation'],
    content_rating: 'TV-MA', media_type: 'tv' });
});

test('stored TMDB facts are used for this exact title only', async () => {
  const inventory_tmdb = observation({ keywords: ['anime', 'based on manga'], original_language: 'ja', genre_ids: [16] });
  const { content_categories: exact } = await evaluateInventoryCategories(item({ metadata: { inventory_tmdb } }), analyze, now);
  expect(exact).toMatchObject({ input: 'catalogue', types: ['anime', 'adultAnimation'],
    evidence_available: { genre_ids: true, keywords: true, original_language: true, certificate_band: true } });
  expect(exact.detections[0].evidence).toEqual(['keyword', 'language+genre']);
  for (const other of [{ tmdb_id: 43 }, { tmdb_id: null }, { media_type: 'movie' }]) {
    expect((await evaluateInventoryCategories(item({ metadata: { inventory_tmdb }, ...other }), analyze, now)).content_categories)
      .toMatchObject({ input: 'media_server', types: ['adultAnimation'] });
  }
});

test('states which catalogue evidence was available', () => {
  expect(describeAvailableEvidence({ genre_ids: [16], keywords: [{ name: 'anime' }], original_language: 'ja', certification: 'FSK 16' }))
    .toEqual({ genre_ids: true, keywords: true, original_language: true, certificate_band: true });
  expect(describeAvailableEvidence({ genre_ids: [], keywords: [], original_language: ' ', certification: 'Q-77' }))
    .toEqual({ genre_ids: false, keywords: false, original_language: false, certificate_band: false });
  expect(describeAvailableEvidence({})).toEqual({ genre_ids: false, keywords: false, original_language: false, certificate_band: false });
});

test('nothing found is a record; a failure is only a time; an evaluation that did not run is nothing', async () => {
  expect((await evaluateInventoryCategories(item({ content_rating: null, metadata: null }), analyze, now)).content_categories)
    .toMatchObject({ status: 'none', types: [], detections: [] });
  expect(await evaluateInventoryCategories(item(), () => ({ analyzed: false, status: 'error', error: 'synthetic failure' }), now))
    .toEqual({ content_categories_failed_at: '2026-12-24T10:00:00.000Z' });
  for (const analysis of [{ analyzed: false, status: 'disabled' }, { analyzed: false }, undefined]) {
    expect(await evaluateInventoryCategories(item(), () => analysis, now)).toEqual({});
  }
});

test('only an evaluation without TMDB facts yields to one that had them', () => {
  const catalogue = { input: 'catalogue' };
  const mediaServer = { input: 'media_server' };
  expect(keepsCatalogueCategories(catalogue, mediaServer)).toBe(true);
  expect(keepsCatalogueCategories(catalogue, catalogue)).toBe(false);
  expect(keepsCatalogueCategories(mediaServer, mediaServer)).toBe(false);
  expect(keepsCatalogueCategories(undefined, mediaServer)).toBe(false);
  expect(keepsCatalogueCategories(catalogue, undefined)).toBe(false);
});

test('the same items give the same categories in any library layout', async () => {
  const layouts = { byKind: index => ({ library_id: index % 3, library_name: `Shelf ${index % 3}` }),
    byQuality: index => ({ library_id: index % 2 ? 'UHD' : 'HD', library_name: index % 2 ? 'Sharp' : 'Plain' }) };
  const run = place => Promise.all(STRONG_RULE_FIXTURES.map(({ item: fixture }, index) => evaluateInventoryCategories({
    ...place(index), title: fixture.title, media_type: fixture.media_type ?? 'tv', tmdb_id: 42, genres: fixture.genres ?? [],
    content_rating: fixture.certification, metadata: { summary: fixture.overview, inventory_tmdb: observation({
      media_type: fixture.media_type ?? 'tv', keywords: fixture.keywords ?? [], original_language: fixture.original_language ?? null,
      genre_ids: fixture.genre_ids ?? [] }) } }, analyze, now)));
  const byKind = await run(layouts.byKind);
  expect(await run(layouts.byQuality)).toEqual(byKind);
  STRONG_RULE_FIXTURES.forEach(({ type }, index) => expect(byKind[index].content_categories.types).toContain(type));
});
