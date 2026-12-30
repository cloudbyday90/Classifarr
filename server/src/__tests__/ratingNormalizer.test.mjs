/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 */

import { ratingNormalizer } from '../utils/ratingNormalizer.mjs';

describe('RatingNormalizer', () => {
  describe('isStandardRating', () => {
    test('recognizes standard movie ratings', () => {
      expect(ratingNormalizer.isStandardRating('G', 'movie')).toBe(true);
      expect(ratingNormalizer.isStandardRating('PG', 'movie')).toBe(true);
      expect(ratingNormalizer.isStandardRating('PG-13', 'movie')).toBe(true);
      expect(ratingNormalizer.isStandardRating('R', 'movie')).toBe(true);
      expect(ratingNormalizer.isStandardRating('NC-17', 'movie')).toBe(true);
      expect(ratingNormalizer.isStandardRating('NR', 'movie')).toBe(true);
    });

    test('recognizes standard TV ratings', () => {
      expect(ratingNormalizer.isStandardRating('TV-Y', 'tv')).toBe(true);
      expect(ratingNormalizer.isStandardRating('TV-Y7', 'tv')).toBe(true);
      expect(ratingNormalizer.isStandardRating('TV-Y7-FV', 'tv')).toBe(true);
      expect(ratingNormalizer.isStandardRating('TV-G', 'tv')).toBe(true);
      expect(ratingNormalizer.isStandardRating('TV-PG', 'tv')).toBe(true);
      expect(ratingNormalizer.isStandardRating('TV-14', 'tv')).toBe(true);
      expect(ratingNormalizer.isStandardRating('TV-MA', 'tv')).toBe(true);
    });

    test('rejects non-standard ratings', () => {
      expect(ratingNormalizer.isStandardRating('13', 'movie')).toBe(false);
      expect(ratingNormalizer.isStandardRating('16', 'movie')).toBe(false);
      expect(ratingNormalizer.isStandardRating('FSK 16', 'movie')).toBe(false);
    });

    test('handles null/undefined ratings', () => {
      expect(ratingNormalizer.isStandardRating(null, 'movie')).toBe(false);
      expect(ratingNormalizer.isStandardRating(undefined, 'movie')).toBe(false);
      expect(ratingNormalizer.isStandardRating('', 'movie')).toBe(false);
    });
  });

  describe('normalizeRating - Age-based mappings', () => {
    test('normalizes age-based ratings to MPAA for movies', () => {
      expect(ratingNormalizer.normalizeRating('13', 'movie')).toBe('PG-13');
      expect(ratingNormalizer.normalizeRating('14', 'movie')).toBe('PG-13');
      expect(ratingNormalizer.normalizeRating('15', 'movie')).toBe('R');
      expect(ratingNormalizer.normalizeRating('16', 'movie')).toBe('R');
      expect(ratingNormalizer.normalizeRating('17', 'movie')).toBe('R');
      expect(ratingNormalizer.normalizeRating('18', 'movie')).toBe('NC-17');
      expect(ratingNormalizer.normalizeRating('7', 'movie')).toBe('PG');
      expect(ratingNormalizer.normalizeRating('0', 'movie')).toBe('G');
      expect(ratingNormalizer.normalizeRating('6', 'movie')).toBe('G');
    });

    test('normalizes age-based ratings to TV ratings', () => {
      expect(ratingNormalizer.normalizeRating('7', 'tv')).toBe('TV-Y7');
      expect(ratingNormalizer.normalizeRating('10', 'tv')).toBe('TV-PG');
      expect(ratingNormalizer.normalizeRating('13', 'tv')).toBe('TV-14');
      expect(ratingNormalizer.normalizeRating('14', 'tv')).toBe('TV-14');
      expect(ratingNormalizer.normalizeRating('16', 'tv')).toBe('TV-MA');
      expect(ratingNormalizer.normalizeRating('18', 'tv')).toBe('TV-MA');
    });
  });

  describe('normalizeRating - International ratings', () => {
    test('normalizes UK ratings', () => {
      expect(ratingNormalizer.normalizeRating('U', 'movie')).toBe('G');
      expect(ratingNormalizer.normalizeRating('PG', 'movie')).toBe('PG');
      expect(ratingNormalizer.normalizeRating('12A', 'movie')).toBe('PG-13');
      expect(ratingNormalizer.normalizeRating('15', 'movie')).toBe('R');
      expect(ratingNormalizer.normalizeRating('18', 'movie')).toBe('NC-17');
    });

    test('normalizes Australian ratings', () => {
      expect(ratingNormalizer.normalizeRating('G', 'movie')).toBe('G');
      expect(ratingNormalizer.normalizeRating('PG', 'movie')).toBe('PG');
      expect(ratingNormalizer.normalizeRating('M', 'movie')).toBe('PG-13');
      expect(ratingNormalizer.normalizeRating('MA15+', 'movie')).toBe('R');
      expect(ratingNormalizer.normalizeRating('R18+', 'movie')).toBe('NC-17');
    });

    test('normalizes German FSK ratings', () => {
      expect(ratingNormalizer.normalizeRating('FSK 0', 'movie')).toBe('G');
      expect(ratingNormalizer.normalizeRating('FSK 6', 'movie')).toBe('G');
      expect(ratingNormalizer.normalizeRating('FSK 12', 'movie')).toBe('PG-13');
      expect(ratingNormalizer.normalizeRating('FSK 16', 'movie')).toBe('R');
      expect(ratingNormalizer.normalizeRating('FSK 18', 'movie')).toBe('NC-17');
    });
  });

  describe('normalizeRating - stored equivalents', () => {
    // These values rewrite ratings already stored for library items, so the shared table must not move them.
    test('keeps every movie equivalent', () => {
      const expected = {
        0: 'G', 6: 'G', 7: 'PG', 10: 'PG', 12: 'PG-13', 13: 'PG-13', 14: 'PG-13', 15: 'R', 16: 'R', 17: 'R', 18: 'NC-17',
        U: 'G', PG: 'PG', '12A': 'PG-13', M: 'PG-13', 'MA15+': 'R', 'R18+': 'NC-17', G: 'G',
        'FSK 0': 'G', 'FSK 6': 'G', 'FSK 12': 'PG-13', 'FSK 16': 'R', 'FSK 18': 'NC-17',
        'TV-Y': 'G', 'TV-Y7': 'PG', 'TV-Y7-FV': 'PG', 'TV-G': 'G', 'TV-PG': 'PG', 'TV-14': 'PG-13', 'TV-MA': 'R',
      };
      expect(Object.fromEntries(Object.keys(expected).map(rating => [rating, ratingNormalizer.normalizeRating(rating, 'movie')])))
        .toEqual(expected);
    });

    test('keeps every TV equivalent', () => {
      const expected = {
        7: 'TV-Y7', 10: 'TV-PG', 12: 'TV-PG', 13: 'TV-14', 14: 'TV-14', 15: 'TV-14', 16: 'TV-MA', 17: 'TV-MA', 18: 'TV-MA',
        G: 'TV-G', PG: 'TV-PG', 'PG-13': 'TV-14', R: 'TV-MA', 'NC-17': 'TV-MA', 0: 'NR', 6: 'NR', U: 'NR',
      };
      expect(Object.fromEntries(Object.keys(expected).map(rating => [rating, ratingNormalizer.normalizeRating(rating, 'tv')])))
        .toEqual(expected);
    });
  });
  describe('normalizeRating - Pass-through and defaults', () => {
    test('passes through already standard ratings', () => {
      expect(ratingNormalizer.normalizeRating('PG-13', 'movie')).toBe('PG-13');
      expect(ratingNormalizer.normalizeRating('R', 'movie')).toBe('R');
      expect(ratingNormalizer.normalizeRating('TV-Y7-FV', 'tv')).toBe('TV-Y7-FV');
      expect(ratingNormalizer.normalizeRating('TV-14', 'tv')).toBe('TV-14');
      expect(ratingNormalizer.normalizeRating('TV-MA', 'tv')).toBe('TV-MA');
    });

    test('returns NR for unknown ratings', () => {
      expect(ratingNormalizer.normalizeRating('UNKNOWN', 'movie')).toBe('NR');
      expect(ratingNormalizer.normalizeRating('XXX', 'movie')).toBe('NR');
      expect(ratingNormalizer.normalizeRating('999', 'movie')).toBe('NR');
    });

    test('returns NR for null/N/A ratings', () => {
      expect(ratingNormalizer.normalizeRating(null, 'movie')).toBe('NR');
      expect(ratingNormalizer.normalizeRating(undefined, 'movie')).toBe('NR');
      expect(ratingNormalizer.normalizeRating('N/A', 'movie')).toBe('NR');
      expect(ratingNormalizer.normalizeRating('', 'movie')).toBe('NR');
    });
  });

  describe('getPriorityRating', () => {
    test('priority 1: OMDb rated field', () => {
      const item = {
        content_rating: '13',
        media_type: 'movie',
        metadata: {
          omdb: {
            data: {
              rated: 'PG-13'
            }
          },
          tmdb: {
            certification: 'R'
          }
        }
      };
      expect(ratingNormalizer.getPriorityRating(item)).toBe('PG-13');
    });

    test('normalizes OMDb rated values', () => {
      const item = {
        media_type: 'movie',
        metadata: {
          omdb: {
            data: {
              rated: 'TV-G'
            }
          }
        }
      };
      expect(ratingNormalizer.getPriorityRating(item)).toBe('G');
    });

    test('normalizes TMDB certification values', () => {
      const item = {
        media_type: 'tv',
        metadata: {
          tmdb: {
            certification: '16'
          }
        }
      };
      expect(ratingNormalizer.getPriorityRating(item)).toBe('TV-MA');
    });

    test('priority 2: TMDB certification when OMDb missing', () => {
      const item = {
        content_rating: '13',
        media_type: 'movie',
        metadata: {
          tmdb: {
            certification: 'R'
          }
        }
      };
      expect(ratingNormalizer.getPriorityRating(item)).toBe('R');
    });

    test('priority 3: normalized content_rating when both missing', () => {
      const item = {
        content_rating: '16',
        media_type: 'movie',
        metadata: {}
      };
      expect(ratingNormalizer.getPriorityRating(item)).toBe('R');
    });

    test('returns NR when all sources missing', () => {
      const item = {
        metadata: {}
      };
      expect(ratingNormalizer.getPriorityRating(item)).toBe('NR');
    });

    test('ignores OMDb if rated is N/A', () => {
      const item = {
        content_rating: '13',
        media_type: 'movie',
        metadata: {
          omdb: {
            data: {
              rated: 'N/A'
            }
          },
          tmdb: {
            certification: 'PG-13'
          }
        }
      };
      expect(ratingNormalizer.getPriorityRating(item)).toBe('PG-13');
    });

    test('handles TV shows with age ratings', () => {
      const item = {
        content_rating: '14',
        media_type: 'tv',
        metadata: {}
      };
      expect(ratingNormalizer.getPriorityRating(item)).toBe('TV-14');
    });
  });

  describe('getProviderRating', () => {
    test.each([
      ['the OMDb rating first', { omdb: { data: { rated: 'TV-MA' } }, tmdb: { certification: 'PG' } }, 'R'],
      ['the TMDB rating when OMDb has none', { omdb: { data: { rated: 'N/A' } }, tmdb: { certification: 'PG' } }, 'PG'],
      ['"Not Rated" as an answer', { omdb: { data: { rated: 'Not Rated' } } }, 'NR'],
    ])('uses %s', (_name, metadata, expected) => {
      expect(ratingNormalizer.getProviderRating({ media_type: 'movie', content_rating: 'G', metadata })).toBe(expected);
    });

    test.each([undefined, null, {}, { omdb: { data: { rated: '' } } }, { omdb: { data: { rated: 'N/A' } } },
      { omdb: { data: { rated: 16 } }, tmdb: { certification: {} } }])('returns null for %j, whatever the source says', metadata => {
      expect(ratingNormalizer.getProviderRating({ media_type: 'movie', content_rating: 'G', metadata })).toBeNull();
    });
  });

  describe('getNeedsNormalizationSQL', () => {    test('treats TV-Y7-FV as a standard rating in the SQL filter', () => {
      expect(ratingNormalizer.getNeedsNormalizationSQL()).toContain("'TV-Y7-FV'");
    });
  });

  describe('normalizeRating - Case-insensitivity and Trim', () => {
    test('trims outer whitespace from ratings', () => {
      expect(ratingNormalizer.normalizeRating('  PG-13  ', 'movie')).toBe('PG-13');
      expect(ratingNormalizer.normalizeRating(' TV-MA ', 'tv')).toBe('TV-MA');
      expect(ratingNormalizer.normalizeRating(' 16 ', 'movie')).toBe('R');
    });

    test('ignores case variations of standard ratings', () => {
      expect(ratingNormalizer.normalizeRating('pg-13', 'movie')).toBe('PG-13');
      expect(ratingNormalizer.normalizeRating('tv-ma', 'tv')).toBe('TV-MA');
      expect(ratingNormalizer.normalizeRating('unrated', 'movie')).toBe('Unrated');
    });

    test('ignores case variations of mapped ratings', () => {
      expect(ratingNormalizer.normalizeRating('fsk 12', 'movie')).toBe('PG-13');
      expect(ratingNormalizer.normalizeRating('ma15+', 'movie')).toBe('R');
      expect(ratingNormalizer.normalizeRating('u', 'movie')).toBe('G');
    });
  });

  describe('normalizeRatingFromCountry', () => {
    test.each([
      ['L', 'BR', 'movie', 'G'], ['16', 'DE', 'movie', 'R'], ['12A', 'GB', 'movie', 'PG-13'], ['18', 'BR', 'tv', 'TV-MA'],
      ['0', 'DE', 'tv', 'TV-G'], ['IIB', 'HK', 'movie', 'NR'], ['constructor', 'DE', 'movie', 'NR'],
    ])('reads %s from %s for a %s as %s', (rating, country, mediaType, expected) => {
      expect(ratingNormalizer.normalizeRatingFromCountry(rating, country, mediaType)).toBe(expected);
    });

    test('changes nothing for US ratings or when the country is not known', () => {
      for (const country of ['US', null, undefined]) {
        for (const [rating, mediaType] of [['PG-13', 'movie'], ['16', 'movie'], ['TV-14', 'tv'], ['L', 'movie'], ['', 'movie']]) {
          expect(ratingNormalizer.normalizeRatingFromCountry(rating, country, mediaType))
            .toBe(ratingNormalizer.normalizeRating(rating, mediaType));
        }
      }
    });
  });

  describe('buildSqlCaseStatement', () => {
    test('builds case-insensitive movie SQL case statement', () => {
      const sql = ratingNormalizer.buildSqlCaseStatement('movie', 'col');
      expect(sql).toContain("UPPER(TRIM(col)) = 'PG-13'");
      expect(sql).toContain("UPPER(TRIM(col)) = 'UNRATED'");
      expect(sql).toContain("UPPER(TRIM(col)) = 'FSK 12'");
      expect(sql).toContain("col IS NULL");
    });

    test('builds case-insensitive TV SQL case statement', () => {
      const sql = ratingNormalizer.buildSqlCaseStatement('tv', 'col');
      expect(sql).toContain("UPPER(TRIM(col)) = 'TV-MA'");
      expect(sql).toContain("UPPER(TRIM(col)) = '14'");
      expect(sql).toContain("col IS NULL");
    });
  });

  describe('getNormalizedMetadataRatingSQL', () => {
    test('branches SQL generation on media type', () => {
      const sql = ratingNormalizer.getNormalizedMetadataRatingSQL('col_meta', 'col_type');
      expect(sql).toContain("CASE WHEN col_type = 'tv' THEN");
      expect(sql).toContain("col_meta");
    });
  });
});