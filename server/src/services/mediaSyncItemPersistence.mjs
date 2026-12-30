/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { canonicalMediaType, positiveDatabaseInteger } from './mediaIdentityValues.mjs';
import { decideSyncedIdentity, normalizeSourceProviderIds, sourceMetadata } from './mediaSourceIdentity.mjs';
import { normalizeMetadataList } from '../utils/metadataNormalization.mjs';
import { ratingNormalizer } from '../utils/ratingNormalizer.mjs';
import { evaluateInventoryCategories, keepsCatalogueCategories } from './contentCategoryRecord.mjs';
import { READ_SYNC_ITEM, UPSERT_SYNC_ITEM } from './mediaSyncItemQueries.mjs';

/** Validate and copy the item before acquiring any recovery transaction locks. */
export function prepareSyncedMediaItem(mediaServerId, item) {
  const incoming = structuredClone(item);
  const ids = normalizeSourceProviderIds(incoming);
  const mediaType = canonicalMediaType(incoming.media_type);
  if (!positiveDatabaseInteger(mediaServerId) || !ids || !mediaType ||
      typeof incoming.external_id !== 'string' || !incoming.external_id.trim()) return null;
  Object.assign(incoming, ids, { media_server_id: mediaServerId, media_type: mediaType,
    metadata: sourceMetadata(incoming.metadata) });
  const genres = normalizeMetadataList(incoming.genres);
  const tags = normalizeMetadataList(incoming.tags);
  const collections = normalizeMetadataList(incoming.collections);
  // These keys are server-owned: the marker stays with enrichment, categories come from the evaluation below.
  delete incoming.metadata.content_analysis;
  delete incoming.metadata.content_categories;
  delete incoming.metadata.content_categories_failed_at;
  return { incoming, ids, mediaType, genres, tags, collections };
}

/** A title keeps its stored TMDB facts across syncs, so its categories are evaluated with them. */
async function updateContentCategories(metadata, item, analyze) {
  const evaluated = await evaluateInventoryCategories({ ...item, metadata }, analyze);
  if (evaluated.content_categories) {
    delete metadata.content_categories_failed_at;
    // The merge kept stored categories only if they belong to this same title.
    if (keepsCatalogueCategories(metadata.content_categories, evaluated.content_categories)) return;
  }
  Object.assign(metadata, evaluated);
}

/**
 * Database-only write, also used inside the guarded recovery transaction. `analyze` therefore comes from
 * contentTypeAnalyzer.forBatch, which has already read its settings and makes no query.
 */
export async function persistPreparedSyncItem(mediaServerId, libraryId, prepared, query, analyze) {
  const { incoming, ids, mediaType, genres, tags, collections } = prepared;
  for (let attempt = 0; attempt < 3; attempt++) {
    const { rows } = await query(READ_SYNC_ITEM, [mediaServerId, incoming.external_id]);
    const current = rows[0];
    const decision = decideSyncedIdentity(current, incoming);
    // A source without an age rating must not erase the one that a provider gave for this same title.
    const contentRating = incoming.content_rating ||
      ratingNormalizer.getProviderRating({ media_type: mediaType, metadata: decision.metadata });
    await updateContentCategories(decision.metadata, { ...incoming, genres, content_rating: contentRating,
      tmdb_id: decision.tmdbId }, analyze);
    const updated = await query(UPSERT_SYNC_ITEM, [mediaServerId, libraryId, incoming.external_id,
      decision.tmdbId, ids.imdb_id, ids.tvdb_id, incoming.title, incoming.original_title || null,
      incoming.year || null, mediaType, genres, tags, collections, incoming.studio || null,
      contentRating, incoming.added_at || null, JSON.stringify(decision.metadata),
      current?.source_revision ?? null, decision.preserveRating]);
    if (updated.rowCount === 1) return 'synced';
  }
  return 'concurrent_source_change';
}

/** Capture once, then recompute from the current row after any concurrent writer. */
export async function persistSyncedMediaItem(mediaServerId, libraryId, item, { query, analyze }) {
  const prepared = prepareSyncedMediaItem(mediaServerId, item);
  return prepared ? persistPreparedSyncItem(mediaServerId, libraryId, prepared, query, analyze) : 'invalid_source_identity';
}
