/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { jest, describe, expect, test } from '@jest/globals';
import { captureCatalogueMetadata, mergeCatalogueMetadata, mergeGenreIds } from '../utils/catalogueMetadata.mjs';
import { mergeMetadataForRecheck, parseOverseerrPayload } from '../services/classificationMetadataServiceShared.mjs';
import { QueueMutationService } from '../services/queueMutationService.mjs';
import { buildMetadataEnrichmentPayload, buildRetryPayload } from '../utils/classificationRetryPayloads.mjs';

describe('captureCatalogueMetadata', () => {
  test('keeps genre IDs and the rating country, and invents neither', () => {
    expect(captureCatalogueMetadata({ genre_ids: [27, 27, 53], certification: '16', certification_country: 'de', title: 'Other' }))
      .toEqual({ genre_ids: [27, 53], certification_country: 'DE' });
    expect(captureCatalogueMetadata({ genre_ids: [] })).toEqual({ genre_ids: [] });
  });

  test.each([undefined, null, {}, { genre_ids: 'Horror' }, { genre_ids: ['27'] }, { genre_ids: [-1] },
    { certification_country: 'ZZ' }, { certification_country: 7 }])('carries nothing from %j', (source) => {
    expect(captureCatalogueMetadata(source)).toEqual({});
  });

  test('drops the country when the payload carries a rating from another source', () => {
    const source = { certification: '16', certification_country: 'DE' };
    expect(captureCatalogueMetadata({ ...source, content_rating: '16' })).toEqual({ certification_country: 'DE' });
    expect(captureCatalogueMetadata({ ...source, content_rating: 'R' })).toEqual({});
  });
});

describe('mergeCatalogueMetadata', () => {
  test('uses what TMDB just returned and fills only what is missing', () => {
    const payload = { genre_ids: [18], content_rating: '12', certification_country: 'BR' };
    expect(mergeCatalogueMetadata(payload, { genre_ids: [27], certification: '16', certification_country: 'DE' }))
      .toEqual({ genre_ids: [27], certification_country: 'DE' });
    expect(mergeCatalogueMetadata(payload, { certification: '12' }))
      .toEqual({ genre_ids: [18], certification_country: 'BR' });
  });

  test('never attaches a payload country to a different rating', () => {
    expect(mergeCatalogueMetadata({ content_rating: '12', certification_country: 'BR' }, { certification: 'NR' })).toEqual({});
    expect(mergeCatalogueMetadata(undefined, undefined)).toEqual({});
  });
});

test('a recheck gains genre IDs but never loses them', () => {
  expect(mergeGenreIds({}, { genre_ids: [27] })).toEqual({ genre_ids: [27] });
  expect(mergeGenreIds({ genre_ids: [] }, { genre_ids: [27] })).toEqual({ genre_ids: [27] });
  expect(mergeGenreIds({ genre_ids: [18] }, { genre_ids: [27] })).toEqual({ genre_ids: [18] });
  expect(mergeGenreIds({ genre_ids: [18] }, {})).toEqual({ genre_ids: [18] });
  expect(mergeGenreIds({}, {})).toEqual({});
  expect(mergeMetadataForRecheck({ title: 'Invented' }, { genre_ids: [27] })).toEqual({ title: 'Invented', genre_ids: [27] });
  expect(mergeMetadataForRecheck({ title: 'Invented' }, {})).toEqual({ title: 'Invented' });
});

describe('requests that are saved and run again', () => {
  const facts = { genre_ids: [10765, 18], certification_country: 'DE' };

  test('a retry and its enrichment keep both facts', () => {
    const parsed = parseOverseerrPayload({ content_rating: '16', ...facts }).existingMetadata;
    const retry = buildRetryPayload({ title: 'Invented' }, { ...parsed, certification: '16' }, 1);
    for (const value of [parsed, retry, buildMetadataEnrichmentPayload(retry, {}, 1)]) {
      expect(value).toMatchObject({ content_rating: '16', ...facts });
    }
  });

  test('a payload saved before these facts existed is unchanged', () => {
    const retry = buildRetryPayload({ title: 'Invented' }, { genres: ['Drama'], content_rating: 'PG' }, 1);
    expect(retry).toMatchObject({ genres: ['Drama'], content_rating: 'PG' });
    expect(retry).not.toHaveProperty('genre_ids');
    expect(retry).not.toHaveProperty('certification_country');
  });

  test('reprocessing a completed title keeps both facts', async () => {
    const enqueueTask = jest.fn().mockResolvedValue(1);
    const logger = { info: jest.fn(), error: jest.fn() };
    const db = { query: jest.fn().mockResolvedValue({ rows: [{ id: 1, tmdb_id: 7, media_type: 'tv', title: 'Invented',
      metadata: { genres: ['Drama'], certification: '16', ...facts } }] }) };
    await new QueueMutationService({ db, logger, enqueueTask }).reprocessCompleted();
    expect(enqueueTask).toHaveBeenCalledWith('classification',
      expect.objectContaining({ content_rating: '16', ...facts }), expect.anything());
  });
});