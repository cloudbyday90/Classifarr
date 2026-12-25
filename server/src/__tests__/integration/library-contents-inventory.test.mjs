/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { afterEach, beforeEach, expect, test } from '@jest/globals';
import { createHash } from 'node:crypto';
import { readLibraryContentsInventory } from '../../services/libraryContentsInventory.mjs';
import { getPool } from './setup.mjs';

let db, serverId, first, second, inactive, shows;

beforeEach(async () => {
  db = await getPool().connect();
  await db.query('BEGIN');
  serverId = (await db.query("INSERT INTO media_server(name,type,url,api_key) VALUES('Server','plex','http://server.invalid','x') RETURNING id")).rows[0].id;
  [first, second, inactive, shows] = (await db.query(`INSERT INTO libraries(name,external_id,media_type,is_active,media_server_id)
    VALUES('Library A','a','movie',true,$1),('Library B','b','movie',true,$1),('Library C','c','movie',false,$1),('Library D','d','tv',true,$1)
    RETURNING id`, [serverId])).rows.map(({ id }) => id);
});
afterEach(async () => {
  await db.query('ROLLBACK');
  db.release();
});

const addItem = async (tmdbId, libraryId, { mediaType = 'movie', metadata = {}, ...columns } = {}) => {
  const row = { library_id: libraryId, media_server_id: serverId, external_id: `item-${libraryId}-${tmdbId ?? columns.imdb_id}`,
    tmdb_id: tmdbId, media_type: mediaType, title: 'PRIVATE TITLE', metadata: JSON.stringify(metadata), ...columns };
  await db.query(`INSERT INTO media_server_items(${Object.keys(row)}) VALUES(${Object.keys(row).map((_, index) => `$${index + 1}`)})`, Object.values(row));
};
const addHistory = async (tmdbId, libraryId, { days = 1, method = 'policy_auto', status = 'completed', metadata = {} } = {}) =>
  (await db.query(`INSERT INTO classification_history(title,tmdb_id,media_type,library_id,method,status,metadata,created_at)
    VALUES('PRIVATE TITLE',$1,'movie',$2,$3,$4,$5,LOCALTIMESTAMP-$6::integer*INTERVAL '1 day') RETURNING id`,
  [tmdbId, libraryId, method, status, JSON.stringify(metadata), days])).rows[0].id;
const read = async (mediaType = 'movie') => {
  await db.query('SAVEPOINT reading');
  await db.query('SET LOCAL transaction_read_only = on');
  try { return await readLibraryContentsInventory(db, { mediaType }); } finally { await db.query('ROLLBACK TO reading'); }
};
const held = async () => (await read()).entries.map(({ key, libraryId }) => `${key}@${libraryId === first ? 'A' : 'B'}`).sort();
const sha256 = text => createHash('sha256').update(text).digest('hex');

test('reads the active libraries of one media type inside a read-only transaction', async () => {
  await db.query("INSERT INTO settings(key,value) VALUES('rating_country','DE') ON CONFLICT(key) DO UPDATE SET value='DE'");
  await addItem(1, first, { genres: ['Comedy'], studio: 'Studio', content_rating: 'FSK 12', year: 1984, imdb_id: 'tt0000001', metadata: {
    overview: ' A  story ', inventory_tmdb: { version: 1, tmdb_id: 1, media_type: 'movie', keywords: ['topic'], original_language: 'de', genre_ids: [35] },
    content_categories: { version: 1, detections: [{ type: 'holiday', strength: 'strong' }] } } });
  await addItem(2, second, { metadata: { summary: 'Another story' } });
  await addItem(3, inactive); await addItem(4, shows, { mediaType: 'tv' });
  const inventory = await read();
  expect(inventory).toMatchObject({ libraryIds: [first, second], ratingCountry: 'DE', entries: [
    { key: 'movie:1', libraryId: first, descriptionHash: sha256('A story'), identity: { imdbId: 'tt0000001', tvdbId: null },
      contents: { genres: [35], genresFrom: 'catalogue', studio: ['studio'], rating: 'DE/12', keywords: ['topic'], language: 'de', decade: '1980', category: ['holiday'] } },
    { key: 'movie:2', libraryId: second, descriptionHash: sha256('Another story') }] });
  expect(JSON.stringify(inventory)).not.toMatch(/PRIVATE|story/i);
  expect((await read('tv')).entries.map(({ key }) => key)).toEqual(['tv:4']);
  expect((await read()).revision).toBe(inventory.revision);
});

test('takes a missing description from history, as the stored vectors do', async () => {
  await addItem(1, first); await addItem(2, first);
  await addHistory(1, first, { method: 'source_library', metadata: { overview: 'Older' }, days: 3 });
  await addHistory(1, first, { method: 'source_library', metadata: { overview: 'Newer' }, days: 2 });
  expect((await read()).entries.map(({ descriptionHash }) => descriptionHash)).toEqual([sha256('Newer'), null]);
});

test('leaves out automatic placements until somebody confirms them or two weeks pass', async () => {
  for (const id of [1, 2, 3, 4, 5, 6, 7, 8]) await addItem(id, first);
  await addItem(1, second);
  await addHistory(1, first);
  await addHistory(2, first, { status: 'routed', method: 'ai_analysis' });
  await addHistory(3, first, { days: 15 });
  await addHistory(4, first, { status: 'verified' });
  await addHistory(5, first); await addHistory(5, first, { method: 'manual_classification' });
  await addHistory(6, first, { method: 'exact_match' });
  await addHistory(7, first, { method: 'source_library' }); await addHistory(7, first, { method: 'existing_media' });
  await addHistory(8, second);
  expect(await held()).toEqual(['movie:1@B', 'movie:3@A', 'movie:4@A', 'movie:5@A', 'movie:6@A', 'movie:7@A', 'movie:8@A']);
});

test('feedback and an authorized confirmation of a placement count as a review', async () => {
  for (const id of [1, 2, 3]) await addItem(id, first);
  const policyId = (await db.query("INSERT INTO library_policies(library_id,name) VALUES($1,'Policy') RETURNING id", [first])).rows[0].id;
  await addHistory(1, first);
  await db.query(`INSERT INTO policy_feedback_log(tmdb_id,media_type,top_suggestion_library_id,selected_library_id,selected_policy_id,was_correction,responded_at)
    VALUES(1,'movie',$1,$1,$2,false,now())`, [first, policyId]);
  const confirmed = await addHistory(2, first); await addHistory(3, first);
  await db.query(`INSERT INTO policy_authorized_outcome_source_event_receipts
    (source_id,source_event_id,command_fingerprint,classification_id,destination_library_id,final_outcome_status_id,persistence_status_id)
    VALUES('operator_confirmation','event-1',$1,$2,$3,'resolved','outcome_only')`, ['a'.repeat(64), confirmed, first]);
  expect(await held()).toEqual(['movie:1@A', 'movie:2@A']);
});

test('a title that was moved away is no example of the library it left', async () => {
  for (const id of [1, 2]) { await addItem(id, first); await addItem(id, second); }
  for (const [id, from, to, days] of [[1, first, second, 1], [2, first, second, 3], [2, second, first, 1]]) {
    const historyId = await addHistory(id, to, { status: 'corrected', days });
    await db.query(`INSERT INTO classification_corrections(classification_id,original_library_id,corrected_library_id,corrected_by,created_at)
      VALUES($1,$2,$3,'operator',LOCALTIMESTAMP-$4::integer*INTERVAL '1 day')`, [historyId, from, to, days]);
  }
  expect(await held()).toEqual(['movie:1@B', 'movie:2@A']);
});

test('leaves out items whose identity is contradicted, and items that stand for some seasons of a show', async () => {
  for (const id of [1, 2]) await addItem(id, first);
  await db.query(`INSERT INTO media_source_capture_state(library_id,media_server_id,generation,mode,phase,source)
    VALUES($1,$2,1,'full','complete','media_sync')`, [first, serverId]);
  await db.query(`INSERT INTO media_source_observations(library_id,media_server_id,external_id,media_type,identity_issue,generation)
    VALUES($1,$2,$3,'movie','conflicting_provider_ids',1)`, [first, serverId, `item-${first}-2`]);
  await addItem(null, first, { imdb_id: 'tt0000003' });
  await addItem(null, first, { imdb_id: 'tt0000004', metadata: { source_catalog_mapping: { id: 'x' } } });
  expect((await read()).entries.map(({ key, identity }) => [key.split(':')[0], identity.imdbId])).toEqual([['movie', null], ['source', 'tt0000003']]);
});
