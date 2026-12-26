/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 */

import * as defaultDb from '../config/database.mjs';
import { canonicalDatabaseBigintId, parseCanonicalDatabaseInt32Id } from './databaseIntegerValues.mjs';

const MAX_ROUTING_VALUE_LENGTH = 120;
const MAX_ROUTING_ERROR_LENGTH = 500;
const ROUTED_STATUS = 'routed';

function boundedText(value, maximumLength) {
  if (typeof value !== 'string') return null;

  const normalized = value.replace(/[\r\n\t]/g, ' ').replace(/\s+/g, ' ').trim();
  return normalized && normalized.length <= maximumLength ? normalized : null;
}

function normalizedStatus(value) {
  return value === ROUTED_STATUS ? ROUTED_STATUS : null;
}

/** `$1` is the routing value and `$2` its optional error; every other saved detail stays. */
const ROUTING_DETAILS_SQL = `jsonb_set(
            COALESCE(metadata, '{}'::jsonb),
            '{classification_details}',
            (
              (
                CASE
                  WHEN jsonb_typeof(COALESCE(metadata, '{}'::jsonb) -> 'classification_details') = 'object'
                    THEN COALESCE(metadata, '{}'::jsonb) -> 'classification_details'
                  ELSE '{}'::jsonb
                END
              ) - 'routing_error'
            )
            || jsonb_build_object('routing', $1::text)
            || CASE
              WHEN $2::text IS NULL THEN '{}'::jsonb
              ELSE jsonb_build_object('routing_error', $2::text)
            END,
            true
          )`;

/**
 * Builds a parameterized partial JSONB update for routing state.  Routing runs
 * after the classification record is initially persisted, so replacing the
 * caller's stale metadata object here would erase decision evidence captured
 * during that first write.
 */
export function buildClassificationRoutingMetadataUpdate({
  classificationId,
  routing,
  routingError = null,
  status = null,
} = {}) {
  const id = canonicalDatabaseBigintId(classificationId);
  const normalizedRouting = boundedText(routing, MAX_ROUTING_VALUE_LENGTH);
  const normalizedRoutingError = routingError === null || routingError === undefined
    ? null
    : boundedText(routingError, MAX_ROUTING_ERROR_LENGTH);

  if (!id || !normalizedRouting || (routingError != null && !normalizedRoutingError)) {
    throw new TypeError('A valid classification ID, routing state, and optional routing error are required');
  }

  return Object.freeze({
    text: `
      UPDATE classification_history
      SET status = COALESCE($3::varchar, status),
          metadata = ${ROUTING_DETAILS_SQL}
      WHERE id = $4
    `,
    values: Object.freeze([
      normalizedRouting,
      normalizedRoutingError,
      normalizedStatus(status),
      id,
    ]),
  });
}

/**
 * What is saved once a title was sent to a library. A title below the general confidence is saved without a library and
 * as waiting for an answer, while the policy of its library may still accept it. It was sent all the same, so its row
 * gets that library, waits for nobody and its notice is read. A row that already names a library keeps it, and one
 * whose library was deleted meanwhile gets only the name.
 */
export function buildSentPlacementUpdate({ classificationId, library } = {}) {
  const routed = buildClassificationRoutingMetadataUpdate({ classificationId, routing: ROUTED_STATUS, status: ROUTED_STATUS });
  return Object.freeze({
    text: `
      WITH sent AS (
        UPDATE classification_history
        SET status = $3::varchar,
          metadata = ${ROUTING_DETAILS_SQL},
          library_id = COALESCE(library_id, (SELECT id FROM libraries WHERE id = $5::integer FOR KEY SHARE)),
          library_name = CASE WHEN library_id IS NULL THEN $6::varchar(255) ELSE library_name END,
          pending_reason = CASE WHEN library_id IS NULL THEN NULL ELSE pending_reason END,
          policy_question = CASE WHEN library_id IS NULL THEN NULL ELSE policy_question END,
          pending_identity_key = CASE WHEN library_id IS NULL THEN NULL ELSE pending_identity_key END
        WHERE id = $4
        RETURNING id
      )
      UPDATE app_notifications
      SET is_read = true, read_at = COALESCE(read_at, NOW())
      FROM sent
      WHERE is_read = false AND data->>'notificationType' = 'awaiting_decision'
        AND data->>'classificationId' = sent.id::text
    `,
    values: Object.freeze([...routed.values, parseCanonicalDatabaseInt32Id(library?.id), library?.name ?? null]),
  });
}

/**
 * Owns the narrow post-classification persistence boundary for routing state.
 * It preserves all pre-existing classification detail keys, including bounded
 * RAG, candidate, and AI-advisory projections, while replacing only routing
 * fields controlled by the server.
 */
export class ClassificationRoutingMetadataPersistenceService {
  constructor({ db = defaultDb } = {}) {
    this.db = db;
  }

  async persist(input = {}) {
    const statement = buildClassificationRoutingMetadataUpdate(input);
    return this.db.query(statement.text, statement.values);
  }

  async persistSent(input = {}) {
    const statement = buildSentPlacementUpdate(input);
    return this.db.query(statement.text, statement.values);
  }
}
