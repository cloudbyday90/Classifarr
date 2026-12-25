/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { buildRetrievalIdentityFilter, resolveRetrievalIdentity } from '../services/ragRetrieverIdentity.mjs';

describe('resolveRetrievalIdentity', () => {
  test('reads the media type, TMDB ID, title and year of the title being classified', () => {
    expect(resolveRetrievalIdentity({ media_type: 'TV', tmdb_id: '42', title: ' Lantern Row ', year: 2031 }))
      .toEqual({ mediaType: 'tv', tmdbId: 42, title: 'Lantern Row', year: 2031 });
    expect(resolveRetrievalIdentity({ mediaType: 'movie', tmdbId: 7 }))
      .toEqual({ mediaType: 'movie', tmdbId: 7, title: null, year: null });
  });

  test('a TMDB ID without a known media type identifies nothing', () => {
    expect(resolveRetrievalIdentity({ tmdb_id: 42, title: 'Lantern Row' }))
      .toEqual({ mediaType: null, tmdbId: null, title: 'Lantern Row', year: null });
    expect(resolveRetrievalIdentity({ tmdb_id: 42, media_type: 'album' }).tmdbId).toBeNull();
  });

  test.each([0, -1, 'abc', 1.5, 2_147_483_648, '', null, undefined])('ignores the unusable TMDB ID %p', (tmdbId) => {
    expect(resolveRetrievalIdentity({ media_type: 'movie', tmdb_id: tmdbId }).tmdbId).toBeNull();
  });

  test('accepts missing metadata', () => {
    expect(resolveRetrievalIdentity(undefined)).toEqual({ mediaType: null, tmdbId: null, title: null, year: null });
    expect(resolveRetrievalIdentity(null)).toEqual({ mediaType: null, tmdbId: null, title: null, year: null });
  });
});

describe('buildRetrievalIdentityFilter', () => {
  test('numbers its parameters after the ones already used and never inlines values', () => {
    const filter = buildRetrievalIdentityFilter(
      { mediaType: 'movie', tmdbId: 42, title: "Lantern's Row", year: 2031 }, 7);
    expect(filter.values).toEqual(['movie', "Lantern's Row", 2031, 42]);
    expect(filter.sql).toContain('ch.media_type = $7::text');
    expect(filter.sql).toContain('ch.tmdb_id = $10::integer');
    expect(filter.sql).not.toContain('Lantern');
    expect(filter.sql).toContain('IS NOT TRUE');
  });

  test('adds nothing when nothing is known about the title', () => {
    expect(buildRetrievalIdentityFilter(resolveRetrievalIdentity({}), 7)).toEqual({ sql: '', values: [] });
    expect(buildRetrievalIdentityFilter(undefined, 7)).toEqual({ sql: '', values: [] });
  });

  test('compares title and year when the TMDB ID is missing', () => {
    const filter = buildRetrievalIdentityFilter({ mediaType: 'tv', tmdbId: null, title: 'Lantern Row', year: null }, 1);
    expect(filter.values).toEqual(['tv', 'Lantern Row']);
    expect(filter.sql).toContain('lower(btrim(ch.title)) = lower($2::text)');
    expect(filter.sql).not.toContain('tmdb_id');
  });

  test('a TMDB ID without a title still removes only the matching ID', () => {
    const filter = buildRetrievalIdentityFilter({ mediaType: 'tv', tmdbId: 9, title: null, year: null }, 1);
    expect(filter.values).toEqual(['tv', 9]);
    expect(filter.sql).toContain('ELSE false END) IS NOT TRUE');
  });
});
