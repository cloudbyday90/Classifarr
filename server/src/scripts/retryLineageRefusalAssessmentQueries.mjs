/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import {
  RETRY_LINEAGE_MAX_REFERENCES, RETRY_LINEAGE_REFUSED, RETRY_LINEAGE_REFUSAL_CATEGORIES as CATEGORY,
} from '../services/classificationRetryLineageContract.mjs';

export const RETAINED_QUEUE_ROW_LIMIT = 250_000;

export async function readRetainedRefusalPopulation(client) {
  // An oversize snapshot is rejected. The census only needs exact counts when the whole queue fits.
  const { rows: [population] } = await client.query(`
  WITH sample AS MATERIALIZED (
    SELECT task_type = 'classification' AND status = 'failed'
      AND error_message = $2 AND retry_lineage_refusal_category = $3 AS is_refusal
    FROM task_queue LIMIT ($1::integer + 1)
  )
  SELECT statement_timestamp() AS observed_at,
    count(*)::integer AS retained_queue_rows,
    (count(*) FILTER (WHERE is_refusal))::integer AS retained_refusals
  FROM sample`, [RETAINED_QUEUE_ROW_LIMIT, RETRY_LINEAGE_REFUSED, CATEGORY.SOURCE]);
  if (population.retained_queue_rows > RETAINED_QUEUE_ROW_LIMIT) {
    throw new Error('retry_lineage_refusal_snapshot_over_limit');
  }
  return population;
}

export async function readRefusalWindow(client, queueLimit, refusalLimit) {
  const { rows: [window] } = await client.query(`
  WITH latest AS MATERIALIZED (
    SELECT id, (task_type = 'classification' AND status = 'failed'
      AND error_message = $2 AND retry_lineage_refusal_category = $3) AS is_refusal
    FROM task_queue ORDER BY id DESC LIMIT ($1::integer + 1)
  ), queue_window AS MATERIALIZED (
    SELECT * FROM latest ORDER BY id DESC LIMIT $1
  ), refusals AS MATERIALIZED (
    SELECT id FROM queue_window WHERE is_refusal
  )
  SELECT statement_timestamp() AS observed_at,
    (SELECT count(*)::integer FROM queue_window) AS queue_rows,
    (SELECT count(*) > $1 FROM latest) AS older_rows_outside_window,
    (SELECT count(*)::integer FROM refusals) AS refusal_count,
    ARRAY(SELECT id::text FROM refusals ORDER BY refusals.id DESC LIMIT $4) AS task_ids`,
  [queueLimit, RETRY_LINEAGE_REFUSED, CATEGORY.SOURCE, refusalLimit]);
  return window;
}

export async function readRefusalEvidence(client, taskIds) {
  const { rows } = await client.query(`
  SELECT task.id::text AS task_id, task.source, task.routing_classification_id::text AS routing_id,
    proof.source_classification_id::text AS proof_source_id, proof.evidence,
    proof.replacement_classification_id::text AS proof_replacement_id,
    proof.completed_claim_token IS NOT NULL AS proof_has_completion_token,
    history.id IS NOT NULL AS has_source, history.media_type, history.tmdb_id,
    CASE jsonb_typeof(saved.tvdb)
      WHEN 'number' THEN saved.tvdb
      WHEN 'string' THEN to_jsonb(left(saved.tvdb #>> '{}', 20))
      WHEN 'null' THEN NULL
      ELSE CASE WHEN saved.tvdb IS NOT NULL THEN 'false'::jsonb END
    END AS tvdb_id,
    history.status = 'reclassified' AND saved.outcome->'type' = '"retried"'::jsonb
      AND saved.outcome->'source' = to_jsonb(task.source) AS matching_source_relationship,
    CASE WHEN jsonb_typeof(saved.outcome->'replacement_task_id') IN ('number', 'string')
      THEN left(saved.outcome->>'replacement_task_id', 20)
    END AS source_task_id,
    left(saved.outcome->>'replacement_classification_id', 20) AS source_replacement_id,
    replacement.id IS NOT NULL AS has_replacement, requests.rows AS requests, webhooks.rows AS webhooks
  FROM unnest($1::bigint[]) AS selected(id)
  JOIN task_queue task ON task.id = selected.id
  LEFT JOIN classification_retry_lineage_proofs proof ON proof.task_id = task.id
  LEFT JOIN classification_history history ON history.id = proof.source_classification_id
  LEFT JOIN classification_history replacement ON replacement.id = proof.replacement_classification_id
  CROSS JOIN LATERAL (SELECT history.metadata #> '{classification_details,outcome_link}' AS outcome,
    COALESCE(NULLIF(history.metadata->'tvdb_id', 'null'::jsonb), history.metadata->'tvdbId') AS tvdb) saved
  CROSS JOIN LATERAL (
    SELECT COALESCE(jsonb_agg(owner ORDER BY owner.id), '[]'::jsonb) AS rows
    FROM (SELECT id, media_type, tmdb_id, tvdb_id FROM media_requests
      WHERE classification_id = history.id ORDER BY id LIMIT $2) owner
  ) requests
  CROSS JOIN LATERAL (
    SELECT COALESCE(jsonb_agg(owner ORDER BY owner.id), '[]'::jsonb) AS rows
    FROM (SELECT id, media_type, tmdb_id, tvdb_id FROM webhook_log
      WHERE classification_id = history.id ORDER BY id LIMIT $2) owner
  ) webhooks`, [taskIds, RETRY_LINEAGE_MAX_REFERENCES + 1]);
  return rows;
}
