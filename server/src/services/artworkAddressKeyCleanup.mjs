/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import * as database from '../config/database.mjs';

const CLEANUP_BATCH_SIZE = 500;
/** Address parameters in which Plex, and Emby or Jellyfin, accept the access key. */
const HAS_KEY = '[?&](X-Plex-Token|api_key)=';

/** Cuts every key out and leaves the other parameters in a valid address. */
const withoutKey = address => String.raw`regexp_replace(regexp_replace(${address},
  '([?&])(?:(?:X-Plex-Token|api_key)=[^&#]*(?:&|(?=#|$)))+', '\1', 'g'), '[?&](?=#|$)', '')`;

/**
 * One id-ordered page per statement. The match is part of the UPDATE, so an entry without a key is not
 * written, and a repeated run changes nothing. Table and column names come from this file only.
 */
const pageSql = (table, change, match) => `WITH page AS MATERIALIZED (
    SELECT id FROM ${table} WHERE id > $1::bigint ORDER BY id LIMIT $2
  ), cleaned AS (
    UPDATE ${table} entry SET ${change} FROM page WHERE entry.id = page.id AND ${match} RETURNING 1
  )
  SELECT (SELECT COUNT(*)::integer FROM page) AS examined, (SELECT MAX(id)::text FROM page) AS last_id,
    (SELECT COUNT(*)::integer FROM cleaned) AS cleaned`;

const savedDetails = (table, column) => {
  const address = `entry.${column}->>'posterPath'`;
  return pageSql(table, `${column} = jsonb_set(entry.${column}, '{posterPath}', to_jsonb(${withoutKey(address)}))`,
    `jsonb_typeof(entry.${column}->'posterPath') = 'string' AND ${address} ~ $3`);
};

const savedPicture = withoutKey('entry.image_embedding_source_url');

/** Every place that keeps the artwork address of a title. */
const PLACES = Object.entries({
  titles: savedDetails('media_server_items', 'metadata'),
  history: savedDetails('classification_history', 'metadata'),
  queue: savedDetails('task_queue', 'payload'),
  corrections: savedDetails('policy_feedback_log', 'item_metadata'),
  // The hash is the hash of the address. It moves along, so the picture still counts as known.
  pictures: pageSql('classification_embeddings', `image_embedding_source_url = ${savedPicture},
    image_embedding_hash = CASE WHEN entry.image_embedding_hash IS NOT NULL
      THEN encode(sha256(convert_to(${savedPicture}, 'UTF8')), 'hex') END`, 'entry.image_embedding_source_url ~ $3'),
});

/** Saved once for each database, together with the first cleaned entries, so an interruption cannot lose it. */
const NOTICE = `INSERT INTO app_notifications (type, title, message, data, created_at)
  SELECT 'warning', 'Media server access key removed from saved artwork addresses', $1, $2::jsonb, NOW()
  WHERE NOT EXISTS (SELECT 1 FROM app_notifications WHERE data->>'upgradeTask' = $3)`;
const NOTICE_MESSAGE = 'Classifarr had saved the access key of your media server in the artwork addresses of your titles and has '
  + 'removed it. If other people have an account or an API key for this Classifarr, or if you used Voyage for image '
  + 'embeddings, remove the old key at your media server and connect Classifarr again, with the same address, under '
  + 'Settings → Media Server. The old key works until you remove it. Backups made before this update still contain it.';

/**
 * Remove the media server access key from saved artwork addresses, once after an upgrade. An interrupted run starts
 * over and skips what is clean already.
 */
export async function removeKeysFromArtworkAddresses(task, { db = database, batchSize = CLEANUP_BATCH_SIZE } = {}) {
  if (!task?.id || !task?.version || !task?.description) throw new TypeError('A registered upgrade task is required');
  const counts = {};
  let noticed = false;
  const cleanPage = (sql, afterId) => db.withTransaction(async client => {
    const { rows: [page] } = await client.query(sql, [afterId, batchSize, HAS_KEY]);
    if (page.cleaned > 0 && !noticed) {
      await client.query(NOTICE, [NOTICE_MESSAGE, JSON.stringify({ notificationType: 'update_available',
        targetPath: '/settings?tab=mediaserver', upgradeTask: task.id }), task.id]);
    }
    return page;
  });
  for (const [place, sql] of PLACES) {
    counts[place] = 0;
    for (let afterId = '0', examined = batchSize; examined === batchSize;) {
      const page = await cleanPage(sql, afterId);
      noticed ||= page.cleaned > 0;
      counts[place] += page.cleaned;
      ({ examined, last_id: afterId } = page);
    }
  }
  await db.query(`INSERT INTO post_upgrade_tasks (task_id, version, description, executed_at)
    VALUES ($1, $2, $3, NOW()) ON CONFLICT (task_id) DO NOTHING`, [task.id, task.version, task.description]);
  return counts;
}
