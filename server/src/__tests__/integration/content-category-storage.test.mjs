/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { afterEach, beforeEach, expect, jest, test } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import { createIntegrationDatabaseModuleMock, getPool } from './setup.mjs';
import * as metadataEnrichment from '../../utils/metadataEnrichment.mjs';

const db = createIntegrationDatabaseModuleMock();
const { createHandoffFixture } = await import('../helpers/sourceRecoveryHandoffFixture.mjs');
const { readRefillCandidatePage } = await import('../../services/queueRefillCandidates.mjs');
const { repairEnrichmentMarkers } = await import('../../services/enrichmentMarkerRepair.mjs');
const { createLibrariesRouter } = await import('../../routes/librariesRouteShared.mjs');

const TASK = { id: 'test_repair_enrichment_markers', version: 'test', description: 'Synthetic repair' };
const drawn = { external_id: 'drawn', title: 'An Invented Evening', year: 2001, media_type: 'movie', tmdb_id: 22,
  genres: ['Komödie'], metadata: { summary: 'Zwei Nachbarn reparieren einen Leuchtturm.' } };
let fixture;

beforeEach(async () => { fixture = await createHandoffFixture(db, 'movie'); });
afterEach(async () => {
  jest.restoreAllMocks();
  await db.query('DELETE FROM post_upgrade_tasks WHERE task_id=$1', [TASK.id]);
  await db.query("DELETE FROM app_notifications WHERE data ? 'examined'");
  await fixture?.cleanup();
});

const stored = async externalId =>
  (await fixture.inventory()).find(row => row.external_id === externalId)?.metadata;
const refillIds = async () => (await readRefillCandidatePage(db, null, null, { libraryId: fixture.libraryId })).rows.map(row => row.id);
const enrich = async () => {
  const queue = fixture.queue();
  await queue.refillQueue();
  await queue.queueTaskProcessorService.processMetadataEnrichmentTask(await fixture.claim(queue));
};
const answerWith = details => fixture.observationMethod.mockResolvedValue({ id: 22, original_language: null, production_companies: [],
  keywords: { keywords: [] }, genres: [], ...details });
const readsCategorySettings = ([text, values]) => /FROM settings/.test(text) && JSON.stringify(values ?? '').includes('content_analysis_enabled');
const NO_TMDB_FACTS = { genre_ids: false, keywords: false, original_language: false, certificate_band: false };

test('TMDB facts add categories that no later sync takes away, and nothing is enriched twice', async () => {
  answerWith({ original_language: 'ja', genres: [{ id: 16, name: 'Zeichentrick' }], keywords: { keywords: [{ name: 'christmas romance' }] } });
  await fixture.scan([drawn]);
  const first = await stored('drawn');
  expect(first.content_categories).toMatchObject({ status: 'none', types: [], input: 'media_server', evidence_available: NO_TMDB_FACTS });
  expect(first).not.toHaveProperty('content_analysis');

  await enrich();
  const enriched = await stored('drawn');
  expect(enriched.content_analysis).toMatchObject({ source: 'metadata_enrichment', type: 'movie' });
  const expected = {
    version: 1, status: 'detected', types: ['anime', 'holiday'],
    detections: [{ type: 'anime', strength: 'strong', evidence: ['language+genre'] }, { type: 'holiday', strength: 'strong', evidence: ['keyword'] }],
    input: 'catalogue', detected_at: expect.any(String),
    evidence_available: { genre_ids: true, keywords: true, original_language: true, certificate_band: false },
  };
  expect(enriched.content_categories).toEqual(expected);
  expect(enriched).not.toHaveProperty('category_source');
  expect((await fixture.history()).every(row => !('category_source' in row.metadata))).toBe(true);
  expect(await refillIds()).toEqual([]);

  await fixture.scan([drawn]);
  await fixture.scan([{ ...drawn, metadata: { summary: 'Ein Stand-up-Programm.' } }]);
  const synced = await stored('drawn');
  expect(synced.content_analysis).toEqual(enriched.content_analysis);
  expect(synced.content_categories).toEqual(expected);
  expect(await refillIds()).toEqual([]);
  expect(await fixture.tasks()).toHaveLength(1);
});

test('a new title or TMDB identity under the same source item is evaluated from the start', async () => {
  answerWith({ original_language: 'ja', genres: [{ id: 16, name: 'Animation' }] });
  await fixture.scan([drawn]);
  await enrich();
  for (const change of [{ title: 'Another Invented Evening' }, { tmdb_id: 23 }]) {
    const before = (await fixture.inventory()).find(row => row.external_id === 'drawn');
    await fixture.scan([{ ...drawn, ...change }]);
    expect((await stored('drawn')).content_categories).toMatchObject({ status: 'none', input: 'media_server', evidence_available: NO_TMDB_FACTS });
    await db.query('UPDATE media_server_items SET title=$2,tmdb_id=$3,metadata=$4 WHERE id=$1',
      [before.id, before.title, before.tmdb_id, before.metadata]);
  }
});

test('a failed evaluation keeps what was stored, in enrichment and in sync, and the next one clears the failure', async () => {
  answerWith({ original_language: 'ja', genres: [{ id: 16, name: 'Animation' }] });
  await fixture.scan([drawn]);
  const before = await stored('drawn');
  const query = getPool().query.bind(getPool());
  const settingsDown = () => jest.spyOn(getPool(), 'query').mockImplementation((...args) =>
    (readsCategorySettings(args) ? Promise.reject(new Error('synthetic outage')) : query(...args)));

  settingsDown();
  await enrich();
  jest.restoreAllMocks();
  const failed = await stored('drawn');
  expect(failed.inventory_tmdb.genre_ids).toEqual([16]);
  expect(failed.content_categories).toEqual(before.content_categories);
  expect(failed.content_categories_failed_at > failed.content_categories.detected_at).toBe(true);

  await fixture.scan([drawn]);
  const recovered = await stored('drawn');
  expect(recovered.content_categories).toMatchObject({ types: ['anime'], input: 'catalogue' });
  expect(recovered).not.toHaveProperty('content_categories_failed_at');

  settingsDown();
  await fixture.scan([drawn]);
  jest.restoreAllMocks();
  const failedSync = await stored('drawn');
  expect(failedSync.content_categories).toEqual(recovered.content_categories);
  expect(failedSync.content_categories_failed_at > failedSync.content_categories.detected_at).toBe(true);
});

test('the number of settings reads does not grow with the size of a library', async () => {
  const settingsReads = async count => {
    const items = Array.from({ length: count }, (_, index) => ({ ...drawn, external_id: `item-${index}`, tmdb_id: 100 + index }));
    const spy = jest.spyOn(getPool(), 'query');
    await fixture.scan(items);
    const reads = spy.mock.calls.filter(readsCategorySettings).length;
    jest.restoreAllMocks();
    expect(Object.keys((await stored('item-0')).content_categories)).toContain('status');
    return reads;
  };
  expect(await settingsReads(2)).toBe(1);
  expect(await settingsReads(12)).toBe(1);
});

test('the same titles get the same categories in any library layout', async () => {
  const items = [{ ...drawn, external_id: 'a', tmdb_id: 31, genres: ['Documentary'] },
    { ...drawn, external_id: 'b', tmdb_id: 32, title: 'Noel at the Lighthouse' }, { ...drawn, external_id: 'c', tmdb_id: 33 }];
  await fixture.scan(items);
  const together = await Promise.all(items.map(async item => (await stored(item.external_id)).content_categories.types));
  expect(together).toEqual([['documentary'], ['holiday'], []]);

  const other = await createHandoffFixture(db, 'movie');
  try {
    const apart = [];
    for (const item of items) {
      await other.scan([item]); // A complete scan of one title leaves a library with only that title.
      apart.push((await other.inventory()).map(row => row.metadata.content_categories.types));
    }
    expect(apart).toEqual(together.map(types => [types]));
  } finally { await other.cleanup(); }
});
async function seedRepairRows() {
  const label = { type: 'anime', confidence: 90, detected_at: '2026-01-01T00:00:00.000Z' };
  const marker = { type: 'movie', confidence: 100, method: 'source_library', source: 'metadata_enrichment',
    detected_at: '2026-01-02T00:00:00.000Z' };
  const rows = {
    'label-omdb': { content_analysis: label, omdb: { imdbRating: '7.0' }, summary: 'kept' },
    'label-tmdb': { content_analysis: label, inventory_tmdb: { version: 1 },
      source_library_id: fixture.libraryId, source_library_name: 'Invented library' },
    'label-web': { content_analysis: label, web_search_advisory: { answer: 'x' } },
    'label-only': { content_analysis: label, summary: 'kept' },
    'marker-without-source': { content_analysis: { type: 'movie', confidence: 100, method: 'source_library' } },
    marker: { content_analysis: marker, omdb: { imdbRating: '7.0' } },
    'marker-only': { content_analysis: marker },
    missing: { omdb: { imdbRating: '7.0' } },
    unexpected: { content_analysis: 'text' },
  };
  for (const [externalId, metadata] of Object.entries(rows)) {
    await db.query(`INSERT INTO media_server_items (library_id, media_server_id, external_id, title, media_type, metadata)
      VALUES ($1, $2, $3, 'Invented title', 'movie', $4)`, [fixture.libraryId, fixture.serverId, externalId, JSON.stringify(metadata)]);
  }
  return rows;
}

test('the upgrade repair restores markers where provider data exists, clears the rest and is inert when repeated', async () => {
  const before = await seedRepairRows();
  expect(await repairEnrichmentMarkers(TASK, { db, batchSize: 2 })).toEqual({ examined: 9, marked: 4, cleared: 1 });

  const restored = { type: 'movie', confidence: 100, method: 'source_library', source: 'metadata_enrichment',
    detected_at: expect.stringMatching(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/) };
  expect(await stored('label-omdb')).toEqual({ ...before['label-omdb'], content_analysis: restored });
  expect(await stored('label-tmdb')).toEqual({ ...before['label-tmdb'], content_analysis: {
    ...restored, source_library_id: fixture.libraryId, source_library_name: 'Invented library' } });
  expect(await stored('label-web')).toEqual({ ...before['label-web'], content_analysis: restored });
  expect(await stored('marker-without-source')).toEqual({ content_analysis: restored });
  expect(await stored('label-only')).toEqual({ summary: 'kept' });
  for (const untouched of ['marker', 'marker-only', 'missing', 'unexpected']) {
    expect(await stored(untouched)).toEqual(before[untouched]);
  }

  // A row with provider data is not sent back to the providers; the cleared one gets its normal first pass.
  const standard = (await readRefillCandidatePage(db, null, null, { libraryId: fixture.libraryId })).rows
    .filter(row => row.needs_standard_enrichment).map(row => row.external_id ?? row.id);
  const idOf = async externalId => (await fixture.inventory()).find(row => row.external_id === externalId).id;
  expect(standard).toContain(await idOf('label-only'));
  for (const kept of ['label-omdb', 'label-tmdb', 'label-web']) expect(standard).not.toContain(await idOf(kept));
  const state = (await fixture.inventory()).find(row => row.external_id === 'label-omdb');
  expect(state.enrichment_status).toBe('completed');

  const snapshot = (await fixture.inventory()).map(row => row.metadata);
  expect(await repairEnrichmentMarkers(TASK, { db, batchSize: 2 })).toEqual({ examined: 9, marked: 0, cleared: 0 });
  expect((await fixture.inventory()).map(row => row.metadata)).toEqual(snapshot);

  const notices = (await db.query("SELECT type,title,message,data FROM app_notifications WHERE data ? 'examined'")).rows;
  expect(notices).toEqual([expect.objectContaining({ type: 'info', data: {
    notificationType: 'enrichment_completed', examined: 9, marked: 4, cleared: 1 } })]);
  expect(notices[0].message).toMatch(/^Checked 9 library items\. Changed 5 .* 4 already had .* 1 had none/);
  expect((await db.query('SELECT version FROM post_upgrade_tasks WHERE task_id=$1', [TASK.id])).rows).toEqual([{ version: 'test' }]);
});

test('an empty inventory finishes the repair with a truthful notice', async () => {
  expect(await repairEnrichmentMarkers(TASK, { db })).toEqual({ examined: 0, marked: 0, cleared: 0 });
  const { rows } = await db.query("SELECT message FROM app_notifications WHERE data ? 'examined'");
  expect(rows).toEqual([{ message: 'Checked 0 library items. None needed a change.' }]);
});

test('library rule readers return detected categories, never a media type', async () => {
  const marker = { type: 'movie', source: 'metadata_enrichment' };
  const categories = types => ({ version: 1, status: types.length ? 'detected' : 'none', types, detections: [] });
  for (const [externalId, metadata] of Object.entries({
    both: { content_analysis: marker, content_categories: categories(['standup', 'documentary']) },
    one: { content_analysis: marker, content_categories: categories(['documentary']) },
    none: { content_analysis: marker, content_categories: categories([]) },
    unevaluated: { content_analysis: marker },
    malformed: { content_analysis: marker, content_categories: { types: 'documentary-like' } },
  })) await db.query(`INSERT INTO media_server_items (library_id, media_server_id, external_id, title, media_type, metadata)
      VALUES ($1, $2, $3, 'Invented title', 'movie', $4)`, [fixture.libraryId, fixture.serverId, externalId, JSON.stringify(metadata)]);

  const pass = (_req, _res, next) => next();
  const app = express().use(express.json()).use('/libraries', createLibrariesRouter({ express, db,
    radarrService: {}, sonarrService: {}, ollamaService: {}, mediaPatternAnalyzer: {}, libraryProfileService: {},
    createLogger: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }),
    normalizeMetadataListLower: value => value, authenticateTokenOrApiKey: pass, requireReadWrite: pass,
    mediaSyncService: {}, metadataEnrichment }));
  const preview = async criteria => {
    const { body } = await request(app).post(`/libraries/${fixture.libraryId}/rules/preview`).send({ criteria }).expect(200);
    return body.map(row => row.external_id).sort();
  };

  expect(await preview({ field: 'content_type', operator: 'equals', value: 'documentary' })).toEqual(['both', 'one']);
  expect(await preview({ field: 'content_type', operator: 'is_one_of', value: ['standup', 'concert'] })).toEqual(['both']);
  expect(await preview({ field: 'content_type', operator: 'equals', value: 'movie' })).toEqual([]);

  const { body } = await request(app).get(`/libraries/${fixture.libraryId}/rules/smart-suggest`).expect(200);
  expect(body.stats.contentTypes).toEqual([{ type: 'documentary', count: 2 }, { type: 'standup', count: 1 }]);
  expect(body.stats).toMatchObject({ totalItems: 5, analyzedItems: 4 });
});
