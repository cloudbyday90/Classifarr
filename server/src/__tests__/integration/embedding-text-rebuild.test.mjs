/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { setTimeout as delay } from 'node:timers/promises';
import { jest } from '@jest/globals';
import { createIntegrationDatabaseModuleMock, getPool } from './setup.mjs';

jest.unstable_mockModule('../../config/database.mjs', () => createIntegrationDatabaseModuleMock());

const { createEmbeddingTextRebuildService } = await import('../../services/embeddingTextRebuildService.mjs');
const { embeddingProvider } = await import('../../services/embeddingProvider.mjs');
const { embeddingRouter } = await import('../../services/embeddingRouter.mjs');
const { embeddingAvailabilityService } = await import('../../services/embeddingAvailabilityService.mjs');
const { embeddingService } = await import('../../services/embeddingService.mjs');
const { EMBEDDING_TEXT_FORMAT_VERSION } = await import('../../services/embeddingServiceFormatters.mjs');

let dimensions, oldVector, libraryId;
const vector = value => Array.from({ length: dimensions }, (_, index) => (index === 0 ? 1 : value));
const answer = () => ({ embedding: vector(0.25), dims: dimensions, provider: 'synthetic', model: 'synthetic-new', cost: 0 });
const createService = (overrides = {}) => createEmbeddingTextRebuildService({
  detector: { isIdle: () => true },
  admission: { tryAcquire: () => ({ allowed: true, release() {} }) },
  isOtherBackfillActive: () => false,
  ...overrides,
});
const rows = async () => (await getPool().query(`SELECT ch.title, ce.model, ce.text_format_version AS version, ce.is_stale,
  ce.embedding::text = ($1::vector)::text AS keeps_old_vector, ce.image_model
  FROM classification_embeddings ce JOIN classification_history ch ON ch.id = ce.classification_id ORDER BY ch.title`, [oldVector])).rows;
let request;

beforeAll(async () => {
  const { rows: [column] } = await getPool().query("SELECT atttypmod AS size FROM pg_attribute WHERE attrelid = 'classification_embeddings'::regclass AND attname = 'embedding'");
  dimensions = column.size;
  oldVector = JSON.stringify(vector(0.5));
  const { rows: [server] } = await getPool().query("INSERT INTO media_server(type,name,url,api_key) VALUES ('jellyfin','Synthetic','http://synthetic.invalid','synthetic-only') RETURNING id");
  ({ rows: [{ id: libraryId }] } = await getPool().query("INSERT INTO libraries(media_server_id,external_id,name,media_type) VALUES ($1,'synthetic','Invented Shelf','movie') RETURNING id", [server.id]));
});

beforeEach(async () => {
  const pool = getPool();
  await pool.query(`TRUNCATE ai_provider_config RESTART IDENTITY CASCADE;
    DELETE FROM classification_history; DELETE FROM backfill_runs;
    INSERT INTO ai_provider_config(id, primary_provider, embedding_provider_mode, rag_enabled, idle_backfill_enabled)
    VALUES (1, 'ollama', 'same', true, true)`);
  await pool.query(`WITH titles AS (
      INSERT INTO classification_history(media_type, title, library_id, library_name, metadata, status, method)
      SELECT 'movie', 'Invented Film ' || n, $3, 'Invented Shelf', '{"overview":"An invented story."}', 'completed', 'existing_media'
      FROM generate_series(1, 4) n RETURNING id)
    INSERT INTO classification_embeddings(classification_id, embedding_dims, provider, model, embedding, image_model)
    SELECT id, $1, 'synthetic', 'synthetic-old', $2::vector, 'synthetic-image' FROM titles`, [dimensions, oldVector, libraryId]);
  embeddingRouter.resetConfig?.();
  embeddingRouter.resetCircuit();
  await embeddingAvailabilityService.resetAvailability?.();
  request = jest.spyOn(embeddingProvider, 'getEmbedding').mockImplementation(async () => answer());
});
afterEach(() => { jest.restoreAllMocks(); });

test('an updated installation replaces every vector, sends no library name and keeps image data', async () => {
  expect(await embeddingService.getTextRebuildCounts()).toEqual({ total: 4, remaining: 4, done: 0 });

  await expect(createService().run()).resolves.toEqual({ status: 'completed', processed: 4, remaining: 0 });

  expect(request).toHaveBeenCalledTimes(4);
  for (const [text] of request.mock.calls) {
    expect(text).toMatch(/^Title: Invented Film \d \| Type: Movie/);
    expect(text).not.toContain('Shelf');
  }
  for (const row of await rows()) {
    expect(row).toMatchObject({ model: 'synthetic-new', version: EMBEDDING_TEXT_FORMAT_VERSION, is_stale: false,
      keeps_old_vector: false, image_model: 'synthetic-image' });
  }
  expect((await getPool().query('SELECT type, status, processed, total, error, completed_at IS NOT NULL AS done FROM backfill_runs')).rows)
    .toEqual([{ type: 'text_rebuild', status: 'completed', processed: 4, total: 4, error: null, done: true }]);
});

test('a failing provider leaves every old vector in place, and a new process continues', async () => {
  request.mockImplementationOnce(async () => answer())
    .mockImplementation(async () => { throw Object.assign(new Error('synthetic outage'), { response: { status: 503 } }); });
  const service = createService();
  await expect(service.run()).resolves.toMatchObject({ status: 'progressed', processed: 1, remaining: 3 });
  expect(request).toHaveBeenCalledTimes(2);

  const mixed = await rows();
  expect(mixed.filter(row => row.keeps_old_vector && row.version === null && row.is_stale === false)).toHaveLength(3);
  await expect(service.getStatus()).resolves.toMatchObject({
    status: 'waiting', reason: 'retry_scheduled', done: 1, remaining: 3, lastError: expect.stringContaining('synthetic outage') });

  embeddingRouter.resetCircuit();
  request.mockImplementation(async () => answer());
  await expect(createService().run()).resolves.toMatchObject({ status: 'completed', processed: 3, remaining: 0 });
  expect((await getPool().query('SELECT processed, error FROM backfill_runs')).rows).toEqual([{ processed: 4, error: null }]);
});

test('a pause is remembered across a restart until it is resumed', async () => {
  await createService().pause();
  const restarted = createService();
  await expect(restarted.run()).resolves.toEqual({ status: 'waiting', reason: 'paused' });
  await expect(restarted.getStatus()).resolves.toMatchObject({ status: 'paused', remaining: 4 });
  expect(request).not.toHaveBeenCalled();

  await restarted.resume();
  await restarted.run();
  await expect(restarted.getStatus()).resolves.toMatchObject({ status: 'complete', done: 4 });
});

test('without a provider nothing is sent or changed and the status says so', async () => {
  await getPool().query("UPDATE ai_provider_config SET primary_provider = 'none'");
  const service = createService();
  await service.run();
  await expect(service.getStatus()).resolves.toMatchObject({ status: 'off', reason: 'no_provider', remaining: 4 });
  expect(request).not.toHaveBeenCalled();
  expect((await rows()).every(row => row.keeps_old_vector)).toBe(true);
});

test('a used-up monthly budget holds back a remote provider only', async () => {
  await getPool().query(`UPDATE ai_provider_config SET monthly_budget_usd = 5, current_month_usage_usd = 5, pause_on_budget_exhausted = true,
    embedding_provider_mode = 'cloud', embedding_cloud_provider = 'openai', embedding_cloud_api_key = 'synthetic-only'`);
  const service = createService();
  await expect(service.run()).resolves.toEqual({ status: 'waiting', reason: 'budget_reached' });
  expect(request).not.toHaveBeenCalled();

  await getPool().query("UPDATE ai_provider_config SET embedding_provider_mode = 'same'");
  embeddingRouter.resetConfig?.();
  await expect(service.run()).resolves.toMatchObject({ status: 'completed', processed: 4 });
});

test('a title removed or refreshed while its vector is generated is neither recreated nor overwritten', async () => {
  const pool = getPool();
  request.mockImplementation(async (text) => {
    if (text.includes('Film 1')) await pool.query("DELETE FROM classification_history WHERE title = 'Invented Film 1'");
    if (text.includes('Film 2')) {
      await pool.query(`UPDATE classification_embeddings SET model = 'synthetic-other', text_format_version = $1
        WHERE classification_id = (SELECT id FROM classification_history WHERE title = 'Invented Film 2')`, [EMBEDDING_TEXT_FORMAT_VERSION]);
    }
    return answer();
  });
  await expect(createService().run()).resolves.toEqual({ status: 'completed', processed: 2, remaining: 0 });
  expect((await rows()).map(row => [row.title, row.model])).toEqual([
    ['Invented Film 2', 'synthetic-other'], ['Invented Film 3', 'synthetic-new'], ['Invented Film 4', 'synthetic-new']]);
});

test('two processes never update at the same time', async () => {
  let release;
  request.mockImplementationOnce(async () => { await new Promise(resolve => { release = resolve; }); return answer(); });
  const first = createService().run();
  while (!release) await delay(5);
  await expect(createService().run()).resolves.toEqual({ status: 'waiting', reason: 'other_backfill_active' });
  release();
  await expect(first).resolves.toMatchObject({ status: 'completed', processed: 4 });
});

test('a title embedded for the first time already uses the current text', async () => {
  const { rows: [title] } = await getPool().query(`INSERT INTO classification_history(media_type, title, library_id, library_name, status, method)
    VALUES ('movie', 'Invented Film 5', $1, 'Invented Shelf', 'completed', 'existing_media') RETURNING id`, [libraryId]);
  await embeddingService.generateAndStore(title.id, { title: 'Invented Film 5', media_type: 'movie', library_name: 'Invented Shelf' });
  expect(request.mock.calls.at(-1)[0]).toBe('Title: Invented Film 5 | Type: Movie');
  expect((await rows()).at(-1)).toMatchObject({ title: 'Invented Film 5', version: EMBEDDING_TEXT_FORMAT_VERSION });
  expect(await embeddingService.getTextRebuildCounts()).toEqual({ total: 5, remaining: 4, done: 1 });
});
