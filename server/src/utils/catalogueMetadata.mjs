/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { normalizeRatingCountry } from './ageRatings.mjs';
import { carryGenreIds, normalizeGenreIds } from './tmdbGenres.mjs';

/**
 * TMDB facts that travel with `genres` and the age rating: the genre IDs, and
 * the country whose rating system the rating belongs to. Missing fields stay
 * missing, so payloads saved before these fields existed remain readable.
 */
export function captureCatalogueMetadata(source = {}) {
  const country = normalizeRatingCountry(source?.certification_country);
  // Payloads carry one rating. The country describes `certification` only.
  const describesCarriedRating = !source?.content_rating || !source.certification ||
    source.content_rating === source.certification;
  return {
    ...carryGenreIds(source),
    ...(country && describesCarriedRating ? { certification_country: country } : {}),
  };
}

/** Facts just read from TMDB win; a payload fills only what is still missing. */
export function mergeCatalogueMetadata(payload = {}, metadata = {}) {
  const carried = captureCatalogueMetadata(payload);
  if (metadata.certification !== payload?.content_rating) delete carried.certification_country;
  return { ...carried, ...captureCatalogueMetadata(metadata) };
}

/** A later TMDB answer may supply genre IDs, never remove them. */
export function mergeGenreIds(original, incoming) {
  const incomingIds = normalizeGenreIds(incoming?.genre_ids);
  return incomingIds?.length > 0 && !(normalizeGenreIds(original?.genre_ids)?.length > 0)
    ? { genre_ids: incomingIds } : carryGenreIds(original);
}