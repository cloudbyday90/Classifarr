/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { afterEach, beforeEach, expect, jest, test } from '@jest/globals';
import { createIntegrationDatabaseModuleMock } from './setup.mjs';

const db = createIntegrationDatabaseModuleMock();
const { createHandoffFixture } = await import('../helpers/sourceRecoveryHandoffFixture.mjs');
const { removeKeysFromArtworkAddresses } = await import('../../services/artworkAddressKeyCleanup.mjs');
const { hashValue } = await import('../../services/embeddingServiceImage.mjs');
const { postUpgradeService } = await import('../../services/postUpgradeService.mjs');

const TASK = { id: 'test_remove_keys_from_artwork_addresses', version: 'test', description: 'Synthetic clean-up' };
const REAL_TASK_ID = 'remove_keys_from_artwork_addresses_v1';
const KEY = 'synthetic-key-0000000';
const PLEX = 'http://media.example:32400/library/metadata/1/thumb/2';
const NOTICE = "title = 'Media server access key removed from saved artwork addresses'";

/** Saved address and what it has to become. */
const ADDRESSES = [
  [`${PLEX}?X-Plex-Token=${KEY}`, PLEX],
  [`http://media.example:8096/Items/a/Images/Primary?api_key=${KEY}`, 'http://media.example:8096/Items/a/Images/Primary'],
  [`https://media.example/plex/thumb?size=100&X-Plex-Token=${KEY}`, 'https://media.example/plex/thumb?size=100'],
  [`https://media.example/thumb?api_key=${KEY}&size=100`, 'https://media.example/thumb?size=100'],
  [`https://media.example/thumb?size=1&api_key=${KEY}&page=2#top`, 'https://media.example/thumb?size=1&page=2#top'],
  [`https://media.example/thumb?api_key=${KEY}&X-Plex-Token=${KEY}`, 'https://media.example/thumb'],
  [`https://media.example/thumb?api_key=${KEY}&api_key=${KEY}&size=1&api_key=${KEY}`, 'https://media.example/thumb?size=1'],
];
/** Entries that have to stay exactly as they are. */
const UNTOUCHED = [
  { posterPath: '/abc.jpg' }, { posterPath: 'https://image.tmdb.org/t/p/w500/abc.jpg' }, { posterPath: PLEX },
  { posterPath: null }, { posterPath: 7 }, { posterPath: { nested: `x?api_key=${KEY}` } }, { summary: 'no address' }, {},
];

let fixture;
beforeEach(async () => { fixture = await createHandoffFixture(db, 'movie'); });
afterEach(async () => {
  jest.restoreAllMocks();
  await db.query('DELETE FROM post_upgrade_tasks WHERE task_id = ANY($1)', [[TASK.id, REAL_TASK_ID]]);
  await db.query(`DELETE FROM app_notifications WHERE ${NOTICE}`);
  await db.query('DELETE FROM policy_feedback_log WHERE selected_library_id=$1', [fixture.libraryId]);
  await db.query("DELETE FROM task_queue WHERE source='artwork-key-test'");
  await db.query('DELETE FROM classification_embeddings WHERE classification_id IN (SELECT id FROM classification_history WHERE library_id=$1)', [fixture.libraryId]);
  await db.query('DELETE FROM classification_history WHERE library_id=$1', [fixture.libraryId]);
  await fixture.cleanup();
});

const insert = {
  titles: details => db.query(`INSERT INTO media_server_items (library_id, media_server_id, external_id, title, media_type, metadata)
    VALUES ($1, $2, gen_random_uuid()::text, 'Invented title', 'movie', $3) RETURNING id`, [fixture.libraryId, fixture.serverId, details]),
  history: details => db.query(`INSERT INTO classification_history (title, media_type, tmdb_id, library_id, library_name, status, method, confidence, metadata)
    VALUES ('Invented title', 'movie', 22, $1, 'Invented library', 'completed', 'source_library', 100, $2) RETURNING id`, [fixture.libraryId, details]),
  queue: details => db.query(`INSERT INTO task_queue (task_type, payload, status, source)
    VALUES ('metadata_enrichment', $1, 'completed', 'artwork-key-test') RETURNING id`, [details]),
  corrections: details => db.query(`INSERT INTO policy_feedback_log (tmdb_id, media_type, title, item_metadata, selected_library_id)
    VALUES (22, 'movie', 'Invented title', $2, $1) RETURNING id`, [fixture.libraryId, details]),
};
const TABLES = { titles: 'media_server_items', history: 'classification_history', queue: 'task_queue', corrections: 'policy_feedback_log' };
const COLUMNS = { titles: 'metadata', history: 'metadata', queue: 'payload', corrections: 'item_metadata' };
const row = async (place, id) => (await db.query(`SELECT to_jsonb(entry) AS entry FROM ${TABLES[place]} entry WHERE id=$1`, [id])).rows[0].entry;
const add = async (place, details) => row(place, (await insert[place](JSON.stringify(details))).rows[0].id);
const notices = async () => (await db.query(`SELECT type, message, data FROM app_notifications WHERE ${NOTICE}`)).rows;
const recorded = async id => (await db.query('SELECT 1 FROM post_upgrade_tasks WHERE task_id=$1', [id])).rowCount;
const clean = (options = {}) => removeKeysFromArtworkAddresses(TASK, { db, batchSize: 2, ...options });
const none = { titles: 0, history: 0, queue: 0, corrections: 0, pictures: 0 };

test.each(Object.keys(TABLES))('cuts only the key out of the saved addresses: %s', async place => {
  const dirty = [];
  for (const [address, expected] of ADDRESSES) dirty.push([await add(place, { summary: 'kept', posterPath: address, order: [1, 2] }), expected]);
  const untouched = [];
  for (const details of UNTOUCHED) untouched.push(await add(place, details));

  expect(await clean()).toEqual({ ...none, [place]: ADDRESSES.length });

  for (const [before, expected] of dirty) {
    const column = COLUMNS[place];
    // The whole saved entry is compared, so a changed date, title or other detail fails here too.
    expect(await row(place, before.id)).toEqual({ ...before, [column]: { ...before[column], posterPath: expected } });
  }
  for (const before of untouched) expect(await row(place, before.id)).toEqual(before);

  expect(await clean()).toEqual(none);
  expect(await notices()).toHaveLength(1);
});

test('a cleaned picture still counts as known, so it is not sent to a provider again', async () => {
  const pictures = [];
  for (const [address, hash] of [[`${PLEX}?X-Plex-Token=${KEY}`, 'old'], ['https://image.tmdb.org/t/p/w500/abc.jpg', 'kept'], [`${PLEX}?X-Plex-Token=${KEY}`, null], [null, null]]) {
    const { id } = await add('history', {});
    await db.query(`INSERT INTO classification_embeddings (classification_id, embedding, embedding_dims, provider, model, image_embedding_source_url, image_embedding_hash)
      VALUES ($1, array_fill(0.1, ARRAY[768])::vector, 768, 'x', 'x', $2, $3)`, [id, address, hash]);
    pictures.push(id);
  }
  expect(await clean()).toEqual({ ...none, pictures: 2 });
  const { rows } = await db.query(`SELECT image_embedding_source_url AS address, image_embedding_hash AS hash
    FROM classification_embeddings WHERE classification_id = ANY($1) ORDER BY classification_id`, [pictures]);
  expect(rows).toEqual([{ address: PLEX, hash: hashValue(PLEX) }, { address: 'https://image.tmdb.org/t/p/w500/abc.jpg', hash: 'kept' },
    { address: PLEX, hash: null }, { address: null, hash: null }]);
});

/** A database that stops working at the given query, as if the app were ended there. */
const stopAt = isLast => {
  const guard = target => (...args) => (isLast(args[0]) ? Promise.reject(new Error('synthetic stop')) : target.query(...args));
  return { ...db, query: guard(db), withTransaction: work => db.withTransaction(client => work({ query: guard(client) })) };
};

test('an interrupted clean-up is finished by the next start, with one notice', async () => {
  const saved = [];
  for (let index = 0; index < 7; index++) saved.push(await add('titles', { posterPath: `${PLEX}?X-Plex-Token=${KEY}`, index }));
  let pages = 0;

  await expect(clean({ db: stopAt(sql => sql.startsWith('WITH page') && ++pages === 3) })).rejects.toThrow('synthetic stop');
  expect(await recorded(TASK.id)).toBe(0);
  expect(await notices()).toHaveLength(1);

  expect(await clean()).toMatchObject({ titles: 3 });
  for (const before of saved) expect((await row('titles', before.id)).metadata).toEqual({ posterPath: PLEX, index: before.metadata.index });
  expect(await recorded(TASK.id)).toBe(1);
  expect(await notices()).toHaveLength(1);
});

test('the notice is not lost when the app ends after the last entry was cleaned', async () => {
  await add('titles', { posterPath: `${PLEX}?X-Plex-Token=${KEY}` });
  await expect(clean({ db: stopAt(sql => sql.includes('INSERT INTO post_upgrade_tasks')) })).rejects.toThrow('synthetic stop');
  expect(await clean()).toEqual(none);
  expect(await recorded(TASK.id)).toBe(1);
  expect(await notices()).toHaveLength(1);
});

test('entries are not cleaned without the notice', async () => {
  const before = await add('titles', { posterPath: `${PLEX}?X-Plex-Token=${KEY}` });
  await expect(clean({ db: stopAt(sql => sql.includes('INSERT INTO app_notifications')) })).rejects.toThrow('synthetic stop');
  expect(await row('titles', before.id)).toEqual(before);
});

test('libraries are not marked as changed', async () => {
  await add('titles', { posterPath: `${PLEX}?X-Plex-Token=${KEY}` });
  const state = async () => (await db.query('SELECT to_jsonb(state) AS state FROM library_profile_inventory_state state WHERE library_id=$1', [fixture.libraryId])).rows;
  const before = await state();
  expect(before).toHaveLength(1);
  expect(await clean()).toMatchObject({ titles: 1 });
  expect(await state()).toEqual(before);
});

test('the notice says what to do and opens the media server settings', async () => {
  await add('titles', { posterPath: `${PLEX}?X-Plex-Token=${KEY}` });
  await add('queue', { posterPath: `${PLEX}?X-Plex-Token=${KEY}` });
  await clean();
  const [notice, ...others] = await notices();
  expect(others).toEqual([]);
  expect(notice).toEqual({ type: 'warning', message: expect.stringContaining('remove the old key at your media server'),
    data: { notificationType: 'update_available', targetPath: '/settings?tab=mediaserver', upgradeTask: TASK.id } });
  expect(JSON.stringify(notice)).not.toContain(KEY);
});

test('without a saved key the clean-up is recorded and stays silent', async () => {
  await add('titles', { posterPath: '/abc.jpg' });
  expect(await clean()).toEqual(none);
  expect(await recorded(TASK.id)).toBe(1);
  expect(await notices()).toEqual([]);
});

test('the start after an update runs it once, and again when an older database is put back', async () => {
  const run = async () => {
    const entry = await add('titles', { posterPath: `${PLEX}?X-Plex-Token=${KEY}` });
    await postUpgradeService.runPendingTasks();
    return (await row('titles', entry.id)).metadata.posterPath;
  };
  const ledger = (await db.query('SELECT task_id FROM post_upgrade_tasks')).rows.map(entry => entry.task_id);
  // Every other task counts as done, so this start only runs the clean-up.
  for (const task of postUpgradeService.getAllTasks()) if (task.id !== REAL_TASK_ID) await postUpgradeService.markTaskComplete(task);
  try {
    expect(await run()).toBe(PLEX);
    expect(await recorded(REAL_TASK_ID)).toBe(1);
    expect(await run()).toContain(KEY); // Recorded as done: nothing saves such an address any more.
    await db.query('DELETE FROM post_upgrade_tasks WHERE task_id=$1', [REAL_TASK_ID]); // The older list does not know the task.
    expect(await run()).toBe(PLEX);
  } finally {
    await db.query('DELETE FROM post_upgrade_tasks WHERE NOT (task_id = ANY($1))', [ledger]);
  }
});
