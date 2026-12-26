/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import express from 'express';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import request from 'supertest';
import { runAbortableDatabaseRead } from '../../utils/databaseAbortableRead.mjs';
import { createDatabaseReadCanceller } from '../../utils/databaseReadCancellation.mjs';
import { generateInstallation } from '../fixtures/generatedInstallations.mjs';
import { EMBEDDING_CONFIG, MODEL, storeInstallation, toRequestBody } from '../fixtures/libraryContentsDatabase.mjs';
import { contentsRecord } from '../fixtures/placementQuestion.mjs';
import { createMockLogger } from '../helpers/mockFactory.mjs';
import { createIntegrationDatabaseModuleMock, getPool } from './setup.mjs';

const base = createIntegrationDatabaseModuleMock();
const read = (callback, options) => runAbortableDatabaseRead({ connect: () => getPool().connect(), assertActive: () => {},
  cancelRead: createDatabaseReadCanceller({ createClient: () => new pg.Client({ ...getPool().options,
    connectionTimeoutMillis: 500, statement_timeout: 500, query_timeout: 750 }) }) }, callback, options);
const db = { ...base, withTransaction: (callback, options) => (options?.readOnly ? read(callback, options) : base.withTransaction(callback)) };
jest.unstable_mockModule('../../config/database.mjs', () => ({ ...db, default: db }));

const { errorHandler } = await import('../../middleware/errorHandler.mjs');
const { registerPendingRoutes } = await import('../../routes/classificationRoutePending.mjs');
const { createLibrariesRouter } = await import('../../routes/librariesRouteShared.mjs');
const { readBackupConfiguration } = await import('../../services/backupExportCatalog.mjs');
const { restoreLibraries } = await import('../../services/backupRestoreTables.mjs');
const { clarificationService } = await import('../../services/clarificationService.mjs');
const { classificationService } = await import('../../services/classification.mjs');
const { enablePassingContentsPlacement, readContentsPlacementEntries, readContentsPlacementState, readContentsPlacementStates,
  setContentsPlacement } = await import('../../services/contentsPlacementSwitch.mjs');
const { recordDescriptionRepresentation } = await import('../../services/inventoryDescriptionRepresentationCheckpoint.mjs');
const { resetLibraryContentsForRestore } = await import('../../services/libraryContentsRestore.mjs');
const { createSelfCheck } = await import('../../services/libraryContentsSelfCheck.mjs');
const { setTieRule } = await import('../../services/libraryTieRules.mjs');
const { resolveLocalStudyEmbeddingConfig } = await import('../../services/localStudyEmbeddingClient.mjs');

const ADMINISTRATOR = { id: 1, username: 'operator', role: 'admin', type: 'access' };
const REPRESENTATION = { ...MODEL, dimensions: 24 };
const VERSION = 'library_contents_score_v1';
const CONFIG_KEY = JSON.stringify(resolveLocalStudyEmbeddingConfig(EMBEDDING_CONFIG));

/** Four movie libraries with different contents, and two TV libraries with the same. */
const generated = generateInstallation({ seed: 5, titles: 900, mediaTypes: ['movie', 'tv'], place: ({ mediaType, kind }, random) => (
  mediaType === 'tv' ? [random.chance(0.5) ? 5 : 6] : [kind < 4 ? 1 : kind < 6 ? 2 : kind - 3]) });
let movies, series, savedTests, user, client;

const restoreTests = () => db.query(`INSERT INTO library_contents_self_checks
  SELECT * FROM jsonb_populate_recordset(NULL::library_contents_self_checks, $1::jsonb)`, [JSON.stringify(savedTests)]);
const switchesOf = async () => new Map((await db.query(`SELECT id, contents_placement_enabled_at AS enabled_at,
  contents_placement_confirmed_version AS version, updated_at FROM libraries`)).rows.map(({ id, ...row }) => [id, row]));
const auditRows = async () => (await db.query(`SELECT user_id, action, metadata FROM audit_log WHERE action LIKE 'contents_placement%' ORDER BY id`)).rows;
const stateOf = (libraryId, options = {}) => readContentsPlacementState(libraryId, { database: db, logger: createMockLogger(), ...options });
const turnOn = libraryId => setContentsPlacement(db, { libraryId, enabled: true, actorId: 1 });
const put = (libraryId, enabled) => client.put(`/api/libraries/${libraryId}/contents-placement`).send({ enabled });
const list = async () => (await client.get('/api/libraries/contents-placement').expect(200)).body.libraries;
const changeTest = (sql, mediaType = 'movie') => db.query(`UPDATE library_contents_self_checks SET ${sql} WHERE media_type = $1`, [mediaType]); // sql-interpolation: fixed parts below
/** Counts for one library as a test would have saved them, all right. */
const setCounts = (libraryId, titles, agreed = titles) => changeTest(`report = jsonb_set(report, '{libraries}', (SELECT jsonb_agg(
  CASE WHEN (library->>'libraryId')::integer = ${libraryId} THEN library || jsonb_build_object('levels', (SELECT jsonb_agg(level || '${JSON.stringify({ titles, agreed })}'::jsonb)
    FROM jsonb_array_elements(library->'levels') level)) ELSE library END ORDER BY position)
  FROM jsonb_array_elements(report->'libraries') WITH ORDINALITY AS item(library, position)))`);

/** The same database, with one kind of statement failing. */
const failing = part => ({ ...db, withTransaction: (callback, options) => db.withTransaction(transaction => callback({
  query: (sql, values) => (sql.includes(part) ? Promise.reject(new Error('invented outage')) : transaction.query(sql, values)) }), options) });

beforeAll(async () => {
  await db.query("INSERT INTO users (id, username, password_hash, role) VALUES (1, 'operator', 'invented', 'admin') ON CONFLICT DO NOTHING");
  await db.query(`INSERT INTO ai_provider_config (id, rag_enabled, embedding_provider_mode, embedding_ollama_host, embedding_ollama_port, embedding_ollama_model)
    VALUES (1, $1, $2, $3, $4, $5) ON CONFLICT (id) DO UPDATE SET rag_enabled = $1, embedding_provider_mode = $2, embedding_ollama_host = $3,
      embedding_ollama_port = $4, embedding_ollama_model = $5`, Object.values(EMBEDDING_CONFIG));
  const { libraryIds } = await storeInstallation(db, generated);
  movies = libraryIds.slice(0, 4); series = libraryIds.slice(4);
  await recordDescriptionRepresentation(db, REPRESENTATION, CONFIG_KEY);
  for (const mediaType of ['movie', 'tv']) {
    expect(await createSelfCheck(db, mediaType, { withAdmission: (callback, { signal }) => callback(signal) }).run()).toEqual({ status: 'evaluated' });
  }
  ({ rows: [{ rows: savedTests }] } = await db.query('SELECT jsonb_agg(to_jsonb(saved)) AS rows FROM library_contents_self_checks saved'));
}, 120_000);

beforeEach(() => {
  user = ADMINISTRATOR;
  const app = express();
  app.use(express.json());
  app.use('/api/libraries', createLibrariesRouter({ express, db, createLogger: createMockLogger, requireReadWrite: (_req, _res, next) => next(),
    authenticateTokenOrApiKey: (req, _res, next) => { req.user = user; if (!user) req.apiKey = { id: 1 }; next(); } }));
  registerPendingRoutes(app, { db, clarificationService, classificationService, logger: createMockLogger() });
  app.use(errorHandler);
  client = request(app);
});

afterEach(async () => {
  jest.restoreAllMocks();
  for (const table of ['library_contents_self_checks', 'classification_history', 'audit_log', 'library_tie_rules', 'app_notifications', 'task_queue']) {
    await db.query(`DELETE FROM ${table}`); // sql-interpolation: the fixed list above
  }
  await db.query('DELETE FROM libraries WHERE NOT id = ANY($1::integer[])', [[...movies, ...series]]);
  await db.query(`UPDATE libraries SET is_active = true, contents_placement_enabled_at = NULL, contents_placement_confirmed_version = NULL`);
  await db.query('UPDATE library_policies SET auto_classify_threshold = 85');
  await db.query("UPDATE confidence_settings SET setting_value = '85' WHERE setting_key = 'policy_auto_classify_threshold'");
  await db.query('UPDATE ai_provider_config SET embedding_ollama_model = $1 WHERE id = 1', [MODEL.model]);
  await recordDescriptionRepresentation(db, REPRESENTATION, CONFIG_KEY);
  await restoreTests();
});

test('a database from the previous version has the switch off for every library after the update', async () => {
  const [previous, update] = await Promise.all(['20261226_120000_add_library_automatic_placement_resume', '20261227_120000_add_library_contents_placement']
    .map(name => readFile(new URL(`../../../../database/migrations/${name}.sql`, import.meta.url), 'utf8')));
  const transaction = await getPool().connect();
  try {
    await transaction.query('BEGIN');
    await transaction.query(/CREATE OR REPLACE TRIGGER[^;]+;/.exec(previous)[0]);
    await transaction.query('ALTER TABLE libraries DROP COLUMN contents_placement_enabled_at, DROP COLUMN contents_placement_confirmed_version');
    const { rows: before } = await transaction.query('SELECT * FROM libraries ORDER BY id');
    await transaction.query(update);
    const { rows: after } = await transaction.query('SELECT * FROM libraries ORDER BY id');
    expect(after).toEqual(before.map(row => ({ ...row, contents_placement_enabled_at: null, contents_placement_confirmed_version: null })));
    const { rows: comments } = await transaction.query(`SELECT obj_description(name::regclass) AS comment
      FROM unnest(ARRAY['classification_contents_scores', 'library_contents_self_checks']) name`);
    for (const { comment } of comments) expect(comment).toContain('decides automatic placement only for libraries whose operator turned it on');
  } finally { await transaction.query('ROLLBACK'); transaction.release(); }
});

describe('the list', () => {
  test('shows for each active library what its own test found, and nothing about titles', async () => {
    const { rows: tests } = await db.query('SELECT media_type, report, evaluated_at, checked_at FROM library_contents_self_checks');
    const { report, evaluated_at: finishedAt, checked_at: confirmedAt } = tests.find(row => row.media_type === 'movie');
    const libraries = await list();
    expect(libraries.map(({ libraryId }) => libraryId).sort((a, b) => a - b)).toEqual([...movies, ...series]);

    const passing = libraries.filter(({ canEnable }) => canEnable);
    expect(passing.length).toBeGreaterThanOrEqual(2);
    for (const entry of passing) {
      const saved = report.libraries.find(({ libraryId }) => libraryId === entry.libraryId);
      const counts = saved.levels.find(({ level }) => level === entry.test.neededShare);
      expect(entry).toEqual({ libraryId: entry.libraryId, name: expect.stringMatching(/^Invented library/), mediaType: 'movie', enabled: false, enabledAt: null,
        state: 'off', notInUse: null, canEnable: true, cannotEnable: null, onlyOfItsKind: false, pair: null, notSeparableFrom: [], recent: null,
        test: { finishedAt: finishedAt.toISOString(), confirmedAt: confirmedAt.toISOString(), verifiedLevel: saved.verified.level,
          threshold: { settings: 85, policy: 85, automatic: 85 }, neededShare: Math.max(85, saved.verified.level), withLibraryId: null,
          testedTitles: saved.tested, wouldPlace: counts.titles, wouldPlaceRight: counts.agreed } });
    }
    for (const [index, libraryId] of series.entries()) {
      const other = series[1 - index];
      expect(libraries.find(entry => entry.libraryId === libraryId)).toMatchObject({ canEnable: false, cannotEnable: 'not_separable',
        notSeparableFrom: [{ libraryId: other, name: libraries.find(entry => entry.libraryId === other).name }] });
    }
    expect(await auditRows()).toEqual([]);
  });

  test('counts how the last requests would have gone, from saved scores of this version only', async () => {
    const [first, second, third] = movies;
    await setCounts(first, 100);
    const note = async ({ leader = first, share = 96, status = 'completed', placed = leader, version = VERSION, days = 1 }) => {
      const { result } = contentsRecord({ shares: [share, 3] });
      const rename = entry => ({ ...entry, libraryId: entry.libraryId === 1 ? leader : third });
      const { rows: [{ id }] } = await db.query(`INSERT INTO classification_history (title, media_type, library_id, method, status)
        VALUES ('Invented', 'movie', $1, 'policy_auto', $2) RETURNING id`, [placed, status]);
      await db.query(`INSERT INTO classification_contents_scores (classification_id, media_type, decided_at, expires_at, status, request, score_version, inventory_revision, result, finished_at)
        SELECT $1, 'movie', decided_at, decided_at + INTERVAL '720 hours', 'scored', '{}', $2, repeat('a', 64), $3, now()
        FROM (SELECT now() - $4::integer * INTERVAL '1 day' AS decided_at) time`,
      [id, version, { ...result, version, ranking: result.ranking.map(rename), candidates: result.candidates.map(rename) }, days]);
    };
    await note({});
    await note({ share: 86 });
    await note({ share: 70 });
    await note({ placed: second });
    await note({ placed: second, status: 'reclassified' });
    await note({ placed: null, status: 'awaiting_decision' });
    await note({ version: 'older' });
    await note({ days: 31 });
    await note({ leader: series[0] });

    const recentOf = async id => (await list()).find(({ libraryId }) => libraryId === id).recent;
    expect(await recentOf(first)).toEqual({ requests: 6, wouldPlace: 5, elsewhereThanPlaced: 2 });
    expect(await recentOf(second)).toBeNull();
    // A pair is not decided by the share of one library.
    expect(await recentOf(series[0])).toBeNull();
    await db.query('UPDATE library_policies SET auto_classify_threshold = 90 WHERE library_id = $1', [first]);
    expect(await recentOf(first)).toEqual({ requests: 6, wouldPlace: 4, elsewhereThanPlaced: 2 });

    const logger = createMockLogger();
    const entries = await readContentsPlacementEntries(failing('classification_contents_scores s'), { logger });
    expect(entries).toHaveLength(6);
    expect(entries.every(({ recent }) => recent === null)).toBe(true);
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });
});

describe('turning it on and off', () => {
  test('saves both values and one audit row, and answers with the entry', async () => {
    const [id] = movies, offered = (await list()).find(entry => entry.libraryId === id);
    const before = (await switchesOf()).get(id);
    const { body, headers } = await put(id, true).expect(200);
    expect(headers['cache-control']).toBe('no-store');
    expect(body).toEqual({ ...offered, enabled: true, enabledAt: expect.any(String), state: 'in_use' });
    const { enabled_at: enabledAt, version, updated_at: updatedAt } = (await switchesOf()).get(id);
    expect([enabledAt.toISOString(), version, updatedAt]).toEqual([body.enabledAt, VERSION, before.updated_at]);
    const { finishedAt, confirmedAt: _confirmedAt, withLibraryId: _withLibraryId, ...figures } = offered.test;
    const written = { user_id: 1, action: 'contents_placement_enabled', metadata: { library_id: id, ...figures, selfCheckFinishedAt: finishedAt, scoreVersion: VERSION, onlyOfItsKind: false } };
    expect(await auditRows()).toEqual([written]);

    // A second press changes nothing: not the time, not the audit log and not the time of the library's settings.
    expect((await put(id, true).expect(200)).body).toEqual(body);
    expect(await auditRows()).toHaveLength(1);
    expect((await put(id, false).expect(200)).body).toEqual(offered);
    await put(id, false).expect(200);
    expect(await auditRows()).toEqual([written, { user_id: 1, action: 'contents_placement_disabled', metadata: { library_id: id } }]);
    expect((await switchesOf()).get(id)).toEqual(before);
  });

  test('is refused with the reason for a library that does not pass, and saves nothing', async () => {
    const { body } = await put(series[0], true).expect(409);
    expect(body).toEqual({ error: 'library_not_passing', reason: 'not_separable' });
    await db.query('DELETE FROM library_contents_self_checks');
    expect((await put(movies[0], true).expect(409)).body).toEqual({ error: 'library_not_passing', reason: 'not_tested' });
    expect([...(await switchesOf()).values()].every(({ enabled_at: enabledAt }) => enabledAt === null)).toBe(true);
    expect(await auditRows()).toEqual([]);
  });

  test('works for the only library of its kind without a test, until there is a second one', async () => {
    await db.query('UPDATE libraries SET is_active = false WHERE id = $1', [series[1]]);
    expect((await put(series[0], true).expect(200)).body).toMatchObject({ onlyOfItsKind: true, canEnable: true, state: 'in_use', test: null });
    expect((await auditRows())[0].metadata).toMatchObject({ onlyOfItsKind: true, verifiedLevel: null, selfCheckFinishedAt: null });
    await db.query("INSERT INTO libraries (name, external_id, media_type, is_active) VALUES ('Invented second', 'second', 'tv', true)");
    expect(await stateOf(series[0])).toMatchObject({ enabled: true, onlyOfItsKind: false, state: 'not_in_use', notInUse: 'not_tested' });
  });

  test('works for a pair that a rule decides within', async () => {
    const [chosen, other] = series;
    await setTieRule(db, { libraryIds: series, rule: 'always', chosenLibraryId: chosen, actorId: 1 });
    const { body } = await put(chosen, true).expect(200);
    expect(body).toMatchObject({ state: 'in_use', pair: { withLibraryId: other, verifiedLevel: 85, rule: 'always', chosenLibraryId: chosen },
      test: { withLibraryId: other, verifiedLevel: 85, wouldPlace: expect.any(Number) } });
    expect((await put(other, true).expect(409)).body.reason).toBe('not_separable');
    await db.query('DELETE FROM library_tie_rules');
    expect(await stateOf(chosen)).toMatchObject({ state: 'not_in_use', notInUse: 'not_separable', pair: null });
  });

  test('can always be turned off, whatever else cannot be read', async () => {
    await turnOn(movies[0]);
    await db.query('DELETE FROM library_contents_self_checks');
    await db.query("UPDATE confidence_settings SET setting_value = 'none' WHERE setting_key = 'policy_auto_classify_threshold'");
    expect((await put(movies[0], false).expect(200)).body).toMatchObject({ enabled: false, state: 'off', test: null });
    await restoreTests();
    expect(await stateOf(movies[0])).toMatchObject({ canEnable: false, cannotEnable: 'threshold_unknown', threshold: null, neededShare: null });

    await db.query("UPDATE confidence_settings SET setting_value = '85' WHERE setting_key = 'policy_auto_classify_threshold'");
    await turnOn(movies[1]);
    await expect(setContentsPlacement(failing('library_contents_self_checks'), { libraryId: movies[1], enabled: false, actorId: 1 })).rejects.toThrow('invented outage');
    expect((await switchesOf()).get(movies[1]).enabled_at).toBeNull();
  });

  test('changes nothing when the audit row cannot be written', async () => {
    await expect(setContentsPlacement(failing('audit_log'), { libraryId: movies[0], enabled: true, actorId: 1 })).rejects.toThrow('invented outage');
    expect((await switchesOf()).get(movies[0]).enabled_at).toBeNull();
    await turnOn(movies[0]);
    await expect(setContentsPlacement(failing('audit_log'), { libraryId: movies[0], enabled: false, actorId: 1 })).rejects.toThrow('invented outage');
    expect((await switchesOf()).get(movies[0]).enabled_at).not.toBeNull();
  });

  test('loses no change when administrators act at the same time', async () => {
    const [id, second] = movies;
    expect((await Promise.all([turnOn(id), turnOn(id), turnOn(id)])).map(({ changed }) => changed).sort()).toEqual([false, false, true]);
    expect(await auditRows()).toHaveLength(1);

    const actions = [1, 2, 3, 4].flatMap(() => [
      enablePassingContentsPlacement(db, { libraryIds: [id, second], actorId: 1 }), enablePassingContentsPlacement(db, { libraryIds: [second, id], actorId: 1 }),
      setContentsPlacement(db, { libraryId: id, enabled: false, actorId: 1 }), setContentsPlacement(db, { libraryId: second, enabled: false, actorId: 1 })]);
    await Promise.all(actions);
    for (const libraryId of [id, second]) {
      const own = (await auditRows()).filter(({ metadata }) => metadata.library_id === libraryId).map(({ action }) => action);
      expect(own.every((action, index) => action === (index % 2 ? 'contents_placement_disabled' : 'contents_placement_enabled'))).toBe(true);
      expect((await switchesOf()).get(libraryId).enabled_at !== null).toBe(own.length % 2 === 1);
    }
  });

  test('is for an administrator who is signed in', async () => {
    const attempts = () => [client.get('/api/libraries/contents-placement'), put(movies[0], true),
      client.post('/api/libraries/contents-placement/enable-passing').send({ libraryIds: movies })];
    for (const refused of [null, { ...ADMINISTRATOR, role: 'user' }, { ...ADMINISTRATOR, type: 'refresh' }, { ...ADMINISTRATOR, type: undefined },
      { ...ADMINISTRATOR, token_use: 'scoped' }]) {
      user = refused;
      for (const attempt of attempts()) await attempt.expect(403);
    }
    user = ADMINISTRATOR;
    for (const attempt of attempts()) await attempt.set('X-API-Key', 'invented').expect(403);
    expect(await auditRows()).toEqual([]);
  });

  test('refuses what is not a library or not an answer', async () => {
    for (const id of ['0', '01', '1.5', 'shelf', '2147483648']) await put(id, true).expect(400);
    for (const enabled of [undefined, null, 'true', 1]) await put(movies[0], enabled).expect(400);
    for (const libraryIds of [undefined, [], 'all', ['x'], [0], Array.from({ length: 201 }, (_, index) => index + 1)]) {
      await client.post('/api/libraries/contents-placement/enable-passing').send({ libraryIds }).expect(400);
    }
    await put(2147483647, true).expect(404);
    await put(2147483647, false).expect(404);
    expect(await auditRows()).toEqual([]);
  });
});

test('turning it on for the listed libraries takes those that pass at that moment, and no others', async () => {
  const listed = (await list()).filter(({ canEnable }) => canEnable).map(({ libraryId }) => libraryId);
  const [stays, stops] = listed, left = listed.slice(2);
  await setCounts(stops, 100, 50);
  const { body } = await client.post('/api/libraries/contents-placement/enable-passing').send({ libraryIds: [stays, stops, series[0], 2147483647, stays] }).expect(200);
  expect(body).toEqual({ enabled: [stays], skipped: [{ libraryId: stops, reason: 'not_reliable' }, { libraryId: series[0], reason: 'not_separable' },
    { libraryId: 2147483647, reason: 'not_found' }] });
  const switches = await switchesOf();
  expect([...switches].filter(([, { enabled_at: enabledAt }]) => enabledAt).map(([id]) => id)).toEqual([stays]);
  for (const id of left) expect(await stateOf(id)).toMatchObject({ state: 'off', canEnable: true });
  expect((await auditRows()).map(({ action, metadata }) => [action, metadata.library_id])).toEqual([['contents_placement_enabled', stays]]);
  // It is no standing order.
  await setCounts(stops, 100);
  expect(await stateOf(stops)).toMatchObject({ state: 'off', canEnable: true });
});

describe('while it is on', () => {
  const setThreshold = value => db.query('UPDATE library_policies SET auto_classify_threshold = $1', [value]);
  test.each([
    ['not_tested', 'the libraries changed', () => db.query("INSERT INTO libraries (name, external_id, media_type, is_active) VALUES ('Invented new', 'new', 'movie', true)"),
      () => db.query("DELETE FROM libraries WHERE external_id = 'new'")],
    ['not_tested', 'the formula changed', () => changeTest("formula_version = 'older'"), () => changeTest(`formula_version = '${VERSION}'`)],
    ['not_tested', 'an older report cannot be read', () => changeTest(`report = jsonb_set(report, '{version}', '"library_contents_self_check.v1"')`), restoreFresh],
    ['test_out_of_date', 'the test was confirmed more than a week ago', () => changeTest("checked_at = now() - INTERVAL '8 days'"), () => changeTest('checked_at = now()')],
    ['not_reliable', 'the last test was not good enough', () => setCounts(movies[0], 100, 60), restoreFresh],
    ['too_much_content', 'there are too many titles now', () => changeTest("status = 'not_possible', reason_code = 'too_much_content', report = NULL, evaluated_at = NULL"), restoreFresh],
    ['no_similar_titles', 'similar titles were not ready', () => changeTest(`report = jsonb_set(report, '{descriptions,status}', '"failed"')`), restoreFresh],
    ['descriptions_changed', 'another model is set up', () => db.query("UPDATE ai_provider_config SET embedding_ollama_model = 'other-embed' WHERE id = 1"),
      () => db.query('UPDATE ai_provider_config SET embedding_ollama_model = $1 WHERE id = 1', [MODEL.model])],
    ['descriptions_changed', 'the model was replaced', () => recordDescriptionRepresentation(db, { ...REPRESENTATION, digest: 'e'.repeat(64) }, CONFIG_KEY),
      () => recordDescriptionRepresentation(db, REPRESENTATION, CONFIG_KEY)],
    ['threshold_too_high', 'the threshold was raised', () => db.query("UPDATE confidence_settings SET setting_value = '100' WHERE setting_key = 'policy_auto_classify_threshold'"),
      () => db.query("UPDATE confidence_settings SET setting_value = '85' WHERE setting_key = 'policy_auto_classify_threshold'")],
    ['threshold_unknown', 'the policy lost its threshold', () => setThreshold(null), () => setThreshold(85)],
  ])('%s: it is not in use while %s, and is again afterwards without a click', async (reason, _name, start, end) => {
    const [id] = movies;
    await setCounts(id, 100);
    await turnOn(id);
    const before = (await switchesOf()).get(id);
    await start();
    expect(await stateOf(id)).toMatchObject({ enabled: true, state: 'not_in_use', notInUse: reason, canEnable: false, cannotEnable: reason });
    expect((await list()).find(({ libraryId }) => libraryId === id)).toMatchObject({ state: 'not_in_use', notInUse: reason });
    await end();
    expect(await stateOf(id)).toMatchObject({ state: 'in_use', notInUse: null });
    expect((await switchesOf()).get(id)).toEqual(before);
    expect(await auditRows()).toHaveLength(1);
  });
  async function restoreFresh() {
    await db.query('DELETE FROM library_contents_self_checks');
    await restoreTests();
    await setCounts(movies[0], 100);
  }

  test('a quiet installation stays in use: a test that found nothing new counts from its last confirmation', async () => {
    await turnOn(movies[0]);
    await changeTest("evaluated_at = now() - INTERVAL '40 days'");
    expect(await stateOf(movies[0])).toMatchObject({ state: 'in_use' });
  });

  test('a new version of the score needs one confirmation for each library', async () => {
    const [id, second] = movies;
    await turnOn(id); await turnOn(second);
    await db.query("UPDATE libraries SET contents_placement_confirmed_version = 'older' WHERE contents_placement_enabled_at IS NOT NULL");
    expect(await stateOf(id)).toMatchObject({ state: 'not_in_use', notInUse: 'confirm_again', canEnable: true });
    expect((await put(id, true).expect(200)).body).toMatchObject({ state: 'in_use' });
    expect((await auditRows()).map(({ metadata }) => metadata.library_id)).toEqual([id, second, id]);
    expect(await stateOf(second)).toMatchObject({ notInUse: 'confirm_again' });
  });

  test('a restored backup turns it off for every library, also for one that stays, and does not bring it back', async () => {
    await turnOn(movies[0]);
    const before = (await switchesOf()).get(movies[0]).updated_at;
    const transaction = await getPool().connect();
    try {
      await transaction.query('BEGIN');
      const { data: { libraries: saved } } = await readBackupConfiguration(transaction);
      expect(saved.filter(library => library.contents_placement_enabled_at).map(({ id }) => id)).toEqual([movies[0]]);
      await resetLibraryContentsForRestore(transaction);
      const { rows: [cleared] } = await transaction.query(`SELECT contents_placement_enabled_at AS enabled_at, contents_placement_confirmed_version AS version,
        updated_at FROM libraries WHERE id = $1`, [movies[0]]);
      expect(cleared).toEqual({ enabled_at: null, version: null, updated_at: before });

      // Once over the libraries that are still there and once as new ones.
      const own = saved.map(library => ({ ...library, media_server_id: null }));
      await restoreLibraries(transaction, [...own, ...own.map(library => ({ ...library, name: `${library.name} restored` }))]);
      const { rows: [counts] } = await transaction.query(`SELECT count(*)::integer AS libraries,
        count(*) FILTER (WHERE contents_placement_enabled_at IS NOT NULL OR contents_placement_confirmed_version IS NOT NULL)::integer AS enabled FROM libraries`);
      expect(counts).toEqual({ libraries: 12, enabled: 0 });
    } finally { await transaction.query('ROLLBACK'); transaction.release(); }
  });
});

describe('reading the state for a decision', () => {
  test('is a few short reads without the inventory, and one when nothing is on', async () => {
    const statements = [];
    const counting = { ...db, withTransaction: (callback, options) => db.withTransaction(transaction => callback({
      query: (sql, values) => { statements.push(sql); return transaction.query(sql, values); } }), options) };
    const options = { database: counting, logger: createMockLogger() };
    expect(await readContentsPlacementStates({ ...options, mediaType: 'movie', enabledOnly: true })).toEqual(new Map());
    expect(statements).toHaveLength(1);

    await turnOn(movies[1]);
    statements.length = 0;
    expect([...(await readContentsPlacementStates({ ...options, mediaType: 'movie', enabledOnly: true })).keys()]).toEqual([movies[1]]);
    expect(statements.length).toBeLessThanOrEqual(10);
    expect(statements.join('\n')).not.toMatch(/media_server_items|vector_cache|classification_history/);
    const all = await readContentsPlacementStates({ ...options, mediaType: 'movie' });
    expect([...all.keys()].sort((a, b) => a - b)).toEqual(movies);
    expect((await readContentsPlacementStates({ ...options, libraryIds: [String(movies[1])] })).get(movies[1])).toEqual(all.get(movies[1]));
    expect(await stateOf(movies[1])).toEqual(all.get(movies[1]));
  });

  test.each(['FROM libraries', 'library_contents_self_checks', 'ai_provider_config', 'inventory_description_representation_checkpoint', 'library_policies', 'library_tie_rules'])(
    'throws when %s cannot be read, so that nobody takes an unknown state for an answer', async (part) => {
      await turnOn(movies[0]);
      await expect(stateOf(movies[0], { database: failing(part) })).rejects.toThrow('invented outage');
    });

  test('throws when it is stopped and for a library that does not exist', async () => {
    await expect(stateOf(movies[0], { signal: AbortSignal.abort() })).rejects.toThrow();
    await expect(stateOf(2147483647)).rejects.toThrow('Library not found');
    await expect(stateOf('shelf')).rejects.toThrow(TypeError);
  });

  test('notes a change once', async () => {
    const logger = createMockLogger();
    await turnOn(movies[2]);
    await stateOf(movies[2], { logger });
    await changeTest("checked_at = now() - INTERVAL '8 days'");
    for (let count = 0; count < 3; count++) await stateOf(movies[2], { logger });
    await changeTest('checked_at = now()');
    for (let count = 0; count < 3; count++) await stateOf(movies[2], { logger });
    expect(logger.info.mock.calls.map(([, details]) => details)).toEqual([
      { libraryId: movies[2], state: 'not_in_use', reason: 'test_out_of_date' }, { libraryId: movies[2], state: 'in_use', reason: null }]);
  });
});

test('a waiting question stays as current as it was, and a change of the library’s settings still ends it', async () => {
  jest.spyOn(classificationService, 'routeToArr').mockResolvedValue({ attempted: true, routed: true });
  await db.query("INSERT INTO settings (key, value) VALUES ('require_all_confirmations', 'true') ON CONFLICT (key) DO UPDATE SET value = 'true'");
  try {
    const { classification_id: id } = await classificationService.classify(toRequestBody({ ...generated.titles[0], key: 'movie:9001', tmdbId: 9001 }));
    const answerOf = async () => (await client.get('/pending').expect(200)).body.items.find(item => String(item.id) === String(id)).policy_question_answer;
    const before = await answerOf();
    expect(before.freshness.status).toBe('current');
    const { rows: [saved] } = await db.query('SELECT * FROM classification_history WHERE id = $1', [id]);
    const named = before.candidate_destinations.map(({ library_id: libraryId }) => libraryId);
    const { libraryId } = (await list()).find(entry => entry.canEnable && named.includes(entry.libraryId));

    await turnOn(libraryId);
    expect(await answerOf()).toEqual(before);
    await setContentsPlacement(db, { libraryId, enabled: false, actorId: 1 });
    await setContentsPlacement(db, { libraryId, enabled: false, actorId: 1 });
    expect(await answerOf()).toEqual(before);
    expect((await db.query('SELECT * FROM classification_history WHERE id = $1', [id])).rows).toEqual([saved]);

    await db.query('UPDATE libraries SET priority = COALESCE(priority, 0) + 1');
    expect((await answerOf()).freshness.status).not.toBe('current');
  } finally { await db.query("UPDATE settings SET value = 'false' WHERE key = 'require_all_confirmations'"); }
});
