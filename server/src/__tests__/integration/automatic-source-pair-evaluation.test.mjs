/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { afterEach, beforeEach, expect, test, jest } from '@jest/globals';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { getPool, createIntegrationDatabaseModuleMock } from './setup.mjs';
import { assertNodeFixtureSucceeded, runNodeFixture } from '../helpers/nodeFixtureProcess.mjs';
import { createAutomaticSourcePairRepository, readAutomaticSourcePairStatus } from '../../services/automaticSourcePairRepository.mjs';
import { createAutomaticSourcePairEvaluation, AUTOMATIC_SOURCE_PAIR_LOCK } from '../../services/automaticSourcePairEvaluation.mjs';
import { createInventoryDescriptionVectorCache } from '../../services/inventoryDescriptionVectorCache.mjs';
import { recordDescriptionRepresentation } from '../../services/inventoryDescriptionRepresentationCheckpoint.mjs';
import { resolveLocalStudyEmbeddingConfig } from '../../services/localStudyEmbeddingClient.mjs';
import { discoveryAdmissionFixture as createInventoryDiscoveryAdmission } from '../helpers/discoveryAdmissionFixture.mjs';
import { resourceAdmissionFixture } from '../helpers/resourceAdmissionFixture.mjs';
import { sourcePairFixture, sourcePairIdentity as identity, sourcePairProfileBudgetSnapshot } from '../fixtures/sourceDescriptionPairFixture.mjs';
import { captureCachedAdjudication } from '../../services/cachedAdjudicationCapture.mjs';
import { createCachedAdjudicationWriter } from '../../services/cachedAdjudicationRepository.mjs';
import { FRESH_POLICY_CONFIG_SQL } from '../../services/freshInventoryPolicyRuntime.mjs';
import { createAdjudicationBudgetRepository } from '../../services/adjudicationBudgetRepository.mjs';
import { createAdjudicationFinalizationAdmission } from '../../services/adjudicationFinalizationAdmission.mjs';
import { createAdjudicationBudgetWorker } from '../../services/adjudicationBudgetWorker.mjs';
import { readEvaluationHistory } from '../../services/evaluationHistoryRepository.mjs';
import { runAutomaticSourcePairThread } from '../../services/automaticSourcePairThreadClient.mjs';
import { createProgressingSourcePairEvaluation } from '../../services/sourcePairWindowProgression.mjs';
import { selectSourcePairSweepSnapshot } from '../../services/sourcePairCoverageSweep.mjs';
import { runSourcePairQualityRuntime } from '../../services/sourcePairQualityRuntime.mjs';
import { validSourcePairQualityReport } from '../../services/sourcePairQualityReport.mjs';
import { runSourcePairQualityThread } from '../../services/sourcePairQualityThreadClient.mjs';
import { createQualityEvidenceRepository } from '../../services/qualityEvidenceRepository.mjs';
import { reportQualityEvidence } from '../../services/qualityEvidenceReport.mjs';
import { registerAutomaticSourcePairSchedule, AUTOMATIC_SOURCE_PAIR_TASK } from '../../services/automaticSourcePairScheduler.mjs';
import { createSourcePairTaskError, readSourcePairTaskFailure } from '../../services/automaticSourcePairTaskFailure.mjs';
import { createSchedulerTaskExecutionRunner } from '../../services/schedulerTaskExecutionRunner.mjs';
import { LoggerShim, setDb } from '../../utils/logging/loggerShim.mjs';

let client, database, repository, worker, fixture, cache;
const makeWorker = () => createAutomaticSourcePairEvaluation({ repository, withSessionAdvisoryLock: database.withSessionAdvisoryLock,
  withAdmission: createInventoryDiscoveryAdmission({ ...database,
    readMemory: () => ({ available: 4e9, constrained: 8e9, total: 8e9 }) }) });
const status = () => readAutomaticSourcePairStatus(client);
const stored = async () => (await client.query('SELECT * FROM automatic_source_pair_evaluation')).rows[0];
const due = () => client.query(`UPDATE automatic_source_pair_evaluation SET observed_at=now()-interval '10 minutes',
  evaluated_at=CASE WHEN evaluated_at IS NULL THEN NULL ELSE LEAST(evaluated_at,now()-interval '10 minutes') END,
  next_check_at=now()-interval '1 minute'`);

beforeEach(async () => {
  client = await getPool().connect();
  // Keep the unsupported-media sentinel below; isolate every readiness relation
  // so this fixture cannot accidentally read public ingestion state.
  await client.query(`CREATE TEMP TABLE libraries(id integer,name text,media_type text,is_active boolean,media_server_id integer);
    CREATE TEMP TABLE media_server(LIKE public.media_server INCLUDING DEFAULTS);
    CREATE TEMP TABLE library_ingestion_state(LIKE public.library_ingestion_state INCLUDING ALL);
    CREATE TEMP TABLE media_source_capture_state(LIKE public.media_source_capture_state INCLUDING ALL);
    CREATE TEMP TABLE media_server_items(id serial,library_id integer,media_server_id integer,external_id text,
      media_type text,tmdb_id integer,imdb_id text,tvdb_id integer,metadata jsonb,genres jsonb,studio text,content_rating text,
      title text DEFAULT 'Synthetic test item',year integer);
    CREATE TEMP TABLE library_policies(LIKE public.library_policies INCLUDING DEFAULTS);
    CREATE TEMP TABLE policy_intents(LIKE public.policy_intents INCLUDING DEFAULTS);
    CREATE TEMP TABLE policy_intent_rules(LIKE public.policy_intent_rules INCLUDING DEFAULTS);
    CREATE TEMP TABLE policy_intent_template_applications(LIKE public.policy_intent_template_applications INCLUDING DEFAULTS);
    CREATE TEMP TABLE policy_presets(LIKE public.policy_presets INCLUDING DEFAULTS);
    CREATE TEMP TABLE media_source_observations(library_id integer,media_server_id integer,external_id text,last_seen_at timestamptz);
    CREATE TEMP TABLE classification_history(id integer,media_type text,tmdb_id integer,metadata jsonb,created_at timestamptz,library_id integer,status text);
    CREATE TEMP TABLE classification_corrections(id integer,classification_id integer,corrected_library_id integer,original_library_id integer,corrected_by text,created_at timestamp);
    CREATE TEMP TABLE policy_feedback_evaluation(id integer,media_type text,tmdb_id integer,selected_library_id integer,
      was_correction boolean,responded_at timestamptz,evaluation_correct boolean);
    CREATE TEMP TABLE ai_provider_config(id integer,rag_enabled boolean,embedding_provider_mode text,primary_provider text,
      embedding_model text,embedding_ollama_host text,embedding_ollama_port integer,embedding_ollama_model text,
      ollama_host text,ollama_port integer,ollama_model text,configuration_revision integer);
    CREATE TEMP TABLE task_queue(status text,next_retry_at timestamptz);
    CREATE TEMP TABLE media_server_sync_status(id integer,library_id integer,status text,created_at timestamptz);
    CREATE TEMP TABLE inventory_description_vector_cache(LIKE public.inventory_description_vector_cache INCLUDING ALL);
    CREATE TEMP TABLE inventory_description_representation_checkpoint(LIKE public.inventory_description_representation_checkpoint INCLUDING ALL);
    CREATE TEMP TABLE automatic_source_pair_evaluation(LIKE public.automatic_source_pair_evaluation INCLUDING ALL);
    CREATE TEMP TABLE automatic_source_pair_sweep(LIKE public.automatic_source_pair_sweep INCLUDING ALL);
    CREATE TEMP TABLE cached_adjudication_batch(LIKE public.cached_adjudication_batch INCLUDING ALL);
    CREATE TEMP TABLE adjudication_capture_budget(LIKE public.adjudication_capture_budget INCLUDING ALL);
    CREATE TEMP TABLE automatic_evaluation_history(LIKE public.automatic_evaluation_history INCLUDING ALL);
    CREATE TEMP TABLE quality_evidence_study(LIKE public.quality_evidence_study INCLUDING ALL);
    INSERT INTO adjudication_capture_budget(singleton) VALUES(true);
    INSERT INTO ai_provider_config VALUES(1,true,'same','ollama','test',NULL,NULL,NULL,'localhost',11434,NULL,1);`);
  fixture = sourcePairFixture(48);
  for (const library of fixture.libraries) await client.query('INSERT INTO libraries VALUES($1,$2,$3,true)', [library.id, library.name, library.media_type]);
  await client.query(`INSERT INTO library_ingestion_state(library_id,run_id,phase,backfill_run_id,backfill_completed_at)
    SELECT id,'00000000-0000-4000-8000-000000000001','complete',
      '00000000-0000-4000-8000-000000000001',now() FROM libraries`);
  for (const row of fixture.rows) await client.query(`INSERT INTO media_server_items
    (library_id,media_server_id,external_id,media_type,tmdb_id,metadata,genres,studio,content_rating)
    VALUES($1,$2,$3,$4,$5,jsonb_build_object('overview',$6::text),$7::jsonb,$8,$9)`,
  [row.library_id,row.media_server_id,row.external_id,row.media_type,row.tmdb_id,row.overview,JSON.stringify(row.genres),row.studio,row.content_rating]);
  database = { ...createIntegrationDatabaseModuleMock(), withTransaction: async callback => {
    await client.query('BEGIN');
    try { const value = await callback(client); await client.query('COMMIT'); return value; }
    catch (error) { await client.query('ROLLBACK'); throw error; }
  } };
  cache = createInventoryDescriptionVectorCache({ query: (...args) => client.query(...args) });
  const entries = [...fixture.vectors].map(([hash, vector]) => ({ hash, vector }));
  for (let offset=0; offset<entries.length; offset+=8) await cache.write(identity,entries.slice(offset,offset+8));
  await recordDescriptionRepresentation(client, identity, JSON.stringify(resolveLocalStudyEmbeddingConfig(fixture.config)));
  repository = createAutomaticSourcePairRepository(database); worker = makeWorker();
});
afterEach(() => { worker?.stop(); client?.release(true); client=null; });

test('an exceeded snapshot library ceiling persists evidence_budget and keeps publication empty', async () => {
  await client.query(`INSERT INTO libraries(id,name,media_type,is_active)
    SELECT id,'Fixture library '||id,'movie',true FROM generate_series(100,164) id`);
  expect(await worker.run()).toEqual({ status: 'failed', reason: 'evidence_budget' });
  expect(await stored()).toMatchObject({ status: 'failed', failure_code: 'evidence_budget', failure_count: 1, report: null });
  expect(await worker.run()).toEqual({ status: 'cooldown' });
  expect((await client.query('SELECT * FROM automatic_evaluation_history')).rows).toHaveLength(0);
});

test('real child crossing the learned-profile ceiling persists evidence_budget at evaluation', async () => {
  repository.readSnapshot = async () => sourcePairProfileBudgetSnapshot();
  const result = await worker.run();
  expect(result).toEqual({ status: 'failed', reason: 'evidence_budget' });
  expect(readSourcePairTaskFailure(createSourcePairTaskError(result))).toEqual({ failure: { stage: 'evaluation' } });
  expect(await stored()).toMatchObject({ status: 'failed', failure_code: 'evidence_budget', failure_count: 1, report: null });
  expect(await worker.run()).toEqual({ status: 'cooldown' });
  expect((await client.query('SELECT * FROM automatic_evaluation_history')).rows).toHaveLength(0);
  expect((await client.query('SELECT * FROM automatic_source_pair_sweep')).rows).toHaveLength(0);
});

test('history reads isolated readiness and preserves disabled capture budgets and cache', async () => {
  const relations = ['libraries', 'media_server', 'library_ingestion_state', 'media_source_capture_state',
    'media_server_items', 'media_server_sync_status', 'task_queue'];
  for (const relation of relations) {
    const { rows: [row] } = await client.query(`SELECT relnamespace=pg_my_temp_schema() AS isolated
      FROM pg_class WHERE oid=to_regclass($1)`, [relation]);
    expect(row.isolated).toBe(true);
  }
  const before = (await client.query('SELECT * FROM adjudication_capture_budget')).rows;
  const first = await readEvaluationHistory(database);
  expect(first.activity.inventory).toMatchObject({ status: 'ready', completedImports: fixture.libraries.length,
    completedHandoffs: fixture.libraries.length, notStarted: 0, scanning: 0, dueTasks: 0, processingTasks: 0 });
  expect(first.activity.capture).toMatchObject({ enabled: false, dailyCalls: 0, dailyTokens: 0 });
  await client.query('UPDATE library_ingestion_state SET backfill_completed_at=NULL,backfill_after_id=1 WHERE library_id=1');
  expect((await readEvaluationHistory(database)).activity.inventory).toMatchObject({ status: 'backfilling', scanning: 1 });
  expect((await client.query('SELECT * FROM adjudication_capture_budget')).rows).toEqual(before);
  expect((await client.query('SELECT count(*)::int AS count FROM cached_adjudication_batch')).rows[0].count).toBe(0);
});

test('private quality experiment reads a coherent snapshot without changing evaluation, capture or retention state', async () => {
  await client.query(`UPDATE ai_provider_config SET ollama_model='test:latest';
    INSERT INTO library_policies(id,library_id,name,enabled,created_at,updated_at)
    SELECT id,id,'Private policy',true,now()-interval '2 days',now()-interval '2 days' FROM libraries`);
  await worker.run(); await fillCurrentWindow();
  const sql = `SELECT jsonb_build_object('evaluation',(SELECT jsonb_agg(t) FROM automatic_source_pair_evaluation t),
    'sweep',(SELECT jsonb_agg(t) FROM automatic_source_pair_sweep t),
    'history',(SELECT jsonb_agg(t) FROM automatic_evaluation_history t),
    'budget',(SELECT jsonb_agg(t) FROM adjudication_capture_budget t),
    'cache',(SELECT jsonb_agg(t) FROM cached_adjudication_batch t)) AS state`;
  const before = (await client.query(sql)).rows[0].state, statements = [];
  const originalOptions = process.env.PGOPTIONS, end = jest.fn();
  const readMemory = () => ({ available: 4e9, constrained: 8e9, total: 8e9 });
  // Both admission layers use real policy with the same deterministic telemetry.
  const local = { ...database, pool: { end }, readMemory, resourceAdmission: resourceAdmissionFixture(readMemory),
    withTransaction: callback => database.withTransaction(transaction => callback({ query: (...args) => {
      statements.push(args[0]); return transaction.query(...args);
    } })) };
  const dependencies = { logging: { level: 'fatal', fileLoggingEnabled: false }, loadDatabase: async () => local };
  try {
    process.env.PGOPTIONS = '-c default_transaction_read_only=on';
    const protocol = await runSourcePairQualityRuntime({}, dependencies);
    const report = await runSourcePairQualityRuntime({ protocol }, dependencies);
    expect(report).toMatchObject({ status: 'insufficient_reference_labels', total: { sampled: 48, paired: 25 },
      limits: { providerCalls: 0, routingWrites: 0 } });
    expect(validSourcePairQualityReport(report)).toBe(true);
    expect((await client.query(sql)).rows[0].state).toEqual(before);
    expect(statements.filter(value => value === 'SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')).toHaveLength(2);
    expect(statements.join(' ')).not.toMatch(/\b(DELETE|INSERT|UPDATE)\b/);
    expect(end).toHaveBeenCalledTimes(2);
  } finally {
    if (originalOptions === undefined) delete process.env.PGOPTIONS; else process.env.PGOPTIONS = originalOptions;
  }
});

test('quality evidence survives cache rotation and process restart without changing capture authorization', async () => {
  await client.query(`UPDATE ai_provider_config SET ollama_model='test:latest';
    INSERT INTO library_policies(id,library_id,name,enabled,created_at,updated_at)
    SELECT id,id,'Private policy',true,now()-interval '2 days',now()-interval '2 days' FROM libraries`);
  await fillCurrentWindow();
  const snapshot = await repository.readSnapshot(), protocol = await runSourcePairQualityThread(snapshot);
  const study = createQualityEvidenceRepository(database); await study.start(protocol);
  const budgetBefore = await createAdjudicationBudgetRepository(database).read();
  await repository.collectQuality(snapshot);
  const first = await study.read();
  expect(reportQualityEvidence(first.evidence, protocol).total.paired).toBe(25);
  await client.query('UPDATE adjudication_capture_budget SET selection_offset=25');
  await fillCurrentWindow();
  await createAutomaticSourcePairRepository(database).collectQuality(await repository.readSnapshot());
  const retained = await createQualityEvidenceRepository(database).read();
  expect(reportQualityEvidence(retained.evidence, protocol)).toMatchObject({ total: { sampled: 48, paired: 48 },
    limits: { providerCalls: 0, routingWrites: 0, promotionAllowed: false } });
  expect(await createAdjudicationBudgetRepository(database).read()).toEqual({ ...budgetBefore, selection_offset: 25 });
  const expiry = (await client.query('SELECT expires_at FROM quality_evidence_study')).rows[0].expires_at;
  await repository.collectQuality(await repository.readSnapshot());
  expect((await client.query('SELECT expires_at FROM quality_evidence_study')).rows[0].expires_at).toEqual(expiry);
  expect((await study.read()).evidence.requests).toEqual(retained.evidence.requests);
});

test('recurring capture resumes after a provider interruption, charges unknown attempts, and rotates only after replay', async () => {
  await client.query(`UPDATE ai_provider_config SET ollama_model='test:latest';
    INSERT INTO library_policies(id,library_id,name,enabled,created_at,updated_at)
    SELECT id,id,'Private policy',true,now()-interval '2 days',now()-interval '2 days' FROM libraries`);
  await worker.run();
  expect((await readEvaluationHistory(database)).groups[0]).toMatchObject({ selected: 25, paired: 0, gaps: { cache_missing: 25 } });
  const budget = createAdjudicationBudgetRepository(database);
  await budget.configure({ dailyCalls: 100,dailyTokens: 844800 });
  let attempts = 0, firstPrompt;
  const generate = jest.fn(async ({ prompt,onGenerationCall }) => {
    await onGenerationCall(); attempts++;
    if (attempts === 1) firstPrompt = prompt;
    if (attempts === 2) throw new Error('PRIVATE interrupted provider response');
    return { response: '{"decision":"ABSTAIN","library_number":null}',latencyMs: 5,promptTokens: 100,outputTokens: 10,
      outputLimitReached: false,contextLimitSuspected: false,inputTruncation: 'unknown' };
  });
  const makeCapture = () => createAdjudicationBudgetWorker({ budget,repository,
    // This isolated checkpoint test controls readiness; HTTP cancellation is covered by evaluation-workload.
    withWorkload: (callback,{ signal }) => callback(signal,async () => {}),
    withAdmission: createAdjudicationFinalizationAdmission({ ...database,
      resourceAdmission: resourceAdmissionFixture(() => ({ available: 4e9, constrained: 8e9, total: 8e9 })),
      readMemory: () => ({ available: 4e9, constrained: 8e9, total: 8e9 }),
      // These relations are connection-local; claim on that exact lock-owning backend too.
      withSessionAdvisoryLock: async (key, callback) => {
        if (!(await client.query('SELECT pg_try_advisory_lock($1) AS acquired', [key])).rows[0].acquired) return false;
        try { await callback({ query: client.query.bind(client), signal: new AbortController().signal }); return true; }
        finally { await client.query('SELECT pg_advisory_unlock($1)', [key]); }
      } }),
    readConfig: async () => (await client.query(FRESH_POLICY_CONFIG_SQL)).rows[0],
    createClient: () => ({ inspect: async () => ({ model: 'test:latest',digest: 'a'.repeat(64),contextLength: 8192 }),generate }) });
  let captureWorker = makeCapture();
  expect(await captureWorker.run()).toEqual({ status: 'unavailable' }); captureWorker.stop();
  expect((await budget.read()).calls_reserved).toBe(2);
  expect((await client.query('SELECT jsonb_array_length(progress->\'records\') AS total FROM adjudication_capture_budget')).rows[0].total).toBe(1);
  for (let attempt = 0; attempt < 12 && !(await budget.read()).published_fingerprint; attempt++) {
    await client.query('UPDATE adjudication_capture_budget SET next_check_at=now()');
    captureWorker = makeCapture();
    expect((await captureWorker.run()).status).toBe('captured'); captureWorker.stop();
  }
  const complete = await budget.read(); expect(complete.published_fingerprint).toMatch(/^[a-f0-9]{64}$/);
  expect(complete.calls_reserved).toBe(attempts);
  expect(generate.mock.calls.filter(([input]) => input.prompt === firstPrompt)).toHaveLength(1);
  expect(complete.selection_offset).toBe(0);
  // Before replay consumes this cache, no new generation or rotation is permitted.
  await client.query('UPDATE adjudication_capture_budget SET next_check_at=now()');
  captureWorker = makeCapture(); expect(await captureWorker.run()).toEqual({ status: 'waiting_for_replay' }); captureWorker.stop();
  expect(generate).toHaveBeenCalledTimes(attempts);
  const waiting = await budget.read();
  await due(); await worker.run();
  expect((await status()).report.aiReplay).toMatchObject({ selected: 23, paired: 0, selectionOffset: 25 });
  expect(await budget.read()).toEqual(waiting);
  await due(); await worker.run();
  expect((await status()).report.aiReplay).toMatchObject({ selected: 25,paired: 25,selectionOffset: 0 });
  expect((await readEvaluationHistory(database)).groups[0]).toMatchObject({ selected: 48,paired: 25, gaps: { cache_missing: 23 } });
  expect(await budget.read()).toMatchObject({ selection_offset: 25, revision: complete.revision + 1, published_fingerprint: null });
  await client.query('UPDATE adjudication_capture_budget SET next_check_at=now()');
  captureWorker = makeCapture(); expect((await captureWorker.run()).status).toBe('captured'); captureWorker.stop();
  expect((await budget.read()).selection_offset).toBe(25);
  await due(); await worker.run();
  expect((await status()).report.aiReplay).toMatchObject({ selected: 23,selectionOffset: 25 });
});

// Seed exact synthetic responses directly; no provider client or capture permission is involved.
async function fillCurrentWindow(response = '{"decision":"ABSTAIN","library_number":null}', sweep = false) {
  const original = await repository.readSnapshot(), state = await repository.readState();
  const snapshot = sweep ? selectSourcePairSweepSnapshot(original, state) : original;
  const prepared = await runAutomaticSourcePairThread(snapshot, state, new AbortController().signal, { includePlan: true });
  expect(prepared.plan.length).toBeGreaterThan(0);
  await createCachedAdjudicationWriter(database)({ version: 'cached_adjudication.v1',
    configuration: snapshot.inputs.source.adjudicationConfig.fingerprint,
    identity: { model: 'test:latest', digest: 'a'.repeat(64), contextLength: 8192 },
    records: prepared.plan.map(request => ({ key: request.key, generated: { response,
      latencyMs: 5, promptTokens: 100, outputTokens: 10, outputLimitReached: false,
      contextLimitSuspected: false, inputTruncation: 'unknown' } })) });
}

test('300 movie/TV cases are surveyed over 12 bounded ticks despite early gaps, preserving unfinished capture across restart', async () => {
  fixture = sourcePairFixture(300);
  await client.query(`TRUNCATE media_server_items,inventory_description_vector_cache;
    UPDATE ai_provider_config SET ollama_model='test:latest';
    INSERT INTO library_policies(id,library_id,name,enabled,created_at,updated_at)
    SELECT id,id,'Synthetic policy',true,now()-interval '2 days',now()-interval '2 days' FROM libraries;
    INSERT INTO libraries VALUES(5,'Ignored audio','music',true)`);
  for (const row of fixture.rows) await client.query(`INSERT INTO media_server_items
    (library_id,media_server_id,external_id,media_type,tmdb_id,metadata,genres,studio,content_rating)
    VALUES($1,$2,$3,$4,$5,jsonb_build_object('overview',$6::text),$7::jsonb,$8,$9)`,
  [row.library_id,row.media_server_id,row.external_id,row.media_type,row.tmdb_id,row.overview,JSON.stringify(row.genres),row.studio,row.content_rating]);
  await client.query(`INSERT INTO media_server_items(library_id,media_server_id,external_id,media_type,metadata)
    VALUES(5,1,'music','music','{"overview":"Music is not evaluation content"}')`);
  const entries = [...fixture.vectors].map(([hash, vector]) => ({ hash, vector }));
  for (let offset = 0; offset < entries.length; offset += 8) await cache.write(identity, entries.slice(offset, offset + 8));
  const snapshot = await repository.readSnapshot();
  // Pin model provenance, not responses: the first window is still entirely missing.
  const batch = { version: 'cached_adjudication.v1', configuration: snapshot.inputs.source.adjudicationConfig.fingerprint,
    identity: { model: 'test:latest', digest: 'a'.repeat(64), contextLength: 8192 }, records: [] };
  await createCachedAdjudicationWriter(database)(batch);
  await client.query(`UPDATE adjudication_capture_budget SET progress_key=repeat('b',64),progress=$1::jsonb,
    captured_at=now(),expires_at=now()+interval '1 day'`, [JSON.stringify(batch)]);
  const captureBefore = (await client.query('SELECT * FROM adjudication_capture_budget')).rows;
  const itemsBefore = (await client.query('SELECT * FROM media_server_items ORDER BY id')).rows;
  const policiesBefore = (await client.query('SELECT * FROM library_policies ORDER BY id')).rows;
  for (let tick = 0; tick < 12; tick++) {
    if (tick === 1) await fillCurrentWindow(undefined, true);
    if (tick === 6) { worker.stop(); worker = makeWorker(); }
    if (tick) await due();
    expect(await worker.run()).toEqual({ status: 'evaluated' });
    const report = (await status()).report;
    expect(report).toMatchObject({ sampled: 300, coverage: { movie: 150, tv: 150 },
      aiReplay: { eligible: 300, selected: 25, selectionOffset: tick * 25, paired: tick === 1 ? 25 : 0,
        limits: { providerCalls: 0, routingWrites: 0, promotionAllowed: false } } });
    expect((await repository.readSnapshot()).inputs.source.adjudicationSelectionOffset).toBe(0);
    expect((await client.query('SELECT * FROM adjudication_capture_budget')).rows).toEqual(captureBefore);
  }
  expect((await repository.readSnapshot()).sweepCursor).toMatchObject({ revision: 12, selectionOffset: 0 });
  const summary = await readEvaluationHistory(database);
  expect(summary).toMatchObject({ windows: 12, revisions: 1, providerCalls: 0, routingWrites: 0,
    groups: [{ selected: 300, paired: 25, gaps: { cache_missing: 275 } }] });
  expect(summary.groups[0].moviePaired).toBeGreaterThan(0);
  expect(summary.groups[0].tvPaired).toBeGreaterThan(0);
  expect(JSON.stringify(summary)).not.toMatch(/PRIVATE|localhost|progress_key|evidence_revision/);
  expect((await client.query('SELECT * FROM media_server_items ORDER BY id')).rows).toEqual(itemsBefore);
  expect((await client.query('SELECT * FROM library_policies ORDER BY id')).rows).toEqual(policiesBefore);
});

test('disabled capture advances complete cached windows, resumes at missing evidence after restart and wraps safely', async () => {
  await client.query(`UPDATE ai_provider_config SET ollama_model='test:latest';
    INSERT INTO library_policies(id,library_id,name,enabled,created_at,updated_at)
    SELECT id,id,'Private policy',true,now()-interval '2 days',now()-interval '2 days' FROM libraries;
    INSERT INTO libraries VALUES(5,'Music','music',true);
    INSERT INTO media_server_items(library_id,media_server_id,external_id,media_type,metadata)
    VALUES(5,1,'music','music','{"overview":"Excluded music"}');
    DELETE FROM adjudication_capture_budget`);
  const dataBefore = (await client.query('SELECT * FROM media_server_items ORDER BY id')).rows;
  const policiesBefore = (await client.query('SELECT * FROM library_policies ORDER BY id')).rows;
  const budget = createAdjudicationBudgetRepository(database);
  await fillCurrentWindow(); await worker.run();
  expect((await status()).report.aiReplay).toMatchObject({ selected: 25, paired: 25, selectionOffset: 0 });
  expect(await budget.read()).toMatchObject({ revision: 1, selection_offset: 25, daily_calls: 0, calls_reserved: 0, status: 'disabled' });
  const first = await stored();
  expect(await worker.run()).toEqual({ status: 'cooldown' });
  worker.stop(); worker = makeWorker(); await due(); await worker.run();
  expect((await status()).report.aiReplay).toMatchObject({ selected: 23, paired: 0, selectionOffset: 25 });
  expect((await budget.read()).revision).toBe(1);
  // Invalid responses are retained as failures rather than retried until success.
  await fillCurrentWindow('not valid JSON'); await due(); await worker.run();
  expect((await status()).report.aiReplay).toMatchObject({ selectionOffset: 0, paired: 0 });
  expect((await budget.read()).revision).toBe(1);
  await due(); await worker.run();
  expect((await status()).report.aiReplay).toMatchObject({ selected: 23, paired: 0, selectionOffset: 25,
    baseline: { hits: 23, invalid: 23, misses: 0 }, sourceAware: { hits: 23, invalid: 23, misses: 0 } });
  expect(await budget.read()).toMatchObject({ revision: 2, selection_offset: 0, daily_calls: 0, calls_reserved: 0, tokens_reserved: 0 });
  expect((await stored()).cohort).toEqual(first.cohort);
  expect((await readEvaluationHistory(database)).groups[0]).toMatchObject({ selected: 48, paired: 25 });
  expect((await client.query('SELECT * FROM media_server_items ORDER BY id')).rows).toEqual(dataBefore);
  expect((await client.query('SELECT * FROM library_policies ORDER BY id')).rows).toEqual(policiesBefore);
});

test('cursor failure rolls back report and history; older publication cannot advance after a successful save', async () => {
  await client.query(`UPDATE ai_provider_config SET ollama_model='test:latest';
    INSERT INTO library_policies(id,library_id,name,enabled,created_at,updated_at)
    SELECT id,id,'Private policy',true,now()-interval '2 days',now()-interval '2 days' FROM libraries`);
  await fillCurrentWindow();
  const snapshot = await repository.readSnapshot(), signal = new AbortController().signal;
  const result = await createProgressingSourcePairEvaluation({ repository, evaluate: runAutomaticSourcePairThread })(snapshot, null, signal);
  expect(result.replayWindow).toEqual({ revision: 0, selectionOffset: 0, nextOffset: 25 });
  await client.query('ALTER TABLE adjudication_capture_budget ADD CONSTRAINT test_no_advance CHECK (selection_offset=0)');
  await expect(repository.save(result.fingerprint, result.report, snapshot.observedAt, signal, result)).rejects.toMatchObject({ code: '23514' });
  expect(await stored()).toBeUndefined();
  expect((await client.query('SELECT * FROM automatic_evaluation_history')).rows).toHaveLength(0);
  expect((await client.query('SELECT * FROM automatic_source_pair_sweep')).rows).toHaveLength(0);
  expect((await client.query('SELECT revision,selection_offset FROM adjudication_capture_budget')).rows[0]).toEqual({ revision: 0, selection_offset: 0 });

  const scheduler = { schedule: jest.fn(), scheduleInitial: jest.fn() };
  registerAutomaticSourcePairSchedule(scheduler, { worker });
  const logger = new LoggerShim({ bindings: () => ({ module: 'SourcePairIntegration' }), error: jest.fn() });
  const log = jest.fn((...args) => logger.error(...args));
  const receiptRecorder = { record: jest.fn() };
  const runner = createSchedulerTaskExecutionRunner({ withSessionAdvisoryLock: database.withSessionAdvisoryLock,
    logger: { info: jest.fn(), debug: jest.fn(), error: log }, receiptRecorder });
  setDb({ query: (...args) => client.query(...args) });
  try {
    expect(await runner.run({ name: AUTOMATIC_SOURCE_PAIR_TASK, handler: scheduler.schedule.mock.calls[0][2] })).toBe(false);
    expect(log).toHaveBeenCalledTimes(1);
    const id = await log.mock.results[0].value;
    const { rows: [entry] } = await client.query('SELECT metadata FROM error_log WHERE error_id=$1', [id]);
    expect(entry.metadata).toEqual({ failureCauseId: 'unclassified',
      taskFailureCode: 'automatic_source_pair_evaluation_unavailable:evaluation_unavailable',
      failure: { stage: 'publication' } });
    expect(receiptRecorder.record).toHaveBeenCalledTimes(1);
    expect(receiptRecorder.record).toHaveBeenCalledWith(expect.objectContaining({ outcomeId: 'failed' }));
    expect(await stored()).toMatchObject({ status: 'failed', failure_code: 'evaluation_unavailable', failure_count: 1, report: null });
    expect(await worker.run()).toEqual({ status: 'cooldown' });
    expect((await client.query('SELECT * FROM automatic_evaluation_history')).rows).toHaveLength(0);
    expect((await client.query('SELECT * FROM automatic_source_pair_sweep')).rows).toHaveLength(0);
    expect((await client.query('SELECT revision,selection_offset FROM adjudication_capture_budget')).rows[0]).toEqual({ revision: 0, selection_offset: 0 });
  } finally { setDb(null); }

  await client.query('ALTER TABLE adjudication_capture_budget DROP CONSTRAINT test_no_advance');
  const recoverySnapshot = await repository.readSnapshot(signal);
  expect(await repository.save(result.fingerprint, result.report, recoverySnapshot.observedAt, signal, result)).toBe(true);
  expect((await client.query('SELECT revision,selection_offset FROM adjudication_capture_budget')).rows[0]).toEqual({ revision: 1, selection_offset: 25 });
  const before = (await client.query('SELECT * FROM automatic_evaluation_history')).rows;
  expect(await repository.save(result.fingerprint, result.report, recoverySnapshot.observedAt, signal, result)).toBe(true);
  expect((await client.query('SELECT * FROM automatic_evaluation_history')).rows).toEqual(before);
  expect((await client.query('SELECT revision FROM adjudication_capture_budget')).rows[0].revision).toBe(1);
  expect((await client.query('SELECT revision FROM automatic_source_pair_sweep')).rows[0].revision).toBe(1);
  const earlier = new Date(Date.parse(snapshot.observedAt) - 1).toISOString();
  expect(await repository.save(result.fingerprint, result.report, earlier, signal,
    { ...result, cohortCreatedAt: new Date(Date.parse(earlier) - 1000).toISOString() })).toBe(false);
  expect((await client.query('SELECT revision FROM adjudication_capture_budget')).rows[0].revision).toBe(1);
});

test('explicit bounded capture fills exact requests for the automatic worker and expires without model calls', async () => {
  await client.query(`UPDATE ai_provider_config SET ollama_model='test:latest';
    INSERT INTO library_policies(id,library_id,name,enabled,created_at,updated_at)
    SELECT id,id,'Private policy',true,now()-interval '2 days',now()-interval '2 days' FROM libraries`);
  const generate = jest.fn(async ({ onGenerationCall }) => { onGenerationCall(); return {
    response: '{"decision":"ABSTAIN","library_number":null}', latencyMs: 5, promptTokens: 100, outputTokens: 10,
    outputLimitReached: false, contextLimitSuspected: false, inputTruncation: 'unknown' }; });
  const result = await captureCachedAdjudication({ maxCalls: 3 }, { repository,
    readConfig: async () => (await client.query(FRESH_POLICY_CONFIG_SQL)).rows[0],
    createClient: () => ({ inspect: async () => ({ model: 'test:latest', digest: 'a'.repeat(64), contextLength: 8192 }), generate }),
    save: createCachedAdjudicationWriter(database), withAdmission: (callback, { signal }) => callback(signal) });
  expect(result).toMatchObject({ status: 'complete', calls: 3, stored: 3 });
  expect(await worker.run()).toEqual({ status: 'evaluated' });
  const warm = (await status()).report.aiReplay;
  expect(warm.baseline.hits + warm.sourceAware.hits).toBeGreaterThan(0);
  expect(warm.limits.providerCalls).toBe(0); expect(generate).toHaveBeenCalledTimes(3);
  await client.query("UPDATE cached_adjudication_batch SET captured_at=now()-interval '8 days',expires_at=now()-interval '1 day'");
  await due(); expect(await worker.run()).toEqual({ status: 'evaluated' });
  expect((await status()).report.aiReplay.baseline.hits).toBe(0);
  expect((await status()).report.aiReplay.selectionOffset).toBe(25);
  expect((await client.query('SELECT * FROM cached_adjudication_batch')).rows).toHaveLength(0);
  expect(generate).toHaveBeenCalledTimes(3);
});

test('policy drift starts a new survey scope without resetting capture ownership', async () => {
  await client.query(`UPDATE ai_provider_config SET ollama_model='test:latest';
    INSERT INTO library_policies(id,library_id,name,enabled,created_at,updated_at)
    SELECT id,id,'Private policy',true,now()-interval '2 days',now()-interval '2 days' FROM libraries`);
  await worker.run();
  const first = await repository.readSnapshot();
  expect(first.sweepCursor).toMatchObject({ revision: 1, selectionOffset: 25 });
  const captureBefore = (await client.query('SELECT * FROM adjudication_capture_budget')).rows;
  await client.query('UPDATE library_policies SET updated_at=now() WHERE id=1'); await due();
  await worker.run();
  const second = await repository.readSnapshot();
  expect((await status()).report.aiReplay.selectionOffset).toBe(0);
  expect(second.sweepCursor).toMatchObject({ revision: 2, selectionOffset: 25 });
  expect(second.sweepCursor.evidenceRevision).not.toBe(first.sweepCursor.evidenceRevision);
  expect((await client.query('SELECT * FROM adjudication_capture_budget')).rows).toEqual(captureBefore);
});

test('real worker automatically compares both media, persists private cohort, and resumes unchanged after restart', async () => {
  await client.query("INSERT INTO policy_feedback_evaluation VALUES(1,'movie',1,2,true,now(),true)");
  const before = (await client.query('SELECT * FROM media_server_items ORDER BY id')).rows;
  expect((await status()).status).toBe('never_run');
  expect(await worker.run()).toEqual({ status: 'evaluated' });
  expect(await status()).toMatchObject({ status: 'complete', report: { status: 'complete', sampled: 48,
    coverage: { movie: 24,tv: 24,sourceOnly: 24,tmdbLinked: 24 }, metrics: { correctionCases: 1 },
    policyReplay: { status: 'no_policies' } } });
  expect(JSON.stringify(await status())).not.toMatch(/PRIVATE|cohort_created_at|"cohort"|localhost/);
  expect(await worker.run()).toEqual({ status: 'cooldown' });
  await due(); const previous = await stored(); worker.stop(); worker=makeWorker();
  expect(await worker.run()).toEqual({ status: 'unchanged' });
  const next = await stored(); expect(next.evaluated_at).toEqual(previous.evaluated_at); expect(next.cohort).toEqual(previous.cohort);
  expect((await client.query('SELECT * FROM media_server_items ORDER BY id')).rows).toEqual(before);
});

test('real policy snapshot replays both arms, filters music, and regrades after policy edits without changing the cohort', async () => {
  await client.query(`INSERT INTO library_policies(id,library_id,name,enabled,created_at,updated_at)
    SELECT id,id,'Private policy',true,now()-interval '2 days',now()-interval '2 days' FROM libraries;
    INSERT INTO libraries VALUES(5,'Music','music',true);
    INSERT INTO library_policies(id,library_id,name,enabled) VALUES(5,5,'Music policy',true);
    INSERT INTO policy_feedback_evaluation VALUES(1,'movie',1,2,true,now()-interval '1 day',true)`);
  const policiesBefore = (await client.query('SELECT * FROM library_policies ORDER BY id')).rows;
  expect((await worker.run()).status).toBe('evaluated');
  const first = await stored();
  expect(first.report).toMatchObject({ version: 'automatic_source_pair.v3', policyReplay: { status: 'complete',
    eligibleLabels: 1, metrics: { cases: 48, paired: 48, labeledPairs: 1 },
    byMedia: { movie: { cases: 24 }, tv: { cases: 24 } } } });
  expect((await client.query('SELECT * FROM library_policies ORDER BY id')).rows).toEqual(policiesBefore);
  await due(); worker.stop(); worker=makeWorker();
  expect((await worker.run()).status).toBe('evaluated');
  expect((await status()).report.aiReplay.selectionOffset).toBe(25);
  await client.query('UPDATE library_policies SET updated_at=now() WHERE id=1'); await due();
  expect((await worker.run()).status).toBe('evaluated');
  const next = await stored(); expect(next.cohort).toEqual(first.cohort);
  expect(next.report.policyReplay.eligibleLabels).toBe(0);
  await client.query(`UPDATE automatic_source_pair_evaluation SET report=jsonb_set(report,'{policyReplay,limits,promotionAllowed}','true')`);
  expect(await status()).toMatchObject({ status: 'invalid', report: null });
});

test('oversized policy population fails closed with bounded retry and recovers after removal', async () => {
  await client.query(`INSERT INTO library_policies(id,library_id,name,enabled)
    SELECT n,1,'Synthetic policy',true FROM generate_series(1,65) n`);
  expect(await worker.run()).toEqual({ status: 'failed', reason: 'evidence_budget' });
  expect(await status()).toMatchObject({ status: 'failed', report: null, failure_code: 'evidence_budget' });
  await client.query('DELETE FROM library_policies'); await due();
  expect((await worker.run()).status).toBe('evaluated');
});

test('cache miss self-heals and vector/config/feedback/source changes invalidate the result', async () => {
  const [hash, vector] = [...fixture.vectors][0];
  await client.query('DELETE FROM inventory_description_vector_cache WHERE description_hash=$1',[hash]);
  await worker.run(); expect((await status()).report).toMatchObject({ status: 'cache_incomplete',metrics: null });
  const cohort=(await stored()).cohort;
  await cache.write(identity,[{hash,vector}]); await due(); await worker.run();
  expect((await status()).report.status).toBe('complete'); expect((await stored()).cohort).toEqual(cohort);
  await client.query("INSERT INTO policy_feedback_evaluation VALUES(1,'movie',1,2,true,now(),true)");
  await due(); expect((await worker.run()).status).toBe('evaluated');
  expect((await status()).report.metrics.correctionCases).toBe(1);
  await client.query("UPDATE media_server_items SET metadata='{}' WHERE id=1");
  await due(); await worker.run(); expect((await status()).report.cohortReason).toBe('source_changed');
});

test.each(['stale','future','changed','absent'])('representation %s defers without a provider call and later recovers', async kind => {
  if (kind==='stale') await client.query("UPDATE inventory_description_representation_checkpoint SET verified_at=now()-interval '11 minutes'");
  if (kind==='future') await client.query("UPDATE inventory_description_representation_checkpoint SET verified_at=now()+interval '1 day'");
  if (kind==='changed') await client.query("UPDATE ai_provider_config SET embedding_model='other'");
  if (kind==='absent') await client.query('DELETE FROM inventory_description_representation_checkpoint');
  expect(await worker.run()).toEqual({ status: 'deferred',reason: 'representation_unavailable' });
  expect((await status()).report).toBeNull();
  await client.query("UPDATE ai_provider_config SET embedding_model='test'");
  await recordDescriptionRepresentation(client,identity,JSON.stringify(resolveLocalStudyEmbeddingConfig(fixture.config)));
  await due(); expect((await makeWorker().run()).status).toBe('evaluated');
});

test.each(['busy','disabled','unsupported_provider'])('readiness %s is persisted, backs off and clears old scores', async reason => {
  await worker.run(); await due();
  if(reason==='busy') await client.query("INSERT INTO task_queue VALUES('processing',now())");
  if(reason==='disabled') await client.query('UPDATE ai_provider_config SET rag_enabled=false');
  if(reason==='unsupported_provider') await client.query("UPDATE ai_provider_config SET primary_provider='cloud'");
  expect(await worker.run()).toEqual({ status: 'deferred',reason });
  const first=await stored(); expect(first.report).toBeNull(); expect(first.failure_count).toBe(1);
  expect(first.next_check_at.getTime()-first.observed_at.getTime()).toBe(300000);
  await due(); await makeWorker().run(); const second=await stored();
  expect(second.next_check_at.getTime()-second.observed_at.getTime()).toBe(600000);
});

test('music/conflicts/inactive libraries stay out; stale or malformed stored reports are withheld', async () => {
  await client.query("INSERT INTO libraries VALUES(5,'Music','music',true),(6,'Inactive','movie',false)");
  await client.query(`INSERT INTO media_server_items(library_id,media_server_id,external_id,media_type,tmdb_id,metadata)
    VALUES(5,1,'music','music',99,'{"overview":"Music"}'),(6,1,'inactive','movie',98,'{"overview":"Inactive"}');
    INSERT INTO media_source_observations VALUES(1,1,'PRIVATE-source-4',now())`);
  await worker.run(); expect((await status()).report.sampled).toBe(47);
  await client.query("UPDATE automatic_source_pair_evaluation SET observed_at=now()-interval '16 minutes',evaluated_at=now()-interval '16 minutes'");
  expect(await status()).toMatchObject({status:'stale',report:null});
  await due(); await worker.run();
  await client.query(`UPDATE automatic_source_pair_evaluation SET report=report||'{"secret":"PRIVATE"}'`);
  expect(await status()).toMatchObject({status:'invalid',report:null});
  await due(); await worker.run(); expect((await status()).status).toBe('complete');
});

test('database-wide lock prevents overlapping replicas and owner disconnect allows recovery', async () => {
  const holder=await getPool().connect();
  try {
    await holder.query('SELECT pg_advisory_lock($1)',[AUTOMATIC_SOURCE_PAIR_LOCK]);
    expect(await worker.run()).toEqual({status:'busy'}); expect((await status()).status).toBe('never_run');
  } finally { holder.release(true); }
  // Socket destruction is asynchronous at PostgreSQL; observe ownership release
  // before asserting reacquisition instead of racing the server under test load.
  const deadline = Date.now() + 5000;
  let held = true;
  while (held && Date.now() < deadline) {
    held = (await getPool().query("SELECT EXISTS (SELECT 1 FROM pg_locks WHERE pid=$1 AND locktype='advisory') AS held", [holder.processID])).rows[0].held;
    if (held) await delay(10);
  }
  expect(held).toBe(false);
  expect((await worker.run()).status).toBe('evaluated');
});

test('publication protects newer snapshots, schema rejects unbounded reports and failures expire old cohort references', async () => {
  await worker.run(); const row=await stored();
  expect(await repository.save(row.input_fingerprint,row.report,new Date(row.observed_at.getTime()-1).toISOString(),undefined,
    {cohort:row.cohort,cohortCreatedAt:new Date(row.cohort_created_at.getTime()-1000).toISOString()})).toBe(false);
  await expect(client.query("UPDATE automatic_source_pair_evaluation SET report=jsonb_build_object('payload',repeat('x',20000))")).rejects.toThrow();
  await client.query("UPDATE automatic_source_pair_evaluation SET cohort_created_at=now()-interval '31 days'");
  await repository.fail('disabled'); expect((await stored()).cohort).toBeNull();
});

test('failure checkpoint is queryable even when the first snapshot was unavailable', async () => {
  await repository.fail('representation_unavailable');
  expect(await status()).toMatchObject({status:'failed',failure_code:'representation_unavailable',report:null});
});

test('real private CLI returns only the persisted aggregate and never starts an evaluation', async () => {
  await worker.run();
  // This suite owns an isolated test database. Only the aggregate needs to be visible to the child process.
  await client.query('INSERT INTO public.automatic_source_pair_evaluation SELECT * FROM pg_temp.automatic_source_pair_evaluation');
  try {
    const options=getPool().options;
    const {stdout,stderr}=assertNodeFixtureSucceeded(await runNodeFixture(
      [fileURLToPath(new URL('../../scripts/runOperatorCorrectionPolicyEvaluation.mjs',import.meta.url)),'--automatic-source-pair-status'], {
        env:{...process.env,POSTGRES_HOST:options.host,POSTGRES_PORT:String(options.port),POSTGRES_DB:options.database,
          POSTGRES_USER:options.user,POSTGRES_PASSWORD:options.password},
      }));
    expect(JSON.parse(stdout)).toMatchObject({status:'complete',report:{sampled:48},providerCalls:0,routingWrites:0});
    expect(stdout).not.toMatch(/PRIVATE|"cohort"|localhost/); expect(stderr).toBe('');
  } finally { await client.query('DELETE FROM public.automatic_source_pair_evaluation WHERE singleton=true'); }
});
