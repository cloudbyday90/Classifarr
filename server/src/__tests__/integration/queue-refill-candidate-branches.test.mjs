/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
// Every refill eligibility branch and exclusion, compared with a plain whole-table
// reading of the same rules and with hand-labelled expectations, across page sizes.
import { beforeAll, test, expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { createIntegrationDatabaseModuleMock } from './setup.mjs';
import { readRefillCandidatePage } from '../../services/queueRefillCandidates.mjs';
import { INVENTORY_TMDB_REFILL_SQL } from '../../services/queueInventoryTmdbRefill.mjs';
import { STANDARD_METADATA_REFILL_SQL } from '../../services/queueMetadataRefillPolicy.mjs';
import { INVENTORY_TMDB_RETRY_HOURS } from '../../services/inventoryTmdbObservation.mjs';
import {
  SOURCE_CONFLICT_AUTHORITY_RETENTION_DAYS,
  sourceConflictAuthorityExclusionForMediaServerItem,
} from '../../services/sourceConflictAuthorityGuard.mjs';

const db = createIntegrationDatabaseModuleMock();
const DONE = { content_analysis: { source: 'metadata_enrichment' }, omdb: { Title: 'Synthetic' } };
const libraries = {};
const items = {};

async function library(name, { active = true, phase = 'complete', backfillDone = true } = {}) {
  const server = (await db.query(`INSERT INTO media_server(type,name,url,api_key)
    VALUES ('jellyfin',$1::text,'http://synthetic.invalid/'||$1::text,'synthetic-only') RETURNING id`, [randomUUID()])).rows[0].id;
  const id = (await db.query(`INSERT INTO libraries(name,external_id,media_type,media_server_id,is_active)
    VALUES ($1,$1,'movie',$2,$3) RETURNING id`, [`${name}-${randomUUID()}`, server, active])).rows[0].id;
  const run = randomUUID();
  await db.query(`INSERT INTO library_ingestion_state(library_id,run_id,phase,backfill_run_id,backfill_completed_at)
    VALUES ($1,$2,$3,$4,$5)`, [id, run, phase, backfillDone ? run : randomUUID(), backfillDone ? new Date() : null]);
  await db.query(`INSERT INTO media_source_capture_state(library_id,media_server_id,generation,mode,phase,source)
    VALUES ($1,$2,1,'full','complete','media_sync')`, [id, server]);
  libraries[name] = { id, server };
}

async function item(name, libraryName, { metadata = DONE, tmdbId = null, attemptedHoursAgo = null,
  retryAfterHours = null, leaseHours = null } = {}) {
  const { id: libraryId, server } = libraries[libraryName];
  const { rows } = await db.query(`INSERT INTO media_server_items(media_server_id,library_id,external_id,title,media_type,metadata,tmdb_id,
      inventory_tmdb_attempted_at,inventory_tmdb_retry_after,inventory_tmdb_lease_id,inventory_tmdb_lease_until)
    VALUES ($1,$2,$3,$3,'movie',$4::jsonb,$5,
      statement_timestamp() - make_interval(hours => $6::integer),
      statement_timestamp() + make_interval(hours => $7::integer),
      CASE WHEN $8::integer IS NULL THEN NULL ELSE gen_random_uuid() END,
      statement_timestamp() + make_interval(hours => $8::integer))
    RETURNING id, external_id`, [server, libraryId, `${name}-${randomUUID()}`, JSON.stringify(metadata), tmdbId,
    attemptedHoursAgo, retryAfterHours, leaseHours]);
  items[name] = { ...rows[0], libraryId, server };
  return items[name];
}

const missingAnalysis = { omdb: { Title: 'Synthetic' } };
const missingOmdb = { content_analysis: { source: 'library_sync' } };

beforeAll(async () => {
  await db.query('DELETE FROM task_queue');
  await db.query('UPDATE libraries SET is_active=false');
  await db.query('UPDATE omdb_config SET is_active=false');
  await db.query('UPDATE tmdb_config SET is_active=false');
  await db.query("INSERT INTO tmdb_config(api_key,is_active) VALUES ('synthetic-only',true)");
  await library('active');
  await library('inactive', { active: false });
  await library('running', { phase: 'running' });
  await library('backfilling', { backfillDone: false });

  // Standard enrichment branch.
  await item('analysis-missing', 'active', { metadata: missingAnalysis });
  await item('done', 'active');
  await item('inactive-analysis-missing', 'inactive', { metadata: missingAnalysis });
  // TMDb observation branch: library must be active, retry and lease windows respected.
  await item('tmdb-never-attempted', 'active', { tmdbId: 101 });
  await item('tmdb-attempted-7h', 'active', { tmdbId: 102, attemptedHoursAgo: 7 });
  await item('tmdb-attempted-1h', 'active', { tmdbId: 103, attemptedHoursAgo: 1 });
  await item('tmdb-retry-future', 'active', { tmdbId: 104, retryAfterHours: 2 });
  await item('tmdb-retry-past', 'active', { tmdbId: 105, retryAfterHours: -2 });
  await item('tmdb-lease-future', 'active', { tmdbId: 106, leaseHours: 2 });
  await item('tmdb-lease-past', 'active', { tmdbId: 107, leaseHours: -2 });
  await item('tmdb-missing-id', 'active');
  await item('tmdb-inactive-library', 'inactive', { tmdbId: 108 });
  // Ingestion state: an unfinished scan or backfill holds every item back.
  await item('running-analysis-missing', 'running', { metadata: missingAnalysis });
  await item('backfilling-analysis-missing', 'backfilling', { metadata: missingAnalysis });
  // Source conflicts: recent observations exclude, expired ones do not.
  const recent = await item('conflict-recent', 'active', { metadata: missingAnalysis });
  const expired = await item('conflict-expired', 'active', { metadata: missingAnalysis });
  for (const [conflict, daysAgo] of [[recent, 1], [expired, SOURCE_CONFLICT_AUTHORITY_RETENTION_DAYS + 10]]) {
    await db.query(`INSERT INTO media_source_observations(library_id,media_server_id,external_id,title,media_type,
        identity_issue,provider_fields,generation,first_seen_at,last_seen_at)
      VALUES ($1,$2,$3,'Synthetic','movie','conflicting_provider_ids',ARRAY['tmdb_id'],1,
        statement_timestamp() - make_interval(days => $4::integer), statement_timestamp() - make_interval(days => $4::integer))`,
    [conflict.libraryId, conflict.server, conflict.external_id, daysAgo]);
  }
  // Optional-provider retries own missing OMDb metadata; an unrelated TMDb retry does not.
  const retried = await item('omdb-retry-owned', 'active', { metadata: missingOmdb });
  const unrelated = await item('omdb-unrelated-retry', 'active', { metadata: missingOmdb });
  await item('omdb-missing', 'active', { metadata: missingOmdb });
  await db.query(`INSERT INTO enrichment_retry_queue(media_item_id,enrichment_type,next_attempt_at)
    VALUES ($1,'web_search',statement_timestamp()+interval '1 day'),($2,'tmdb',statement_timestamp()+interval '1 day')`,
  [retried.id, unrelated.id]);
  // Active metadata tasks exclude their item; finished or other task types do not.
  const queued = await item('task-pending', 'active', { metadata: missingAnalysis });
  const running = await item('task-processing', 'active', { metadata: missingAnalysis });
  const finished = await item('task-completed', 'active', { metadata: missingAnalysis });
  const other = await item('task-other-type', 'active', { metadata: missingAnalysis });
  await db.query(`INSERT INTO task_queue(task_type,payload,status) VALUES
    ('metadata_enrichment', jsonb_build_object('itemId',$1::text), 'pending'),
    ('metadata_enrichment', jsonb_build_object('itemId',$2::text), 'processing'),
    ('metadata_enrichment', jsonb_build_object('itemId',$3::text), 'completed'),
    ('rating_normalization', jsonb_build_object('itemId',$4::text), 'pending'),
    ('metadata_enrichment', '{}'::jsonb, 'pending')`,
  [queued.id, running.id, finished.id, other.id]);
  await db.query('ANALYZE');
}, 120000);

const EXPECTED = ['analysis-missing', 'inactive-analysis-missing', 'tmdb-never-attempted', 'tmdb-attempted-7h',
  'tmdb-retry-past', 'tmdb-lease-past', 'conflict-expired', 'omdb-unrelated-retry', 'omdb-missing',
  'task-completed', 'task-other-type'];
const PROGRESS_FIELDS = ['through_id', 'scan_count', 'scan_after_id', 'inventory_tmdb_checked_at'];
const candidateFields = row => Object.fromEntries(Object.entries(row).filter(([key]) => !PROGRESS_FIELDS.includes(key)));
const names = rows => rows.map(row => Object.keys(items).find(name => items[name].id === row.id)).sort();

// The rules as a plain whole-table read, with the active-task check in its former NOT EXISTS form.
async function referenceRows(libraryId = null) {
  const { rows } = await db.query(`SELECT msi.id, msi.title, msi.metadata, msi.genres, msi.tags, msi.content_rating, msi.studio,
      msi.tmdb_id, msi.tvdb_id, msi.imdb_id, msi.year,
      msi.library_id, l.name as library_name, msi.media_type, l.is_active AS source_library_active,
      msi.inventory_tmdb_attempted_at, msi.inventory_tmdb_fetched_at,
      msi.inventory_tmdb_retry_after, msi.inventory_tmdb_lease_until,
      msi.inventory_tmdb_recovery_progress,
      (${STANDARD_METADATA_REFILL_SQL}) AS needs_standard_enrichment
    FROM media_server_items msi LEFT JOIN libraries l ON msi.library_id = l.id
    WHERE msi.media_type IN ('movie', 'tv')
      AND ($3::integer IS NULL OR msi.library_id = $3)
      AND ((${STANDARD_METADATA_REFILL_SQL}) OR (${INVENTORY_TMDB_REFILL_SQL}))
      AND ($3::integer IS NOT NULL OR NOT EXISTS (SELECT 1 FROM library_ingestion_state s WHERE s.library_id=msi.library_id
        AND (s.phase<>'complete' OR s.backfill_run_id IS DISTINCT FROM s.run_id OR s.backfill_completed_at IS NULL)))
      AND ${sourceConflictAuthorityExclusionForMediaServerItem('$2')}
      AND NOT EXISTS (SELECT 1 FROM task_queue tq WHERE tq.task_type = 'metadata_enrichment'
        AND tq.status IN ('pending', 'processing') AND tq.payload->>'itemId' = msi.id::text)
    ORDER BY msi.id`, [INVENTORY_TMDB_RETRY_HOURS, SOURCE_CONFLICT_AUTHORITY_RETENTION_DAYS, libraryId]);
  return rows;
}

// Raw statement rows, before the observation post-filter, for a whole pass.
async function rawPass(batchLimit, libraryId = null) {
  const raw = [];
  const capture = { query: async (...args) => { const result = await db.query(...args); raw.push(...result.rows); return result; } };
  const filtered = [];
  let cursor = null, pages = 0;
  do {
    const page = await readRefillCandidatePage(capture, cursor, null, { batchLimit, libraryId });
    filtered.push(...page.rows);
    cursor = page.cursor;
    pages++;
  } while (cursor && pages < 100);
  return { raw: raw.filter(row => row.id !== null), filtered, pages };
}

test.each([5000, 7, 3, 1])('%s-item pages return exactly the rows of the whole-table rules', async batchLimit => {
  const reference = await referenceRows();
  const { raw, filtered } = await rawPass(batchLimit);
  expect(raw.map(candidateFields).sort((left, right) => left.id - right.id)).toEqual(reference);
  expect(names(filtered)).toEqual([...EXPECTED].sort());
});

test('a library-scoped pass skips the ingestion-state hold and keeps the other exclusions', async () => {
  for (const name of ['running', 'active']) {
    const reference = await referenceRows(libraries[name].id);
    const { raw } = await rawPass(2, libraries[name].id);
    expect(raw.map(candidateFields).sort((left, right) => left.id - right.id)).toEqual(reference);
  }
  expect(names((await rawPass(2, libraries.running.id)).filtered)).toEqual(['running-analysis-missing']);
});
