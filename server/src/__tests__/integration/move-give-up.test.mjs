/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
// Moves that did not finish, and giving them up. Real database, real temporary folders, fake Radarr/Sonarr and TMDB.
import { jest, beforeAll, beforeEach, afterEach, describe, expect, test } from '@jest/globals';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { ActionRow, ComponentType, EmbedBuilder } from 'discord.js';
import { createIntegrationDatabaseModuleMock, createIntegrationTestApp } from './setup.mjs';

const routeToArr = jest.fn();
jest.unstable_mockModule('../../config/database.mjs', () => createIntegrationDatabaseModuleMock());
jest.unstable_mockModule('../../services/classificationRoutingService.mjs', () => ({ routeToArr }));

const { default: db } = await import('../../config/database.mjs');
const { default: express } = await import('express');
const { registerCorrectionRoutes } = await import('../../routes/classificationRouteCorrections.mjs');
const { registerHistoryRoutes } = await import('../../routes/classificationRouteHistory.mjs');
const { registerMoveRoutes } = await import('../../routes/classificationRouteMoves.mjs');
const { registerPlacementRoutes } = await import('../../routes/classificationRoutePlacements.mjs');
const { requireReadWrite } = await import('../../middleware/apiKeyAuth.mjs');
const { FileOperationsService } = await import('../../services/fileOperationsService.mjs');
const { classificationOutcomeService } = await import('../../services/classificationOutcomeService.mjs');
const { createTitleMoveAdapter, reclassificationService, ReclassificationService } = await import('../../services/reclassificationService.mjs');
const { handleInteraction } = await import('../../services/discordInteractionHandler.mjs');
const { createTieredComponents } = await import('../../services/discordNotificationComponents.mjs');
const { createReclassificationMoveRepository, hasStoppedMove, hasUnfinishedMove } = await import('../../services/reclassificationMoveRepository.mjs');
const { classificationMoveRevision } = await import('../../services/reclassificationMoveContract.mjs');
const { ReclassificationBatchService } = await import('../../services/reclassificationBatchService.mjs');
const { createBatchCoordinator } = await import('../../services/reclassificationBatchCoordinator.mjs');

const logger = { info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() };
const router = express.Router();
registerHistoryRoutes(router, { db });
registerCorrectionRoutes(router, { db, reclassificationService, logger, requireReadWrite });
registerPlacementRoutes(router, { db, requireReadWrite });
registerMoveRoutes(router, { reclassificationService, requireReadWrite });
const app = createIntegrationTestApp({ basePath: '/api/classification', router,
  middleware: [(req, _res, next) => { req.user = { id: 1, username: 'signed-in-operator', role: 'admin' }; next(); }] });
const MOVES = '/api/classification/moves', messageId = '111111111111111111', NO_MOVE = '00000000-0000-4000-8000-000000000001';

const moves = createReclassificationMoveRepository(db);
const batches = new ReclassificationBatchService({ reclassificationService });
let libraries, temp, roots, remote, arr, adapter, moveFolder, tmdb, nextTmdbId = 940001;

beforeAll(async () => {
  libraries = {};
  for (const mediaType of ['movie', 'tv']) {
    libraries[mediaType] = (await db.query(`INSERT INTO libraries(name,external_id,media_type,is_active)
      VALUES($1,$1,$3,true),($2,$2,$3,true) RETURNING id,name,media_type`,
    [`Generated ${mediaType} A`, `Generated ${mediaType} B`, mediaType])).rows;
  }
});

beforeEach(async () => {
  jest.clearAllMocks();
  routeToArr.mockResolvedValue({ attempted: true, routed: true });
  temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'classifarr-give-up-')));
  roots = ['source', 'target'].map(name => path.join(temp, name).replaceAll('\\', '/'));
  await Promise.all(roots.map(root => fs.mkdir(root)));
  const read = jest.fn(async () => (remote ? { ...remote } : null));
  const put = async (_url, _key, _id, next, { qualityProfileId }) => Object.assign(remote, { path: next, qualityProfileId });
  arr = { getMovieByTmdbId: read, getMovieById: read, getSeriesByTvdbId: jest.fn(read), getSeriesById: read,
    validatePathInRootFolder: async () => ({ isValid: true }), updateMoviePath: jest.fn(put), updateSeriesPath: jest.fn(put) };
  tmdb = { getExternalIds: jest.fn(async () => ({})) };
  const fileService = new FileOperationsService({ db, logger });
  moveFolder = jest.fn((...args) => fileService.moveFolder(...args));
  adapter = createTitleMoveAdapter({
    database: { query: (sql, values) => (/(radarr|sonarr)_config/.test(sql)
      ? { rows: [{ id: 1, url: 'http://arr.invalid', api_key: 'synthetic' }] } : db.query(sql, values)) },
    mappings: { getLibraryMapping: async (id) => {
      const mediaType = ['movie', 'tv'].find(type => libraries[type].some(library => library.id === id));
      return { arr_config_id: 1, arr_type: mediaType === 'movie' ? 'radarr' : 'sonarr', quality_profile_id: 7,
        arr_root_folder_path: roots[libraries[mediaType].findIndex(library => library.id === id)] };
    } },
    files: { translatePath: async value => value, moveFolder }, radarr: arr, sonarr: arr, tmdb,
  });
  Object.assign(reclassificationService, { adapter, scan: jest.fn().mockResolvedValue({ success: true }) });
});

afterEach(async () => {
  jest.restoreAllMocks();
  for (const table of ['reclassification_move_operations', 'reclassification_batches', 'classification_history']) await db.query(`DELETE FROM ${table}`); // sql-interpolation: fixed table names
  await fs.rm(temp, { recursive: true, force: true });
});

const target = (mediaType = 'movie') => libraries[mediaType][1];
/** A title that Classifarr placed on its own, with two files in its folder. */
async function sentTitle({ mediaType = 'movie', routing = 'routed', tvdb = true } = {}) {
  const tmdbId = nextTmdbId++, tvdbId = tmdbId + 100_000, [source] = libraries[mediaType];
  const metadata = { title: `Generated title ${tmdbId}`, media_type: mediaType, tmdb_id: tmdbId, ...(tvdb && { tvdb_id: tvdbId }),
    ...(routing && { classification_details: { routing } }) };
  const { rows: [row] } = await db.query(`INSERT INTO classification_history
    (tmdb_id,media_type,title,year,library_id,library_name,method,status,discord_message_id,metadata)
    VALUES($1,$2,$3,2024,$4,$5,'policy_auto',$6,$7,$8::jsonb) RETURNING *`, [tmdbId, mediaType, metadata.title, source.id, source.name,
    routing ? 'routed' : 'completed', messageId, JSON.stringify(metadata)]);
  remote = { id: tmdbId, tmdbId, tvdbId, path: `${roots[0]}/item`, qualityProfileId: 1, hasFile: true, statistics: { episodeFileCount: 2 } };
  await fs.mkdir(remote.path);
  for (const name of ['first.txt', 'second.txt']) await fs.writeFile(`${remote.path}/${name}`, `synthetic content of ${name}`);
  return row;
}
const move = (row, library = target(row.media_type)) => request(app).post('/api/classification/reclassify')
  .send({ classification_id: row.id, target_library_id: library.id });
const correct = row => request(app).post('/api/classification/corrections')
  .send({ classification_id: row.id, corrected_library_id: target(row.media_type).id });
const giveUp = ({ id }) => request(app).post(`${MOVES}/${id}/give-up`);
const check = ({ id }) => request(app).post(`${MOVES}/${id}/check`);
const listed = async () => (await request(app).get(`${MOVES}/unfinished`).expect(200)).body;
const journal = async row => (await db.query('SELECT * FROM reclassification_move_operations WHERE classification_id=$1 ORDER BY created_at, id', [row.id])).rows;
const unfinished = async () => (await db.query("SELECT count(*)::integer AS n FROM reclassification_move_operations WHERE state <> 'completed'")).rows[0].n;
/** A service made after a restart knows only what the journal holds. */
async function recover() {
  await db.query('UPDATE reclassification_move_operations SET next_attempt_at=NOW()');
  return new ReclassificationService({ adapter, scan: jest.fn() }).recoverDue();
}
/** Every file with its contents and times, and every folder. */
async function listAll(folder = temp) {
  const entries = await fs.readdir(folder, { withFileTypes: true, recursive: true });
  return Promise.all(entries.map(entry => path.join(entry.parentPath, entry.name)).sort().map(async (name) => {
    const stats = await fs.stat(name);
    return [name, stats.mtimeMs, stats.ino, stats.isFile() ? await fs.readFile(name, 'utf8') : 'folder'];
  }));
}
const names = async root => (await fs.readdir(root, { recursive: true, withFileTypes: true })).filter(entry => entry.isFile()).map(entry => entry.name).sort();
async function decisions() {
  const answers = [];
  for (const table of ['classification_history', 'classification_corrections', 'classification_evidence', 'policy_authorized_outcome_source_event_receipts']) {
    answers.push((await db.query(`SELECT * FROM ${table} ORDER BY id`)).rows); // sql-interpolation: fixed table names
  }
  return answers;
}
const offline = () => arr.updateMoviePath.mockRejectedValueOnce(new Error('offline'));
const changeTitle = row => db.query("UPDATE classification_history SET metadata = metadata || '{\"generated_rerun\": true}' WHERE id=$1", [row.id]);

/** Each one leaves a move that did not finish, as the product leaves it. */
const STUCK = {
  'the copy broke off': async (row) => {
    moveFolder.mockImplementationOnce(async (from, to) => {
      await fs.mkdir(to);
      await fs.copyFile(`${from}/first.txt`, `${to}/first.txt`);
      return { success: false, stage: 'copy' };
    });
    expect((await move(row)).status).toBe(503);
    expect(await recover()).toEqual({ status: 'deferred' });
    return { state: 'needs_attention', reason: 'move_source_remains', observed: { oldFolder: 'present', newFolder: 'present', arr: 'old_folder' } };
  },
  'the old folder was not deleted': async (row) => {
    moveFolder.mockImplementationOnce(async (from, to) => { await fs.cp(from, to, { recursive: true }); return { success: true, warning: 'Source folder could not be deleted' }; });
    expect((await move(row)).status).toBe(409);
    return { state: 'needs_attention', reason: 'move_source_remains', observed: { oldFolder: 'present', newFolder: 'present', arr: 'old_folder' } };
  },
  'the new folder is missing': async (row) => {
    offline();
    expect((await move(row)).status).toBe(503);
    await fs.rm(`${roots[1]}/item`, { recursive: true });
    expect(await recover()).toEqual({ status: 'deferred' });
    return { state: 'needs_attention', reason: 'move_destination_missing', observed: { oldFolder: 'absent', newFolder: 'absent', arr: 'old_folder' } };
  },
  'Radarr cannot be reached': async (row) => {
    offline();
    expect((await move(row)).status).toBe(503);
    arr.getMovieById.mockRejectedValue(new Error('offline'));
    return { state: 'moving', reason: 'move_dependency_unavailable', observed: { oldFolder: 'absent', newFolder: 'present', arr: 'unknown' } };
  },
  'only the record is missing': async (row) => {
    jest.spyOn(classificationOutcomeService, 'recordOutcome').mockImplementationOnce((_id, _outcome, { client }) => client.query('SELECT 1/0'));
    expect((await move(row)).status).toBe(503);
    return { state: 'files_verified', reason: 'move_dependency_unavailable', observed: { oldFolder: 'absent', newFolder: 'present', arr: 'new_folder' } };
  },
  'the title changed': async (row) => {
    offline();
    expect((await move(row)).status).toBe(503);
    await changeTitle(row);
    expect(await recover()).toEqual({ status: 'deferred' });
    return { state: 'needs_attention', reason: 'move_classification_changed', observed: { oldFolder: 'absent', newFolder: 'present', arr: 'old_folder' } };
  },
  'the title was removed from History': async (row) => {
    offline();
    expect((await move(row)).status).toBe(503);
    await db.query('DELETE FROM classification_history WHERE id=$1', [row.id]);
    expect(await recover()).toEqual({ status: 'deferred' });
    return { state: 'needs_attention', reason: 'move_classification_changed', observed: { oldFolder: 'absent', newFolder: 'present', arr: 'old_folder' } };
  },
};
async function stuckMove(kind = 'Radarr cannot be reached', options) {
  const row = await sentTitle(options), left = await STUCK[kind](row);
  const [operation] = await journal(row);
  return { row, operation, left };
}
async function givenUpMove(kind, options) {
  const stuck = await stuckMove(kind, options);
  await giveUp(stuck.operation).expect(200);
  return stuck;
}

describe('giving a move up', () => {
  test.each(Object.keys(STUCK))('changes only the journal when %s', async (kind) => {
    const { row, operation, left } = await stuckMove(kind);
    expect(operation).toMatchObject({ state: left.state, reason_code: left.reason, plan: { recording: expect.anything() } });
    const before = { files: await listAll(), decisions: await decisions(), remote: { ...remote }, moved: moveFolder.mock.calls.length,
      written: arr.updateMoviePath.mock.calls.length };

    const { body } = await giveUp(operation).expect(200).expect('Cache-Control', 'no-store');
    expect(body).toEqual({ status: 'given_up', replayed: false, given_up: { at: expect.any(String), by: 'signed-in-operator',
      state_before: left.state, reason_before: left.reason, observed: left.observed } });
    expect({ files: await listAll(), decisions: await decisions(), remote: { ...remote }, moved: moveFolder.mock.calls.length,
      written: arr.updateMoviePath.mock.calls.length }).toEqual(before);

    const [closed, ...others] = await journal(row);
    expect(others).toEqual([]);
    const { recording: _recording, ...plan } = operation.plan;
    expect(closed).toMatchObject({ id: operation.id, state: 'completed', reason_code: 'move_given_up', completed_at: expect.any(Date) });
    expect(closed.plan).toEqual({ ...plan, givenUp: { version: 1, at: body.given_up.at, by: 'signed-in-operator', observed: left.observed,
      stateBefore: left.state, reasonBefore: left.reason, attempts: operation.attempts } });
    expect(await unfinished()).toBe(0);

    // Repeating it, checking it and background recovery change nothing any more.
    arr.getMovieById.mockClear();
    expect((await giveUp(operation).expect(200)).body).toEqual({ ...body, replayed: true });
    expect((await check(operation).expect(200)).body).toEqual({ status: 'given_up' });
    expect(await recover()).toEqual({ status: 'idle' });
    expect(arr.getMovieById).not.toHaveBeenCalled();
    expect(await listAll()).toEqual(before.files);
    expect((await journal(row))[0]).toMatchObject({ plan: closed.plan, completed_at: closed.completed_at });
  });

  test('is shown in History as given up, never as moved, and shows nothing else of the plan', async () => {
    const { row, operation } = await givenUpMove('only the record is missing');
    const { body } = await request(app).get(`/api/classification/history/${row.id}`).expect(200);
    expect(body.move_recovery).toMatchObject({ operationId: operation.id, state: 'given_up', reasonCode: 'move_given_up', nextAttemptAt: null,
      givenUp: { stateBefore: 'files_verified', observed: { oldFolder: 'absent', newFolder: 'present', arr: 'new_folder' } } });
    expect(JSON.stringify(body.move_recovery)).not.toMatch(/item|signed-in-operator|contentDigest/);
  });

  test('is refused while another connection holds the lock, once the move finished, before a check failed, and for an unknown move', async () => {
    const { row, operation } = await stuckMove(), holder = await db.pool.connect();
    try {
      await holder.query('SELECT pg_advisory_lock($1)', [db.DB_ADVISORY_LOCKS.RECLASSIFICATION_MOVE]);
      expect((await giveUp(operation).expect(409)).body.code).toBe('move_busy');
      expect(await journal(row)).toEqual([operation]);
      await holder.query('SELECT pg_advisory_unlock($1)', [db.DB_ADVISORY_LOCKS.RECLASSIFICATION_MOVE]);
    } finally { holder.release(); }
    await db.query('UPDATE reclassification_move_operations SET reason_code=NULL');
    expect((await giveUp(operation).expect(409)).body.code).toBe('move_busy');
    arr.getMovieById.mockImplementation(async () => ({ ...remote }));
    expect((await check(operation).expect(200)).body).toEqual({ status: 'completed' });
    const saved = await decisions();
    expect((await giveUp(operation).expect(409)).body.code).toBe('move_already_completed');
    expect(await journal(row)).toEqual([expect.objectContaining({ state: 'completed', reason_code: null })]);
    expect(await decisions()).toEqual(saved);
    await giveUp({ id: NO_MOVE }).expect(404);
    await giveUp({ id: 'x' }).expect(400);
  });

  test('wins over a check that was already running: nothing is recorded, and nothing says that it was moved', async () => {
    const { row, operation } = await stuckMove('only the record is missing');
    const before = await decisions(), { reconcile } = adapter;
    // The check lost its lock while it looked at the files.
    adapter.reconcile = async (...args) => { await reconcile(...args); await moves.giveUp(operation, { actor: 'another-operator', observed: {} }); };
    const response = await check(operation).expect(409);
    expect(response.body).toMatchObject({ code: 'move_given_up', record_only: false });
    await expect(moves.complete(operation)).rejects.toMatchObject({ code: 'move_given_up' });
    expect(await decisions()).toEqual(before);
    expect(await journal(row)).toEqual([expect.objectContaining({ state: 'completed', reason_code: 'move_given_up' })]);
  });

  test('comes second to a transaction that finishes the move', async () => {
    const { operation } = await stuckMove('only the record is missing');
    await moves.complete(operation);
    await expect(moves.giveUp(operation, { actor: 'operator', observed: {} })).rejects.toMatchObject({ code: 'move_already_completed' });
  });
});

describe('after a move was given up', () => {
  test.each(['Radarr cannot be reached', 'the title changed'])('the title can be corrected: %s', async (kind) => {
    const { row } = await givenUpMove(kind);
    await correct(row).expect(200);
    expect((await db.query('SELECT library_id, status FROM classification_history WHERE id=$1', [row.id])).rows).toEqual([{ library_id: target().id, status: 'corrected' }]);
    // The move did not do that, so repeating its request does not succeed.
    const { status, body } = await move(row);
    expect([status, body.error]).toEqual([400, expect.stringContaining('already assigned')]);
  });

  test('the title can be marked right', async () => {
    const { row, operation } = await stuckMove();
    const right = () => request(app).post(`/api/classification/automatic-placements/${row.id}/right`);
    expect((await right().expect(409)).body.code).toBe('move_in_progress');
    await giveUp(operation).expect(200);
    await right().expect(200);
  });

  test('the title can be moved like the first time, once the partial copy is gone', async () => {
    const { row, operation } = await givenUpMove('the copy broke off');
    expect((await move(row)).body).toMatchObject({ code: 'move_destination_exists', record_only: true });
    await fs.rm(`${roots[1]}/item`, { recursive: true });
    await move(row).expect(200);
    expect([await names(roots[0]), await names(roots[1])]).toEqual([[], ['first.txt', 'second.txt']]);
    expect(await journal(row)).toEqual([expect.objectContaining({ id: operation.id, reason_code: 'move_given_up' }),
      expect.objectContaining({ state: 'completed', reason_code: null })]);
    const { body } = await request(app).get(`/api/classification/history/${row.id}`);
    expect(body.move_recovery.state).toBe('completed');
  });

  test('another History row for the same Radarr item can be moved', async () => {
    const { row, operation } = await stuckMove('the copy broke off');
    const { rows: [again] } = await db.query(`INSERT INTO classification_history (tmdb_id,media_type,title,library_id,library_name,method,status,metadata)
      SELECT tmdb_id,media_type,title,library_id,library_name,method,status,metadata FROM classification_history WHERE id=$1 RETURNING *`, [row.id]);
    await fs.rm(`${roots[1]}/item`, { recursive: true });
    expect((await move(again)).body).toMatchObject({ code: 'move_reserved' });
    await giveUp(operation).expect(200);
    await move(again).expect(200);
  });

  test('a check that comes second starts no new move', async () => {
    const { row, operation } = await stuckMove('the copy broke off');
    await fs.rm(`${roots[1]}/item`, { recursive: true });
    const byId = jest.spyOn(reclassificationService.repository, 'byId');
    byId.mockImplementationOnce(async () => { await moves.giveUp(operation, { actor: 'operator', observed: {} }); return operation; });
    expect((await check(operation).expect(200)).body).toEqual({ status: 'given_up' });
    expect(await names(roots[0])).toEqual(['first.txt', 'second.txt']);
    expect(await journal(row)).toHaveLength(1);
  });

  test('its record stays while the title is in History and was not moved again', async () => {
    const age = () => db.query("UPDATE reclassification_move_operations SET created_at=created_at-INTERVAL '31 days', completed_at=completed_at-INTERVAL '31 days' WHERE state='completed'");
    const reasons = async () => (await db.query('SELECT reason_code FROM reclassification_move_operations ORDER BY created_at')).rows.map(row => row.reason_code);
    const { row } = await givenUpMove();
    await age(); await moves.prune();
    expect(await reasons()).toEqual(['move_given_up']);

    const plan = remoteId => ({ mediaType: 'movie', configId: 1, remoteId, originalLibraryId: row.library_id, targetLibraryId: target().id,
      localOldPath: `/generated/old/${remoteId}`, localNewPath: `/generated/new/${remoteId}`, classificationRevision: classificationMoveRevision(row) });
    await moves.reserve(row.id, target().id, 'operator', plan(1));
    await moves.prune();
    expect(await reasons()).toEqual([null]);
    await db.query("UPDATE reclassification_move_operations SET state='completed', completed_at=NOW()");
    await age(); await moves.prune();
    expect(await reasons()).toEqual([]);

    const last = await moves.reserve(row.id, target().id, 'operator', plan(2));
    await moves.giveUp(last, { actor: 'operator', observed: {} });
    await db.query('DELETE FROM classification_history WHERE id=$1', [row.id]);
    await moves.prune();
    expect(await reasons()).toEqual(['move_given_up']);
    await age(); await moves.prune();
    expect(await reasons()).toEqual([]);
  });
});

describe('Discord, for a title that was not sent, after its move was given up', () => {
  const interaction = extra => ({ isButton: () => false, isStringSelectMenu: () => false, user: { id: '333333333333333333', username: 'channel-member' },
    deferUpdate: jest.fn(), editReply: jest.fn(), followUp: jest.fn(), reply: jest.fn(), ...extra });
  const message = components => ({ id: messageId, embeds: [new EmbedBuilder().setTitle('Generated title')],
    components: components.map(entry => new ActionRow(entry.toJSON())), edit: jest.fn() });
  async function press(row, button) {
    await db.query(`INSERT INTO discord_notification_deliveries
      (classification_id,nonce,bot_user_id,channel_id,notification_kind,state,message_id,previous_status,desired_clarification_status)
      VALUES($1,$2,'444444444444444444','555555555555555555','confidence','delivered',$3,$4,'auto_route')`,
    [row.id, `cf_${String(row.id).padStart(22, '0')}`, messageId, row.status]);
    const click = interaction({ isButton: () => true, customId: `${button}_${row.id}`, message: message(createTieredComponents(row.id, [], { tier: 'auto' })) });
    await handleInteraction(click);
    return click;
  }
  const answers = {
    'Wrong library': async (row) => {
      const { editReply: { mock: { calls: [[{ components }]] } } } = await press(row, 'verify_no');
      const select = interaction({ isStringSelectMenu: () => true, componentType: ComponentType.StringSelect,
        customId: 'library_select', values: [`${row.id}_${target().id}`], message: message(components) });
      await handleInteraction(select);
      return select;
    },
    'Looks right': row => press(row, 'verify_yes'),
  };
  const cases = Object.keys(answers).flatMap(answer => ['the title changed', 'the copy broke off'].map(kind => [answer, kind]));
  const saved = async row => (await db.query('SELECT status FROM classification_history WHERE id=$1', [row.id])).rows[0].status;

  test.each(cases)('"%s" is recorded and sends nothing: %s', async (answer, kind) => {
    const { row } = await givenUpMove(kind, { routing: null });
    const click = await answers[answer](row);
    expect(await saved(row)).toBe(answer === 'Looks right' ? 'verified' : 'corrected');
    expect(routeToArr).not.toHaveBeenCalled();
    expect(click.editReply.mock.calls.at(-1)[0].embeds[0].data.fields.at(-1).value).toContain('Not sent. An earlier move of this title stopped');
  });

  test.each(Object.keys(answers))('"%s" is sent as usual once a later move finished', async (answer) => {
    const { row, operation } = await givenUpMove('the title changed', { routing: null });
    await db.query(`INSERT INTO reclassification_move_operations (id, classification_id, target_library_id, corrected_by, resource_key, plan, state, created_at, completed_at)
      SELECT gen_random_uuid(), classification_id, target_library_id, corrected_by, resource_key, plan - 'givenUp', 'completed', NOW() + INTERVAL '1 second', NOW()
      FROM reclassification_move_operations WHERE id=$1`, [operation.id]);
    await answers[answer](row);
    expect(routeToArr).toHaveBeenCalledTimes(1);
  });

  test('the protection does not make the title count as being moved', async () => {
    const { row } = await givenUpMove('the title changed', { routing: null });
    await db.withTransaction(async (client) => {
      expect(await hasUnfinishedMove(client, row.id)).toBe(false);
      expect(await hasStoppedMove(client, row.id)).toBe(true);
    });
  });
});

describe('a paused batch whose move was given up', () => {
  const tick = async () => {
    await db.query('UPDATE reclassification_batches SET next_attempt_at=NOW()');
    return createBatchCoordinator({ database: db, service: reclassificationService }).runOnce();
  };

  test('never counts the item as moved, and goes on when the item is skipped', async () => {
    const row = await sentTitle();
    offline();
    const batch = await batches.createBatch([{ classificationId: row.id, targetLibraryId: target().id }], { createdBy: 'operator' });
    const item = async () => (await batches.getBatchStatus(batch.id)).items[0];
    await batches.executeBatch(batch.id);
    expect(await tick()).toEqual({ status: 'failed' });
    const [operation] = await journal(row), failed = await item();
    await giveUp(operation).expect(200);
    expect(await item()).toEqual({ ...failed, move_recovery: expect.objectContaining({ operationId: operation.id, state: 'given_up' }) });
    expect((await batches.getBatchStatus(batch.id)).status).toBe('paused');

    await batches.retryItem(batch.id, failed.id);
    await batches.resumeBatch(batch.id);
    expect(await tick()).toEqual({ status: 'failed' });
    expect(await item()).toMatchObject({ status: 'failed', move_recovery: { state: 'given_up' },
      error_message: 'This move was given up, so this item cannot be finished. Skip it. To move the title after all, start a new move.' });
    expect((await batches.getBatchStatus(batch.id)).status).toBe('paused');
    expect((await journal(row))[0].plan.givenUp).toBeDefined();

    await batches.skipItem(batch.id, failed.id);
    await batches.resumeBatch(batch.id);
    await tick();
    expect(await batches.getBatchStatus(batch.id)).toMatchObject({ status: 'completed', progress: { completed: 0, skipped: 1 } });
  });
});

describe('the list of unfinished moves', () => {
  test('is empty without any, and no longer has a move that was given up', async () => {
    const empty = { version: 'unfinished_moves.v1', total: 0, items: [] };
    expect(await listed()).toEqual(empty);
    const { operation } = await stuckMove();
    expect((await listed()).total).toBe(1);
    await giveUp(operation).expect(200);
    expect(await listed()).toEqual(empty);
  });

  test('says which title, libraries and folders, and when it is checked again', async () => {
    const { row, operation } = await stuckMove();
    expect(await listed()).toEqual({ version: 'unfinished_moves.v1', total: 1, items: [{ id: operation.id, state: 'moving',
      reason_code: 'move_dependency_unavailable', attempts: operation.attempts, created_at: operation.created_at.toISOString(),
      updated_at: operation.updated_at.toISOString(), next_attempt_at: operation.next_attempt_at.toISOString(), classification_id: String(row.id),
      media_type: 'movie', title: row.title, year: 2024, source_library: 'Generated movie A', target_library: 'Generated movie B',
      old_folder: `${roots[0]}/item`, new_folder: `${roots[1]}/item` }] });
  });

  test('works with two Radarr instances, a deleted title and a deleted library, and has those that need attention first', async () => {
    const { rows: [gone] } = await db.query("INSERT INTO libraries(name,external_id,media_type,is_active) VALUES('Generated movie C','Generated movie C','movie',true) RETURNING id");
    const rows = [await sentTitle()];
    await fs.rm(remote.path, { recursive: true });
    rows.push(await sentTitle());
    const reserve = (row, configId, to) => moves.reserve(row.id, to, 'operator', { mediaType: 'movie', configId, remoteId: 7, originalLibraryId: row.library_id,
      targetLibraryId: to, oldPath: `/generated/${configId}/old`, newPath: `/generated/${configId}/new`, localOldPath: `/generated/${configId}/old`,
      localNewPath: `/generated/${configId}/new`, classificationRevision: classificationMoveRevision(row) });
    const [first, second] = [await reserve(rows[0], 1, target().id), await reserve(rows[1], 2, gone.id)];
    await moves.defer(first, 'move_dependency_unavailable', false);
    await moves.defer(second, 'move_library_changed', true);
    await db.query('DELETE FROM classification_history WHERE id=$1', [rows[1].id]);
    await db.query('DELETE FROM libraries WHERE id=$1', [gone.id]);
    expect((await listed()).items).toEqual([
      expect.objectContaining({ id: second.id, title: null, year: null, source_library: 'Generated movie A', target_library: null, next_attempt_at: null, old_folder: '/generated/2/old' }),
      expect.objectContaining({ id: first.id, title: rows[0].title, target_library: 'Generated movie B', old_folder: '/generated/1/old' })]);
    await giveUp(second).expect(200);
    expect((await listed()).items.map(({ id }) => id)).toEqual([first.id]);
  });

  test('gives 50 and says how many there are', async () => {
    await db.query(`INSERT INTO reclassification_move_operations (id, classification_id, target_library_id, corrected_by, resource_key, plan)
      SELECT gen_random_uuid(), 900000 + n, 1, 'operator', 'generated:' || n, '{"originalLibraryId": "not a number"}' FROM generate_series(1, 52) n`);
    const { total, items } = await listed();
    expect([total, items.length]).toEqual([52, 50]);
  });
});

describe('a TV show without a saved TVDB ID', () => {
  test('is moved with the ID from TMDB, and recovery does not ask again', async () => {
    const row = await sentTitle({ mediaType: 'tv', tvdb: false });
    tmdb.getExternalIds.mockResolvedValue({ id: row.tmdb_id, tvdb_id: remote.tvdbId });
    arr.updateSeriesPath.mockImplementationOnce(async (_url, _key, _id, next) => {
      Object.assign(remote, { path: next, qualityProfileId: 7 });
      throw new Error('lost response');
    });
    expect((await move(row)).status).toBe(503);
    expect((await journal(row))[0].plan).toMatchObject({ providerId: remote.tvdbId, providerIdSource: 'tmdb' });
    expect(tmdb.getExternalIds.mock.calls).toEqual([[row.tmdb_id, 'tv']]);
    const { rows: [title] } = await db.query('SELECT * FROM classification_history WHERE id=$1', [row.id]);
    expect(title).toEqual(row);

    expect(await recover()).toEqual({ status: 'completed' });
    expect(tmdb.getExternalIds).toHaveBeenCalledTimes(1);
    expect(moveFolder).toHaveBeenCalledTimes(1);
    expect(arr.updateSeriesPath).toHaveBeenCalledTimes(1);
    expect(await names(roots[1])).toEqual(['first.txt', 'second.txt']);
    const { rows: [moved] } = await db.query('SELECT library_id, metadata FROM classification_history WHERE id=$1', [row.id]);
    expect(moved.library_id).toBe(target('tv').id);
    expect(moved.metadata).not.toHaveProperty('tvdb_id');
  });

  test.each([['TMDB does not know it', {}, {}, 'move_identity_missing'], ['Sonarr has another show there', null, { tmdbId: 1 }, 'move_identity_unconfirmed'],
    ['Sonarr reports no TMDB ID', null, { tmdbId: undefined }, 'move_identity_unconfirmed']])(
    'stays where it is when %s, and can be recorded without moving', async (_name, answer, reported, code) => {
      const row = await sentTitle({ mediaType: 'tv', tvdb: false });
      tmdb.getExternalIds.mockResolvedValue(answer ?? { id: row.tmdb_id, tvdb_id: remote.tvdbId });
      Object.assign(remote, reported);
      const before = await listAll();
      expect((await move(row).expect(409)).body).toMatchObject({ code, record_only: true });
      expect(await journal(row)).toEqual([]);
      expect(await listAll()).toEqual(before);
      await correct(row).expect(200);
    });
});
