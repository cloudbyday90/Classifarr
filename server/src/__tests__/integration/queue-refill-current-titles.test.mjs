/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
// The short check in the database against the full check in code: what it leaves out, and what it must never leave out.
import { beforeAll, expect, test } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { createIntegrationDatabaseModuleMock } from './setup.mjs';
import { inventoryObservationValidityCases } from '../helpers/inventoryObservationValidityCases.mjs';
import { readRefillCandidatePage } from '../../services/queueRefillCandidates.mjs';
import { QueueRefillService } from '../../services/queueRefillService.mjs';

const db = createIntegrationDatabaseModuleMock();
const DAY = 86400000;
const DONE = { content_analysis: { source: 'metadata_enrichment' }, omdb: {} };
const CURRENT_TITLES = 5200;
let now, server, library;
const at = days => new Date(now + days * DAY).toISOString();
const current = () => ({ version: 1, tmdb_id: 7, media_type: 'movie', keywords: ['space'], original_language: 'en',
  production_companies: [{ id: 5, name: 'Synthetic' }], fetched_at: at(-1) });

async function add(record, { fetched = at(-1), metadata = DONE, tmdbId = 7, type = 'movie' } = {}) {
  const document = record === undefined ? metadata : { ...metadata, inventory_tmdb: record };
  return (await db.query(`INSERT INTO media_server_items(media_server_id,library_id,external_id,title,media_type,metadata,tmdb_id,
      inventory_tmdb_attempted_at,inventory_tmdb_fetched_at)
    VALUES ($1,$2,$3,'Synthetic',$4,$5::jsonb,$6,statement_timestamp()-interval '7 hours',$7) RETURNING id`,
  [server, library, randomUUID(), type, JSON.stringify(document), tmdbId, fetched])).rows[0].id;
}

// Every row that the statement returned, and the rows that the full check then calls due.
async function read(skipCurrent) {
  const loaded = [], due = [];
  const spy = { query: async (...args) => { const result = await db.query(...args); loaded.push(...result.rows.filter(row => row.id !== null)); return result; } };
  let cursor = null;
  do {
    const page = await readRefillCandidatePage(spy, cursor, null, { skipCurrent });
    due.push(...page.rows.map(row => row.id));
    cursor = page.cursor;
  } while (cursor);
  return { loaded: new Set(loaded.map(row => row.id)), due: new Set(due) };
}

beforeAll(async () => {
  await db.query('DELETE FROM task_queue; DELETE FROM media_server_items; UPDATE libraries SET is_active=false');
  await db.query('UPDATE omdb_config SET is_active=false; UPDATE tmdb_config SET is_active=false');
  await db.query("INSERT INTO tmdb_config(api_key,is_active) VALUES ('synthetic-only',true)");
  now = (await db.query('SELECT NOW() AS now')).rows[0].now.getTime();
  server = (await db.query("INSERT INTO media_server(type,name,url,api_key) VALUES ('jellyfin',$1,'http://synthetic.invalid','synthetic-only') RETURNING id", [randomUUID()])).rows[0].id;
  library = (await db.query("INSERT INTO libraries(name,external_id,media_type,media_server_id,is_active) VALUES ($1,$1,'movie',$2,true) RETURNING id", [randomUUID(), server])).rows[0].id;
}, 60000);

test('the short check leaves out current titles only, and no damaged record makes it fail', async () => {
  const cases = [
    // name, left out by the short check, called due by the full check, record, other values
    ['current', true, false, {}],
    ['no companies', true, false, { production_companies: [] }],
    ['answered without a usable list', true, false, { production_companies: null }],
    ['unknown language, no keywords', true, false, { original_language: null, keywords: [] }],
    ['29 days old', true, false, { fetched_at: at(-29) }, { fetched: at(-29) }],
    ['30 days old', false, true, { fetched_at: at(-30) }, { fetched: at(-30) }],
    ['old record under a young date', false, true, { fetched_at: at(-31) }],
    ['young record under an old date', false, true, {}, { fetched: at(-31) }],
    ['record from the future', false, true, { fetched_at: at(1) }],
    ['date from the future', false, true, {}, { fetched: at(1) }],
    ['never fetched', false, true, {}, { fetched: null }],
    ['list never kept', false, true, { production_companies: undefined }],
    ['list is text', false, true, { production_companies: 'Synthetic' }],
    ['another title', false, true, { tmdb_id: 8 }],
    ['number as text', false, true, { tmdb_id: '7' }],
    ['another kind', false, true, { media_type: 'tv' }],
    ['next record version', false, true, { version: 2 }],
    ['no date', false, true, { fetched_at: undefined }],
    ['date is a number', false, true, { fetched_at: 1 }],
    ['date is no date', false, true, { fetched_at: 'changed' }],
    ['date in another notation', false, false, { fetched_at: at(-1).replace('Z', '+00:00') }],
    ['details still missing', false, true, {}, { metadata: {} }],
  ];
  const rows = [];
  for (const [name, leftOut, due, change, options] of cases) rows.push({ name, leftOut, due, id: await add({ ...current(), ...change }, options) });
  for (const [name, record] of [['no record', undefined], ['record is null', null], ['record is text', 'x'], ['record is a list', []]]) {
    rows.push({ name, leftOut: false, due: true, id: await add(record) });
  }
  const full = await read(false), short = await read(true);
  const shown = (row, left, isDue) => `${row.name}: left out ${left}, due ${isDue}`;
  expect(rows.map(row => shown(row, !short.loaded.has(row.id), full.due.has(row.id)))).toEqual(rows.map(row => shown(row, row.leftOut, row.due)));
  expect(rows.every(row => full.loaded.has(row.id))).toBe(true);
  expect([...short.due].sort()).toEqual([...full.due].sort());
  await db.query('DELETE FROM media_server_items');
});

test('damage inside a record is found after a start and again six hours later', async () => {
  const ids = [];
  for (const { record, reusable } of inventoryObservationValidityCases) {
    const id = await add(record == null ? record : { ...record, production_companies: [], fetched_at: at(-1) });
    if (!reusable) ids.push(id);
  }
  let clock = now;
  const service = new QueueRefillService({ db, now: () => clock });
  const round = async () => (await service.selectRefillCandidates()).map(row => row.id);
  expect(await round()).toEqual(ids);
  // The rounds in between see the records that do not even have the shape of a current one.
  const between = await round();
  expect(between.length).toBeGreaterThan(10);
  expect(between.length).toBeLessThan(ids.length);
  expect(ids).toEqual(expect.arrayContaining(between));
  clock += 6 * 3600000;
  expect(await round()).toEqual(ids);
  await db.query('DELETE FROM media_server_items');
});

test('a library of current titles loads nothing, and the one title that is due is found', async () => {
  await db.query(`INSERT INTO media_server_items(media_server_id,library_id,external_id,title,media_type,metadata,tmdb_id,
      inventory_tmdb_attempted_at,inventory_tmdb_fetched_at)
    SELECT $1,$2,'current-'||n,'Synthetic','movie',$3::jsonb || jsonb_build_object('inventory_tmdb', $4::jsonb || jsonb_build_object('tmdb_id', n)),
      n, statement_timestamp()-interval '7 hours', $5::timestamptz FROM generate_series(1,$6::integer) n`,
  [server, library, JSON.stringify(DONE), JSON.stringify(current()), at(-1), CURRENT_TITLES]);
  await db.query('ANALYZE media_server_items');
  expect((await read(false)).loaded.size).toBe(CURRENT_TITLES);
  expect((await read(true)).loaded.size).toBe(0);
  const id = (await db.query(`UPDATE media_server_items SET inventory_tmdb_fetched_at=statement_timestamp()-interval '31 days'
    WHERE external_id='current-4321' RETURNING id`)).rows[0].id;
  const { loaded, due } = await read(true);
  expect([[...loaded], [...due]]).toEqual([[id], [id]]);
}, 60000);
