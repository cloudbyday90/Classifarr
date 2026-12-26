/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { readFile } from 'node:fs/promises';
import express from 'express';
import request from 'supertest';
import { GENERATED_SETUPS } from '../fixtures/generatedInstallations.mjs';
import { EMBEDDING_CONFIG, MODEL, insertItems, storeInstallation } from '../fixtures/libraryContentsDatabase.mjs';
import { createMockLogger } from '../helpers/mockFactory.mjs';
import { createIntegrationDatabaseModuleMock } from './setup.mjs';

jest.unstable_mockModule('../../config/database.mjs', () => createIntegrationDatabaseModuleMock());

const { default: db } = await import('../../config/database.mjs');
const { errorHandler } = await import('../../middleware/errorHandler.mjs');
const { createLibrariesRouter } = await import('../../routes/librariesRouteShared.mjs');
const { recordDescriptionRepresentation } = await import('../../services/inventoryDescriptionRepresentationCheckpoint.mjs');
const { createSelfCheck } = await import('../../services/libraryContentsSelfCheck.mjs');
const { readSelfCheckStatus } = await import('../../services/libraryContentsSelfCheckStatus.mjs');
const { readTieRules, setTieRule } = await import('../../services/libraryTieRules.mjs');
const { resolveLocalStudyEmbeddingConfig } = await import('../../services/localStudyEmbeddingClient.mjs');
const { MediaSyncLibraryStateService } = await import('../../services/mediaSyncLibraryStateService.mjs');

const PATH = '/api/libraries/tie-rules';
const ADMINISTRATOR = { id: 1, username: 'operator', role: 'admin', type: 'access' };
let user, client;

beforeAll(async () => {
  await db.query("INSERT INTO users (id, username, password_hash, role) VALUES (1, 'operator', 'invented', 'admin') ON CONFLICT DO NOTHING");
  const app = express();
  app.use(express.json());
  app.use('/api/libraries', createLibrariesRouter({ express, db, radarrService: {}, sonarrService: {}, mediaPatternAnalyzer: {}, libraryProfileService: {},
    mediaSyncService: {}, createLogger: createMockLogger, requireReadWrite: (_req, _res, next) => next(),
    authenticateTokenOrApiKey: (req, _res, next) => { req.user = user; if (req.get('x-api-key')) req.apiKey = { id: 5 }; next(); } }));
  app.use(errorHandler);
  client = request(app);
});
beforeEach(() => { user = ADMINISTRATOR; });
afterEach(async () => {
  for (const table of ['library_tie_rules', 'audit_log', 'library_contents_self_checks', 'media_server_items', 'inventory_description_vector_cache',
    'inventory_description_representation_checkpoint', 'library_policies', 'libraries', 'media_server']) {
    await db.query(`DELETE FROM ${table}`); // sql-interpolation: the fixed list above
  }
});

let nextLibrary = 0;
const addLibrary = async ({ mediaType = 'movie', active = true } = {}) => (await db.query(`INSERT INTO libraries (name, external_id, media_type, is_active)
  VALUES ($1, $1, $2, $3) RETURNING id`, [`Invented ${++nextLibrary}`, mediaType, active])).rows[0].id;
const addPair = async () => [await addLibrary(), await addLibrary()];
const put = body => client.put(PATH).send(body);
const readAudit = async () => (await db.query("SELECT user_id, action, metadata FROM audit_log WHERE action LIKE 'library_tie_rule_%' ORDER BY id")).rows;
const readPairs = async () => (await client.get(PATH).expect(200)).body.pairs;

describe('setting a rule for two libraries', () => {
  test('stores one rule for the pair, whatever order the two are sent in, and one entry in the audit log per change', async () => {
    const [a, b] = await addPair();
    const { body, headers } = await put({ libraryIds: [b, a], rule: 'by_request_quality', chosenLibraryId: b }).expect(200);
    expect(body).toEqual({ id: expect.any(String), libraryIds: [a, b], rule: 'by_request_quality', chosenLibraryId: b });
    expect(headers['cache-control']).toBe('no-store');
    expect((await put({ libraryIds: [a, b], rule: 'by_request_quality', chosenLibraryId: b }).expect(200)).body).toEqual(body);
    expect(await readTieRules(db)).toEqual([body]);

    expect((await put({ libraryIds: [a, b], rule: 'always', chosenLibraryId: a }).expect(200)).body).toEqual({ ...body, rule: 'always', chosenLibraryId: a });
    expect(await readTieRules(db)).toEqual([{ ...body, rule: 'always', chosenLibraryId: a }]);
    const entry = { tie_rule_id: body.id, library_ids: [a, b] };
    expect(await readAudit()).toEqual([
      { user_id: 1, action: 'library_tie_rule_set', metadata: { ...entry, rule: 'by_request_quality', chosen_library_id: b, previous: null } },
      { user_id: 1, action: 'library_tie_rule_set', metadata: { ...entry, rule: 'always', chosen_library_id: a,
        previous: { rule: 'by_request_quality', chosen_library_id: b } } },
    ]);
  });

  test('accepts the same rule from two administrators at once', async () => {
    const [a, b] = await addPair();
    const rule = { libraryIds: [a, b], rule: 'always', chosenLibraryId: b, actorId: 1 };
    const results = await Promise.all([setTieRule(db, rule), setTieRule(db, rule)]);
    expect(results.map(({ changed }) => changed).sort()).toEqual([false, true]);
    expect(await readTieRules(db)).toHaveLength(1);
    expect(await readAudit()).toHaveLength(1);
  });

  test('is refused for libraries that cannot be a pair, and changes nothing', async () => {
    const [a, b] = await addPair();
    const [series, inactive] = [await addLibrary({ mediaType: 'tv' }), await addLibrary({ active: false })];
    const valid = { libraryIds: [a, b], rule: 'always', chosenLibraryId: a };
    for (const change of [{ libraryIds: [a, a] }, { libraryIds: [a, series] }, { libraryIds: [a, inactive] }, { libraryIds: [a, 2_000_000_000] },
      { libraryIds: [a] }, { libraryIds: [a, b, series] }, { libraryIds: [a, 'text'] }, { libraryIds: [a, null] }, { libraryIds: a }, { libraryIds: undefined },
      { rule: 'sometimes' }, { rule: undefined }, { chosenLibraryId: series }, { chosenLibraryId: undefined }]) {
      const { body } = await put({ ...valid, ...change }).expect(400);
      expect(body.error).toEqual(expect.any(String));
    }
    await client.put(PATH).expect(400);
    expect(await readTieRules(db)).toEqual([]);
    expect(await readAudit()).toEqual([]);
  });

  test('is undone when the audit log cannot be written', async () => {
    const [a, b] = await addPair();
    const failing = { withTransaction: callback => db.withTransaction(transaction => callback({
      query: (sql, values) => (sql.includes('INSERT INTO audit_log') ? Promise.reject(new Error('audit failed')) : transaction.query(sql, values)) })) };
    await expect(setTieRule(failing, { libraryIds: [a, b], rule: 'always', chosenLibraryId: a, actorId: 1 })).rejects.toThrow('audit failed');
    expect(await readTieRules(db)).toEqual([]);
  });

  test('is only for an administrator who is signed in', async () => {
    const [a, b] = await addPair();
    const { tieRule: { id } } = await setTieRule(db, { libraryIds: [a, b], rule: 'always', chosenLibraryId: a, actorId: 1 });
    const calls = () => [client.get(PATH), put({ libraryIds: [a, b], rule: 'always', chosenLibraryId: b }), client.delete(`${PATH}/${id}`)];
    for (const call of calls()) await call.set('x-api-key', 'synthetic').expect(403);
    for (const other of [undefined, { ...ADMINISTRATOR, role: 'viewer' }, { ...ADMINISTRATOR, type: 'refresh' }]) {
      user = other;
      for (const call of calls()) await call.expect(403);
    }
    expect(await readTieRules(db)).toEqual([{ id, libraryIds: [a, b], rule: 'always', chosenLibraryId: a }]);
  });
});

describe('removing a rule', () => {
  test('is recorded once', async () => {
    const [a, b] = await addPair();
    const { body } = await put({ libraryIds: [a, b], rule: 'always', chosenLibraryId: a }).expect(200);
    expect((await client.delete(`${PATH}/${body.id}`).expect(200)).body).toEqual(body);
    await client.delete(`${PATH}/${body.id}`).expect(404);
    await client.delete(`${PATH}/7`).expect(400);
    expect(await readTieRules(db)).toEqual([]);
    expect((await readAudit()).map(({ action }) => action)).toEqual(['library_tie_rule_set', 'library_tie_rule_removed']);
  });

  test('happens by itself with either library, but not with the administrator who set it', async () => {
    const [a, b] = await addPair(), c = await addLibrary();
    const actorId = 2;
    await db.query("INSERT INTO users (id, username, password_hash, role) VALUES ($1, 'another-operator', 'invented', 'admin')", [actorId]);
    for (const [libraryIds, chosenLibraryId] of [[[a, b], a], [[b, c], c]]) await setTieRule(db, { libraryIds, rule: 'always', chosenLibraryId, actorId });
    await db.query('DELETE FROM audit_log');
    await db.query('DELETE FROM users WHERE id = $1', [actorId]);
    expect(await readTieRules(db)).toHaveLength(2);
    await db.query('DELETE FROM libraries WHERE id = $1', [a]);
    expect((await readTieRules(db)).map(({ libraryIds }) => libraryIds)).toEqual([[b, c]]);
    await db.query('DELETE FROM libraries WHERE id = $1', [c]);
    expect(await readTieRules(db)).toEqual([]);
  });
});

describe('with tested libraries', () => {
  const runTest = () => createSelfCheck(db, 'movie', { withAdmission: (callback, { signal }) => callback(signal) }).run();
  const status = async () => (await readSelfCheckStatus(db)).mediaTypes.find(({ mediaType }) => mediaType === 'movie');
  let libraryIds;

  beforeEach(async () => {
    await db.query(`INSERT INTO ai_provider_config(id,rag_enabled,embedding_provider_mode,embedding_ollama_host,embedding_ollama_port,embedding_ollama_model)
      VALUES(1,$1,$2,$3,$4,$5) ON CONFLICT(id) DO UPDATE SET rag_enabled=$1,embedding_provider_mode=$2,embedding_ollama_host=$3,embedding_ollama_port=$4,
      embedding_ollama_model=$5`, Object.values(EMBEDDING_CONFIG));
    // Four kinds of libraries, each divided over two at random.
    ({ libraryIds } = await storeInstallation(db, GENERATED_SETUPS.different_contents_each_halved(7)));
    await recordDescriptionRepresentation(db, { ...MODEL, dimensions: 24 }, JSON.stringify(resolveLocalStudyEmbeddingConfig(EMBEDDING_CONFIG)));
    expect(await runTest()).toEqual({ status: 'evaluated' });
  });

  test('lists the pairs that cannot be told apart, and every other pair that has a rule', async () => {
    const found = await readPairs();
    expect(found[0]).toEqual({ libraryIds: libraryIds.slice(0, 2), names: ['Invented library 1', 'Invented library 2'], mediaType: 'movie',
      notSeparable: true, pairLevel: 85, rule: null });
    expect(found.every(({ notSeparable, rule }) => notSeparable === true && rule === null)).toBe(true);
    const { report } = await status();
    expect(found.map(pair => pair.libraryIds)).toEqual(report.pairs.filter(({ separable }) => !separable).map(pair => pair.libraryIds));

    const [a, b, c] = libraryIds;
    const { body: tie } = await put({ libraryIds: [a, b], rule: 'by_request_quality', chosenLibraryId: b }).expect(200);
    const { body: unneeded } = await put({ libraryIds: [a, c], rule: 'always', chosenLibraryId: c }).expect(200);
    const ruled = await readPairs();
    expect(ruled).toHaveLength(found.length + 1);
    expect(ruled[0]).toEqual({ ...found[0], rule: { id: tie.id, rule: 'by_request_quality', chosenLibraryId: b } });
    expect(ruled.at(-1)).toEqual({ libraryIds: [a, c], names: ['Invented library 1', 'Invented library 3'], mediaType: 'movie', notSeparable: false,
      pairLevel: null, rule: { id: unneeded.id, rule: 'always', chosenLibraryId: c } });

    // Without a current test nobody knows whether a rule is needed.
    await db.query('UPDATE libraries SET is_active = false WHERE id = $1', [c]);
    expect((await readPairs()).map(({ libraryIds: ids, notSeparable, pairLevel }) => [ids, notSeparable, pairLevel])).toEqual([[[a, b], null, null], [[a, c], null, null]]);
  });

  test('a report from before pairs had levels waits for a new test, which starts by itself', async () => {
    await db.query(`UPDATE library_contents_self_checks SET next_check_at = now() + INTERVAL '1 day', input_fingerprint = repeat('0', 64),
      report = jsonb_set(report, '{version}', '"library_contents_self_check.v1"') - 'pairLevels'`);
    const migration = await readFile(new URL('../../../../database/migrations/20261227_130000_add_library_tie_rules.sql', import.meta.url), 'utf8');
    const [update] = /^UPDATE library_contents_self_checks[^;]+;/m.exec(migration);
    await db.query(update);
    expect(await status()).toMatchObject({ status: 'waiting', reason: 'formula_changed', report: null, testedAt: null });
    expect(await readPairs()).toEqual([]);

    expect(await runTest()).toEqual({ status: 'evaluated' });
    expect(await status()).toMatchObject({ status: 'complete', reason: null, report: { version: 'library_contents_self_check.v2',
      descriptions: { representation: { model: MODEL.model, digest: MODEL.digest, dimensions: 24 } } } });
    expect(await readPairs()).not.toEqual([]);
    // A test that has not finished yet keeps its own state.
    await db.query("UPDATE library_contents_self_checks SET status = 'waiting', reason_code = 'busy', next_check_at = now() + INTERVAL '1 hour'");
    await db.query(update);
    expect(await status()).toMatchObject({ status: 'waiting', reason: 'busy' });
  });
});

describe('looking a title up in the libraries', () => {
  const service = new MediaSyncLibraryStateService({ db, logger: createMockLogger() });

  test('names every library that holds it once, active ones first, and always in the same order', async () => {
    const [title, unknown] = GENERATED_SETUPS.same_contents_halves(3).titles;
    await db.query("INSERT INTO media_server (type, name, url, api_key) VALUES ('plex', 'Invented source', 'http://unused.invalid', 'invented')");
    const inactive = await addLibrary({ active: false }), [a, b] = await addPair();
    for (const libraryId of [b, inactive, a]) await insertItems(db, [{ title, libraryId }]);
    await db.query(`INSERT INTO media_server_items (library_id, media_type, tmdb_id, media_server_id, external_id, title)
      SELECT library_id, media_type, tmdb_id, media_server_id, 'second copy', 'Second copy' FROM media_server_items WHERE library_id = $1`, [a]);

    const found = await service.findExistingMedia(title.tmdbId, 'movie');
    const { rows } = await db.query('SELECT id, name FROM libraries');
    const nameOf = id => rows.find(library => library.id === id).name;
    expect(found).toMatchObject({ library_id: a, library_name: nameOf(a), title: `Invented ${title.key}`, tmdb_id: title.tmdbId });
    expect(found.libraries).toEqual([a, b, inactive].map(id => ({ library_id: id, library_name: nameOf(id) })));
    await expect(service.getLibraryContext(title.tmdbId, { media_type: 'movie' })).resolves.toMatchObject({ exists: true, library_id: a, library_name: nameOf(a) });

    await db.query('DELETE FROM media_server_items WHERE library_id = ANY($1::integer[])', [[a, b]]);
    expect(await service.findExistingMedia(title.tmdbId, 'movie')).toMatchObject({ library_id: inactive, libraries: [{ library_id: inactive }] });
    expect(await service.findExistingMedia(title.tmdbId, 'tv')).toBeNull();
    expect(await service.findExistingMedia(unknown.tmdbId, 'movie')).toBeNull();
  });
});
