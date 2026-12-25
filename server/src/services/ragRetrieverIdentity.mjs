/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: licensed under GPL-3.0
 * See LICENSE file for details.
 */

const MEDIA_TYPES = new Set(['movie', 'tv']);
const MAX_INTEGER = 2_147_483_647;

function positiveInteger(value) {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 && parsed <= MAX_INTEGER ? parsed : null;
}

/**
 * Describes the title being classified, so a live search can stay within its
 * media type and leave the title itself out of its own evidence.
 *
 * Identity is media type plus TMDB ID. TMDB numbers movies and series
 * separately, so an ID without a known media type identifies nothing.
 */
export function resolveRetrievalIdentity(metadata = {}) {
  const rawMediaType = String(metadata?.media_type ?? metadata?.mediaType ?? '').trim().toLowerCase();
  const mediaType = MEDIA_TYPES.has(rawMediaType) ? rawMediaType : null;
  const title = typeof metadata?.title === 'string' && metadata.title.trim() ? metadata.title.trim() : null;
  return Object.freeze({
    mediaType,
    tmdbId: mediaType === null ? null : positiveInteger(metadata?.tmdb_id ?? metadata?.tmdbId),
    title,
    year: positiveInteger(metadata?.year),
  });
}

/**
 * Builds the matching `classification_history AS ch` conditions. A row without
 * a TMDB ID, or a request without one, falls back to the same title and year;
 * an unknown year matches any year. Every condition keeps rows it cannot judge,
 * so a missing value never empties the results.
 */
export function buildRetrievalIdentityFilter(identity, firstParameter) {
  if (!identity) return { sql: '', values: [] };
  const values = [];
  const bind = (value, type) => {
    values.push(value);
    return `$${firstParameter + values.length - 1}::${type}`;
  };
  const conditions = [];

  if (identity.mediaType) {
    conditions.push(`AND ch.media_type = ${bind(identity.mediaType, 'text')}`);
  }

  let sameTitle = null;
  if (identity.title) {
    sameTitle = `lower(btrim(ch.title)) = lower(${bind(identity.title, 'text')})`;
    if (identity.year) {
      sameTitle += ` AND (ch.year IS NULL OR ch.year = ${bind(identity.year, 'integer')})`;
    }
  }
  if (identity.tmdbId) {
    conditions.push(`AND (CASE WHEN ch.tmdb_id IS NOT NULL THEN ch.tmdb_id = ${bind(identity.tmdbId, 'integer')}
                    ELSE ${sameTitle ?? 'false'} END) IS NOT TRUE`);
  } else if (sameTitle) {
    conditions.push(`AND (${sameTitle}) IS NOT TRUE`);
  }

  return { sql: conditions.join('\n                '), values };
}
