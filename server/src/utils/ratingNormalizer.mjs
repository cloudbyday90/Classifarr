/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * Rating normalization helper utilities.
 */
import { DEFAULT_RATING_COUNTRY, US_MOVIE_RATINGS, US_TV_RATINGS, readAgeRating } from './ageRatings.mjs';

// The highest age each US rating stands for when another certificate is stored as its US equivalent.
const MOVIE_RATING_UP_TO_AGE = [['G', 6], ['PG', 11], ['PG-13', 14], ['R', 17], ['NC-17', Infinity]];
const TV_RATING_UP_TO_AGE = [['TV-G', 6], ['TV-Y7', 7], ['TV-PG', 12], ['TV-14', 15], ['TV-MA', Infinity]];

const ratingForAge = (upToAge, age) => upToAge.find(([, highestAge]) => age <= highestAge)[0];

function equivalentRatings(upToAge, certificates) {
  return Object.fromEntries(certificates.map(({ value, country }) =>
    [value, ratingForAge(upToAge, readAgeRating(value, country).age)]));
}

const listed = (country, values) => values.map(value => ({ value, country }));

const AGE_TO_MPAA_MAP = {
  ...equivalentRatings(MOVIE_RATING_UP_TO_AGE, [
    ...listed(null, ['0', '6', '7', '10', '12', '13', '14', '15', '16', '17', '18']),
    ...listed('GB', ['U', 'PG', '12A']),
    ...listed('AU', ['M', 'MA15+', 'R18+', 'G']),
    ...listed('DE', ['FSK 0', 'FSK 6', 'FSK 12', 'FSK 16', 'FSK 18']),
    ...listed('US', ['TV-Y', 'TV-Y7', 'TV-Y7-FV', 'TV-G', 'TV-PG', 'TV-14', 'TV-MA']),
  ]),
  // Unrestricted in Australia and New Zealand, unlike an R.
  M: 'PG-13',
};

const AGE_TO_TV_MAP = equivalentRatings(TV_RATING_UP_TO_AGE, [
  ...listed(null, ['7', '10', '12', '13', '14', '15', '16', '17', '18']),
  ...listed('US', US_MOVIE_RATINGS),
]);

const STANDARD_MOVIE_RATINGS = [...US_MOVIE_RATINGS, 'NR', 'Unrated'];
const STANDARD_TV_RATINGS = US_TV_RATINGS.flatMap(rating => rating === 'TV-Y7' ? [rating, 'TV-Y7-FV'] : [rating]);

const ALL_STANDARDS = [...STANDARD_MOVIE_RATINGS, ...STANDARD_TV_RATINGS];
const NEEDS_NORMALIZATION_SQL = `(content_rating ~ '^[0-9]+$'
             OR content_rating NOT IN (${ALL_STANDARDS.map(r => `'${r}'`).join(', ')}))`;

class RatingNormalizer {
  isStandardRating(rating, mediaType = 'movie') {
    if (!rating) {
      return false;
    }

    const standards = mediaType === 'tv' ? STANDARD_TV_RATINGS : STANDARD_MOVIE_RATINGS;
    const normalizedInput = rating.trim().toUpperCase();
    return standards.some(s => s.toUpperCase() === normalizedInput);
  }

  normalizeRating(rating, mediaType = 'movie') {
    if (!rating) {
      return 'NR';
    }

    const trimmed = rating.trim();
    if (trimmed === 'N/A' || trimmed === '') {
      return 'NR';
    }

    const standards = mediaType === 'tv' ? STANDARD_TV_RATINGS : STANDARD_MOVIE_RATINGS;
    const upperTrimmed = trimmed.toUpperCase();
    const standardMatch = standards.find(s => s.toUpperCase() === upperTrimmed);
    if (standardMatch) {
      return standardMatch;
    }

    const map = mediaType === 'tv' ? AGE_TO_TV_MAP : AGE_TO_MPAA_MAP;
    return map[upperTrimmed] || 'NR';
  }

  /** A certificate from a known country, as the US rating that covers the same age. */
  normalizeRatingFromCountry(rating, country, mediaType = 'movie') {
    if (!country || country === DEFAULT_RATING_COUNTRY) return this.normalizeRating(rating, mediaType);
    const { age } = readAgeRating(rating, country);
    return age === null ? 'NR' : ratingForAge(mediaType === 'tv' ? TV_RATING_UP_TO_AGE : MOVIE_RATING_UP_TO_AGE, age);
  }

  /** The rating that OMDb, or else TMDB, gave for this title; null when neither gave one. */
  getProviderRating(item) {
    const rating = [item.metadata?.omdb?.data?.rated, item.metadata?.tmdb?.certification]
      .find(value => typeof value === 'string' && value !== '' && value !== 'N/A');
    return rating === undefined ? null : this.normalizeRating(rating, item.media_type);
  }

  getPriorityRating(item) {
    return this.getProviderRating(item) ?? this.normalizeRating(item.content_rating, item.media_type);
  }

  getNeedsNormalizationSQL() {
    return NEEDS_NORMALIZATION_SQL;
  }

  buildSqlCaseStatement(mediaType = 'movie', columnExpr) {
    const map = mediaType === 'tv' ? AGE_TO_TV_MAP : AGE_TO_MPAA_MAP;
    const standards = mediaType === 'tv' ? STANDARD_TV_RATINGS : STANDARD_MOVIE_RATINGS;
    const escapeSql = (str) => str.replace(/'/g, "''");

    const trimmedUpperExpr = `UPPER(TRIM(${columnExpr}))`;

    const standardCases = standards
      .map(r => `WHEN ${trimmedUpperExpr} = '${escapeSql(r.toUpperCase())}' THEN '${escapeSql(r)}'`)
      .join('\n      ');

    const cases = Object.entries(map)
      .map(([key, value]) => `WHEN ${trimmedUpperExpr} = '${escapeSql(key.toUpperCase())}' THEN '${escapeSql(value)}'`)
      .join('\n      ');

    return `CASE
      WHEN ${columnExpr} IS NULL OR TRIM(BOTH ' ' FROM ${columnExpr}) = '' OR TRIM(BOTH ' ' FROM ${columnExpr}) = 'N/A' THEN 'NR'
      ${standardCases}
      ${cases}
      ELSE 'NR'
    END`;
  }

  getNormalizedMetadataRatingSQL(metadataExpr, mediaTypeExpr) {
    const movieCase = this.buildSqlCaseStatement('movie', metadataExpr);
    const tvCase = this.buildSqlCaseStatement('tv', metadataExpr);
    return `CASE WHEN ${mediaTypeExpr} = 'tv' THEN ${tvCase} ELSE ${movieCase} END`;
  }
}

export const ratingNormalizer = new RatingNormalizer();

export { NEEDS_NORMALIZATION_SQL, RatingNormalizer };
