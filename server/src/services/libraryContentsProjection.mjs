/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { readAgeRating } from '../utils/ageRatings.mjs';
import { captureCatalogueMetadata } from '../utils/catalogueMetadata.mjs';
import { normalizeKeywordSet } from '../utils/evidenceTextMatch.mjs';
import { normalizeOrganizationName, normalizeProductionCompanies } from '../utils/metadataOrganizations.mjs';
import { readCatalogueGenres } from '../utils/tmdbGenres.mjs';
import { EVIDENCE_STRENGTHS } from './contentCategoryDetector.mjs';
import { CONTENT_CATEGORY_RECORD_VERSION } from './contentCategoryRecord.mjs';
import { projectClassificationCandidateMetadata } from './inventoryMetadataProjection.mjs';
import { normalizeOriginalLanguage, readInventoryTmdbObservation } from './inventoryTmdbObservation.mjs';

/** Where a title's genres come from. After some_names, a genre that is not listed may still apply. */
export const GENRE_SOURCES = Object.freeze({ CATALOGUE: 'catalogue', NAMES: 'names', SOME_NAMES: 'some_names' });

/** The fields two titles are compared by, in the order they are reported. */
export const CONTENTS_FIELDS = Object.freeze(['genres', 'studio', 'rating', 'keywords', 'language', 'decade', 'category']);

/**
 * "DE/16": a rating means something only together with its country. One without a country is read as a US
 * rating, then as a rating of the installation's own country. Anything else is unknown, never a mismatch.
 */
function comparableRating(certificate, country, ratingCountry) {
  const rating = [country, ratingCountry].map(value => readAgeRating(certificate, value))
    .find(({ age, system }) => age !== null && system !== null);
  return rating ? `${rating.country}/${rating.code}` : null;
}

/**
 * TMDB lists every company behind a title, a media server only one of them, so TMDB's list is used on both
 * sides. The single name stands in until TMDB has been asked; an empty list means that there is none to compare.
 */
function comparableStudios(companies, studio) {
  const names = normalizeProductionCompanies(companies)?.map(({ name }) => name) ?? [normalizeOrganizationName(studio)];
  return [...new Set(names.filter(Boolean).map(name => name.toLowerCase()))].sort();
}

function comparableDecade(value) {
  const year = Number(value);
  return Number.isInteger(year) && year >= 1800 && year < 2200 ? String(year - year % 10) : null;
}

function strongCategories(detections) {
  return (Array.isArray(detections) ? detections : [])
    .filter(({ strength }) => strength === EVIDENCE_STRENGTHS.STRONG).map(({ type }) => type).sort();
}

function projectContents({ mediaType, genres, companies, studio, rating, keywords, language, year, detections, failed = [] }) {
  const { ids, complete, fromCatalogue } = readCatalogueGenres(genres, mediaType);
  const namesRead = complete ? GENRE_SOURCES.NAMES : GENRE_SOURCES.SOME_NAMES;
  return {
    mediaType,
    genres: ids.sort((a, b) => a - b),
    genresFrom: fromCatalogue ? GENRE_SOURCES.CATALOGUE : namesRead,
    studio: comparableStudios(companies, studio),
    rating,
    keywords: [...normalizeKeywordSet(keywords)].sort(),
    language: normalizeOriginalLanguage(language),
    decade: comparableDecade(year),
    category: strongCategories(detections),
    failed,
  };
}

/**
 * A library item in the fields a request is compared by. `row` needs media_type, tmdb_id, genres, studio,
 * content_rating, year and metadata with inventory_tmdb and content_categories. TMDB facts count only when they
 * were stored for this exact title. `ratingCountry` is the country whose ratings the installation asks TMDB for.
 */
export function projectLibraryContents(row, { ratingCountry = null } = {}) {
  const observation = readInventoryTmdbObservation(row);
  const categories = row.metadata?.content_categories;
  return projectContents({
    mediaType: row.media_type,
    genres: { genres: row.genres, genre_ids: observation?.genre_ids },
    companies: observation && row.metadata.inventory_tmdb.production_companies,
    studio: row.studio,
    rating: comparableRating(row.content_rating, null, ratingCountry),
    keywords: observation?.keywords,
    language: observation?.original_language,
    year: row.year,
    detections: categories?.version === CONTENT_CATEGORY_RECORD_VERSION ? categories.detections : [],
  });
}

/** The same fields from the metadata of a request, once it has been enriched and its categories were detected. */
export function projectRequestContents(metadata, { ratingCountry = null } = {}) {
  return projectContents({
    mediaType: metadata.media_type,
    genres: metadata,
    companies: metadata.production_companies,
    studio: metadata.studio,
    rating: comparableRating(projectClassificationCandidateMetadata(metadata).rating,
      captureCatalogueMetadata(metadata).certification_country, ratingCountry),
    keywords: metadata.keywords,
    language: metadata.original_language,
    year: metadata.year,
    detections: metadata.contentAnalysis?.detections,
    failed: metadata.contentAnalysis?.status === 'error' ? ['category'] : [],
  });
}
