/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import * as database from '../config/database.mjs';
import { ENRICHMENT_METADATA_KEYS } from '../utils/metadataEnrichment.mjs';
import { EnrichmentItemStateService } from './enrichmentItemStateService.mjs';

const REPAIR_BATCH_SIZE = 500;
/** Stored by enrichment only: any of them means the providers were already asked about this row. */
const PROVIDER_DATA_KEYS = [...ENRICHMENT_METADATA_KEYS, 'inventory_tmdb'];

/**
 * metadata.content_analysis is the enrichment marker and always names its source. Library sync used to
 * replace it with a detected category, which has none. One id-ordered page per statement; the condition is
 * part of the UPDATE, so a row that was repaired or enriched meanwhile is left alone.
 */
const REPAIR_PAGE_SQL = `WITH page AS MATERIALIZED (
    SELECT id FROM media_server_items WHERE id > $1 ORDER BY id LIMIT $2
  ), repaired AS (
    UPDATE media_server_items item
    SET metadata = CASE
      WHEN item.metadata ?| $3::text[] OR item.metadata->'content_analysis'->>'method' = 'source_library'
      THEN jsonb_set(item.metadata, '{content_analysis}', jsonb_strip_nulls(jsonb_build_object(
        'type', item.media_type, 'confidence', 100, 'method', 'source_library',
        'source', 'metadata_enrichment', 'detected_at', $4::text,
        'source_library_id', item.metadata->'source_library_id',
        'source_library_name', item.metadata->'source_library_name')))
      ELSE item.metadata - 'content_analysis' END
    FROM page
    WHERE item.id = page.id
      AND jsonb_typeof(item.metadata->'content_analysis') = 'object'
      AND item.metadata->'content_analysis'->>'source' IS NULL
    RETURNING item.id, item.metadata ? 'content_analysis' AS marked
  )
  SELECT (SELECT COUNT(*)::integer FROM page) AS examined,
    (SELECT MAX(id) FROM page) AS last_id,
    COALESCE((SELECT array_agg(id ORDER BY id) FROM repaired WHERE marked), '{}') AS marked_ids,
    (SELECT COUNT(*)::integer FROM repaired WHERE NOT marked) AS cleared`;

function describeRepair({ examined, marked, cleared }) {
  const checked = `Checked ${examined} library item${examined === 1 ? '' : 's'}.`;
  if (marked + cleared === 0) return `${checked} None needed a change.`;
  return `${checked} Changed ${marked + cleared} where a detected category had replaced the enrichment status: `
    + `${marked} already had enrichment data and were marked as enriched, `
    + `${cleared} had none and will be enriched in the normal background run.`;
}

/**
 * Restore the enrichment marker once after an upgrade. A row with provider data keeps a marker, because a
 * missing one sends it back to the providers. Completion and the notice with the counts commit together. An
 * interrupted run starts over: finished rows no longer match, and the notice counts the restarted run.
 */
export async function repairEnrichmentMarkers(task, {
  db = database, itemState = new EnrichmentItemStateService({ db }), batchSize = REPAIR_BATCH_SIZE,
} = {}) {
  if (!task?.id || !task?.version || !task?.description) throw new TypeError('A registered upgrade task is required');
  const counts = { examined: 0, marked: 0, cleared: 0 };
  let afterId = 0;
  for (;;) {
    const { rows: [page] } = await db.query(REPAIR_PAGE_SQL,
      [afterId, batchSize, PROVIDER_DATA_KEYS, new Date().toISOString()]);
    counts.examined += page.examined;
    counts.marked += page.marked_ids.length;
    counts.cleared += page.cleared;
    if (page.marked_ids.length > 0) await itemState.syncItemStates(page.marked_ids);
    if (page.examined < batchSize) break;
    afterId = page.last_id;
  }

  await db.withTransaction(async client => {
    const recorded = await client.query(`
      INSERT INTO post_upgrade_tasks (task_id, version, description, executed_at)
      VALUES ($1, $2, $3, NOW())
      ON CONFLICT (task_id) DO NOTHING RETURNING task_id
    `, [task.id, task.version, task.description]);
    if (recorded.rowCount === 0) return;
    await client.query(`
      INSERT INTO app_notifications (type, title, message, data, created_at)
      VALUES ('info', 'Library enrichment status checked after the upgrade', $1, $2::jsonb, NOW())
    `, [describeRepair(counts), JSON.stringify({ notificationType: 'enrichment_completed', ...counts })]);
  });
  return counts;
}
