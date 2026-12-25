/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { jest } from '@jest/globals';
import { createIntegrationDatabaseModuleMock, getPool } from './setup.mjs';

jest.unstable_mockModule('../../config/database.mjs', () => createIntegrationDatabaseModuleMock());

const { createClassificationSearchTextRefreshService } = await import('../../services/classificationSearchTextRefreshService.mjs');
const { fullTextSearch } = await import('../../services/ragRetrieverSearch.mjs');

// The shelf is named like a genre, and its titles got there by a method whose words are ordinary title words.
const SHELF = 'Western Evenings', METHOD = 'source_library';
let libraryId, actorId, tmdbId = 0;
const createService = (overrides = {}) => createClassificationSearchTextRefreshService({
  detector: { isIdle: () => true }, admission: { tryAcquire: () => ({ allowed: true, release() {} }) }, ...overrides });

async function insertTitle(title, { genres = [], keywords = [] } = {}) {
  return (await getPool().query(`INSERT INTO classification_history(media_type, title, tmdb_id, library_id, library_name, metadata, status, method)
    VALUES ('movie', $1, $6, $2, $3, $4, 'completed', $5) RETURNING id`,
  [title, libraryId, SHELF, { genres, keywords }, METHOD, ++tmdbId])).rows[0].id;
}

/** Gives rows the text that versions before this change stored. */
async function storeOlderText(ids = null) {
  const client = await getPool().connect();
  try {
    await client.query('ALTER TABLE classification_history DISABLE TRIGGER classification_search_text_trigger');
    await client.query(`UPDATE classification_history SET search_text = to_tsvector('english', concat_ws(' ', title, library_name, method,
      extract_jsonb_name_text(metadata->'genres'), extract_jsonb_name_text(metadata->'keywords')))
      WHERE $1::bigint[] IS NULL OR id = ANY($1::bigint[])`, [ids]);
  } finally {
    await client.query('ALTER TABLE classification_history ENABLE TRIGGER classification_search_text_trigger');
    client.release();
  }
}

const find = async (title, evidence = {}) => (await fullTextSearch({
  title, media_type: 'movie', tmdb_id: 990001, rag_query_overrides: { evidence_tokens: evidence },
}, 50, { useExpandedQuery: true })).matches.map(match => match.title).sort();
const versions = async () => (await getPool().query('SELECT title, xmin::text AS version FROM classification_history ORDER BY id')).rows;

beforeAll(async () => {
  const { rows: [server] } = await getPool().query("INSERT INTO media_server(type,name,url,api_key) VALUES ('jellyfin','Synthetic','http://synthetic.invalid','synthetic-only') RETURNING id");
  ({ rows: [{ id: libraryId }] } = await getPool().query("INSERT INTO libraries(media_server_id,external_id,name,media_type) VALUES ($1,'synthetic',$2,'movie') RETURNING id", [server.id, SHELF]));
  ({ rows: [{ id: actorId }] } = await getPool().query("INSERT INTO users(username,password_hash,role,is_active) VALUES ('synthetic-admin','synthetic-only','admin',true) RETURNING id"));
});

beforeEach(async () => {
  await getPool().query('DELETE FROM classification_history; DELETE FROM backfill_runs');
  await insertTitle('Quiet Harbour', { genres: ['Drama'], keywords: [{ id: 1, name: 'lighthouse' }] });
  await insertTitle('Dusty Trail', { genres: [{ id: 37, name: 'Western' }] });
});

test('a library named like a genre does not make its titles match that genre', async () => {
  expect(await find('Unrelated', { genres: ['Western'] })).toEqual(['Dusty Trail']);
  expect(await find('Unrelated', { genres: ['Drama'] })).toEqual(['Quiet Harbour']);
  expect(await find('Unrelated', { keywords: ['lighthouse'] })).toEqual(['Quiet Harbour']);
  expect(await find('Quiet Harbour')).toEqual(['Quiet Harbour']);
});

test('the words of a classification method do not match a title', async () => {
  expect(await find('Source')).toEqual([]);
  expect(await find('The Library')).toEqual([]);
});

test('placing a title in another library later does not bring the name back', async () => {
  await getPool().query("UPDATE classification_history SET library_name = 'Drama Corner' WHERE title = 'Dusty Trail'");
  expect(await find('Unrelated', { genres: ['Drama'] })).toEqual(['Quiet Harbour']);
});

test('missing or unusual metadata still gives a searchable title', async () => {
  await getPool().query(`INSERT INTO classification_history(media_type, title, library_id, metadata, status, method)
    VALUES ('movie', 'Bare Entry', $1, NULL, 'completed', $2), ('movie', 'Odd Entry', $1, '{"genres":"Western","keywords":null}', 'completed', $2)`, [libraryId, METHOD]);
  expect(await find('Bare')).toEqual(['Bare Entry']);
  expect(await find('Odd')).toEqual(['Odd Entry']);
});

test('existing rows stay searchable, are refreshed once, and are not written again', async () => {
  await storeOlderText();
  expect(await find('Unrelated', { genres: ['Western'] })).toEqual(['Dusty Trail', 'Quiet Harbour']);
  expect(await find('Quiet Harbour')).toEqual(['Quiet Harbour']);
  expect(await find('Source')).toHaveLength(2);

  await expect(createService().run()).resolves.toEqual({ status: 'completed', refreshed: 2 });
  expect(await find('Unrelated', { genres: ['Western'] })).toEqual(['Dusty Trail']);
  expect(await find('Source')).toEqual([]);
  const before = await versions();

  await expect(createService().run()).resolves.toEqual({ status: 'completed', refreshed: 0 });
  await getPool().query('DELETE FROM backfill_runs');
  await expect(createService().run()).resolves.toEqual({ status: 'completed', refreshed: 0 });
  expect(await versions()).toEqual(before);
  expect((await getPool().query('SELECT type, status, processed, total, error, completed_at IS NOT NULL AS done FROM backfill_runs')).rows)
    .toEqual([{ type: 'search_text_v1', status: 'completed', processed: 2, total: 2, error: null, done: true }]);
});

test('an interrupted refresh leaves both kinds of text searchable, and a new process finishes it', async () => {
  await getPool().query(`INSERT INTO classification_history(media_type, title, tmdb_id, library_id, library_name, status, method)
    SELECT 'movie', 'Numbered Film ' || n, 1000 + n, $1, $2, 'completed', $3 FROM generate_series(1, 398) n`, [libraryId, SHELF, METHOD]);
  await storeOlderText();
  let checks = 0;
  // Idle when the pass starts and for its first page only.
  await expect(createService({ detector: { isIdle: () => ++checks <= 2 } }).run()).resolves.toEqual({ status: 'progressed', refreshed: 200 });
  const outdated = async () => (await getPool().query(`SELECT COUNT(*)::int AS count FROM classification_history
    WHERE search_text IS DISTINCT FROM classification_search_text(title, metadata)`)).rows[0].count;
  expect(await outdated()).toBe(200);
  expect(await find('Numbered Film 5')).toEqual(['Numbered Film 5']);
  expect(await find('Numbered Film 398')).toEqual(['Numbered Film 398']);

  const restarted = createService();
  await expect(restarted.getStatus()).resolves.toMatchObject({ status: 'waiting', total: 400 });
  await expect(restarted.run()).resolves.toEqual({ status: 'completed', refreshed: 200 });
  expect(await outdated()).toBe(0);
  await expect(restarted.getStatus()).resolves.toMatchObject({ status: 'complete' });
});

test('a title in an open feedback review is left alone until the review ends', async () => {
  await storeOlderText();
  const { rows: [title] } = await getPool().query("SELECT id, xmin::text AS version FROM classification_history WHERE title = 'Quiet Harbour'");
  await getPool().query("INSERT INTO feedback_review_references(id, actor_id, classification_id, projection) VALUES (gen_random_uuid(), $1, $2, '{}')", [actorId, title.id]);
  const service = createService();
  await expect(service.run()).resolves.toEqual({ status: 'progressed', refreshed: 1 });
  expect((await versions()).find(row => row.title === 'Quiet Harbour').version).toBe(title.version);

  await getPool().query("UPDATE feedback_review_references SET created_at = created_at - interval '1 hour', expires_at = expires_at - interval '1 hour'");
  await expect(service.run()).resolves.toEqual({ status: 'completed', refreshed: 1 });
});

test('a title another connection is changing is left to that change and tried again', async () => {
  await storeOlderText();
  const service = createService();
  const other = await getPool().connect();
  try {
    await other.query('BEGIN');
    await other.query("SELECT 1 FROM classification_history WHERE title = 'Quiet Harbour' FOR UPDATE");
    await expect(service.run()).resolves.toEqual({ status: 'waiting' });
  } finally {
    await other.query('ROLLBACK');
    other.release();
  }
  await expect(service.run()).resolves.toEqual({ status: 'completed', refreshed: 2 });
});
