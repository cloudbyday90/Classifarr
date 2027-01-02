/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { afterEach, beforeEach, expect, test } from '@jest/globals';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import pg from 'pg';
import request from 'supertest';
import { requireAdmin } from '../../middleware/apiKeyAuth.mjs';
import { registerLibraryContentsRoutes } from '../../routes/statsRouteLibraryContents.mjs';
import { readBackupConfiguration } from '../../services/backupExportCatalog.mjs';
import { createInventoryDiscoveryAdmission } from '../../services/inventoryDiscoveryAdmission.mjs';
import { recordDescriptionRepresentation } from '../../services/inventoryDescriptionRepresentationCheckpoint.mjs';
import { replayLibraryContents } from '../../services/libraryContentsReplay.mjs';
import { SELF_CHECK_LOCKS, createSelfCheck } from '../../services/libraryContentsSelfCheck.mjs';
import { createSelfCheckRepository } from '../../services/libraryContentsSelfCheckRepository.mjs';
import { resetLibraryContentsForRestore } from '../../services/libraryContentsRestore.mjs';
import { readSelfCheckStatus } from '../../services/libraryContentsSelfCheckStatus.mjs';
import { replayInThread } from '../../services/libraryContentsSelfCheckThreadClient.mjs';
import { resolveLocalStudyEmbeddingConfig } from '../../services/localStudyEmbeddingClient.mjs';
import { runAbortableDatabaseRead } from '../../utils/databaseAbortableRead.mjs';
import { createDatabaseReadCanceller } from '../../utils/databaseReadCancellation.mjs';
import { GENERATED_SETUPS } from '../fixtures/generatedInstallations.mjs';
import { EMBEDDING_CONFIG, MODEL, storeInstallation } from '../fixtures/libraryContentsDatabase.mjs';
import { finishReplay, toReplayInput } from '../fixtures/libraryContentsReplayInput.mjs';
import { createIntegrationDatabaseModuleMock, createIntegrationTestApp, getPool } from './setup.mjs';

let db, installation;
const workers = [];

function readOnly(callback, options) {
  const pool = getPool();
  return runAbortableDatabaseRead({ connect: () => pool.connect(), assertActive: () => {},
    cancelRead: createDatabaseReadCanceller({ createClient: () => new pg.Client({ ...pool.options,
      pipeline: false, connectionTimeoutMillis: 500, statement_timeout: 500, query_timeout: 750 }) }) }, callback, options);
}

beforeEach(async () => {
  const base = createIntegrationDatabaseModuleMock();
  db = { ...base, withTransaction: (callback, options) => (options?.readOnly ? readOnly(callback, options) : base.withTransaction(callback)) };
  await db.query(`INSERT INTO ai_provider_config(id,rag_enabled,embedding_provider_mode,embedding_ollama_host,embedding_ollama_port,embedding_ollama_model)
    VALUES(1,$1,$2,$3,$4,$5) ON CONFLICT(id) DO UPDATE SET rag_enabled=$1,embedding_provider_mode=$2,embedding_ollama_host=$3,embedding_ollama_port=$4,
    embedding_ollama_model=$5`, Object.values(EMBEDDING_CONFIG));
  installation = await storeInstallation(db, GENERATED_SETUPS.new_50_per_library(6));
  // Older than what a live comparison accepts: the stored vectors are all that a self-check needs.
  await recordDescriptionRepresentation(db, { ...MODEL, dimensions: 24 }, JSON.stringify(resolveLocalStudyEmbeddingConfig(EMBEDDING_CONFIG)));
  await db.query("UPDATE inventory_description_representation_checkpoint SET verified_at=now()-INTERVAL '3 hours'");
});
afterEach(async () => {
  workers.splice(0).forEach(worker => worker.stop());
  for (const table of ['library_contents_self_checks', 'media_server_sync_status', 'task_queue', 'classification_corrections', 'policy_feedback_log',
    'media_server_items', 'inventory_description_vector_cache', 'inventory_description_representation_checkpoint', 'library_policies', 'libraries', 'media_server']) {
    await db.query(`DELETE FROM ${table}`);
  }
});

const withAdmission = (callback, { signal }) => callback(signal);
const setUp = (options = {}, mediaType = 'movie') => {
  const worker = createSelfCheck(db, mediaType, { withAdmission, ...options });
  workers.push(worker);
  return worker;
};
const status = async (mediaType = 'movie') => (await readSelfCheckStatus(db)).mediaTypes.find(entry => entry.mediaType === mediaType);
const row = async () => (await db.query('SELECT * FROM library_contents_self_checks')).rows[0];
const change = sql => db.query(`UPDATE library_contents_self_checks SET ${sql}`);
const addLibrary = async () => (await db.query(`INSERT INTO libraries(name,external_id,media_type,is_active) VALUES('Added','added','movie',true) RETURNING id`)).rows[0].id;

test('a generated installation in the database is tested as it is in memory, and the report is stored without titles', async () => {
  expect(await status()).toMatchObject({ status: 'never_run', report: null });
  const before = (await db.query('SELECT count(*), max(xmin::text::bigint) AS changed FROM media_server_items')).rows;
  expect(await setUp().run()).toEqual({ status: 'evaluated' });

  const saved = await status();
  expect(saved).toMatchObject({ status: 'complete', reason: null, progress: null, testedAt: expect.any(Date), nextCheckAt: expect.any(Date),
    libraries: installation.libraryIds.map(id => ({ id, name: expect.stringContaining('Invented library') })) });
  const { report: inMemory } = await finishReplay(replayLibraryContents(toReplayInput(installation, 'movie')));
  const { currentScoring, ...others } = saved.report;
  const { currentScoring: _notCompared, ...expected } = inMemory;
  expect(others).toEqual(expected);
  expect(currentScoring).toMatchObject({ status: 'compared', titles: installation.titles.length });

  const stored = JSON.stringify(await row());
  expect(stored).not.toMatch(/Invented|Made-up|movie:\d/);
  expect((await db.query('SELECT count(*), max(xmin::text::bigint) AS changed FROM media_server_items')).rows).toEqual(before);
  expect(JSON.stringify(await readBackupConfiguration(db))).not.toContain('library_contents_self_check');
  expect(await status('tv')).toMatchObject({ status: 'not_possible', reason: 'no_libraries' });
  expect(await setUp({}, 'tv').run()).toEqual({ status: 'cooldown' });
});

test('runs again after a day, a sync or a change, and keeps the report when nothing changed', async () => {
  await setUp().run();
  const first = await row();
  expect(first.next_check_at - first.checked_at).toBe(24 * 3_600_000);
  expect(await setUp().run()).toEqual({ status: 'cooldown' });

  const synced = hours => db.query(`INSERT INTO media_server_sync_status(library_id,sync_type,status,completed_at)
    VALUES($1,'full','completed',LOCALTIMESTAMP-$2::integer*INTERVAL '1 hour')`, [installation.libraryIds[0], hours]);
  await change("checked_at=now()-INTERVAL '7 hours'");
  await synced(8);
  expect(await setUp().run()).toEqual({ status: 'cooldown' });
  await synced(1);
  expect(await setUp().run()).toEqual({ status: 'unchanged' });
  const kept = await row();
  expect([kept.evaluated_at, kept.report]).toEqual([first.evaluated_at, first.report]);
  expect(kept.checked_at > first.checked_at).toBe(true);
  expect(await setUp().run()).toEqual({ status: 'cooldown' });

  await change('next_check_at=now()');
  await db.query("UPDATE media_server_items SET content_rating='R' WHERE id=(SELECT min(id) FROM media_server_items WHERE content_rating<>'R')");
  expect(await setUp().run()).toEqual({ status: 'evaluated' });
  expect((await row()).evaluated_at > first.evaluated_at).toBe(true);
});

test('another set of libraries or another formula clears the report until the next run', async () => {
  await setUp().run();
  const libraryId = await addLibrary();
  expect(await status()).toMatchObject({ status: 'waiting', reason: 'libraries_changed', report: null, testedAt: null });
  expect(await setUp().run()).toEqual({ status: 'evaluated' });
  expect((await status()).report.libraries.at(-1)).toMatchObject({ libraryId, titles: 0, tested: 0, small: true, verified: { status: 'too_few_titles' } });

  await db.query('UPDATE libraries SET is_active=false WHERE id=$1', [libraryId]);
  expect(await status()).toMatchObject({ status: 'waiting', reason: 'libraries_changed', report: null });
  await setUp().run();
  await change("formula_version='older'");
  expect(await status()).toMatchObject({ status: 'waiting', reason: 'formula_changed', report: null });
  expect(await setUp().run()).toMatchObject({ status: 'unchanged' });
});

test('a report that an earlier version wrote in another form is replaced at once, not after a day', async () => {
  await setUp().run();
  expect(await setUp().run()).toEqual({ status: 'cooldown' });
  await change(`report=jsonb_set(report,'{version}','"library_contents_self_check.v1"'), input_fingerprint=repeat('0',64)`);
  expect(await status()).toMatchObject({ report: null });
  expect(await setUp().run()).toEqual({ status: 'evaluated' });
  expect((await status()).report).not.toBeNull();
});

test('goes on where it stopped, after a pause and after a restart', async () => {
  // Without the thread, which goes on while a step is being saved and can finish before the pause ends it.
  const inSteps = done => async (input, { onProgress }) => {
    const replay = replayLibraryContents({ ...input, stepTitles: 100 });
    for (;;) {
      const { done: finished, value } = await replay.next();
      if (finished) return value;
      done.push(value.next);
      await onProgress(value);
    }
  };
  const steps = [];
  const paused = setUp({ runMs: 0, runReplay: inSteps(steps) });
  expect(await paused.run()).toEqual({ status: 'deferred', reason: 'paused' });
  expect(await status()).toMatchObject({ status: 'waiting', reason: 'paused', progress: { tested: 100, total: installation.titles.length } });
  expect(await paused.run()).toEqual({ status: 'deferred', reason: 'paused' });
  expect(steps).toEqual([100, 200]);

  // The app ended in the middle of a run.
  await change("status='running', reason_code=NULL, heartbeat_at=now()-INTERVAL '10 minutes'");
  expect(await status()).toMatchObject({ status: 'waiting', reason: 'interrupted', progress: { tested: 200 } });
  const resumed = [];
  expect(await setUp({ runReplay: async (input, options) => { resumed.push(input.resume.next); return replayInThread(input, options); } }).run()).toEqual({ status: 'evaluated' });
  expect(resumed).toEqual([200]);
  const { report } = await status();
  await change("next_check_at=now(), input_fingerprint=repeat('0',64)");
  await setUp().run();
  expect((await status()).report).toEqual(report);

  // What an unfinished run had counted is of no use once the titles are different.
  await change("next_check_at=now(), input_fingerprint=repeat('0',64)");
  expect(await paused.run()).toEqual({ status: 'deferred', reason: 'paused' });
  await db.query("UPDATE media_server_items SET content_rating='R' WHERE id=(SELECT max(id) FROM media_server_items WHERE content_rating<>'R')");
  await setUp({ runReplay: async (input, options) => { resumed.push(input.resume); return replayInThread(input, options); } }).run();
  expect(resumed.at(-1)).toBeNull();
});

test('stopping the app ends a run at once, publishes nothing and leaves the row for the next start', async () => {
  const worker = setUp({ runReplay: (input, options) => replayInThread({ ...input, stepTitles: 10 }, { ...options, async onProgress() { worker.stop(); } }) });
  expect(await worker.run()).toMatchObject({ status: 'stopped' });
  expect(await row()).toMatchObject({ status: 'running', report: null });
  expect((await db.query('SELECT count(*)::integer AS held FROM pg_locks WHERE locktype=$1 AND objid=$2', ['advisory', SELF_CHECK_LOCKS.movie])).rows).toEqual([{ held: 0 }]);
  expect(await setUp().run()).toEqual({ status: 'evaluated' });
});

test('waits for other work, for memory and for another process, and keeps the last report meanwhile', async () => {
  await setUp().run();
  const { report } = await status();
  await change('next_check_at=now()');
  await db.query("INSERT INTO task_queue(task_type,payload,status) VALUES('classification','{}','processing')");
  expect(await setUp().run()).toEqual({ status: 'deferred', reason: 'busy' });
  const waiting = await status();
  expect(waiting).toMatchObject({ status: 'waiting', reason: 'busy', report });
  expect(await setUp().run()).toEqual({ status: 'deferred', reason: 'busy' });
  expect((await status()).since).toEqual(waiting.since);
  await db.query('DELETE FROM task_queue');

  const readMemory = () => ({ total: 1024 ** 3, constrained: 0, available: 1024 ** 2 });
  const admission = createInventoryDiscoveryAdmission({ ...db, readMemory, resourceAdmission: { tryAcquire: () => ({ allowed: false, reason: 'memory_pressure' }) } });
  expect(await setUp({ withAdmission: admission }).run()).toEqual({ status: 'deferred', reason: 'memory_pressure' });

  const owner = await getPool().connect();
  try {
    await owner.query('SELECT pg_advisory_lock($1)', [SELF_CHECK_LOCKS.movie]);
    expect(await setUp().run()).toEqual({ status: 'busy' });
  } finally {
    await owner.query('SELECT pg_advisory_unlock($1)', [SELF_CHECK_LOCKS.movie]);
    owner.release();
  }
  expect(await setUp().run()).toEqual({ status: 'unchanged' });
});

test('a failure keeps the last report and is tried again later and later', async () => {
  await setUp().run();
  const { report } = await status();
  const minutes = [];
  for (let attempt = 0; attempt < 8; attempt++) {
    // Without a change the last report would simply be confirmed.
    await change("next_check_at=now(), input_fingerprint=repeat('0',64)");
    expect(await setUp({ runReplay: async () => { throw new Error('PRIVATE'); } }).run()).toEqual({ status: 'failed', reason: 'test_failed' });
    const failed = await row();
    minutes.push(Math.round((failed.next_check_at - failed.status_at) / 60_000));
  }
  expect(minutes).toEqual([5, 10, 20, 40, 80, 160, 320, 320]);
  expect(await status()).toMatchObject({ status: 'failed', reason: 'test_failed', since: expect.any(Date), report });
  await change('next_check_at=now()');
  await setUp().run();
  expect(await row()).toMatchObject({ status: 'complete', failure_count: 0 });
});

test('libraries without titles cannot be tested, and unprepared descriptions are looked at again sooner', async () => {
  await db.query("DELETE FROM inventory_description_vector_cache WHERE description_hash<'4'");
  await setUp().run();
  const incomplete = await row();
  expect(incomplete.report.descriptions).toMatchObject({ status: 'failed' });
  expect(incomplete.next_check_at - incomplete.checked_at).toBe(6 * 3_600_000);

  await db.query('DELETE FROM media_server_items');
  await change('next_check_at=now()');
  expect(await setUp().run()).toEqual({ status: 'evaluated' });
  expect(await status()).toMatchObject({ status: 'not_possible', reason: 'no_titles', report: null });
});

test('operator answers are scored on their own', async () => {
  const [title] = installation.titles, destination = title.libraryIds[0];
  const policyId = (await db.query('SELECT id FROM library_policies WHERE library_id=$1', [destination])).rows[0].id;
  await db.query(`INSERT INTO policy_feedback_log(tmdb_id,media_type,top_suggestion_library_id,selected_library_id,selected_policy_id,was_correction,responded_at)
    VALUES($1,'movie',$2,$3,$4,true,now())`, [title.tmdbId, installation.libraryIds.at(-1), destination, policyId]);
  await setUp().run();
  const { operatorAnswers, alternatives } = (await status()).report;
  expect(operatorAnswers).toMatchObject({ status: 'scored', kinds: { correction: { contents: { titles: 1 } } } });
  expect(alternatives.earlierAnswers).toMatchObject({ libraryId: destination });
});

test('reading ends with a cancellation, and holds nothing afterwards', async () => {
  const controller = new AbortController();
  const withTransaction = callback => db.withTransaction(client => callback({ query: async (...args) => {
    const result = await client.query(...args);
    if (String(args[0]).includes('FROM page LEFT JOIN media_server_items')) controller.abort(new Error('stopped'));
    return result;
  } }));
  await expect(createSelfCheckRepository({ ...db, withTransaction }, 'movie').readSnapshot(controller.signal)).rejects.toThrow('stopped');
  expect((await db.query("SELECT count(*)::integer AS open FROM pg_stat_activity WHERE datname=current_database() AND state LIKE 'idle in transaction%'")).rows).toEqual([{ open: 0 }]);
});

test('a restored configuration starts without results', async () => {
  await setUp().run();
  await db.withTransaction(client => resetLibraryContentsForRestore(client));
  expect(await status()).toMatchObject({ status: 'never_run', report: null });
});

test('only administrators get the results, with the names that the libraries have now', async () => {
  await setUp().run();
  await db.query("UPDATE libraries SET name='Renamed' WHERE id=$1", [installation.libraryIds[0]]);
  const router = express.Router();
  registerLibraryContentsRoutes(router, { db, requireAdmin, rateLimit });
  const app = createIntegrationTestApp({ basePath: '/api/stats', router,
    middleware: [(req, _res, next) => { req.user = { role: req.get('x-test-role') }; next(); }] });
  await request(app).get('/api/stats/library-contents').set('x-test-role', 'viewer').expect(403);
  const { body } = await request(app).get('/api/stats/library-contents').set('x-test-role', 'admin').expect(200);
  expect(body.mediaTypes[0]).toMatchObject({ mediaType: 'movie', status: 'complete', report: { version: 'library_contents_self_check.v2' } });
  expect(body.mediaTypes[0].libraries[0]).toEqual({ id: installation.libraryIds[0], name: 'Renamed' });
});
