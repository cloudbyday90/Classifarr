/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { setTimeout as wait } from 'node:timers/promises';
import pg from 'pg';
import { runAbortableDatabaseRead } from '../../utils/databaseAbortableRead.mjs';
import { createDatabaseReadCanceller } from '../../utils/databaseReadCancellation.mjs';
import { noteFailedRatingLookup } from '../../utils/ratingLookupFailures.mjs';
import { GENERATED_SETUPS, toRequestMetadata } from '../fixtures/generatedInstallations.mjs';
import { EMBEDDING_CONFIG, MODEL, createModel, describeTitle, storeInstallation } from '../fixtures/libraryContentsDatabase.mjs';
import { createMockLogger } from '../helpers/mockFactory.mjs';
import { createIntegrationDatabaseModuleMock, getPool } from './setup.mjs';

const base = createIntegrationDatabaseModuleMock();
const statements = [];
let connect = () => getPool().connect();
/** Counts what is sent to the database from here, without what opens and closes a transaction. */
const counted = client => ({ query: (sql, values) => { statements.push(sql); return client.query(sql, values); } });
const read = (callback, options) => runAbortableDatabaseRead({ connect: () => connect(), assertActive: () => {},
  cancelRead: createDatabaseReadCanceller({ createClient: () => new pg.Client({ ...getPool().options,
    connectionTimeoutMillis: 500, statement_timeout: 500, query_timeout: 750 }) }) }, client => callback(counted(client)), options);
const db = { ...base, withTransaction: (callback, options) => (options?.readOnly ? read(callback, options)
  : base.withTransaction(client => callback(counted(client)))) };
jest.unstable_mockModule('../../config/database.mjs', () => ({ ...db, default: db }));

const { enablePassingContentsPlacement, readContentsPlacementStates } = await import('../../services/contentsPlacementSwitch.mjs');
const { recordDescriptionRepresentation } = await import('../../services/inventoryDescriptionRepresentationCheckpoint.mjs');
const { createContentsEvaluationCollector } = await import('../../services/libraryContentsCandidates.mjs');
const { decideFromContents } = await import('../../services/libraryContentsDecision.mjs');
const { createContentsModelSnapshots } = await import('../../services/libraryContentsModelSnapshot.mjs');
const { createContentsRequestRecorder } = await import('../../services/libraryContentsRequestRecorder.mjs');
const { readContentsDecider, startContentsRequestScoring } = await import('../../services/libraryContentsRequestRuntime.mjs');
const { createContentsRequestScorer } = await import('../../services/libraryContentsRequestScoring.mjs');
const { learnForRequestsInThread } = await import('../../services/libraryContentsRequestThreadClient.mjs');
const { createContentsScoreWorker } = await import('../../services/libraryContentsScoreWorker.mjs');
const { createSelfCheck } = await import('../../services/libraryContentsSelfCheck.mjs');
const { createSimilarTitlesFinder } = await import('../../services/libraryContentsSimilarTitles.mjs');
const { createDescriptionVectorMemory } = await import('../../services/libraryContentsVectorMemory.mjs');
const { resolveLocalStudyEmbeddingConfig } = await import('../../services/localStudyEmbeddingClient.mjs');
const { createSchedulerTaskAdmission } = await import('../../services/schedulerTaskAdmission.mjs');

const admission = { tryAcquire: () => ({ allowed: true, release() {} }) };
const held = GENERATED_SETUPS.different_contents(7);
/** Requested titles that no library holds. */
const requested = held.titles.splice(0, 40);
let installation, libraryIds, thresholds, model, logger, snapshots;

const poll = async (condition, what) => {
  for (let attempt = 0; attempt < 600; attempt++) {
    if (await condition()) return;
    await wait(25);
  }
  throw new Error(`waited too long for ${what}`);
};
const readStates = (options = {}) => readContentsPlacementStates({ database: db, mediaType: 'movie', enabledOnly: true, logger, ...options });
const turnOn = async () => expect((await enablePassingContentsPlacement(db, { libraryIds, actorId: 1 })).changed.length).toBeGreaterThan(1);
const takeSnapshot = async () => {
  await poll(() => snapshots.take('movie'), 'the snapshot');
  return snapshots.take('movie');
};
const metadataOf = (title, extra = {}) => ({ ...toRequestMetadata(title), title: 'Invented request', overview: describeTitle(title), ...extra });
const candidatesOf = (left = []) => libraryIds.filter(id => !left.includes(id)).map(libraryId => ({ libraryId, declared: null }));

/** A decision as the policies make it, with the evaluations that the candidates are read from. */
function toResult(metadata, { candidates, excluded = [] }) {
  const collector = createContentsEvaluationCollector(metadata);
  for (const { libraryId } of [...candidates, ...excluded]) {
    collector.record({ id: libraryId, library_id: libraryId }, { native_intent_runtime: {},
      candidate_diagnostics: { policy_constraints: { failed: false, unknown_count: excluded.some(entry => entry.libraryId === libraryId) ? 1 : 0 } } });
  }
  return { method: 'policy_engine', confidence: 0, library: null, policyResult: collector.attachTo({ action: 'ask' }) };
}
const saveHistory = async (metadata) => {
  const { rows: [{ id }] } = await db.query(`INSERT INTO classification_history (title, tmdb_id, media_type, status, method, metadata)
    VALUES ('Invented request', $1, 'movie', 'awaiting_decision', 'policy_engine', $2) RETURNING id::text AS id`, [metadata.tmdb_id, metadata]);
  return id;
};
const rowOf = async id => (await db.query('SELECT * FROM classification_contents_scores WHERE classification_id = $1', [id])).rows[0];
const noted = async (id) => {
  await poll(() => rowOf(id), 'the record');
  return rowOf(id);
};
const createFinder = options => createSimilarTitlesFinder({ ...options, createEmbedder: model.create, vectorMemory: createDescriptionVectorMemory() });
const createWorker = () => createContentsScoreWorker({ database: db, logger, admission,
  scoreRequests: createContentsRequestScorer(db, { createFinder: options => createFinder({ ...options, embeddingConfig: EMBEDDING_CONFIG }) }) });
const createRecorder = (onPending = () => {}) => createContentsRequestRecorder({ database: db, logger, onPending });
const decide = async (metadata, { candidates = candidatesOf(), excluded = [], states, ...input } = {}, dependencies = {}) => decideFromContents({
  request: { mediaType: 'movie', metadata }, candidates, excluded, states: states ?? await readStates(), snapshot: snapshots.take('movie'), thresholds, ...input,
}, { database: db, logger, createFinder, ...dependencies });

beforeAll(async () => {
  await db.query("INSERT INTO users (id, username, password_hash, role) VALUES (1, 'operator', 'invented', 'admin') ON CONFLICT DO NOTHING");
  await db.query(`INSERT INTO ai_provider_config (id, rag_enabled, embedding_provider_mode, embedding_ollama_host, embedding_ollama_port, embedding_ollama_model)
    VALUES (1, $1, $2, $3, $4, $5) ON CONFLICT (id) DO UPDATE SET rag_enabled = $1, embedding_provider_mode = $2, embedding_ollama_host = $3,
      embedding_ollama_port = $4, embedding_ollama_model = $5`, Object.values(EMBEDDING_CONFIG));
  installation = await storeInstallation(db, held);
  ({ libraryIds } = installation);
  thresholds = new Map(libraryIds.map(id => [id, 85]));
  await recordDescriptionRepresentation(db, { ...MODEL, dimensions: 24 }, JSON.stringify(resolveLocalStudyEmbeddingConfig(EMBEDDING_CONFIG)));
  expect(await createSelfCheck(db, 'movie', { withAdmission: (callback, { signal }) => callback(signal) }).run()).toEqual({ status: 'evaluated' });
}, 120_000);
beforeEach(() => {
  model = createModel(requested);
  logger = createMockLogger();
  snapshots = createContentsModelSnapshots({ database: db, logger, admission });
});
afterEach(async () => {
  connect = () => getPool().connect();
  await snapshots.stop();
  jest.useRealTimers();
  await db.query('DELETE FROM classification_history');
  await db.query('UPDATE libraries SET is_active = true, contents_placement_enabled_at = NULL, contents_placement_confirmed_version = NULL');
});

describe('the score of a decision', () => {
  test('is what the scoring in the background saves for the same request', async () => {
    await turnOn();
    await takeSnapshot();
    const limited = title => ({ candidates: candidatesOf([title.libraryIds[0]]), excluded: [{ libraryId: libraryIds[title.libraryIds[0] - 1], reason: 'hard_limit_unknown' }] });
    const cases = [
      ...requested.slice(0, 24).map(title => [metadataOf(title)]),
      ...requested.slice(24, 28).map(title => [metadataOf(title), limited(title)]),
      ...requested.slice(28, 30).map(title => [metadataOf(title, { overview: '' })]),
      ...requested.slice(30, 32).map(title => [metadataOf(title, { tmdb_id: null, imdb_id: 'tt99999901' })]),
      ...requested.slice(32, 34).map(title => [noteFailedRatingLookup(metadataOf(title, { certification: 'NR', certification_country: undefined }))]),
      ...requested.slice(34, 36).map(title => [metadataOf(title, { tmdb_id: String(title.tmdbId) })]),
    ];
    const recorder = createRecorder(), statusIds = new Set();
    for (const [metadata, options = { candidates: candidatesOf() }] of cases) {
      const decided = await decide(metadata, options);
      const id = await saveHistory(metadata);
      recorder.record({ classificationId: id, status: 'awaiting_decision', metadata, result: toResult(metadata, options) });
      expect(await noted(id)).toMatchObject({ status: 'pending' });
      expect(await createWorker().run()).not.toBeNull();
      const saved = await rowOf(id);
      expect(decided.unavailable).toBeNull();
      expect(JSON.parse(JSON.stringify(decided.result))).toEqual(saved.result);
      expect(decided.inventoryRevision).toBe(saved.inventory_revision);
      expect(decided.result.version).toBe(saved.score_version);
      statusIds.add(decided.status);
    }
    expect(statusIds).toEqual(new Set(['strong', 'weak']));
    expect(logger.warn).not.toHaveBeenCalled();
  }, 120_000);

  test('is saved once with the decision, and nobody works it out a second time', async () => {
    await turnOn();
    await takeSnapshot();
    const metadata = metadataOf(requested[0]), result = toResult(metadata, { candidates: candidatesOf() }), onPending = jest.fn();
    const contents = await decide(metadata);
    const id = await saveHistory(metadata);
    const record = { classificationId: id, status: 'awaiting_decision', metadata, result, contents };
    createRecorder(onPending).record(record);
    const saved = await noted(id);
    expect(saved).toMatchObject({ status: 'scored', attempts: 0, reason_code: null, score_version: 'library_contents_score_v1',
      inventory_revision: contents.inventoryRevision, result: JSON.parse(JSON.stringify(contents.result)), request: { candidates: candidatesOf(), excluded: [], failed: [] } });
    const { asked } = model;
    expect(await createWorker().run()).toBeNull();
    expect(onPending).not.toHaveBeenCalled();

    // A second process that repeats the note changes nothing.
    createRecorder(onPending).record({ ...record, contents: { ...contents, result: { ...contents.result, separating: [] } } });
    createRecorder(onPending).record({ ...record, contents: null });
    await poll(() => onPending.mock.calls.length === 1, 'the repeated note');
    expect(await rowOf(id)).toEqual(saved);
    expect(await createWorker().run()).toBeNull();
    expect(model.asked).toBe(asked);
  });

  test('completes a note that was left waiting, instead of adding a second one', async () => {
    await turnOn();
    await takeSnapshot();
    const metadata = metadataOf(requested[1]), result = toResult(metadata, { candidates: candidatesOf() });
    const id = await saveHistory(metadata), record = { classificationId: id, status: 'awaiting_decision', metadata, result };
    createRecorder().record(record);
    expect(await noted(id)).toMatchObject({ status: 'pending' });
    createRecorder().record({ ...record, contents: await decide(metadata) });
    await poll(async () => (await rowOf(id)).status === 'scored', 'the score');
    expect((await db.query('SELECT count(*)::integer AS count FROM classification_contents_scores')).rows).toEqual([{ count: 1 }]);
  });

  test('of a title that a library holds already is not given, because the title would vouch for itself', async () => {
    await turnOn();
    await takeSnapshot();
    expect(await decide(metadataOf(held.titles[0]))).toMatchObject({ status: 'unavailable', unavailable: 'no_snapshot', result: null });
    expect(model.asked).toBe(0);
  });

  test('is not given for libraries that have changed since the snapshot', async () => {
    await turnOn();
    await takeSnapshot();
    const states = await readStates();
    await db.query('UPDATE libraries SET is_active = false WHERE id = $1', [libraryIds[3]]);
    expect(await decide(metadataOf(requested[0]), { states, candidates: candidatesOf([libraryIds[3]]) })).toMatchObject({ unavailable: 'no_snapshot' });
    expect(model.asked).toBe(0);
  });
});

describe('an installation without a switch that is on', () => {
  test('pays one short read for the switches, and nothing for the comparison', async () => {
    const scoring = startContentsRequestScoring({ database: db, logger, admission });
    try {
      statements.length = 0;
      const states = await readStates();
      expect(statements).toHaveLength(1);
      expect(await readContentsDecider()({ request: { mediaType: 'movie', metadata: metadataOf(requested[0]) }, candidates: candidatesOf(), states, thresholds })).toBeNull();
      await wait(100);
      expect(statements).toHaveLength(1);
      expect(model.asked).toBe(0);
    } finally { await scoring.stop(); }
  });

  test('has no snapshot, until the first request after a switch was turned on asks for one', async () => {
    const scoring = startContentsRequestScoring({ database: db, logger, admission });
    try {
      await turnOn();
      const ask = async () => readContentsDecider()({ request: { mediaType: 'movie', metadata: metadataOf(requested[0], { overview: '' }) },
        candidates: candidatesOf(), states: await readStates(), thresholds });
      expect(await ask()).toMatchObject({ status: 'unavailable', unavailable: 'no_snapshot' });
      await poll(async () => (await ask()).unavailable === null, 'the first score');
      expect(logger.warn).not.toHaveBeenCalled();
    } finally { await scoring.stop(); }
  });
});

describe('when it cannot be done in time', () => {
  const DEADLINE_MS = 700;
  const waitForLock = client => client.query('BEGIN; LOCK TABLE inventory_description_vector_cache IN ACCESS EXCLUSIVE MODE');
  const hang = signal => new Promise((_resolve, reject) => { signal.addEventListener('abort', () => reject(signal.reason), { once: true }); });

  test.each([
    ['the local model hangs', 'deadline', () => ({ createFinder: options => createSimilarTitlesFinder({ ...options, vectorMemory: createDescriptionVectorMemory(),
      createEmbedder: () => ({ ...model.create(), inspect: ({ signal }) => hang(signal) }) }) })],
    ['the search takes too long', 'deadline', async (blocker) => { await waitForLock(blocker); return {}; }],
    ['no database connection is free', 'deadline', () => { connect = () => new Promise(() => {}); return {}; }],
    ['other decisions take all turns', 'busy', async () => {
      const turns = createSchedulerTaskAdmission({ slots: 1, maxWaitMs: 60_000 });
      await turns.acquire();
      return { turns };
    }],
    ['there is no snapshot', 'no_snapshot', async () => { await snapshots.stop(); snapshots = createContentsModelSnapshots({ database: db, logger, admission }); return {}; }],
  ])('and %s, the request is saved all the same and scored later', async (_name, reason, prepare) => {
    await turnOn();
    await takeSnapshot();
    const states = await readStates(), metadata = metadataOf(requested[2]), blocker = await getPool().connect();
    let contents;
    try {
      const dependencies = await prepare(blocker), started = Date.now();
      contents = await decide(metadata, { states, deadlineMs: DEADLINE_MS }, dependencies);
      expect(Date.now() - started).toBeLessThan(DEADLINE_MS + 1500);
    } finally {
      connect = () => getPool().connect();
      await blocker.query('ROLLBACK');
      blocker.release();
    }
    expect(contents).toMatchObject({ status: 'unavailable', unavailable: reason, libraryId: null, result: null });
    // Nothing keeps running in the database for it.
    await poll(async () => (await db.query(`SELECT count(*)::integer AS count FROM pg_stat_activity WHERE datname = current_database()
      AND pid <> pg_backend_pid() AND state = 'active' AND query LIKE '%inventory_description_vector_cache%'`)).rows[0].count === 0, 'the search to end');

    const id = await saveHistory(metadata), onPending = jest.fn();
    createRecorder(onPending).record({ classificationId: id, status: 'awaiting_decision', metadata, result: toResult(metadata, { candidates: candidatesOf() }), contents });
    expect(await noted(id)).toMatchObject({ status: 'pending', result: null });
    await poll(() => onPending.mock.calls.length === 1, 'the wake-up');
    await createWorker().run();
    expect(await rowOf(id)).toMatchObject({ status: 'scored', attempts: 1 });
  });
});

test('a changed genre is in the snapshot within a minute, and a changed year, description or category within ten', async () => {
  await turnOn();
  let open = 0;
  const busy = async (work) => { open++; try { return await work(); } finally { open--; } };
  const watched = { ...db, withTransaction: (...args) => busy(() => db.withTransaction(...args)) };
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask', 'Date'] });
  await snapshots.stop();
  snapshots = createContentsModelSnapshots({ database: watched, logger, admission, learn: (...input) => busy(() => learnForRequestsInThread(...input)) });
  /** Lets one check run to its end before the clock moves on. */
  const settle = async () => {
    for (let quiet = 0; quiet < 6;) {
      await wait(25);
      quiet = open === 0 && jest.getTimerCount() > 0 ? quiet + 1 : 0;
    }
  };
  const minutes = async (count) => {
    for (let index = 0; index < count; index++) { jest.advanceTimersByTime(60_000); await settle(); }
  };
  const revision = () => snapshots.take('movie')?.inventoryRevision;
  const change = sql => db.query(`UPDATE media_server_items SET ${sql} WHERE id = (SELECT min(id) FROM media_server_items WHERE library_id = $1)`, [libraryIds[0]]); // sql-interpolation: fixed parts below

  snapshots.start();
  jest.advanceTimersByTime(10_000);
  await poll(revision, 'the first snapshot');
  await settle();
  let before = revision();
  const expectNew = () => { expect(revision()).toMatch(/^[a-f0-9]{64}$/); expect(revision()).not.toBe(before); before = revision(); };

  await change("genres = ARRAY['Western'], metadata = jsonb_set(metadata, '{inventory_tmdb,genre_ids}', '[37]')");
  await minutes(1);
  expectNew();
  for (const quiet of ['year = 1931', "metadata = jsonb_set(metadata, '{overview}', '\"Another made-up description.\"')",
    "metadata = jsonb_set(metadata, '{content_categories}', '{\"version\": 1, \"status\": \"detected\", \"detections\": [{\"type\": \"category-0\", \"strength\": \"strong\", \"evidence\": [\"keyword\"]}]}')"]) {
    await change(quiet);
    await minutes(10);
    expectNew();
  }
  expect(logger.warn).not.toHaveBeenCalled();
}, 120_000);
