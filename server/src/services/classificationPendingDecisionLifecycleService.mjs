/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 */

import * as defaultDb from '../config/database.mjs';
import { createLogger } from '../utils/logger.mjs';
import { REQUEST_QUALITY_IDS } from '../utils/requestQuality.mjs';
import { hasQualityRule } from './libraryTieRuleQuality.mjs';
import { OWN_4K_QUESTION } from './pendingDecisionIdentitySql.mjs';
import { pendingDecisionPredecessorId, validatePendingDecisionInsertedId } from './pendingDecisionRowIds.mjs';
import { MARK_SUPERSEDED_PENDING_NOTIFICATIONS_READ_SQL } from './pendingDecisionNotificationSql.mjs';

export const CLASSIFICATION_PENDING_DECISION_IDENTITY_VERSION =
  'classification.pending_decision_identity.v1';
/** Fixed reason on a decision replaced by a newer one for the same item (also written by repair migrations). */
export const PENDING_DECISION_SUPERSEDED_REASON = 'Superseded by a newer decision for the same media item';
const SUPERSEDE_PENDING_DECISIONS_SQL = `UPDATE classification_history
           SET status = 'reclassified',
               clarification_status = 'superseded',
               pending_reason = '${PENDING_DECISION_SUPERSEDED_REASON}',
               policy_question = NULL
           WHERE id = ANY($1::bigint[])`;

const logger = createLogger('classificationPendingDecisionLifecycleService');

const ACTIVE_PENDING_STATUSES = Object.freeze([
  'awaiting_decision',
  'pending_retry',
]);

function asObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function positiveInteger(value) {
  const numericValue = Number(value);
  return Number.isInteger(numericValue) && numericValue > 0 ? numericValue : null;
}

function normalizedMediaType(value) {
  const mediaType = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return mediaType === 'movie' || mediaType === 'tv' ? mediaType : null;
}

function normalizedOpaqueIdentifier(value, maximumLength = 240) {
  if (value === null || value === undefined) return null;

  const identifier = String(value)
    .normalize('NFKC')
    .trim();
  if (!identifier || identifier.length > maximumLength || /[\u0000-\u001F\u007F]/.test(identifier)) {
    return null;
  }
  return identifier;
}

function normalizedTitle(value) {
  if (typeof value !== 'string') return null;

  const title = value
    .normalize('NFKC')
    .trim()
    .toLocaleLowerCase('en-US')
    .replace(/\s+/g, ' ');
  return title && title.length <= 500 ? title : null;
}

function normalizedYear(value) {
  const year = Number(value);
  return Number.isInteger(year) && year >= 1870 && year <= 9999 ? year : null;
}

function metadataPositiveInteger(metadata, keys) {
  for (const key of keys) {
    const value = positiveInteger(metadata?.[key]);
    if (value) return value;
  }
  return null;
}

function metadataOpaqueIdentifier(metadata, keys) {
  for (const key of keys) {
    const value = normalizedOpaqueIdentifier(metadata?.[key]);
    if (value) return value;
  }
  return null;
}

/**
 * Returns a key only when the item identity is unambiguous. A title-only
 * collision must remain independently reviewable rather than being merged.
 */
export function buildPendingDecisionIdentity({
  metadata = {},
  tmdbId = null,
  mediaType = null,
  title = null,
  year = null,
} = {}) {
  const source = asObject(metadata);
  const resolvedMediaType = normalizedMediaType(mediaType ?? source.media_type ?? source.mediaType);
  if (!resolvedMediaType) return null;

  const resolvedTmdbId = positiveInteger(tmdbId ?? source.tmdb_id ?? source.tmdbId);
  if (resolvedTmdbId) {
    return {
      version: CLASSIFICATION_PENDING_DECISION_IDENTITY_VERSION,
      key: `tmdb:${resolvedMediaType}:${resolvedTmdbId}`,
      kind: 'tmdb',
    };
  }

  const sourceLibraryId = metadataPositiveInteger(source, [
    'source_library_id',
    'sourceLibraryId',
  ]);
  const mediaItemId = metadataOpaqueIdentifier(source, [
    'media_item_id',
    'mediaItemId',
    'item_id',
    'itemId',
    'server_item_id',
    'serverItemId',
  ]);
  const mediaServerId = metadataOpaqueIdentifier(source, [
    'media_server_id',
    'mediaServerId',
    'server_id',
    'serverId',
  ]);
  const mediaItemScope = mediaServerId || (sourceLibraryId ? `source_library:${sourceLibraryId}` : null);
  if (mediaItemId && mediaItemScope) {
    return {
      version: CLASSIFICATION_PENDING_DECISION_IDENTITY_VERSION,
      key: `media_server_item:${resolvedMediaType}:${mediaItemScope}:${mediaItemId}`,
      kind: 'media_server_item',
    };
  }

  const resolvedTitle = normalizedTitle(title ?? source.title);
  const resolvedYear = normalizedYear(year ?? source.year);
  if (sourceLibraryId && resolvedTitle && resolvedYear) {
    return {
      version: CLASSIFICATION_PENDING_DECISION_IDENTITY_VERSION,
      key: `source_title_year:${resolvedMediaType}:${sourceLibraryId}:${resolvedYear}:${resolvedTitle}`,
      kind: 'source_title_year',
    };
  }

  return null;
}

const IDENTITY_READ_TIMEOUT_MS = 3000;

/** `metadata` is what is saved with the title, and says what was requested. */
const isFor4k = metadata => metadata?.request?.quality === REQUEST_QUALITY_IDS.UHD;

/**
 * Like buildPendingDecisionIdentity, for a decision that is about to be saved. Where a rule sends requests for 4K and
 * standard requests to different libraries, a title can wait for both answers, so a request for 4K has a question of its
 * own. It keeps that key while it waits, also when the rule is removed. A key that was shared when the rule was made
 * stays shared.
 *
 * When the rules can't be read, the request gets its own question as well: then none is replaced by mistake.
 */
export async function resolvePendingDecisionIdentity(database, input) {
  const identity = buildPendingDecisionIdentity(input);
  if (identity?.kind !== 'tmdb' || !isFor4k(input.metadata)) return identity;
  let isSeparate = true;
  try {
    isSeparate = await hasQualityRule(database, normalizedMediaType(input.mediaType ?? input.metadata.media_type));
  } catch (error) {
    logger.warn('The rules for requests for 4K could not be read; this one gets a question of its own', { error: error.message });
  }
  return isSeparate ? { ...identity, key: `${identity.key}${OWN_4K_QUESTION}` } : identity;
}

/** The identity of a title that was saved already: its question belongs to the key it was saved with, whatever the rules are now. */
export async function readSavedDecisionIdentity(database, { classificationId, metadata }) {
  const identity = buildPendingDecisionIdentity({ metadata });
  if (identity?.kind !== 'tmdb' || !isFor4k(metadata)) return identity;
  const { rows: [saved] } = await database.withTransaction(client => client.query(
    'SELECT pending_identity_key FROM classification_history WHERE id = $1 LIMIT 1', [classificationId]),
  { signal: new AbortController().signal, readOnly: true, timeoutMs: IDENTITY_READ_TIMEOUT_MS });
  return { ...identity, key: saved?.pending_identity_key ?? identity.key };
}

export function isActivePendingDecisionStatus(status) {
  return ACTIVE_PENDING_STATUSES.includes(status);
}

export class ClassificationPendingDecisionLifecycleService {
  constructor(deps = {}) {
    this.db = deps.db || defaultDb;
  }

  async persist({
    status,
    identity = null,
    insert,
    client = null,
    beforeWrite = null,
  } = {}) {
    if (!isActivePendingDecisionStatus(status) || !identity?.key || typeof insert !== 'function') {
      if (beforeWrite) {
        if (identity?.key) await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [identity.key]);
        await beforeWrite();
      }
      return {
        classificationId: await insert(client, []),
        supersededClassificationIds: [],
      };
    }

    // Lightweight unit-test database doubles intentionally expose only query.
    // Production database configuration always supplies withTransaction.
    if (typeof this.db.withTransaction !== 'function') {
      return {
        classificationId: await insert(null, []),
        supersededClassificationIds: [],
      };
    }

    const writePending = async (executor) => {
      // The partial unique index is the durable invariant. This lock gives the
      // replacement workflow deterministic ordering before it releases an old
      // decision and creates its successor.
      await executor.query('SELECT pg_advisory_xact_lock(hashtext($1))', [identity.key]);

      const activeResult = await executor.query(
        `SELECT id
         FROM classification_history
         WHERE pending_identity_key = $1
           AND status IN ('awaiting_decision', 'pending_retry')
         ORDER BY created_at DESC, id DESC
         FOR UPDATE`,
        [identity.key],
      );
      const supersededClassificationIds = activeResult.rows
        .map((row) => pendingDecisionPredecessorId(row.id));
      await beforeWrite?.();

      if (supersededClassificationIds.length > 0) {
        await executor.query(SUPERSEDE_PENDING_DECISIONS_SQL, [supersededClassificationIds]);
        await executor.query(
          MARK_SUPERSEDED_PENDING_NOTIFICATIONS_READ_SQL,
          [supersededClassificationIds],
        );
      }

      const classificationId = validatePendingDecisionInsertedId(await insert(executor, supersededClassificationIds));

      if (supersededClassificationIds.length > 0) {
        await executor.query(
          `UPDATE classification_history
           SET metadata = jsonb_set(
             COALESCE(metadata, '{}'::jsonb),
             '{pending_decision_lifecycle}',
             jsonb_build_object(
               'version', $2::text,
               'state', 'superseded',
               'superseded_by_classification_id', $3::jsonb,
               'superseded_at', NOW()
             ),
             true
           )
           WHERE id = ANY($1::bigint[])`,
          [
            supersededClassificationIds,
            CLASSIFICATION_PENDING_DECISION_IDENTITY_VERSION,
            JSON.stringify(classificationId),
          ],
        );
      }

      return { classificationId, supersededClassificationIds };
    };
    return client ? writePending(client) : this.db.withTransaction(writePending);
  }
}

export const classificationPendingDecisionLifecycleService =
  new ClassificationPendingDecisionLifecycleService();
