/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { isEvidenceBudgetError } from './evaluationEvidenceBudget.mjs';
import { INVENTORY_MAINTENANCE_IDLE_SQL } from './inventoryBackgroundReadiness.mjs';
import { INVENTORY_DESCRIPTION_REFRESH_STATE_SQL } from './inventoryDescriptionRefreshRepository.mjs';
import { descriptionConfigDigest } from './inventoryDescriptionRepresentationCheckpoint.mjs';
import { validateDescriptionRepresentation } from './inventoryDescriptionVectorCache.mjs';
import { INVENTORY_OUTCOME_LABEL_SQL } from './inventoryOutcomeLabels.mjs';
import { createCurrentScoringCollector } from './libraryContentsCurrentScoring.mjs';
import { readLibraryContentsInventory, readLibraryContentsView } from './libraryContentsInventory.mjs';
import { REPLAY_REPORT_VERSION } from './libraryContentsReplayReport.mjs';
import { drawTitle } from './libraryContentsReplaySample.mjs';
import { LIBRARY_CONTENTS_SCORE_VERSION, SIMILAR_TITLES_STATUS_IDS } from './libraryContentsScore.mjs';
import { resolveLocalStudyEmbeddingConfig } from './localStudyEmbeddingClient.mjs';
import { readSourcePairPolicySnapshot } from './sourcePairPolicySnapshot.mjs';

const VECTORS_PER_PAGE = 250;
/** Kept in memory during a test. 50,000 descriptions of 2,500 numbers need this much. */
const VECTOR_BYTES = 512 * 1024 * 1024;
/** Libraries are synced every six hours. More often than that a test would mostly repeat itself. */
const HOURS_BETWEEN_CHECKS = 6;
const HOURS_UNTIL_NEXT_CHECK = 24;
/** Live requests find no similar titles either while more than a tenth of the descriptions is not prepared. */
const MINIMUM_PREPARED_SHARE = 0.9;

/** What decides whether a test is due, without the report. One that an earlier version wrote in another form cannot be read any more. */
export const READ_SELF_CHECK_STATE_SQL = `
  WITH current AS (
    SELECT $1::text AS media_type, COALESCE(array_agg(id ORDER BY id), '{}') AS library_ids
    FROM libraries WHERE is_active = true AND media_type = $1
  )
  SELECT cardinality(current.library_ids) AS libraries, c.status, c.input_fingerprint, c.report IS NOT NULL AS has_report,
    c.next_check_at <= now() AS check_due,
    c.library_ids IS DISTINCT FROM current.library_ids OR c.formula_version IS DISTINCT FROM $2
      OR (c.report IS NOT NULL AND c.report->>'version' IS DISTINCT FROM $4) AS outdated,
    c.checked_at <= now() - $3::integer * INTERVAL '1 hour' AND EXISTS (
      SELECT 1 FROM media_server_sync_status s WHERE s.library_id = ANY(current.library_ids) AND s.status = 'completed'
        AND s.completed_at > c.checked_at AT TIME ZONE current_setting('TimeZone')) AS synced
  FROM current LEFT JOIN library_contents_self_checks c ON c.media_type = current.media_type
`;

export const START_SELF_CHECK_SQL = `
  INSERT INTO library_contents_self_checks (media_type, status, status_at, heartbeat_at, next_check_at) VALUES ($1, 'running', now(), now(), now())
  ON CONFLICT (media_type) DO UPDATE SET status = 'running', status_at = now(), reason_code = NULL, heartbeat_at = now()
`;

export const SAVE_SELF_CHECK_PROGRESS_SQL = `
  UPDATE library_contents_self_checks SET progress = $2::jsonb, heartbeat_at = now() WHERE media_type = $1 AND status = 'running'
`;

export const SAVE_SELF_CHECK_SQL = `
  INSERT INTO library_contents_self_checks AS c
    (media_type, status, status_at, reason_code, formula_version, library_ids, input_fingerprint, report, evaluated_at, checked_at, next_check_at)
  VALUES ($1, $2, now(), $3, $4, $5, $6, $7::jsonb, CASE WHEN $7::jsonb IS NULL THEN NULL ELSE now() END, now(), now() + $8::integer * INTERVAL '1 hour')
  ON CONFLICT (media_type) DO UPDATE SET status = EXCLUDED.status, status_at = EXCLUDED.status_at, reason_code = EXCLUDED.reason_code,
    formula_version = EXCLUDED.formula_version, library_ids = EXCLUDED.library_ids, input_fingerprint = EXCLUDED.input_fingerprint,
    report = EXCLUDED.report, evaluated_at = EXCLUDED.evaluated_at, checked_at = EXCLUDED.checked_at, next_check_at = EXCLUDED.next_check_at,
    progress = NULL, heartbeat_at = NULL, failure_count = 0
`;
/** Nothing changed since the last report. It keeps the time it was made. */
export const KEEP_SELF_CHECK_SQL = `
  UPDATE library_contents_self_checks SET status = 'complete', status_at = now(), reason_code = NULL, checked_at = now(),
    next_check_at = now() + $3::integer * INTERVAL '1 hour', progress = NULL, heartbeat_at = NULL, failure_count = 0
  WHERE media_type = $1 AND input_fingerprint = $2 AND report IS NOT NULL
`;

/** The same reason is written once, not every minute. What was counted so far stays. */
export const WAIT_SELF_CHECK_SQL = `
  INSERT INTO library_contents_self_checks AS c (media_type, status, status_at, reason_code, next_check_at) VALUES ($1, 'waiting', now(), $2, now())
  ON CONFLICT (media_type) DO UPDATE SET status = 'waiting', status_at = now(), reason_code = EXCLUDED.reason_code, next_check_at = now()
  WHERE c.status <> 'waiting' OR c.reason_code <> EXCLUDED.reason_code
`;
/** From five minutes up to about five hours. The last report stays; what was counted so far may be the cause and goes. */
export const FAIL_SELF_CHECK_SQL = `
  INSERT INTO library_contents_self_checks AS c (media_type, status, status_at, reason_code, next_check_at, failure_count)
  VALUES ($1, 'failed', now(), $2, now() + INTERVAL '5 minutes', 1)
  ON CONFLICT (media_type) DO UPDATE SET status = 'failed', status_at = now(), reason_code = EXCLUDED.reason_code, progress = NULL,
    heartbeat_at = NULL, failure_count = LEAST(7, c.failure_count + 1),
    next_check_at = now() + 5 * power(2, LEAST(6, c.failure_count)) * INTERVAL '1 minute'
`;

/**
 * The representation that the stored vectors of this configuration have. Other readers want one that the model
 * confirmed in the last ten minutes. Here vectors are compared only with each other, so the last one will do.
 */
const REPRESENTATION_SQL = `
  SELECT model_name, model_digest, dimensions FROM inventory_description_representation_checkpoint WHERE singleton_id = 1 AND config_digest = $1
`;
/** The binary form: two bytes for the dimensions, two unused, then four bytes per number. */
const VECTORS_SQL = `
  SELECT description_hash AS hash, vector_send(embedding) AS vector FROM inventory_description_vector_cache
  WHERE projection_version = $1 AND model_name = $2 AND model_digest = $3 AND dimensions = $4 AND description_hash = ANY($5::text[])
    AND created_at > now() - INTERVAL '30 days'
  ORDER BY description_hash
`;

function addVector(target, offset, bytes) {
  const count = bytes.readUInt16BE(0);
  let length = 0;
  for (let index = 0; index < count; index++) {
    const value = bytes.readFloatBE(4 + index * 4);
    target[offset + index] = value;
    length += value * value;
  }
  length = Math.sqrt(length);
  for (let index = 0; index < count; index++) target[offset + index] /= length;
}

export function createSelfCheckRepository(database, mediaType) {
  const statement = (sql, values, signal) => {
    signal?.throwIfAborted();
    return database.withTransaction(async (client) => {
      await client.query("SET LOCAL statement_timeout = '10s'; SET LOCAL lock_timeout = '1s'");
      return client.query(sql, values);
    });
  };

  /** One view of the libraries, rules and answers. It ends before anything is computed. */
  const readLibraries = signal => readLibraryContentsView(database, async (client) => {
    const collector = createCurrentScoringCollector(drawTitle);
    const inventory = await readLibraryContentsInventory(client, { mediaType, signal, onItem: collector.add });
    const { rows: answerRows } = await client.query(
      `SELECT * FROM (${INVENTORY_OUTCOME_LABEL_SQL}) answers WHERE media_type = $1 ORDER BY observed_at DESC`, [mediaType]);
    let policies = null;
    try { ({ policies } = await readSourcePairPolicySnapshot(client)); }
    catch (error) { if (!isEvidenceBudgetError(error, 'source_pair_policy_budget')) throw error; }
    const { rows: [embedding] } = await client.query(INVENTORY_DESCRIPTION_REFRESH_STATE_SQL);
    return { inventory, answerRows, embedding, current: collector.finish(),
      policies: policies?.filter(({ library_media_type: type }) => type === mediaType) ?? null };
  });

  async function readDescriptions(hashes, embedding, signal) {
    const none = status => ({ status, hashes: [], vectors: new Float32Array(0), dimensions: 0, representation: null });
    let config;
    // Descriptions are compared by a local model only. Without one there is nothing to compare, and nothing has failed.
    try { config = JSON.stringify(resolveLocalStudyEmbeddingConfig(embedding ?? {})); }
    catch { return none(SIMILAR_TITLES_STATUS_IDS.AVAILABLE); }
    const { rows: [row] } = await statement(REPRESENTATION_SQL, [descriptionConfigDigest(config)], signal);
    if (!row) return none(SIMILAR_TITLES_STATUS_IDS.FAILED);
    const { dimensions } = row;
    const representation = validateDescriptionRepresentation({ provider: 'ollama', model: row.model_name, digest: row.model_digest, dimensions });
    const bytes = hashes.length * dimensions * Float32Array.BYTES_PER_ELEMENT;
    if (bytes > VECTOR_BYTES) return null;

    const vectors = new Float32Array(new SharedArrayBuffer(bytes)), found = [];
    for (let index = 0; index < hashes.length; index += VECTORS_PER_PAGE) {
      const { rows } = await statement(VECTORS_SQL, [...representation, hashes.slice(index, index + VECTORS_PER_PAGE)], signal);
      for (const { hash, vector } of rows) {
        addVector(vectors, found.length * dimensions, vector);
        found.push(hash);
      }
    }
    const { AVAILABLE, FAILED } = SIMILAR_TITLES_STATUS_IDS;
    return { status: found.length < hashes.length * MINIMUM_PREPARED_SHARE ? FAILED : AVAILABLE, hashes: found, vectors, dimensions, representation };
  }

  return {
    async readState(signal) {
      const { rows: [state] } = await statement(READ_SELF_CHECK_STATE_SQL, [mediaType, LIBRARY_CONTENTS_SCORE_VERSION, HOURS_BETWEEN_CHECKS,
        REPLAY_REPORT_VERSION], signal);
      return state;
    },
    async assertIdle(signal) {
      const { rows: [{ readiness }] } = await statement(INVENTORY_MAINTENANCE_IDLE_SQL, [null], signal);
      if (readiness !== 'ready') throw new Error('library_contents_self_check_busy');
    },
    /** @returns input for replayLibraryContents with `revision`; `descriptions` is null when there are too many to hold */
    async readSnapshot(signal) {
      const { inventory: { libraryIds, entries, revision }, embedding, ...rest } = await readLibraries(signal);
      const hashes = [...new Set(entries.map(({ descriptionHash }) => descriptionHash).filter(Boolean))].sort();
      return { mediaType, libraryIds, entries, revision, ...rest, descriptions: await readDescriptions(hashes, embedding, signal) };
    },
    start: signal => statement(START_SELF_CHECK_SQL, [mediaType], signal),
    /** @returns {Promise<{ next: number, counts: object } | null>} what an interrupted test with the same input had counted */
    async readProgress(fingerprint, signal) {
      const { rows: [row] } = await statement(`SELECT progress FROM library_contents_self_checks
        WHERE media_type = $1 AND progress->>'fingerprint' = $2`, [mediaType, fingerprint], signal);
      return row?.progress ?? null;
    },
    saveProgress: (fingerprint, progress, signal) => statement(SAVE_SELF_CHECK_PROGRESS_SQL,
      [mediaType, JSON.stringify({ fingerprint, ...progress })], signal),
    /** `result` has a report, or the reason why these libraries cannot be tested. */
    async save(fingerprint, _report, _observedAt, signal, { unchanged, libraryIds, incomplete, report = null, reason = null }) {
      const hours = incomplete ? HOURS_BETWEEN_CHECKS : HOURS_UNTIL_NEXT_CHECK;
      const { rowCount } = unchanged ? await statement(KEEP_SELF_CHECK_SQL, [mediaType, fingerprint, hours], signal)
        : await statement(SAVE_SELF_CHECK_SQL, [mediaType, report ? 'complete' : 'not_possible', reason, LIBRARY_CONTENTS_SCORE_VERSION,
          libraryIds, fingerprint, report && JSON.stringify(report), hours], signal);
      return rowCount === 1;
    },
    wait: (reason, signal) => statement(WAIT_SELF_CHECK_SQL, [mediaType, reason], signal),
    fail: (reason, signal) => statement(FAIL_SELF_CHECK_SQL, [mediaType, reason], signal),
  };
}
