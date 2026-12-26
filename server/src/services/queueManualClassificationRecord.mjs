/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { randomUUID } from 'node:crypto';
import { REQUEST_QUALITY_IDS, readRequestQuality } from '../utils/requestQuality.mjs';
import { buildNonClassifierHistoryMetadata } from './nonClassifierHistoryMetadata.mjs';
import { MANUAL_ROUTING_PENDING, MANUAL_ROUTING_MESSAGE } from './queueManualRoutingOutcome.mjs';
import { isRetryLineageSource } from './classificationRetryLineageContract.mjs';
import { isManualRetryLineageBlocked } from './queuedRetryLineageService.mjs';
import { normalizeDatabaseBigintId } from './databaseIntegerValues.mjs';
import { retryEndCtes } from './classificationRetrySourceOutcomeSql.mjs';

// Same settle step as worker completion; the task row is already locked by this transaction.
const MANUAL_RETRY_SOURCE_LINK_SQL = `WITH retry_task_ends AS (
    SELECT task.id AS task_id, task.task_type::text AS task_type, 'completed'::text AS task_state,
      NULL::text AS reopen_state, NULL::text AS ended_code, task.created_at AS task_created_at,
      task.source_classification_id, task.routing_classification_id, task.payload -> 'result' AS task_result,
      'complete'::text AS resolution_mode, 'manual_classification'::text AS resolved_by
    FROM task_queue task
    WHERE task.id = $1 AND task.status = 'completed' AND task.task_type = 'classification'
      AND task.source_classification_id IS NOT NULL
  ),
  ${retryEndCtes({ lookup: 'typed', skipLocked: true })}
  SELECT (SELECT min(applied.outcome) FROM retry_end_applied applied) AS retry_source_outcome`;

// A failed link never fails the manual classification; the daily check settles the source.
async function linkRetrySource(client, taskId) {
  await client.query('SAVEPOINT manual_retry_source_link');
  try {
    const { rows: [row] } = await client.query(MANUAL_RETRY_SOURCE_LINK_SQL, [taskId]);
    await client.query('RELEASE SAVEPOINT manual_retry_source_link');
    return row?.retry_source_outcome ?? null;
  } catch {
    await client.query('ROLLBACK TO SAVEPOINT manual_retry_source_link');
    return 'deferred';
  }
}

/** Only local SQL and pure preparation belong inside this transaction. */
export async function saveManualClassification(client, { taskId, libraryId, resolvedBy, parsePayload, extract }) {
  const { rows: [task] } = await client.query('SELECT * FROM task_queue WHERE id=$1 FOR UPDATE', [taskId]);
  if (!task) return { success: false, code: 'task_not_found' };
  if (task.task_type !== 'classification') return { success: false, code: 'invalid_task_type', taskType: task.task_type };
  if (task.status !== 'pending') return { success: false, code: 'invalid_state', currentStatus: task.status };
  const payload = parsePayload(task.payload);
  if (isRetryLineageSource(task.source) && await isManualRetryLineageBlocked(client, task, payload)) {
    return { success: false, code: 'retry_lineage_requires_worker' };
  }
  const { rows: [library] } = await client.query('SELECT * FROM libraries WHERE id=$1 AND is_active IS TRUE', [libraryId]);
  if (!library) return { success: false, code: 'library_not_found' };
  const metadata = payload.media || payload.metadata || payload;
  const mediaType = metadata.media_type || library.media_type;
  if (!['movie', 'tv'].includes(mediaType) || mediaType !== library.media_type) {
    return { success: false, code: 'invalid_media_type' };
  }
  const title = metadata.title || payload.title || 'Unknown';
  const graph = extract(metadata), attemptId = randomUUID();
  const history = buildNonClassifierHistoryMetadata(metadata, 'manual_classification'), quality = readRequestQuality(payload);
  if (quality !== REQUEST_QUALITY_IDS.UNKNOWN) history.request = { quality };
  history.classification_details = { ...history.classification_details,
    routing: MANUAL_ROUTING_PENDING, routing_error: MANUAL_ROUTING_MESSAGE, manual_routing_attempt_id: attemptId };
  // A new manual observation must not inherit a previous operation's success.
  delete history.classification_details.outcome_link;
  delete history.classification_details.outcome_path;
  delete history.classification_details.manual_routing_intent;
  delete history.classification_details.manual_routing_observation;
  const { rows: [inserted] } = await client.query(`INSERT INTO classification_history
    (tmdb_id,media_type,title,year,library_id,library_name,confidence,method,reason,metadata,status,
     director_name,primary_studio_name,genre_names,cast_ids,cast_names)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING id`,
  [metadata.tmdb_id || payload.tmdb_id || null, mediaType, title, metadata.year || payload.year || null,
    libraryId, library.name, 100, 'manual_classification', `Manually classified by ${resolvedBy}`,
    JSON.stringify(history), 'completed', graph.director_name, graph.primary_studio_name,
    graph.genre_names, graph.cast_ids, graph.cast_names]);
  // The saved record is exact evidence for the source row's link, even if the link waits for the daily check.
  await client.query(`UPDATE task_queue SET status='completed', completed_at=NOW(),
    payload = payload || jsonb_build_object('result', jsonb_build_object(
      'success', true, 'classification_id', $2::jsonb, 'method', 'manual_classification'))
    WHERE id=$1`, [taskId, JSON.stringify(normalizeDatabaseBigintId(inserted.id))]);
  // Only a task created from a History row has a source to link.
  const retrySourceOutcome = task.source_classification_id == null ? null : await linkRetrySource(client, taskId);
  return { success: true, classificationId: inserted.id, library, metadata, attemptId, retrySourceOutcome };
}
