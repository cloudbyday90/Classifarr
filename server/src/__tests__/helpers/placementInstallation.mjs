/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { afterEach, beforeAll, beforeEach, expect, jest } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import express from 'express';
import pg from 'pg';
import request from 'supertest';
import * as embeddingClient from '../../services/localStudyEmbeddingClient.mjs';
import { runAbortableDatabaseRead } from '../../utils/databaseAbortableRead.mjs';
import { createDatabaseReadCanceller } from '../../utils/databaseReadCancellation.mjs';
import { EMBEDDING_CONFIG, MODEL, createModel, storeInstallation, toRequestBody } from '../fixtures/libraryContentsDatabase.mjs';
import { createIntegrationDatabaseModuleMock, getPool } from '../integration/setup.mjs';
import { createMockLogger } from './mockFactory.mjs';

/*
 * A generated installation that classifies real requests. Everything but the local model and the media managers is real:
 * the libraries, their test, the policies, the comparison, the queue and History.
 */

export const base = createIntegrationDatabaseModuleMock();
export const statements = [];
/** Notes everything that is sent to the database, except what opens and closes a transaction. */
const noted = client => new Proxy(client, { get: (target, name) => (name !== 'query' ? Reflect.get(target, name)
  : (sql, values) => { statements.push(sql.text ?? sql); return target.query(sql, values); }) });
const read = (callback, options) => runAbortableDatabaseRead({ connect: () => getPool().connect(), assertActive: () => {},
  cancelRead: createDatabaseReadCanceller({ createClient: () => new pg.Client({ ...getPool().options,
    connectionTimeoutMillis: 500, statement_timeout: 500, query_timeout: 750 }) }) }, client => callback(noted(client)), options);
export const db = { ...base, query: (sql, values) => { statements.push(sql.text ?? sql); return base.query(sql, values); },
  withTransaction: (callback, options) => (options?.readOnly ? read(callback, options) : base.withTransaction(client => callback(noted(client)))) };
jest.unstable_mockModule('../../config/database.mjs', () => ({ ...db, default: db }));
export let model;
jest.unstable_mockModule('../../services/localStudyEmbeddingClient.mjs', () => ({ ...embeddingClient, createLocalStudyEmbeddingClient: () => model.create() }));

const { errorHandler } = await import('../../middleware/errorHandler.mjs');
const { registerPendingRoutes } = await import('../../routes/classificationRoutePending.mjs');
const { clarificationService } = await import('../../services/clarificationService.mjs');
export const { classificationService } = await import('../../services/classification.mjs');
const { enablePassingContentsPlacement, readContentsPlacementStates } = await import('../../services/contentsPlacementSwitch.mjs');
const { recordDescriptionRepresentation } = await import('../../services/inventoryDescriptionRepresentationCheckpoint.mjs');
const { readContentsDecider, startContentsRequestScoring } = await import('../../services/libraryContentsRequestRuntime.mjs');
const { createSelfCheck } = await import('../../services/libraryContentsSelfCheck.mjs');

const VERSION = 'library_contents_score_v1';
export const admission = { tryAcquire: () => ({ allowed: true, release() {} }) };
export let logger, client;
let scoring;

export const poll = async (condition, what) => {
  for (let attempt = 0; attempt < 600; attempt++) {
    if (await condition()) return;
    await wait(25);
  }
  throw new Error(`waited too long for ${what}`);
};
export const rowOf = async id => (await base.query('SELECT * FROM classification_history WHERE id = $1', [id])).rows[0];
export const detailsOf = ({ metadata }) => metadata.classification_details;
export const scoreOf = async id => (await base.query('SELECT * FROM classification_contents_scores WHERE classification_id = $1', [id])).rows[0];
export const listWaiting = async () => (await client.get('/pending').expect(200)).body.items;
export const itemOf = async id => (await listWaiting()).find(item => String(item.id) === String(id));
/** Answers a question with one of the libraries that it offers. */
export const answer = async (id, libraryId) => {
  const { policy_question_answer: contract } = await itemOf(id);
  return client.post(`/pending/${id}/resolve`).send({ contract_version: contract.version, contract_fingerprint: contract.fingerprint,
    action_id: 'confirm_destination', destination_library_id: libraryId }).expect(200);
};
export const sentTo = () => classificationService.routeToArr.mock.calls.map(([, library]) => library.id);
export const classify = async (title, change = {}, context) => classificationService.classify({ ...toRequestBody(title), ...change }, context);
/** A task that this process has claimed, as the queue hands it over. */
export async function claimTask() {
  const { rows: [task] } = await base.query(`INSERT INTO task_queue (task_type, payload, status, claim_token, visible_at)
    VALUES ('classification', '{}', 'processing', $1, now() + INTERVAL '10 minutes') RETURNING *`, [randomUUID()]);
  return task;
}

/** A generated installation with its finished test. `requested` are titles that no library holds. */
export async function openInstallation({ titles, libraryIds }, { count, mediaTypes = ['movie'] }) {
  const requested = mediaTypes.flatMap(mediaType => titles.filter(title => title.mediaType === mediaType).slice(0, count));
  const held = titles.filter(title => !requested.includes(title));
  model = createModel(titles);
  const stored = await storeInstallation(base, { titles: held, libraryIds });
  await recordDescriptionRepresentation(base, { ...MODEL, dimensions: 24 }, JSON.stringify(embeddingClient.resolveLocalStudyEmbeddingConfig(EMBEDDING_CONFIG)));
  for (const mediaType of mediaTypes) {
    const { status } = await createSelfCheck(db, mediaType, { withAdmission: (callback, { signal }) => callback(signal) }).run();
    expect(['evaluated', 'unchanged']).toContain(status);
  }
  return { requested: requested.map(title => ({ ...title, own: title.libraryIds.map(id => stored.libraryIds[libraryIds.indexOf(id)]) })), libraryIds: stored.libraryIds };
}
export async function closeInstallation() {
  for (const table of ['media_server_items', 'libraries', 'media_server', 'inventory_description_vector_cache', 'library_contents_self_checks']) {
    await base.query(`DELETE FROM ${table}`); // sql-interpolation: the fixed list above
  }
}

export const turnOff = () => base.query('UPDATE libraries SET contents_placement_enabled_at = NULL, contents_placement_confirmed_version = NULL');
/** The switches as a database could hold them, whether or not the test of a library allows it. */
export const forceOn = libraryIds => base.query(`UPDATE libraries SET contents_placement_enabled_at = now(), contents_placement_confirmed_version = $2
  WHERE id = ANY($1::integer[])`, [libraryIds, VERSION]);
export const turnOn = async libraryIds => (await enablePassingContentsPlacement(db, { libraryIds, actorId: 1 })).changed;
/** A title that a library holds is never compared, and an earlier test can have put this one there. */
const NO_KNOWN_ID = { tmdb_id: 2_000_000_000, tvdb_id: null, imdb_id: null };
/** Waits until requests can be compared with what the libraries hold. */
export const warmUp = async (title, libraryIds) => {
  const states = await readContentsPlacementStates({ database: db, mediaType: title.mediaType, enabledOnly: true, logger });
  await poll(async () => (await readContentsDecider()({ request: { mediaType: title.mediaType, metadata: { ...toRequestBody(title), ...NO_KNOWN_ID, overview: '' } },
    candidates: libraryIds.map(libraryId => ({ libraryId, declared: null })), states, thresholds: new Map() }))?.unavailable === null, 'the snapshot');
};
/** Starts what compares requests with the libraries again, with a database of the caller. */
export async function restartScoring(database) {
  await scoring.stop();
  scoring = startContentsRequestScoring({ database, logger, admission });
}

/** For a whole test file: an operator, a threshold that one rule of a library can reach, and no request left from another test. */
export function usePlacementInstallation() {
  beforeAll(async () => {
    await base.query("INSERT INTO users (id, username, password_hash, role) VALUES (1, 'operator', 'invented', 'admin') ON CONFLICT DO NOTHING");
    await base.query(`INSERT INTO ai_provider_config (id, primary_provider, rag_enabled, embedding_provider_mode, embedding_ollama_host, embedding_ollama_port, embedding_ollama_model)
      VALUES (1, 'none', $1, $2, $3, $4, $5) ON CONFLICT (id) DO UPDATE SET primary_provider = 'none', rag_enabled = $1, embedding_provider_mode = $2,
        embedding_ollama_host = $3, embedding_ollama_port = $4, embedding_ollama_model = $5`, Object.values(EMBEDDING_CONFIG));
    // The rule in these tests makes a policy 80 sure, and the operator lets that be enough.
    await base.query("UPDATE confidence_settings SET setting_value = '70' WHERE setting_key = 'policy_auto_classify_threshold'");
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.user = { id: 1, username: 'operator', role: 'admin' }; next(); });
    registerPendingRoutes(app, { db, clarificationService, classificationService, logger: createMockLogger() });
    app.use(errorHandler);
    client = request(app);
  });
  beforeEach(() => {
    logger = createMockLogger();
    jest.spyOn(classificationService, 'routeToArr').mockResolvedValue({ attempted: true, routed: true });
    scoring = startContentsRequestScoring({ database: db, logger, admission });
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    await scoring.stop();
    for (const table of ['task_queue', 'classification_history', 'app_notifications', 'audit_log', 'classification_evidence', 'learned_corrections']) {
      await base.query(`DELETE FROM ${table}`); // sql-interpolation: the fixed list above
    }
    await base.query(`UPDATE libraries SET priority = 0, automatic_placement_resumed_at = NULL, contents_placement_enabled_at = NULL,
      contents_placement_confirmed_version = NULL`);
  });
}
