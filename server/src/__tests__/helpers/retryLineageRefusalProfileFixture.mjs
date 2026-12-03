/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { RETRY_LINEAGE_MAX_REFERENCES } from '../../services/classificationRetryLineageContract.mjs';

export const queueRows = 200_000;
export const olderRefusals = 80;
const highestId = '9007199254999999';
const burstRefusals = 180;

export async function seedRetryRefusalProfile(database) {
  await database.query(`INSERT INTO task_queue
    (id, task_type, status, payload, source, error_message, retry_lineage_refusal_category)
    SELECT $1::bigint - queue_offset, 'classification',
      CASE WHEN queue_offset BETWEEN 2000 AND 2000 + $3::integer - 1 OR queue_offset % 50 = 1
        THEN 'failed' WHEN queue_offset % 100 = 2 THEN 'cancelled' ELSE 'completed' END,
      jsonb_build_object('tmdb_id', queue_offset + 1, 'media_type', 'movie',
        'synthetic_context', repeat(md5(queue_offset::text), 4 + queue_offset % 16)),
      'manual_retry',
      CASE WHEN queue_offset BETWEEN 2000 AND 2000 + $3::integer - 1 THEN 'task_retry_lineage_refused' END,
      CASE WHEN queue_offset BETWEEN 2000 AND 2000 + $3::integer - 1 THEN 'source_relationship' END
    FROM generate_series(0, $2::integer - 1) AS queue(queue_offset)`, [highestId, queueRows, olderRefusals]);

  await database.query(`INSERT INTO classification_history (id, tmdb_id, media_type, title, method, status, metadata)
    SELECT ordinal, 84000000 + ordinal, 'movie', 'Synthetic retry source', 'fallback', 'reclassified',
      jsonb_build_object('classification_details', jsonb_build_object('outcome_link',
        jsonb_build_object('type', 'retried', 'source', 'manual_retry', 'replacement_task_id',
          $1::bigint - (ordinal - 1) * 5 + CASE WHEN ordinal % 5 = 0 THEN -1 ELSE 0 END)))
    FROM generate_series(1, $2::integer) AS sources(ordinal)`, [highestId, burstRefusals]);

  await database.query(`INSERT INTO media_requests (id, classification_id, media_type, tmdb_id)
    SELECT 50000000 + ordinal * $2::integer + owner, ordinal, 'movie', 84000000 + ordinal
    FROM generate_series(1, $1::integer) AS sources(ordinal)
    CROSS JOIN LATERAL generate_series(1, CASE WHEN ordinal % 15 = 0 THEN $2::integer ELSE 6 END) AS owners(owner)`,
  [burstRefusals, RETRY_LINEAGE_MAX_REFERENCES]);
  await database.query(`INSERT INTO webhook_log (id, classification_id, media_type, tmdb_id)
    SELECT ordinal, ordinal, 'movie', 84000000 + ordinal FROM generate_series(1, $1::integer) AS sources(ordinal)`,
  [burstRefusals]);

  await database.query(`INSERT INTO classification_retry_lineage_proofs (task_id, source_classification_id, evidence)
    SELECT $1::bigint - (ordinal - 1) * 5, ordinal, jsonb_build_object(
      'version', 1, 'item', jsonb_build_object('mediaType', 'movie', 'tmdb', 84000000 + ordinal, 'tvdb', NULL),
      'webhooks', jsonb_build_array(jsonb_build_object('id', ordinal, 'media_type', 'movie', 'tmdb_id', 84000000 + ordinal)),
      'requests', requests.owners)
    FROM generate_series(1, $2::integer) AS sources(ordinal)
    CROSS JOIN LATERAL (
      SELECT jsonb_agg(jsonb_build_object('id', id, 'media_type', media_type, 'tmdb_id', tmdb_id) ORDER BY id) AS owners
      FROM media_requests WHERE classification_id = ordinal
    ) requests
    WHERE ordinal % 4 <> 0`, [highestId, burstRefusals]);
  await database.query(`UPDATE media_requests SET tmdb_id = tmdb_id + 1
    WHERE classification_id % 7 = 0 AND id = 50000001 + classification_id * $1`, [RETRY_LINEAGE_MAX_REFERENCES]);
}

export async function prepareRetryRefusalProfile(database, recentRefusals) {
  await database.query(`UPDATE task_queue SET status = 'failed', error_message = 'task_retry_lineage_refused',
      retry_lineage_refusal_category = 'source_relationship'
    WHERE id IN (SELECT $1::bigint - (ordinal - 1) * 5 FROM generate_series(1, $2::integer) AS recent(ordinal))`,
  [highestId, recentRefusals]);
  await database.query('ANALYZE task_queue, classification_retry_lineage_proofs, classification_history, media_requests, webhook_log');
  const { rows: [observed] } = await database.query(`SELECT count(*)::integer AS total,
    count(*) FILTER (WHERE retry_lineage_refusal_category = 'source_relationship')::integer AS refusals
    FROM task_queue`);
  return observed;
}
