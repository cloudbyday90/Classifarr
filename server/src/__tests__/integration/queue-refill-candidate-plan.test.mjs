/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
// A library whose ingestion rows are all complete makes the planner estimate one
// row for the ingestion-state anti-join. The refill page must stay linear anyway.
import { beforeAll, afterEach, test, expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { createIntegrationDatabaseModuleMock } from './setup.mjs';
import { readRefillCandidatePage, REFILL_QUEUE_BATCH_LIMIT } from '../../services/queueRefillCandidates.mjs';

const db = createIntegrationDatabaseModuleMock();
const LIBRARY_TYPES = ['movie', 'tv', 'movie', 'tv'];
const TOTAL_ITEMS = 8240;
const DONE_METADATA = { content_analysis: { source: 'metadata_enrichment' }, omdb: { Title: 'Synthetic' } };
const PROGRESS_FIELDS = ['through_id', 'scan_count', 'scan_after_id', 'inventory_tmdb_checked_at'];
let libraryIds = [];

const candidateFields = row => Object.fromEntries(Object.entries(row).filter(([key]) => !PROGRESS_FIELDS.includes(key)));

async function seed() {
  await db.query('DELETE FROM task_queue');
  await db.query('UPDATE libraries SET is_active=false');
  await db.query('UPDATE tmdb_config SET is_active=false');
  await db.query('UPDATE omdb_config SET is_active=false');
  for (const type of LIBRARY_TYPES) {
    const server = (await db.query(`INSERT INTO media_server(type,name,url,api_key)
      VALUES ('jellyfin',$1::text,'http://synthetic.invalid/'||$1::text,'synthetic-only') RETURNING id`, [randomUUID()])).rows[0].id;
    const library = (await db.query(`INSERT INTO libraries(name,external_id,media_type,media_server_id,is_active)
      VALUES ($1,$1,$2,$3,true) RETURNING id`, [randomUUID(), type, server])).rows[0].id;
    const run = randomUUID();
    await db.query(`INSERT INTO library_ingestion_state(library_id,run_id,phase,backfill_run_id,backfill_completed_at)
      VALUES ($1,$2,'complete',$2,statement_timestamp())`, [library, run]);
    libraryIds.push({ id: library, server, type });
  }
  // Libraries interleave by id, rows carry about 1.5 KB of metadata like a real
  // library, and every third item still needs standard enrichment.
  // Other media types share the id range, and hold the highest ids, but never
  // belong to a refill page.
  await db.query(`INSERT INTO media_server_items(media_server_id,library_id,external_id,title,media_type,metadata,tmdb_id)
    SELECT (ARRAY[$1,$2,$3,$4]::integer[])[n % 4 + 1], (ARRAY[$5,$6,$7,$8]::integer[])[n % 4 + 1],
           'item-'||n, 'Synthetic '||n,
           CASE WHEN n % 34 = 0 OR n > $10::integer - 4 THEN 'episode' ELSE (ARRAY['movie','tv','movie','tv'])[n % 4 + 1] END,
           jsonb_build_object('overview', (SELECT string_agg(md5(n::text||':'||part), ' ') FROM generate_series(1,48) part))
             || CASE WHEN n % 3 = 0 THEN '{}'::jsonb ELSE $9::jsonb END, n
    FROM generate_series(1,$10::integer) n`,
  [...libraryIds.map(library => library.server), ...libraryIds.map(library => library.id),
    JSON.stringify(DONE_METADATA), TOTAL_ITEMS]);
  // An already queued item is not a candidate; a busy queue must not make that check scale with the queue.
  await db.query(`INSERT INTO task_queue(task_type,payload,status)
    SELECT 'metadata_enrichment', jsonb_build_object('itemId', id::text), 'pending'
    FROM media_server_items WHERE metadata->'content_analysis' IS NULL AND media_type='movie' ORDER BY id LIMIT 25`);
  await db.query(`INSERT INTO task_queue(task_type,payload,status)
    SELECT 'metadata_enrichment', jsonb_build_object('itemId', id::text), 'pending'
    FROM media_server_items WHERE metadata->'content_analysis' IS NOT NULL AND media_type IN ('movie','tv') ORDER BY id LIMIT 1500`);
  await db.query('ANALYZE media_server_items; ANALYZE library_ingestion_state; ANALYZE libraries; ANALYZE task_queue');
}

async function referenceCandidates(libraryId = null) {
  const { rows } = await db.query(`SELECT msi.id, msi.title, msi.metadata, msi.genres, msi.tags, msi.content_rating, msi.studio,
      msi.tmdb_id, msi.tvdb_id, msi.imdb_id, msi.year,
      msi.library_id, l.name AS library_name, msi.media_type, l.is_active AS source_library_active,
      msi.inventory_tmdb_attempted_at, msi.inventory_tmdb_fetched_at,
      msi.inventory_tmdb_retry_after, msi.inventory_tmdb_lease_until,
      msi.inventory_tmdb_recovery_progress, true AS needs_standard_enrichment
    FROM media_server_items msi LEFT JOIN libraries l ON l.id=msi.library_id
    WHERE msi.media_type IN ('movie','tv') AND msi.metadata->'content_analysis' IS NULL
      AND ($1::integer IS NULL OR msi.library_id=$1)
      AND NOT EXISTS (SELECT 1 FROM task_queue tq WHERE tq.payload->>'itemId'=msi.id::text)
    ORDER BY msi.id`, [libraryId]);
  return rows;
}

async function pageIds(libraryId = null) {
  return (await db.query(`SELECT id FROM media_server_items WHERE media_type IN ('movie','tv')
    AND ($1::integer IS NULL OR library_id=$1) ORDER BY id`, [libraryId])).rows.map(row => row.id);
}

async function walkPass(batchLimit, libraryId = null) {
  const pages = [];
  let cursor = null;
  do {
    const page = await readRefillCandidatePage(db, cursor, null, { batchLimit, libraryId });
    pages.push(page);
    cursor = page.cursor;
  } while (cursor && pages.length < 50);
  return pages;
}

async function captureStatement(options = {}) {
  let statement;
  await readRefillCandidatePage({ query: async (...args) => { statement = args; return { rows: [] }; } }, null, null, options);
  return statement;
}

function planNodes(plan) {
  const nodes = [];
  const visit = node => { nodes.push(node); for (const child of node.Plans || []) visit(child); };
  visit(plan);
  return nodes;
}

// EXPLAIN reports rows and filtered rows per loop.
const nodeWork = node => (node['Actual Rows'] + (node['Rows Removed by Filter'] || 0)
  + (node['Rows Removed by Join Filter'] || 0)) * node['Actual Loops'];

async function explainNodes(client, [text, params]) {
  const result = await client.query(`EXPLAIN (ANALYZE, FORMAT JSON) ${text}`, params);
  return planNodes(result.rows[0]['QUERY PLAN'][0].Plan);
}

beforeAll(async () => { await seed(); }, 120000);
afterEach(async () => { await db.query("DELETE FROM media_server_items WHERE external_id LIKE 'late-%'"); });

test.each([
  ['default planner settings', []],
  ['nested loops forced', ['enable_hashjoin', 'enable_mergejoin']],
  ['nested loops and index paths forced', ['enable_hashjoin', 'enable_mergejoin', 'enable_seqscan', 'enable_bitmapscan']],
  ['nested loops disabled', ['enable_nestloop']],
].flatMap(([name, disabled]) => [[name, disabled, false], [`${name}, current titles skipped`, disabled, true]]),
)('the page reads media_server_items once per scan with %s', async (_name, disabled, skipCurrent) => {
  const statement = await captureStatement({ skipCurrent });
  const nodes = await db.withTransaction(async client => {
    for (const setting of disabled) await client.query(`SET LOCAL ${setting} = off`);
    return explainNodes(client, statement);
  });
  const itemScans = nodes.filter(node => node['Relation Name'] === 'media_server_items');
  const pageScans = nodes.filter(node => node['Node Type'] === 'CTE Scan' && node['CTE Name'] === 'scan');
  expect(itemScans.length).toBeGreaterThan(0);
  expect(pageScans.length).toBeGreaterThan(0);
  // A join back from the page to media_server_items repeats one side per row of the other.
  expect(itemScans.map(node => node['Actual Loops'])).toEqual(itemScans.map(() => 1));
  expect(pageScans.map(node => node['Actual Loops'])).toEqual(pageScans.map(() => 1));
  const rowsRead = itemScans.reduce((sum, node) => sum + node['Actual Rows'] + (node['Rows Removed by Filter'] || 0), 0);
  expect(rowsRead).toBeLessThanOrEqual(2 * TOTAL_ITEMS + 1);
  // Every node's rows, per loop and in total, stay linear in the library size.
  expect(Math.max(...nodes.map(nodeWork))).toBeLessThanOrEqual(2 * TOTAL_ITEMS);
  expect(nodes.reduce((sum, node) => sum + nodeWork(node), 0)).toBeLessThanOrEqual(25 * TOTAL_ITEMS);
});

test('the full page completes well under the cost of a per-row page rescan', async () => {
  await readRefillCandidatePage(db, null);
  const durations = [];
  for (let run = 0; run < 3; run++) {
    const startedAt = process.hrtime.bigint();
    const page = await readRefillCandidatePage(db, null);
    durations.push(Number(process.hrtime.bigint() - startedAt) / 1e6);
    expect(page.rows.length).toBeGreaterThan(1000);
  }
  durations.sort((left, right) => left - right);
  expect(durations[1]).toBeLessThan(1000);
});

test.each([REFILL_QUEUE_BATCH_LIMIT, 3000, 1999])('a pass of %s-item pages returns every candidate once, then wraps', async batchLimit => {
  const expected = await referenceCandidates();
  const ids = await pageIds();
  const maxId = (await db.query('SELECT MAX(id)::integer AS id FROM media_server_items')).rows[0].id;
  const pages = await walkPass(batchLimit);

  expect(pages).toHaveLength(Math.ceil(ids.length / batchLimit));
  pages.slice(0, -1).forEach((page, index) => {
    expect(page.cursor).toEqual({ afterId: ids[(index + 1) * batchLimit - 1], throughId: maxId });
  });
  expect(pages.at(-1).cursor).toBeNull();
  pages.forEach((page, index) => {
    const low = index === 0 ? 0 : ids[index * batchLimit - 1];
    const high = ids[Math.min((index + 1) * batchLimit, ids.length) - 1];
    expect(page.rows.map(candidateFields)).toEqual(expected.filter(row => row.id > low && row.id <= high));
  });
  expect(pages.flatMap(page => page.rows.map(candidateFields))).toEqual(expected);

  const wrapped = await readRefillCandidatePage(db, null, null, { batchLimit });
  expect(wrapped.cursor).toEqual(pages[0].cursor);
  expect(wrapped.rows.map(candidateFields)).toEqual(pages[0].rows.map(candidateFields));
});

test('items added during a pass wait for the next pass', async () => {
  const first = await readRefillCandidatePage(db, null);
  expect(first.cursor).not.toBeNull();
  const late = (await db.query(`INSERT INTO media_server_items(media_server_id,library_id,external_id,title,media_type,metadata)
    VALUES ($1,$2,'late-1','Synthetic late','movie','{}') RETURNING id`, [libraryIds[0].server, libraryIds[0].id])).rows[0].id;
  const rest = await readRefillCandidatePage(db, first.cursor);
  expect(rest.cursor).toBeNull();
  expect(rest.rows.map(row => row.id)).not.toContain(late);
  expect(rest.rows.every(row => row.through_id === first.cursor.throughId)).toBe(true);
  const next = await walkPass(REFILL_QUEUE_BATCH_LIMIT);
  expect(next.flatMap(page => page.rows.map(row => row.id))).toContain(late);
});

test('an exhausted range returns progress without candidates', async () => {
  const maxId = (await db.query('SELECT MAX(id)::integer AS id FROM media_server_items')).rows[0].id;
  const statement = await captureStatement();
  const { rows } = await db.query(statement[0], [statement[1][0], maxId, maxId, statement[1][3]]);
  expect(rows).toEqual([expect.objectContaining({ id: null, through_id: maxId, scan_count: 0, scan_after_id: null })]);
  expect(await readRefillCandidatePage(db, { afterId: maxId, throughId: maxId })).toEqual({ cursor: null, rows: [] });
});

test('a library-scoped pass reads only that library and keeps the same paging', async () => {
  const library = libraryIds[1];
  const expected = await referenceCandidates(library.id);
  const ids = await pageIds(library.id);
  const throughId = (await db.query('SELECT MAX(id)::integer AS id FROM media_server_items WHERE library_id=$1', [library.id])).rows[0].id;
  const pages = await walkPass(700, library.id);
  expect(pages).toHaveLength(Math.ceil(ids.length / 700));
  expect(pages[0].cursor).toEqual({ afterId: ids[699], throughId });
  expect(pages.flatMap(page => page.rows.map(candidateFields))).toEqual(expected);
  const nodes = await explainNodes(db, await captureStatement({ libraryId: library.id }));
  expect(nodes.filter(node => node['Relation Name'] === 'media_server_items').every(node => node['Actual Loops'] === 1)).toBe(true);
});

// Runs last: it changes task_queue statistics and restores them afterwards.
test('active tasks queued after the last ANALYZE are still read once', async () => {
  const STALE_ACTIVE_TASKS = 5000;
  const seeded = (await db.query(`UPDATE task_queue SET status='completed' WHERE status='pending' RETURNING id`)).rows.map(row => row.id);
  await db.query('ALTER TABLE task_queue SET (autovacuum_enabled = false)');
  try {
    // Statistics record a long finished history and no active work at all.
    await db.query(`INSERT INTO task_queue(task_type,payload,status)
      SELECT 'metadata_enrichment', jsonb_build_object('itemId', (100000 + n)::text, 'stale_statistics', true), 'completed'
      FROM generate_series(1, 60000) n`);
    await db.query('VACUUM ANALYZE task_queue');
    // A burst of active work arrives before the next ANALYZE.
    await db.query(`INSERT INTO task_queue(task_type,payload,status)
      SELECT 'metadata_enrichment', jsonb_build_object('itemId', (200000 + n)::text, 'stale_statistics', true), 'pending'
      FROM generate_series(1, $1::integer) n`, [STALE_ACTIVE_TASKS]);
    await db.query(`UPDATE task_queue SET status='pending' WHERE id = ANY($1::bigint[])`, [seeded]);

    const nodes = await explainNodes(db, await captureStatement());
    const queueReads = nodes.filter(node => node['Relation Name'] === 'task_queue');
    expect(queueReads.length).toBeGreaterThan(0);
    expect(queueReads.map(node => node['Actual Loops'])).toEqual(queueReads.map(() => 1));
    expect(Math.max(...nodes.map(nodeWork))).toBeLessThanOrEqual(2 * TOTAL_ITEMS);
    expect(nodes.reduce((sum, node) => sum + nodeWork(node), 0)).toBeLessThanOrEqual(25 * TOTAL_ITEMS);
    const firstPageEnd = (await pageIds())[REFILL_QUEUE_BATCH_LIMIT - 1];
    expect((await readRefillCandidatePage(db, null)).rows.map(candidateFields))
      .toEqual((await referenceCandidates()).filter(row => row.id <= firstPageEnd));
  } finally {
    await db.query(`DELETE FROM task_queue WHERE payload ? 'stale_statistics'`);
    await db.query('ALTER TABLE task_queue RESET (autovacuum_enabled)');
    await db.query('ANALYZE task_queue');
  }
}, 120000);
