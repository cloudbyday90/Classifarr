/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { afterAll, beforeAll, expect, test } from '@jest/globals';
import { once } from 'node:events';
import { createServer } from 'node:http';
import request from 'supertest';
import { createIntegrationDatabaseModuleMock, createIntegrationTestApp } from './setup.mjs';
import { resourceAdmissionFixture } from '../helpers/resourceAdmissionFixture.mjs';

const db = createIntegrationDatabaseModuleMock();
const { MediaSyncService } = await import('../../services/mediaSync.mjs');
const { QueueService } = await import('../../services/queueService.mjs');
const { QueueTaskProcessorService } = await import('../../services/queueTaskProcessorService.mjs');
const { recordStandaloneFeedback } = await import('../../services/standaloneFeedbackService.mjs');
const { feedbackAnalysis } = await import('../../services/feedbackAnalysis.mjs');
const { createApiKey } = await import('../../services/apiKeyService.mjs');
const authService = await import('../../services/auth.mjs');
const { router: apiRouter } = await import('../../routes/api.mjs');
const { router: systemRouter } = await import('../../routes/system.mjs');

const KEY = 'synthetic-key-0000000';
const TITLES = 4;
const log = Object.fromEntries(['info', 'debug', 'warn', 'error'].map(level => [level, () => {}]));
const app = createIntegrationTestApp({ basePath: '/api', router: apiRouter });
const systemApp = createIntegrationTestApp({ basePath: '/api/system', router: systemRouter });
let server, url, provider, unauthorized, readers;

/** Answers like the media server, and only to requests that carry the key. */
function mediaServer(req, res) {
  const { pathname, searchParams: query } = new URL(req.url, url);
  if (!JSON.stringify([req.headers, req.url]).includes(KEY)) unauthorized++;
  const collections = pathname.endsWith('/collections') || query.get('IncludeItemTypes') === 'BoxSet';
  const tv = (provider === 'plex' ? pathname.split('/')[3] : query.get('ParentId')) === 'shows';
  const offset = Number(query.get('StartIndex') ?? query.get('X-Plex-Container-Start') ?? 0);
  const limit = Number(query.get('Limit') ?? query.get('X-Plex-Container-Size') ?? 100);
  const ids = collections ? [] : Array.from({ length: TITLES }, (_, index) => index + (tv ? 101 : 1));
  const items = ids.map(id => (provider === 'plex'
    ? { ratingKey: String(id), title: `Invented ${id}`, summary: 'kept', type: tv ? 'show' : 'movie', year: 2001, Guid: [{ id: `tmdb://${id}` }],
      thumb: `/library/metadata/${id}/thumb/1`, art: `/library/metadata/${id}/art/1` }
    : { Id: String(id), Name: `Invented ${id}`, Overview: 'kept', Type: tv ? 'Series' : 'Movie', ProductionYear: 2001, ProviderIds: { Tmdb: String(id) },
      ImageTags: { Primary: 'tag' } }));
  const page = items.slice(offset, offset + limit);
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(provider === 'plex' ? { MediaContainer: { Metadata: page, size: page.length, totalSize: items.length, offset } }
    : { Items: page, TotalRecordCount: items.length, StartIndex: offset }));
}

const details = tv => async (_key, id) => ({ id: Number(id) || Number(_key), original_language: 'en',
  production_companies: [{ id: 12, name: 'Invented producer' }], keywords: { [tv ? 'results' : 'keywords']: [{ name: 'space' }] } });
const tmdbService = { getApiKey: async () => 'synthetic-only', getMovieDetails: details(false), getTVDetails: details(true) };

/** Every place in the database, of any table, whose saved text contains the key. */
async function placesWithKey() {
  const { rows } = await db.query(`SELECT c.table_name, c.column_name FROM information_schema.columns c
    JOIN information_schema.tables t USING (table_schema, table_name)
    WHERE c.table_schema='public' AND t.table_type='BASE TABLE' AND c.data_type IN ('text','character varying','character','json','jsonb','ARRAY')
    ORDER BY 1, 2`);
  expect(rows.length).toBeGreaterThan(500);
  const { rows: found } = await db.query(rows.map(({ table_name: table, column_name: column }) =>
    `SELECT '${table}.${column}' AS place WHERE EXISTS (SELECT 1 FROM "${table}" WHERE "${column}"::text LIKE '%${KEY}%')`).join('\nUNION ALL '));
  return found.map(row => row.place).sort();
}

beforeAll(async () => {
  server = createServer(mediaServer);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  url = `http://127.0.0.1:${server.address().port}`;
  await db.query("INSERT INTO tmdb_config (api_key, is_active) VALUES ('synthetic-only', true)");
  readers = [];
  for (const role of ['user', 'admin']) {
    const { id } = (await db.query("INSERT INTO users (username, password_hash, role, is_active) VALUES ($1, 'x', $2, true) RETURNING id", [`artwork-${role}`, role])).rows[0];
    readers.push({ name: role, headers: { Authorization: `Bearer ${await authService.generateAccessToken({ id, username: `artwork-${role}`, role })}` } });
  }
  readers.push({ name: 'read-only API key', headers: { 'X-API-Key': (await createApiKey('Artwork test', 'read_only')).key } });
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise(resolve => { server.close(resolve); });
});

test.each(['plex', 'emby', 'jellyfin'])('the access key of a %s server is saved in its own setting only, and no reply contains it', async type => {
  provider = type;
  unauthorized = 0;
  for (const table of ['policy_feedback_log', 'task_queue', 'classification_history', 'media_server_sync_status', 'libraries', 'media_server']) await db.query(`DELETE FROM ${table}`);
  const sourceId = (await db.query('INSERT INTO media_server (type, name, url, api_key, is_active) VALUES ($1, $1, $2, $3, true) RETURNING id', [type, url, KEY])).rows[0].id;
  const [films, shows] = (await db.query(`INSERT INTO libraries (media_server_id, external_id, name, media_type, is_active)
    VALUES ($1, 'films', 'Invented films', 'movie', true), ($1, 'shows', 'Invented series', 'tv', true) RETURNING id`, [sourceId])).rows.map(row => row.id);

  const sync = new MediaSyncService({ resourceAdmission: resourceAdmissionFixture() });
  for (const id of [films, shows]) expect(await sync.syncLibrary(id)).toMatchObject({ success: true, totalItems: TITLES });
  expect(unauthorized).toBe(0);

  const classificationService = { classifyQueueTask: () => { throw new Error('Not part of this test'); } };
  const queue = new QueueService({ db, logger: log, tmdbService, classificationService });
  queue.queueTaskProcessorService = new QueueTaskProcessorService({ db, logger: log, tmdbService, classificationService,
    queueOmdbEnrichmentService: { enrich: async () => {} }, queueWebSearchEnrichmentService: { enrich: async () => {} } });
  expect((await queue.refillQueue()).queued).toBeGreaterThanOrEqual(3);
  await queue.queueTaskProcessorService.processMetadataEnrichmentTask(await queue.dequeue({ onlyTaskTypes: ['metadata_enrichment'], excludeClassification: true }));
  await db.query("UPDATE task_queue SET status='failed', error_message='synthetic' WHERE id=(SELECT min(id) FROM task_queue WHERE status='pending')");

  const [entry] = (await db.query("SELECT id, tmdb_id, library_id, media_type FROM classification_history WHERE status='completed'")).rows;
  const policy = (await db.query("INSERT INTO library_policies (library_id, name) VALUES ($1, 'Invented policy') RETURNING id", [entry.library_id])).rows[0].id;
  await recordStandaloneFeedback({ db, feedbackAnalysis, body: { classification_id: entry.id, selected_library_id: entry.library_id, selected_policy_id: policy } });

  // The address itself has reached every place, so the search below looks at real entries.
  const address = type === 'plex' ? '/thumb/1' : '/Images/Primary';
  for (const [place, column] of [['media_server_items', 'metadata'], ['task_queue', 'payload'], ['classification_history', 'metadata'], ['policy_feedback_log', 'item_metadata']]) {
    const { rows } = await db.query(`SELECT ${column}->>'posterPath' AS address FROM ${place}`);
    expect({ place, addresses: rows.filter(row => row.address?.startsWith(url) && row.address.includes(address)).length }).toEqual({ place, addresses: rows.length });
    expect(rows.length).toBeGreaterThan(0);
  }
  const replies = [
    ...readers.flatMap(reader => [
      { reader, app, method: 'get', path: `/api/media-sync/items/${entry.library_id}` },
      { reader, app, method: 'get', path: `/api/media-sync/lookup/${entry.tmdb_id}?mediaType=${entry.media_type}` },
      { reader, app, method: 'post', path: `/api/libraries/${entry.library_id}/rules/preview`, body: { criteria: [{ field: 'title', operator: 'contains', value: 'Invented' }] } },
      { reader, app, method: 'get', path: '/api/queue/pending' },
      { reader, app, method: 'get', path: '/api/queue/failed' },
    ]),
    ...readers.slice(0, 2).map(reader => ({ reader, app: systemApp, method: 'get', path: '/api/system/logs' })),
  ];
  const repliesWithKey = [];
  for (const reply of replies) {
    const response = await request(reply.app)[reply.method](reply.path).set(reply.reader.headers).send(reply.body);
    const text = JSON.stringify(response.body);
    expect({ reader: reply.reader.name, path: reply.path, status: response.status, address: text.includes(address) })
      .toEqual({ reader: reply.reader.name, path: reply.path, status: 200, address: true });
    if (text.includes(KEY)) repliesWithKey.push(`${reply.reader.name}: ${reply.path.replace(/\d+/g, ':id')}`);
  }
  expect({ places: await placesWithKey(), repliesWithKey }).toEqual({ places: ['media_server.api_key'], repliesWithKey: [] });
});
