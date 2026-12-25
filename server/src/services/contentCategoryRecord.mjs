/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { AGE_BAND_IDS, certificateAgeBand } from '../utils/ageRatings.mjs';
import { normalizeMetadataList } from '../utils/metadataNormalization.mjs';
import { normalizeGenreIds } from '../utils/tmdbGenres.mjs';
import { readInventoryTmdbObservation } from './inventoryTmdbObservation.mjs';

/** Version of the stored record, not of the category definitions that filled it. */
export const CONTENT_CATEGORY_RECORD_VERSION = 1;
export const CONTENT_CATEGORY_INPUTS = Object.freeze({ MEDIA_SERVER: 'media_server', CATALOGUE: 'catalogue' });

/** Tells "nothing found" from "there was little to look at". */
export function describeAvailableEvidence(metadata) {
  return {
    genre_ids: (normalizeGenreIds(metadata.genre_ids) ?? []).length > 0,
    keywords: normalizeMetadataList(metadata.keywords).length > 0,
    original_language: typeof metadata.original_language === 'string' && metadata.original_language.trim() !== '',
    certificate_band: certificateAgeBand(
      metadata.certification || metadata.content_rating, metadata.certification_country) !== AGE_BAND_IDS.UNKNOWN,
  };
}

/** The value of media_server_items.metadata.content_categories. "Nothing found" is a record with status 'none'. */
function buildContentCategoryRecord({ status, detections }, input, metadata, now) {
  return {
    version: CONTENT_CATEGORY_RECORD_VERSION,
    status,
    types: detections.map(({ type }) => type),
    detections: detections.map(({ type, strength, evidence }) => (
      { type, strength, evidence: [...new Set(evidence.map(({ kind }) => kind))] })),
    input,
    detected_at: now.toISOString(),
    evidence_available: describeAvailableEvidence(metadata),
  };
}

/**
 * Evaluates one library item and returns the metadata keys to store. TMDB facts are used when they were stored
 * for this exact title. A failed evaluation returns no categories, so the earlier ones stay, and the time it failed.
 */
export async function evaluateInventoryCategories(item, analyze, now = new Date()) {
  const observation = readInventoryTmdbObservation(item);
  const metadata = {
    title: item.title, overview: item.metadata?.summary, genres: item.genres,
    content_rating: item.content_rating, media_type: item.media_type, ...observation,
  };
  const analysis = await analyze(metadata);
  if (analysis?.status === 'error') return { content_categories_failed_at: now.toISOString() };
  if (analysis?.analyzed !== true) return {};
  const input = observation ? CONTENT_CATEGORY_INPUTS.CATALOGUE : CONTENT_CATEGORY_INPUTS.MEDIA_SERVER;
  return { content_categories: buildContentCategoryRecord(analysis, input, metadata, now) };
}

/** Categories found with TMDB facts are not replaced by an evaluation that had none, for the same title. */
export function keepsCatalogueCategories(stored, evaluated) {
  return stored?.input === CONTENT_CATEGORY_INPUTS.CATALOGUE
    && evaluated?.input === CONTENT_CATEGORY_INPUTS.MEDIA_SERVER;
}
