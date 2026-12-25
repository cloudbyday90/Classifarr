/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 */

import { canonicalMediaType, payloadMediaType, positiveDatabaseInteger } from './mediaIdentityValues.mjs';
import { parsePayload } from '../utils/queueHelpers.mjs';
import { normalizeMetadataList } from '../utils/metadataNormalization.mjs';
import { captureOrganizationMetadata } from '../utils/metadataOrganizations.mjs';
import { carryGenreIds } from '../utils/tmdbGenres.mjs';
import { readInventoryTmdbObservation } from './inventoryTmdbObservation.mjs';
import { captureEnrichmentSource } from './queueEnrichmentSourceGuard.mjs';
import { SOURCE_CONFLICT_AUTHORITY_RETENTION_DAYS, sourceConflictAuthorityPredicateForMediaServerItem } from './sourceConflictAuthorityGuard.mjs';
import { RETRY_OWNS_METADATA_PROVIDERS_SQL } from './queueMetadataRefillPolicy.mjs';

export function captureQueueEnrichmentPayload(payload) {
  const mediaType = payloadMediaType(payload);
  if (!mediaType) return null;
  const captured = JSON.parse(JSON.stringify(payload));
  Object.assign(captured, captureOrganizationMetadata(captured));
  captured.media = { ...captured.media, media_type: mediaType };
  if (captured.media_type !== undefined) captured.media_type = mediaType;
  return captured;
}

/** Verify source identity before provider calls; never derive type from a library. */
export async function prepareQueueEnrichmentPayload(payload, query) {
  const captured = captureQueueEnrichmentPayload(payload);
  if (!captured) return null;
  delete captured.source_identity_snapshot;
  delete captured.source_conflict_blocks_authority;
  delete captured.metadata_providers_retry_owned;
  delete captured.inventory_tmdb_retry_after;
  delete captured.inventory_tmdb_lease_until;
  delete captured.category_source;
  const ids = [captured.tmdbId, captured.tmdb_id].filter((value) => value !== null && value !== undefined);
  if (ids.some((id) => !positiveDatabaseInteger(id)) ||
      new Set(ids.map(positiveDatabaseInteger)).size > 1) return null;
  captured.tmdb_id = ids.length ? positiveDatabaseInteger(ids[0]) : null;
  delete captured.tmdbId;
  if (captured.itemId === null || captured.itemId === undefined) return captured;
  const itemId = positiveDatabaseInteger(captured.itemId);
  if (!itemId) return null;
  const result = await query(`SELECT msi.tmdb_id, msi.media_type, msi.library_id, msi.metadata, msi.tags, msi.studio,
    msi.media_server_id, msi.external_id, msi.title, msi.year, msi.imdb_id, msi.tvdb_id,
    msi.genres, COALESCE(msi.original_rating, msi.content_rating) AS source_rating,
    msi.inventory_tmdb_attempted_at::text, msi.inventory_tmdb_fetched_at,
    msi.inventory_tmdb_retry_after, msi.inventory_tmdb_lease_until,
    ${RETRY_OWNS_METADATA_PROVIDERS_SQL} AS metadata_providers_retry_owned,
    ${sourceConflictAuthorityPredicateForMediaServerItem('$2')} AS source_conflict_blocks_authority,
    l.name AS library_name FROM media_server_items msi
    LEFT JOIN libraries l ON msi.library_id = l.id WHERE msi.id = $1`, [itemId, SOURCE_CONFLICT_AUTHORITY_RETENTION_DAYS]);
  const row = result.rows[0];
  if (!row || canonicalMediaType(row.media_type) !== captured.media.media_type) return null;
  const libraryId = positiveDatabaseInteger(row.library_id);
  const storedTmdbId = row.tmdb_id == null ? null : positiveDatabaseInteger(row.tmdb_id);
  if (!libraryId || (row.tmdb_id != null && !storedTmdbId) ||
      (captured.source_library_id != null && positiveDatabaseInteger(captured.source_library_id) !== libraryId) ||
      (storedTmdbId && captured.tmdb_id && storedTmdbId !== captured.tmdb_id)) return null;
  const metadata = parsePayload(row.metadata);
  captured.itemId = itemId;
  captured.source_identity_snapshot = captureEnrichmentSource(row);
  captured.source_conflict_blocks_authority = row.source_conflict_blocks_authority === true;
  captured.metadata_providers_retry_owned = row.metadata_providers_retry_owned === true;
  for (const field of ['title', 'year', 'imdb_id', 'tvdb_id']) captured[field] = row[field] ?? null;
  // A queued ID can outlive source replacement; only the current row owns it.
  captured.tmdb_id = storedTmdbId;
  captured.source_library_id = libraryId;
  captured.source_library_name = row.library_name || captured.source_library_name;
  captured.posterPath ||= metadata?.posterPath;
  captured.poster_path ||= metadata?.poster_path;
  captured.inventory_tmdb = metadata?.inventory_tmdb;
  captured.inventory_tmdb_attempted_at = row.inventory_tmdb_attempted_at;
  captured.inventory_tmdb_fetched_at = row.inventory_tmdb_fetched_at;
  captured.inventory_tmdb_retry_after = row.inventory_tmdb_retry_after;
  captured.inventory_tmdb_lease_until = row.inventory_tmdb_lease_until;
  // Older queued payloads may contain source tags as keywords or a fabricated English default.
  const observation = readInventoryTmdbObservation({ ...row, metadata });
  captured.keywords = observation?.keywords || [];
  captured.original_language = observation?.original_language ?? null;
  delete captured.genre_ids;
  Object.assign(captured, carryGenreIds(observation));
  captured.tags = normalizeMetadataList(row.tags);
  // What a library sync evaluates for this item, so both arrive at the same categories.
  captured.category_source = { title: row.title, genres: normalizeMetadataList(row.genres),
    content_rating: row.source_rating ?? null, summary: metadata?.summary ?? null };
  // Refresh old queued observations only after the current source identity is verified.
  Object.assign(captured, captureOrganizationMetadata({ studio: row.studio }));
  return captured;
}
