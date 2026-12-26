/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 */

import { unreviewedPlacementSql } from './automaticPlacements.mjs';
import { applyPgvectorRecallSettings, resolvePgvectorRecallTuning } from './pgvectorRecallTuning.mjs';
import { heldOutSemanticStudyParameters, applyHeldOutSemanticStudyQuerySettings } from './heldOutSemanticStudyScope.mjs';
import { buildRetrievalIdentityFilter } from './ragRetrieverIdentity.mjs';

/**
 * One parameterized SQL definition for production and isolated plan measurements.
 * A live search passes the identity of the title being classified; a held-out
 * study defines its own exclusions instead. Only a live search also reads which
 * matches are automatic placements that nobody reviewed yet.
 */
export function buildSemanticVectorSearchQuery({ vectorString, imageVectorString, textWeight, imageWeight, candidateLimit, limit, heldOutScope, identity }) {
  const identityFilter = buildRetrievalIdentityFilter(heldOutScope === undefined ? identity : undefined, 7);
  const exclusions = heldOutScope === undefined ? identityFilter.values : heldOutSemanticStudyParameters(heldOutScope);
  return { text: `
            WITH candidates AS (
                SELECT
                    ce.id,
                    ce.classification_id,
                    ch.title,
                    ch.media_type,
                    ch.library_id,
                    COALESCE(ch.library_name, l.name) AS library_name,
                    ch.status,
                    ch.method,
                    ch.confidence,
                    ch.created_at,
                    1 - (ce.embedding <=> $1::vector) as text_similarity,
                    ce.image_embedding
                FROM classification_embeddings ce
                JOIN classification_history ch ON ce.classification_id = ch.id
                LEFT JOIN libraries l ON l.id = ch.library_id
                WHERE ce.is_stale = false
                AND ch.library_id IS NOT NULL
                ${heldOutScope === undefined ? `AND ce.embedding IS NOT NULL
                ${identityFilter.sql}` : `AND ch.tmdb_id > 0
                AND ch.media_type IN ('movie', 'tv')
                AND NOT EXISTS (
                  SELECT 1 FROM unnest($7::text[], $8::integer[]) AS held(media_type, tmdb_id)
                  WHERE held.media_type = ch.media_type AND held.tmdb_id = ch.tmdb_id
                )`}
                ORDER BY ce.embedding <=> $1::vector${heldOutScope === undefined ? '' : ', ce.id ASC'}
                LIMIT $5
            )
            SELECT
                c.id,
                c.classification_id,
                c.title,
                c.media_type,
                c.library_id,
                c.library_name,
                c.status,
                c.method,
                c.confidence,
                c.created_at,
                c.text_similarity,
                CASE
                    WHEN $2::vector IS NULL OR c.image_embedding IS NULL THEN NULL
                    ELSE 1 - (c.image_embedding <=> $2::vector)
                END as image_similarity,
                CASE
                    WHEN $2::vector IS NULL OR c.image_embedding IS NULL
                        THEN c.text_similarity
                    ELSE
                        ($3 * c.text_similarity) +
                        ($4 * (1 - (c.image_embedding <=> $2::vector)))
                END as combined_similarity${heldOutScope === undefined ? `,
                (SELECT ${unreviewedPlacementSql('placed')} FROM classification_history placed
                  WHERE placed.id = c.classification_id) AS unreviewed_automatic_placement` : ''}
            FROM candidates c
            ORDER BY combined_similarity DESC${heldOutScope === undefined ? '' : ', c.id ASC'}
            LIMIT $6
        `, values: [vectorString, imageVectorString, textWeight, imageWeight, candidateLimit, limit, ...exclusions] };
}

/**
 * The row filters apply after the approximate index has chosen neighbours. An
 * iterative scan keeps reading until enough rows pass, but it stops at its own
 * scan limit and older pgvector releases have no iterative scan at all. A live
 * search that comes back short is therefore repeated once without the index, so
 * a rare media type gets every match it has instead of silently fewer.
 */
export async function executeSemanticVectorSearch(db, options) {
  const query = buildSemanticVectorSearchQuery(options);
  return db.withTransaction(async (client) => {
    if (options.heldOutScope !== undefined) await applyHeldOutSemanticStudyQuerySettings(client, options.heldOutScope);
    await applyPgvectorRecallSettings(client, options.recallTuning ?? resolvePgvectorRecallTuning());
    const result = await client.query(query.text, query.values);
    if (options.heldOutScope !== undefined || result.rows.length >= options.limit) return result;
    await client.query("SELECT set_config('enable_indexscan', 'off', true)");
    return client.query(query.text, query.values);
  }, options.signal ? { signal: options.signal, readOnly: true } : undefined);
}

export function mapSearchResults(rows, { textWeight, imageWeight, threshold, applyThreshold }) {
  if (rows.length === 0) {
    return { matches: [], allBelowThreshold: false };
  }

  const normalizedTextWeight = Math.round(textWeight * 100) / 100;
  const normalizedImageWeight = Math.round(imageWeight * 100) / 100;
  const filteredRows = applyThreshold
    ? rows.filter((row) => row.combined_similarity >= threshold)
    : rows;
  const matches = filteredRows
    .map((row) => ({
      classificationId: row.classification_id,
      title: row.title,
      mediaType: row.media_type,
      libraryId: row.library_id,
      libraryName: row.library_name,
      status: row.status,
      method: row.method,
      confidence: row.confidence,
      similarity: Math.round(row.combined_similarity * 100) / 100,
      textSimilarity: Math.round((row.text_similarity ?? 0) * 100) / 100,
      imageSimilarity: row.image_similarity === null || row.image_similarity === undefined
        ? null
        : Math.round(row.image_similarity * 100) / 100,
      textWeight: normalizedTextWeight,
      imageWeight: normalizedImageWeight,
      date: row.created_at,
      ...(row.unreviewed_automatic_placement === true && { unreviewedAutomaticPlacement: true }),
    }));

  const allBelowThreshold = applyThreshold && matches.length === 0 && rows.length > 0;
  return { matches, allBelowThreshold };
}
