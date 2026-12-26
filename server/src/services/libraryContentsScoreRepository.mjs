/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { canonicalDatabaseBigintId } from './databaseIntegerValues.mjs';

export const CONTENTS_SCORE_STATUS_IDS = Object.freeze({
  PENDING: 'pending',
  SCORED: 'scored',
  TOO_LITTLE_EVIDENCE: 'too_little_evidence',
  /** No library could receive the title, or it was already known where it belongs. */
  NOT_APPLICABLE: 'not_applicable',
  FAILED: 'failed',
});
/** Why a pending row was closed without a score. */
export const UNFINISHED_REASON_IDS = Object.freeze({ TOO_LATE: 'not_scored_in_time', GAVE_UP: 'scoring_failed' });

/** Later than this the libraries say too little about the moment of the decision. */
const SCORE_WITHIN_HOURS = 24;
const MAXIMUM_ATTEMPTS = 5;
const PRUNE_ROWS = 1000;
const MAXIMUM_PAGE = 200;

/** One row per classification, tied to the History row that was just saved. Repeating it changes nothing. */
export async function insertContentsScoreRequest(database, { classificationId, status, reasonCode = null, request }) {
  const { rowCount } = await database.query(`INSERT INTO classification_contents_scores
    (classification_id, media_type, decided_at, expires_at, status, reason_code, request, finished_at)
    SELECT h.id, h.media_type, now(), now() + INTERVAL '720 hours', $2, $3, $4::jsonb, CASE WHEN $2 = 'pending' THEN NULL ELSE now() END
    FROM classification_history h WHERE h.id = $1::bigint
    ON CONFLICT (classification_id) DO NOTHING`, [classificationId, status, reasonCode, JSON.stringify(request)]);
  return rowCount === 1;
}

export async function hasPendingContentsScores(database) {
  const { rows } = await database.query(
    "SELECT EXISTS (SELECT 1 FROM classification_contents_scores WHERE status = 'pending') AS pending");
  return rows[0].pending;
}

/** Rows that can no longer get a score say so, instead of staying open. */
export async function closeUnfinishedContentsScores(database) {
  const { rowCount } = await database.query(`UPDATE classification_contents_scores
    SET status = 'failed', finished_at = now(), reason_code = CASE WHEN attempts >= $2 THEN $4 ELSE $3 END
    WHERE status = 'pending' AND (attempts >= $2 OR decided_at < now() - $1::integer * INTERVAL '1 hour')`,
  [SCORE_WITHIN_HOURS, MAXIMUM_ATTEMPTS, UNFINISHED_REASON_IDS.TOO_LATE, UNFINISHED_REASON_IDS.GAVE_UP]);
  return rowCount;
}

/**
 * The oldest pending rows with what is needed to score them. The attempt is counted first, so that a row which ends
 * the process cannot be tried forever. The title's data comes from History, where it was saved with the decision.
 */
export async function claimContentsScoreRequests(database, { limit }) {
  const { rows } = await database.query(`WITH claimed AS (
      UPDATE classification_contents_scores SET attempts = attempts + 1 WHERE classification_id IN (
        SELECT classification_id FROM classification_contents_scores WHERE status = 'pending' AND attempts < $2
        ORDER BY classification_id LIMIT $1 FOR UPDATE SKIP LOCKED)
      RETURNING classification_id, media_type, request
    ) SELECT claimed.classification_id::text AS classification_id, claimed.media_type, claimed.request, h.tmdb_id,
        h.metadata - ARRAY['classification_details', 'policyResult', 'cast'] AS metadata
      FROM claimed JOIN classification_history h ON h.id = claimed.classification_id
      ORDER BY claimed.classification_id`, [limit, MAXIMUM_ATTEMPTS]);
  return rows.map(({ classification_id: classificationId, media_type: mediaType, tmdb_id: tmdbId, metadata, request }) => ({
    classificationId, mediaType, tmdbId, metadata: metadata ?? {}, candidates: request.candidates,
    excluded: request.excluded ?? [], failed: request.failed }));
}

/** A result, or the reason that there will be none. False when the row was finished, closed or deleted in the meantime. */
export async function saveContentsScore(database, { classificationId, inventoryRevision = null, result = null, reasonCode = null }) {
  const { rowCount } = await database.query(`UPDATE classification_contents_scores
    SET status = $2, score_version = $3, inventory_revision = $4, result = $5::jsonb, reason_code = $6, finished_at = now()
    WHERE classification_id = $1::bigint AND status = 'pending'`,
  [classificationId, result?.status ?? CONTENTS_SCORE_STATUS_IDS.FAILED, result?.version ?? null, inventoryRevision,
    result && JSON.stringify(result), reasonCode]);
  return rowCount === 1;
}

/**
 * Bounded like the other evidence, except that a question keeps its facts for as long as it waits for an answer.
 * Nothing writes a second row for a classification, so no marker has to stay behind.
 */
export async function pruneContentsScores(database) {
  const { rowCount } = await database.query(`DELETE FROM classification_contents_scores WHERE classification_id IN (
    SELECT s.classification_id FROM classification_contents_scores s JOIN classification_history h ON h.id = s.classification_id
    WHERE s.expires_at <= now() AND h.status IS DISTINCT FROM 'awaiting_decision'
    ORDER BY s.expires_at, s.classification_id LIMIT $1 FOR UPDATE OF s SKIP LOCKED)`, [PRUNE_ROWS]);
  return rowCount;
}

/**
 * The saved records of these classifications, also after their 30 days. One without a record is left out.
 *
 * @param {{ query: Function }} database
 * @param {string[]} classificationIds at most 200
 * @returns {Promise<Map<string, { status: string, reasonCode: string | null, scoreVersion: string | null,
 *   request: { candidates: object[], excluded: object[], decision: object | null }, result: object | null }>>}
 *   by classification ID as text. `result` is null unless the status is 'scored' or 'too_little_evidence'
 */
export async function readContentsScoresFor(database, classificationIds) {
  if (classificationIds.length > MAXIMUM_PAGE) throw new RangeError('contents_score_limit_invalid');
  const ids = classificationIds.map(canonicalDatabaseBigintId).filter(id => id !== null);
  if (ids.length === 0) return new Map();
  const { rows } = await database.query(`SELECT classification_id::text AS classification_id, status, reason_code, score_version, request, result
    FROM classification_contents_scores WHERE classification_id = ANY($1::bigint[])`, [ids]);
  return new Map(rows.map(({ classification_id: id, status, reason_code: reasonCode, score_version: scoreVersion, request, result }) => [id,
    { status, reasonCode, scoreVersion, result,
      request: { candidates: request.candidates ?? [], excluded: request.excluded ?? [], decision: request.decision ?? null } }]));
}

/**
 * Saved records, newest first.
 *
 * @param {{ query: Function }} database
 * @param {{ mediaType?: string, statuses?: string[], before?: string, limit?: number }} [options]
 *   `before` is the `next` of the previous page; `limit` is at most 200
 * @returns {Promise<{ records: { classificationId: string, mediaType: string, decidedAt: Date, finishedAt: Date | null,
 *   status: string, reasonCode: string | null, scoreVersion: string | null, inventoryRevision: string | null,
 *   decision: object, candidates: object[], excluded: object[], result: object | null }[], next: string | null }>}
 *   `result` is what scoreLibraryContents returned, so assessStrongMatch accepts it as it is
 */
export async function readContentsScores(database, { mediaType = null, statuses = null, before = null, limit = 50 } = {}) {
  const position = before === null ? null : canonicalDatabaseBigintId(before);
  if (before !== null && position === null) throw new RangeError('contents_score_position_invalid');
  if (!Number.isInteger(limit) || limit < 1 || limit > MAXIMUM_PAGE) throw new RangeError('contents_score_limit_invalid');
  const { rows } = await database.query(`SELECT classification_id::text AS classification_id, media_type, decided_at, finished_at, status,
      reason_code, score_version, inventory_revision, request, result
    FROM classification_contents_scores
    WHERE expires_at > now() AND ($1::text IS NULL OR media_type = $1) AND ($2::text[] IS NULL OR status = ANY($2))
      AND ($3::bigint IS NULL OR classification_id < $3::bigint)
    ORDER BY classification_contents_scores.classification_id DESC LIMIT $4`, [mediaType, statuses, position, limit + 1]);
  const page = rows.slice(0, limit);
  return {
    records: page.map(row => ({
      classificationId: row.classification_id, mediaType: row.media_type, decidedAt: row.decided_at, finishedAt: row.finished_at,
      status: row.status, reasonCode: row.reason_code, scoreVersion: row.score_version, inventoryRevision: row.inventory_revision,
      decision: row.request.decision, candidates: row.request.candidates, excluded: row.request.excluded, result: row.result,
    })),
    next: rows.length > limit ? page.at(-1).classification_id : null,
  };
}
