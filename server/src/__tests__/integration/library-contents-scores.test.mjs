/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import pg from 'pg';
import { runAbortableDatabaseRead } from '../../utils/databaseAbortableRead.mjs';
import { createDatabaseReadCanceller } from '../../utils/databaseReadCancellation.mjs';
import { GENERATED_SETUPS, toRequestMetadata } from '../fixtures/generatedInstallations.mjs';
import { EMBEDDING_CONFIG, createModel, describeTitle, hashDescription, insertItems, storeInstallation } from '../fixtures/libraryContentsDatabase.mjs';
import { createMockLogger } from '../helpers/mockFactory.mjs';
import { createIntegrationDatabaseModuleMock, getPool } from './setup.mjs';

const { readBackupConfiguration } = await import('../../services/backupExportCatalog.mjs');
const { clearExistingConfig } = await import('../../services/backupRestore.mjs');
const { readLibraryContentsInventory, readLibraryContentsView } = await import('../../services/libraryContentsInventory.mjs');
const { createNearestTitlesFinder } = await import('../../services/libraryContentsNearestTitles.mjs');
const { collectReplayTitles } = await import('../../services/libraryContentsReplaySample.mjs');
const { resetLibraryContentsForRestore } = await import('../../services/libraryContentsRestore.mjs');
const { assessStrongMatch } = await import('../../services/libraryContentsStrength.mjs');
const { createContentsRequestScorer } = await import('../../services/libraryContentsRequestScoring.mjs');
const { createContentsScoreWorker } = await import('../../services/libraryContentsScoreWorker.mjs');
const { closeUnfinishedContentsScores, insertContentsScoreRequest, pruneContentsScores, readContentsScores, readContentsScoresFor,
} = await import('../../services/libraryContentsScoreRepository.mjs');
const { createSimilarTitlesFinder } = await import('../../services/libraryContentsSimilarTitles.mjs');
const { createDescriptionVectorMemory } = await import('../../services/libraryContentsVectorMemory.mjs');

const base = createIntegrationDatabaseModuleMock();
const read = (callback, options) => runAbortableDatabaseRead({ connect: () => getPool().connect(), assertActive: () => {},
  cancelRead: createDatabaseReadCanceller({ createClient: () => new pg.Client({ ...getPool().options,
    connectionTimeoutMillis: 500, statement_timeout: 500, query_timeout: 750 }) }) }, callback, options);
const db = { ...base, withTransaction: (callback, options) => (options?.readOnly ? read(callback, options) : base.withTransaction(callback)) };
const admission = { tryAcquire: () => ({ allowed: true, release() {} }) };

const held = GENERATED_SETUPS.different_contents(7);
/** Requested titles that no library holds. */
const requested = held.titles.splice(0, 12);
let installation, model, logger;

const requestFor = candidates => ({ candidates: candidates.map(libraryId => ({ libraryId, declared: null })), excluded: [], failed: [],
  decision: { status: 'completed', method: 'policy_auto', libraryId: candidates[0], confidence: 90, leaderLibraryId: candidates[0], leaderScore: 90 } });
const saveHistory = async (title, metadata = {}) => {
  const { rows: [{ id }] } = await db.query(`INSERT INTO classification_history (title, tmdb_id, media_type, status, method, metadata)
    VALUES ('Invented request', $1, $2, 'awaiting_decision', 'policy_auto', $3) RETURNING id::text AS id`,
  [title.tmdbId, title.mediaType, { ...toRequestMetadata(title), overview: describeTitle(title), ...metadata }]);
  return id;
};
const note = async (title, { metadata, candidates = installation.libraryIds } = {}) => {
  const id = await saveHistory(title, metadata);
  expect(await insertContentsScoreRequest(db, { classificationId: id, status: 'pending', request: requestFor(candidates) })).toBe(true);
  return id;
};
const rowOf = async id => (await db.query('SELECT * FROM classification_contents_scores WHERE classification_id = $1', [id])).rows[0];
const letExpire = ids => db.query(`UPDATE classification_contents_scores SET decided_at = decided_at - INTERVAL '30 days',
  expires_at = expires_at - INTERVAL '30 days' WHERE classification_id = ANY($1)`, [ids]);
const recordOf = async id => (await readContentsScores(db, { limit: 200 })).records.find(record => record.classificationId === id);
const createWorker = (options = {}) => createContentsScoreWorker({ database: db, logger, admission,
  scoreRequests: createContentsRequestScorer(db, { createFinder: input => createSimilarTitlesFinder({ ...input,
    embeddingConfig: EMBEDDING_CONFIG, createEmbedder: model.create, vectorMemory: createDescriptionVectorMemory() }) }), ...options });

beforeAll(async () => { installation = await storeInstallation(db, held); });
beforeEach(() => { model = createModel(requested); logger = createMockLogger(); });
afterEach(async () => { await db.query('DELETE FROM classification_history'); });

describe('scoring a noted request', () => {
  test('saves the score, the evidence, the decision that was made and the state of the libraries', async () => {
    const id = await note(requested[0]);
    const worker = createWorker();
    expect(await worker.run()).toBeGreaterThan(0);
    expect(await worker.run()).toBeNull();

    const record = await recordOf(id);
    expect(record).toMatchObject({ status: 'scored', reasonCode: null, scoreVersion: 'library_contents_score_v1', mediaType: 'movie',
      decision: { method: 'policy_auto', leaderLibraryId: installation.libraryIds[0], leaderScore: 90 }, excluded: [] });
    expect(record.inventoryRevision).toMatch(/^[a-f0-9]{64}$/);
    expect(record.result.ranking.map(({ libraryId }) => libraryId).sort()).toEqual([...installation.libraryIds].sort());
    expect(requested[0].libraryIds.map(index => installation.libraryIds[index - 1])).toContain(record.result.ranking[0].libraryId);
    expect(record.result.similarTitles).toMatchObject({ status: 'available', reason: null });
    expect(record.result.similarTitles.compared).toBe(record.result.similarTitles.described);
    expect(assessStrongMatch(record.result, { verifiedLevels: new Map(), separablePairs: new Map() }).reasons)
      .toEqual([...record.result.weaknesses, 'no_verified_level', 'not_separable']);
    expect(model.asked).toBe(1);
  });

  test('gives the same answer after the title was added to a library, whatever ID it is known by there', async () => {
    const [title] = requested, ids = { imdb_id: 'tt7654321', tvdb_id: 7_654_321 };
    const before = await note(title, { metadata: ids });
    await createWorker().run();
    const expected = await recordOf(before);

    for (const known of [{ tmdb_id: title.tmdbId }, { imdb_id: ids.imdb_id }, { tvdb_id: ids.tvdb_id }]) {
      const other = installation.libraryIds.find(id => id !== expected.result.ranking[0].libraryId);
      await insertItems(db, [{ title, libraryId: other, ids: known }]);
      const id = await note(title, { metadata: ids });
      await createWorker().run();
      const record = await recordOf(id);
      await db.query('DELETE FROM media_server_items WHERE external_id = $1', [`${title.key}:${other}`]);
      expect(record.inventoryRevision).not.toBe(expected.inventoryRevision);
      expect(record.result).toEqual(expected.result);
    }
  });

  test('tells a missing description, a silent model and an installation without a local model apart', async () => {
    const without = await note(requested[1], { metadata: { overview: '' } });
    await createWorker().run();
    expect((await recordOf(without)).result).toMatchObject({ missing: expect.arrayContaining(['similar_titles']),
      similarTitles: { status: 'missing', reason: 'no_description' } });

    model.available = false;
    const silent = await note(requested[2]);
    await createWorker().run();
    expect((await recordOf(silent)).result).toMatchObject({ failed: ['similar_titles'],
      weaknesses: expect.arrayContaining(['source_failed']), similarTitles: { status: 'failed', reason: 'model_unavailable' } });

    const remote = await note(requested[3]);
    await createWorker({ scoreRequests: createContentsRequestScorer(db, { createFinder: input => createSimilarTitlesFinder({ ...input,
      embeddingConfig: { rag_enabled: true, embedding_provider_mode: 'same', primary_provider: 'openai' }, createEmbedder: model.create }) }) }).run();
    expect((await recordOf(remote)).result).toMatchObject({ failed: [], unusable: ['similar_titles'],
      similarTitles: { status: 'available', reason: 'no_local_model' } });
    expect(model.asked).toBe(0);
  });

  test('finds the same similar titles as the test of the libraries does', async () => {
    const inventory = await readLibraryContentsView(db, client => readLibraryContentsInventory(client, { mediaType: 'movie' }));
    const described = new Map(held.titles.filter(({ description }) => description)
      .map(title => [hashDescription(describeTitle(title)), title]));
    const hashes = [...described.keys()].sort();
    const lengths = new Map(hashes.map(hash => [hash, Math.hypot(...described.get(hash).description)]));
    const titles = collectReplayTitles(inventory.entries);
    const findInMemory = createNearestTitlesFinder(titles, { status: 'available', hashes, dimensions: described.get(hashes[0]).description.length,
      vectors: Float32Array.from(hashes.flatMap(hash => described.get(hash).description.map(value => value / lengths.get(hash)))) });
    const findInDatabase = createSimilarTitlesFinder({ inventory, embeddingConfig: EMBEDDING_CONFIG, createEmbedder: createModel(held.titles).create,
      vectorMemory: createDescriptionVectorMemory(), readDatabase: callback => db.withTransaction(callback) });

    const compared = titles.filter(({ hashes: own }) => own.length > 0).slice(0, 60);
    expect(compared).toHaveLength(60);
    for (const title of compared) {
      const { items } = await findInDatabase({ overview: describeTitle(described.get(title.hashes[0])), sameTitleKeys: [title.key] });
      const { items: expected } = findInMemory(title);
      expect(items).toHaveLength(5);
      expect(items.map(({ libraryIds }) => libraryIds)).toEqual(expected.map(({ libraryIds }) => libraryIds));
      items.forEach(({ similarity }, index) => expect(similarity).toBeCloseTo(expected[index].similarity, 5));
    }
  });

  test('says so when many titles have no vector yet, instead of comparing with the rest', async () => {
    const client = await getPool().connect();
    try {
      await client.query('CREATE TEMP TABLE kept AS SELECT * FROM inventory_description_vector_cache');
      await client.query(`DELETE FROM inventory_description_vector_cache WHERE description_hash IN (
        SELECT description_hash FROM kept ORDER BY description_hash LIMIT (SELECT count(*) / 5 FROM kept))`);
      const id = await note(requested[4]);
      await createWorker().run();
      expect((await recordOf(id)).result.similarTitles).toMatchObject({ status: 'failed', reason: 'index_incomplete' });
    } finally {
      await client.query('INSERT INTO inventory_description_vector_cache SELECT * FROM kept ON CONFLICT DO NOTHING; DROP TABLE kept');
      client.release();
    }
  });

  test('says where a library would stand that was left out for a limit it could not check', async () => {
    const [own] = requested[3].libraryIds.map(index => installation.libraryIds[index - 1]);
    const others = installation.libraryIds.filter(id => id !== own);
    const plain = await note(requested[3], { candidates: others });
    const id = await saveHistory(requested[3]);
    await insertContentsScoreRequest(db, { classificationId: id, status: 'pending', request: { ...requestFor(others),
      excluded: [{ libraryId: own, reason: 'hard_limit_unknown' }] } });
    await createWorker().run();
    const { unreadable, ...result } = (await recordOf(id)).result, { unreadable: none, ...expected } = (await recordOf(plain)).result;
    expect(result).toEqual(expected);
    expect(none).toEqual([]);
    expect(unreadable).toEqual([{ libraryId: own, share: expect.any(Number), standing: expect.stringMatching(/^(leads|close|behind)$/) }]);
  });

  test('keeps no title, description or link in the record', async () => {
    const id = await note(requested[5], { metadata: { poster_path: '/invented.jpg' } });
    await createWorker().run();
    const text = JSON.stringify(await rowOf(id));
    expect(text).not.toMatch(/Invented request|Made-up description|invented\.jpg/);
  });
});

describe('interruptions', () => {
  test('a request noted before a restart is finished by the next process', async () => {
    const id = await note(requested[6]);
    const interrupted = createWorker({ scoreRequests: async function* stopsHalfway() { yield* []; throw new Error('process ended'); } });
    await expect(interrupted.run()).rejects.toThrow('process ended');
    expect(await rowOf(id)).toMatchObject({ status: 'pending', attempts: 1, finished_at: null });

    await createWorker().run();
    expect(await rowOf(id)).toMatchObject({ status: 'scored', attempts: 2 });
  });

  test('a request that was never finished is closed with a reason, not scored late', async () => {
    const late = await note(requested[7]), stuck = await note(requested[8]), waiting = await note(requested[9]);
    await db.query(`UPDATE classification_contents_scores SET decided_at = decided_at - INTERVAL '25 hours', expires_at = expires_at - INTERVAL '25 hours'
      WHERE classification_id = $1`, [late]);
    await db.query('UPDATE classification_contents_scores SET attempts = 5 WHERE classification_id = $1', [stuck]);
    expect(await closeUnfinishedContentsScores(db)).toBe(2);
    expect(await rowOf(late)).toMatchObject({ status: 'failed', reason_code: 'not_scored_in_time', result: null });
    expect(await rowOf(stuck)).toMatchObject({ status: 'failed', reason_code: 'scoring_failed', result: null });
    expect((await rowOf(waiting)).status).toBe('pending');
  });

  test('waits while requests are being classified', async () => {
    const id = await note(requested[10]);
    expect(await createWorker({ admission: { tryAcquire: () => ({ allowed: false }) } }).run()).toBeGreaterThan(1000);
    const { rows: [task] } = await db.query(`INSERT INTO task_queue (task_type, payload, status) VALUES ('classification', '{}', 'pending') RETURNING id`);
    await db.query('INSERT INTO ai_provider_config (id) VALUES (1) ON CONFLICT DO NOTHING');
    expect(await createWorker().run()).toBeGreaterThan(1000);
    await db.query('DELETE FROM task_queue WHERE id = $1', [task.id]);
    expect(await rowOf(id)).toMatchObject({ status: 'pending', attempts: 0 });
  });

  test('a request is closed with a reason when a candidate library was switched off in the meantime', async () => {
    const [libraryId] = installation.libraryIds;
    const affected = await note(requested[0]), other = await note(requested[1], { candidates: installation.libraryIds.slice(1) });
    await db.query('UPDATE libraries SET is_active = false WHERE id = $1', [libraryId]);
    try { await createWorker().run(); } finally { await db.query('UPDATE libraries SET is_active = true WHERE id = $1', [libraryId]); }
    expect(await rowOf(affected)).toMatchObject({ status: 'failed', reason_code: 'libraries_changed', result: null });
    expect((await rowOf(other)).status).toBe('scored');
  });

  test('one unreadable request does not keep the others from being scored', async () => {
    const broken = await note(requested[11], { metadata: { keywords: { toString: null }, contentAnalysis: { detections: [null] } } });
    const sound = await note(requested[0]);
    await createWorker().run();
    expect(await rowOf(broken)).toMatchObject({ status: 'failed', reason_code: 'request_unreadable', result: null });
    expect((await rowOf(sound)).status).toBe('scored');
  });
});

describe('storage', () => {
  test('keeps the first row and the first result of a classification', async () => {
    const id = await note(requested[0]);
    expect(await insertContentsScoreRequest(db, { classificationId: id, status: 'not_applicable', reasonCode: 'known_title', request: {} })).toBe(false);
    await createWorker().run();
    const first = await rowOf(id);
    await createWorker().run();
    expect(await rowOf(id)).toEqual(first);
    expect(await insertContentsScoreRequest(db, { classificationId: '9000000000000000000', status: 'pending', request: {} })).toBe(false);
  });

  test('refuses rows that contradict themselves or are too large', async () => {
    const id = await saveHistory(requested[0]);
    const insert = columns => db.query(`INSERT INTO classification_contents_scores
      (classification_id, media_type, decided_at, expires_at, status, reason_code, request, finished_at)
      SELECT $1, 'movie', now(), now() + COALESCE($5::interval, INTERVAL '720 hours'), $2, $3, $4, now()`,
    [id, columns.status, columns.reason ?? null, columns.request ?? {}, columns.kept ?? null]);
    for (const columns of [{ status: 'failed' }, { status: 'scored' }, { status: 'pending' }, { status: 'other' },
      { status: 'failed', reason: 'Free text' }, { status: 'failed', reason: 'known_title', kept: '10 years' },
      { status: 'failed', reason: 'known_title', request: { padding: 'x'.repeat(65536) } }]) {
      await expect(insert(columns)).rejects.toMatchObject({ code: '23514' });
    }
    await expect(insert({ status: 'failed', reason: 'known_title' })).resolves.toMatchObject({ rowCount: 1 });
  });

  test('ends after 30 days and goes with its History row', async () => {
    const old = await note(requested[0]), current = await note(requested[1]), deleted = await note(requested[2]);
    await letExpire([old]);
    await db.query("UPDATE classification_history SET status = 'verified' WHERE id = $1", [old]);
    expect((await readContentsScores(db)).records.map(({ classificationId }) => classificationId)).toEqual([deleted, current]);
    expect(await pruneContentsScores(db)).toBe(1);
    expect(await pruneContentsScores(db)).toBe(0);
    expect(await rowOf(old)).toBeUndefined();

    await db.query('DELETE FROM classification_history WHERE id = $1', [deleted]);
    expect(await rowOf(deleted)).toBeUndefined();
    expect(await rowOf(current)).toBeDefined();
  });

  test('a question keeps its record until it has been answered', async () => {
    const [waiting, answered] = [await note(requested[0]), await note(requested[1])];
    await createWorker().run();
    await letExpire([waiting, answered]);
    await db.query("UPDATE classification_history SET status = 'verified' WHERE id = $1", [answered]);
    expect((await readContentsScoresFor(db, [waiting, answered])).size).toBe(2);
    expect(await pruneContentsScores(db)).toBe(1);

    const records = await readContentsScoresFor(db, [waiting, answered, '9000000000000000000', 'not an id']);
    expect([...records.keys()]).toEqual([waiting]);
    const { result } = await rowOf(waiting);
    expect(records.get(waiting)).toEqual({ status: 'scored', reasonCode: null, scoreVersion: 'library_contents_score_v1', result,
      request: { candidates: installation.libraryIds.map(libraryId => ({ libraryId, declared: null })), excluded: [],
        decision: expect.objectContaining({ method: 'policy_auto' }) } });

    await db.query("UPDATE classification_history SET status = 'verified' WHERE id = $1", [waiting]);
    expect(await pruneContentsScores(db)).toBe(1);
  });

  test('is read for named classifications, whatever its state', async () => {
    const pending = await note(requested[0]), bare = await saveHistory(requested[1]);
    await insertContentsScoreRequest(db, { classificationId: bare, status: 'not_applicable', reasonCode: 'known_title', request: {} });
    const records = await readContentsScoresFor(db, [pending, bare]);
    expect(records.get(pending)).toMatchObject({ status: 'pending', reasonCode: null, scoreVersion: null, result: null });
    expect(records.get(bare)).toEqual({ status: 'not_applicable', reasonCode: 'known_title', scoreVersion: null, result: null,
      request: { candidates: [], excluded: [], decision: null } });
    expect(await readContentsScoresFor(db, [])).toEqual(new Map());
    await expect(readContentsScoresFor(db, Array(201).fill(pending))).rejects.toThrow(RangeError);
  });

  test('stays out of configuration backups and is cleared by a configuration restore', async () => {
    const id = await note(requested[0]);
    expect(JSON.stringify(await readBackupConfiguration(getPool()))).not.toContain('classification_contents_scores');
    const client = await getPool().connect();
    try {
      await client.query('BEGIN');
      await clearExistingConfig(client);
      await resetLibraryContentsForRestore(client);
      const { rows } = await client.query('SELECT status FROM classification_contents_scores WHERE classification_id = $1', [id]);
      expect(rows).toEqual([]);
    } finally { await client.query('ROLLBACK'); client.release(); }
  });

  test('is read in pages', async () => {
    const ids = [];
    for (const title of requested.slice(0, 5)) ids.push(await note(title));
    const seen = [];
    for (let before = null; ;) {
      const page = await readContentsScores(db, { limit: 2, before, mediaType: 'movie', statuses: ['pending'] });
      expect(page.records.length).toBeLessThanOrEqual(2);
      seen.push(...page.records.map(({ classificationId }) => classificationId));
      if (!page.next) break;
      before = page.next;
    }
    expect(seen).toEqual(ids.reverse());
    expect((await readContentsScores(db, { mediaType: 'tv' })).records).toEqual([]);
    for (const options of [{ limit: 0 }, { limit: 201 }, { before: '0 OR 1=1' }]) await expect(readContentsScores(db, options)).rejects.toThrow(RangeError);
  });
});

test('nothing is scored or logged when nothing was noted', async () => {
  const scoreRequests = jest.fn();
  expect(await createWorker({ scoreRequests }).run()).toBeNull();
  expect(scoreRequests).not.toHaveBeenCalled();
  expect(logger.warn).not.toHaveBeenCalled();
});
