/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
// The web app and Discord share one move action. Real database, real temporary folders, fake Radarr/Sonarr, no AI provider.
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
const { requireReadWrite } = await import('../../middleware/apiKeyAuth.mjs');
const { FileOperationsService } = await import('../../services/fileOperationsService.mjs');
const { classificationOutcomeService } = await import('../../services/classificationOutcomeService.mjs');
const { createTitleMoveAdapter, reclassificationService, ReclassificationService } =
  await import('../../services/reclassificationService.mjs');
const { handleInteraction } = await import('../../services/discordInteractionHandler.mjs');
const { createTieredComponents } = await import('../../services/discordNotificationComponents.mjs');
const { createReclassificationMoveRepository, hasUnfinishedMove } = await import('../../services/reclassificationMoveRepository.mjs');
const { classificationMoveRevision } = await import('../../services/reclassificationMoveContract.mjs');
const { ReclassificationBatchService } = await import('../../services/reclassificationBatchService.mjs');
const { createBatchCoordinator } = await import('../../services/reclassificationBatchCoordinator.mjs');

const logger = { info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() };
const router = express.Router();
registerCorrectionRoutes(router, { db, reclassificationService, logger, requireReadWrite });
const app = createIntegrationTestApp({ basePath: '/api/classification', router,
  middleware: [(req, _res, next) => { req.user = { id: 1, username: 'signed-in-operator', role: 'admin' }; next(); }] });

const messageId = '111111111111111111';
const fakeConfig = { id: 1, url: 'http://arr.invalid', api_key: 'synthetic' };
let libraries, temp, roots, remote, arr, adapter, nextTmdbId = 930001;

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
  temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'classifarr-title-move-')));
  roots = ['source', 'target'].map(name => path.join(temp, name).replaceAll('\\', '/'));
  await Promise.all(roots.map(root => fs.mkdir(root)));
  const read = async () => (remote ? { ...remote } : null);
  const put = async (_url, _key, _id, next, { qualityProfileId }) => Object.assign(remote, { path: next, qualityProfileId });
  arr = { getMovieByTmdbId: read, getMovieById: read, getSeriesByTvdbId: read, getSeriesById: read,
    validatePathInRootFolder: async () => ({ isValid: true }), updateMoviePath: jest.fn(put), updateSeriesPath: jest.fn(put) };
  const fileService = new FileOperationsService({ db, logger });
  adapter = createTitleMoveAdapter({
    database: { query: (sql, values) => (/(radarr|sonarr)_config/.test(sql) ? { rows: [fakeConfig] } : db.query(sql, values)) },
    mappings: { getLibraryMapping: async id => {
      const mediaType = ['movie', 'tv'].find(type => libraries[type].some(library => library.id === id));
      return { arr_config_id: 1, arr_type: mediaType === 'movie' ? 'radarr' : 'sonarr', quality_profile_id: 7,
        arr_root_folder_path: roots[libraries[mediaType].findIndex(library => library.id === id)] };
    } },
    files: { translatePath: async value => value, moveFolder: jest.fn((...args) => fileService.moveFolder(...args)) },
    radarr: arr, sonarr: arr,
  });
  Object.assign(reclassificationService, { adapter, scan: jest.fn().mockResolvedValue({ success: true }) });
});

afterEach(async () => {
  jest.restoreAllMocks();
  await db.query('DELETE FROM reclassification_move_operations');
  await db.query('DELETE FROM reclassification_batches');
  await fs.rm(temp, { recursive: true, force: true });
});


/** A title that Classifarr sent to Radarr/Sonarr, with a file in its folder unless `files` says otherwise. */
async function sentTitle({ mediaType = 'movie', files = 'present', routing = 'routed' } = {}) {
  const tmdbId = nextTmdbId++, tvdbId = tmdbId + 100_000, [source] = libraries[mediaType];
  const metadata = { title: `Generated title ${tmdbId}`, media_type: mediaType, tmdb_id: tmdbId, tvdb_id: tvdbId,
    ...(routing ? { classification_details: { routing } } : {}) };
  const { rows: [row] } = await db.query(`INSERT INTO classification_history
    (tmdb_id,media_type,title,library_id,library_name,method,status,discord_message_id,metadata)
    VALUES($1,$2,$3,$4,$5,'policy_auto',$6,$7,$8::jsonb) RETURNING *`, [tmdbId, mediaType, metadata.title, source.id, source.name,
    routing ? 'routed' : 'completed', messageId, JSON.stringify(metadata)]);
  const hasFile = files === 'present';
  remote = { id: tmdbId, tmdbId, tvdbId, path: `${roots[0]}/item`, qualityProfileId: 1,
    ...(mediaType === 'movie' ? { hasFile } : { statistics: { episodeFileCount: hasFile ? 1 : 0 } }) };
  if (files !== 'absent') await fs.mkdir(remote.path);
  if (hasFile) await fs.writeFile(`${remote.path}/synthetic.txt`, 'synthetic content');
  return row;
}
const target = (mediaType = 'movie') => libraries[mediaType][1];
const move = (row, body = {}) => request(app).post('/api/classification/reclassify')
  .send({ classification_id: row.id, target_library_id: target(row.media_type).id, ...body });
const journal = async row => (await db.query('SELECT * FROM reclassification_move_operations WHERE classification_id=$1', [row.id])).rows;
const listFiles = async root => (await fs.readdir(root, { recursive: true, withFileTypes: true }))
  .filter(entry => entry.isFile()).map(entry => entry.name);
const correct = (row, library = target(row.media_type)) => request(app).post('/api/classification/corrections')
  .send({ classification_id: row.id, corrected_library_id: library.id });
const moves = createReclassificationMoveRepository(db);
/** Resolves when a session waits for a lock, so that the order in a test does not depend on time. */
async function someoneWaits(count = 1) {
  for (const deadline = Date.now() + 30_000; Date.now() < deadline;) {
    const { rows } = await db.query(`SELECT count(*)::integer AS waiting FROM pg_stat_activity
      WHERE datname = current_database() AND wait_event_type = 'Lock'`);
    if (rows[0].waiting >= count) return;
    await new Promise(resolve => { setTimeout(resolve, 10); });
  }
  throw new Error('Nothing waited for a lock');
}
/** A service made after a restart knows only what the journal holds. */
async function recover() {
  await db.query('UPDATE reclassification_move_operations SET next_attempt_at=NOW()');
  return new ReclassificationService({ adapter, scan: jest.fn() }).recoverDue();
}

async function recorded(row) {
  const [history, corrections, memory, receipts] = await Promise.all([
    db.query('SELECT library_id, library_name, status, metadata FROM classification_history WHERE id=$1', [row.id]),
    db.query('SELECT original_library_id, corrected_library_id, corrected_by FROM classification_corrections WHERE classification_id=$1', [row.id]),
    db.query("SELECT library_id FROM classification_evidence WHERE tmdb_id=$1 AND status='active'", [row.tmdb_id]),
    db.query('SELECT destination_library_id FROM policy_authorized_outcome_source_event_receipts WHERE classification_id=$1', [row.id]),
  ]);
  // The operator's path saves this ID as text, the Discord path as a number.
  const { type, source, actor, final_library_id: library } = history.rows[0].metadata.classification_details?.outcome_link ?? {};
  return { library: history.rows[0].library_id, name: history.rows[0].library_name, status: history.rows[0].status,
    corrections: corrections.rows, outcome: type ? { type, source, actor, library: Number(library) } : null,
    memory: memory.rows.map(entry => entry.library_id), receipts: receipts.rows.length };
}
const operatorRecord = row => {
  const [from, to] = libraries[row.media_type];
  return { library: to.id, name: to.name, status: 'reclassified',
    corrections: [{ original_library_id: from.id, corrected_library_id: to.id, corrected_by: 'signed-in-operator' }],
    outcome: { type: 'corrected', source: 'api_correction', actor: 'signed-in-operator', library: to.id },
    memory: [to.id], receipts: 1 };
};
const nothingRecorded = row => ({ library: row.library_id, name: row.library_name, status: row.status,
  corrections: [], outcome: null, memory: [], receipts: 0 });

describe('a move from the web app', () => {
  test('moves the files and leaves what a correction leaves, once, also when the request is repeated', async () => {
    const row = await sentTitle();
    const response = await move(row, { corrected_by: 'someone else' });
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ success: true, details: { newPath: `${roots[1]}/item` } });
    expect(await listFiles(roots[0])).toEqual([]);
    expect(await listFiles(roots[1])).toEqual(['synthetic.txt']);
    expect(await recorded(row)).toEqual(operatorRecord(row));

    expect((await move(row)).status).toBe(200);
    expect(await recorded(row)).toEqual(operatorRecord(row));
    expect(arr.updateMoviePath).toHaveBeenCalledTimes(1);
    expect(await journal(row)).toHaveLength(1);
  });

  test('a repeated request does not hide that the title changed again after the move', async () => {
    const row = await sentTitle();
    await move(row);
    await db.query("UPDATE classification_history SET status='verified' WHERE id=$1", [row.id]);
    const response = await move(row);
    expect(response.status).toBe(400);
    expect(response.body.error).toContain('already assigned');
  });

  test('a failed recording records nothing, keeps the journal, and recovery records everything once without a request', async () => {
    const row = await sentTitle();
    jest.spyOn(classificationOutcomeService, 'recordOutcome')
      .mockImplementationOnce((_id, _outcome, { client }) => client.query('SELECT 1/0'));
    const response = await move(row);
    expect(response.status).toBe(503);
    expect(response.body).toMatchObject({ code: 'move_dependency_unavailable', message: expect.stringContaining('Scheduled recovery') });
    expect(response.body).not.toHaveProperty('record_only');
    expect(await recorded(row)).toEqual(nothingRecorded(row));
    expect(await journal(row)).toEqual([expect.objectContaining({ state: 'files_verified' })]);
    expect(await listFiles(roots[1])).toEqual(['synthetic.txt']);

    expect(await recover()).toEqual({ status: 'completed' });
    expect(await recorded(row)).toEqual(operatorRecord(row));
    expect(await recover()).toEqual({ status: 'idle' });
    expect(await recorded(row)).toEqual(operatorRecord(row));
  });

  test('a memory that is no longer allowed does not keep a finished move from being recorded', async () => {
    const row = await sentTitle();
    arr.updateMoviePath.mockRejectedValueOnce(new Error('offline'));
    expect((await move(row)).status).toBe(503);
    await db.query("UPDATE reclassification_move_operations SET plan = jsonb_set(plan, '{recording,authorization,authenticated}', 'false')");
    expect(await recover()).toEqual({ status: 'completed' });
    expect(await recorded(row)).toEqual({ ...operatorRecord(row), memory: [], receipts: 0 });
  });

  test('a move that cannot start records nothing, and the correction can then be recorded without moving', async () => {
    const row = await sentTitle();
    remote = null;
    const response = await move(row);
    expect(response.status).toBe(409);
    expect(response.body).toEqual({ error: expect.any(String), code: 'move_remote_missing',
      message: expect.stringContaining('not found'), record_only: true });
    expect(await journal(row)).toEqual([]);
    expect(await recorded(row)).toEqual(nothingRecorded(row));

    const correction = await request(app).post('/api/classification/corrections')
      .send({ classification_id: row.id, corrected_library_id: target().id });
    expect(correction.status).toBe(200);
    expect(await recorded(row)).toEqual({ ...operatorRecord(row), status: 'corrected' });
    expect(await listFiles(roots[0])).toEqual(['synthetic.txt']);
  });
});

describe('a title that Radarr/Sonarr has not downloaded yet', () => {
  test.each([['movie', 'absent'], ['movie', 'empty'], ['tv', 'absent'], ['tv', 'empty']])(
    'gives a %s with an %s folder its new path and records the move', async (mediaType, files) => {
      const row = await sentTitle({ mediaType, files });
      expect((await move(row)).status).toBe(200);
      const update = mediaType === 'movie' ? arr.updateMoviePath : arr.updateSeriesPath;
      expect(update).toHaveBeenCalledTimes(1);
      expect(update.mock.calls[0].slice(2)).toEqual([remote.id, `${roots[1]}/item`, expect.objectContaining({ moveFiles: false })]);
      expect(remote).toMatchObject({ path: `${roots[1]}/item`, qualityProfileId: 7 });
      // An empty folder stays: Classifarr removes nothing here.
      expect(await fs.readdir(roots[0])).toEqual(files === 'empty' ? ['item'] : []);
      expect(await recorded(row)).toEqual(operatorRecord(row));
      expect(reclassificationService.scan).not.toHaveBeenCalled();
    });

  test.each([['reports files', { hasFile: true }], ['does not say', { hasFile: undefined }]])(
    'refuses when Classifarr sees no files but Radarr %s', async (_name, answer) => {
      const row = await sentTitle({ files: 'absent' });
      Object.assign(remote, answer);
      const response = await move(row);
      expect(response.status).toBe(409);
      expect(response.body).toMatchObject({ code: 'move_files_unreachable', record_only: true });
      expect(arr.updateMoviePath).not.toHaveBeenCalled();
      expect(await journal(row)).toEqual([]);
      expect(await recorded(row)).toEqual(nothingRecorded(row));
    });

  test('a lost answer after the change is recovered without changing Radarr again', async () => {
    const row = await sentTitle({ files: 'absent' });
    arr.updateMoviePath.mockImplementationOnce(async (_url, _key, _id, next) => {
      Object.assign(remote, { path: next, qualityProfileId: 7 });
      throw new Error('lost response');
    });
    expect((await move(row)).status).toBe(503);
    // The download that arrives at the new path in the meantime is the title's own.
    await fs.mkdir(remote.path);
    await fs.writeFile(`${remote.path}/downloaded.txt`, 'synthetic content');
    remote.hasFile = true;
    expect(await recover()).toEqual({ status: 'completed' });
    expect(arr.updateMoviePath).toHaveBeenCalledTimes(1);
    expect(await recorded(row)).toEqual(operatorRecord(row));
  });

  test('files that arrive before the change stop the move, and the same request then moves them too', async () => {
    const row = await sentTitle({ files: 'absent' });
    arr.updateMoviePath.mockRejectedValueOnce(new Error('offline'));
    expect((await move(row)).status).toBe(503);
    await fs.mkdir(remote.path);
    await fs.writeFile(`${remote.path}/downloaded.txt`, 'synthetic content');
    remote.hasFile = true;

    expect(await recover()).toEqual({ status: 'deferred' });
    const [stopped] = await journal(row);
    expect(stopped).toMatchObject({ state: 'needs_attention', reason_code: 'move_files_arrived' });
    expect(remote.path).toBe(`${roots[0]}/item`);
    expect(await recorded(row)).toEqual(nothingRecorded(row));

    expect((await move(row)).status).toBe(200);
    expect(await listFiles(roots[0])).toEqual([]);
    expect(await listFiles(roots[1])).toEqual(['downloaded.txt']);
    expect(await journal(row)).toEqual([expect.objectContaining({ id: stopped.id, state: 'completed' })]);
    expect(await recorded(row)).toEqual(operatorRecord(row));
  });

  test('a download that lands in the old folder during the change is reported and never removed', async () => {
    const row = await sentTitle({ files: 'empty' });
    const oldFolder = remote.path;
    arr.updateMoviePath.mockImplementationOnce(async (_url, _key, _id, next) => {
      Object.assign(remote, { path: next, qualityProfileId: 7 });
      await fs.writeFile(`${oldFolder}/late.txt`, 'synthetic content');
    });
    const response = await move(row);
    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ code: 'move_files_left_behind', record_only: false });
    expect(await listFiles(roots[0])).toEqual(['late.txt']);
    expect(await recorded(row)).toEqual(nothingRecorded(row));

    await fs.rename(oldFolder, `${roots[1]}/item`);
    expect((await move(row)).status).toBe(200);
    expect(arr.updateMoviePath).toHaveBeenCalledTimes(1);
    expect(await recorded(row)).toEqual(operatorRecord(row));
  });
});

async function chooseLibrary(row) {
  await db.query(`INSERT INTO discord_notification_deliveries
    (classification_id,nonce,bot_user_id,channel_id,notification_kind,state,message_id,previous_status,desired_clarification_status)
    VALUES($1,$2,'444444444444444444','555555555555555555','confidence','delivered',$3,$4,'auto_route')`,
  [row.id, `cf_${String(row.id).padStart(22, '0')}`, messageId, row.status]);
  const interaction = extra => ({ isButton: () => false, isStringSelectMenu: () => false,
    user: { id: '333333333333333333', username: 'channel-member' },
    deferUpdate: jest.fn(), editReply: jest.fn(), followUp: jest.fn(), reply: jest.fn(), ...extra });
  const message = components => ({ id: messageId, embeds: [new EmbedBuilder().setTitle('Generated title')],
    components: components.map(entry => new ActionRow(entry.toJSON())), edit: jest.fn() });
  const button = interaction({ isButton: () => true, customId: `verify_no_${row.id}`,
    message: message(createTieredComponents(row.id, [], { tier: 'auto' })) });
  await handleInteraction(button);
  const [{ components }] = button.editReply.mock.calls[0];
  const select = interaction({ isStringSelectMenu: () => true, componentType: ComponentType.StringSelect,
    customId: 'library_select', values: [`${row.id}_${target().id}`], message: message(components) });
  await handleInteraction(select);
  return select;
}

const discordRecord = (row, actor = 'discord:channel-member') => ({ ...operatorRecord(row), memory: [], receipts: 0,
  corrections: [{ ...operatorRecord(row).corrections[0], corrected_by: actor }],
  outcome: { ...operatorRecord(row).outcome, source: 'discord_correction', actor } });
const shown = click => click.editReply.mock.calls.map(([{ components, embeds }]) =>
  ({ components, result: embeds[0].data.fields.at(-1).value }));

describe('"Wrong library" in Discord', () => {

  test('moves a title that was sent, without sending it again and without a memory', async () => {
    const row = await sentTitle();
    const click = await chooseLibrary(row);
    expect(shown(click)).toEqual([{ components: [], result: `Moved to ${target().name} and recorded.` }]);
    expect(await listFiles(roots[1])).toEqual(['synthetic.txt']);
    expect(await recorded(row)).toEqual(discordRecord(row));
    expect(routeToArr).not.toHaveBeenCalled();
  });

  test('a move that cannot start records nothing and says where to record it', async () => {
    const row = await sentTitle();
    remote = null;
    const click = await chooseLibrary(row);
    expect(click.editReply).not.toHaveBeenCalled();
    expect(click.followUp).toHaveBeenCalledWith({ ephemeral: true, content: expect.stringMatching(
      /^Couldn't move it: The item was not found .+\. Open Classifarr to record it without moving\.$/) });
    expect(await recorded(row)).toEqual(nothingRecorded(row));
    expect(routeToArr).not.toHaveBeenCalled();
  });

  test('an unfinished move is finished in the background, still without a memory', async () => {
    const row = await sentTitle();
    arr.updateMoviePath.mockRejectedValueOnce(new Error('offline'));
    const click = await chooseLibrary(row);
    expect(shown(click)).toEqual([{ components: [], result: 'The move is being finished.' }]);
    expect(await recorded(row)).toEqual(nothingRecorded(row));
    expect(await recover()).toEqual({ status: 'completed' });
    expect(await recorded(row)).toEqual(discordRecord(row));
  });

  test('a title that was never sent is corrected and sent, not moved', async () => {
    const row = await sentTitle({ routing: null });
    const click = await chooseLibrary(row);
    expect(click.editReply).toHaveBeenCalledTimes(1);
    expect(routeToArr).toHaveBeenCalledTimes(1);
    expect(arr.updateMoviePath).not.toHaveBeenCalled();
    expect(await journal(row)).toEqual([]);
    expect((await recorded(row)).corrections).toEqual([expect.objectContaining({ corrected_by: 'channel-member' })]);
  });
});

describe('a decision while a move of the title is unfinished', () => {
  const inProgress = { error: 'A move of this title is not finished. Finish it or give it up in Command Center under Unfinished moves.', code: 'move_in_progress',
    message: 'A move of this title is not finished. Finish it or give it up in Command Center under Unfinished moves.', record_only: false };
  const planFor = row => adapter.prepare(row, target().id);


  async function inTransaction(work) {
    const client = await db.pool.connect();
    await client.query('BEGIN');
    try { await work(client); } finally { await client.query('ROLLBACK'); client.release(); }
  }

  test.each(['moving', 'files_verified', 'needs_attention'])('a correction is refused in state %s and accepted once the move is done', async state => {
    const row = await sentTitle();
    arr.updateMoviePath.mockRejectedValueOnce(new Error('offline'));
    expect((await move(row)).status).toBe(503);
    await db.query('UPDATE reclassification_move_operations SET state=$1', [state]);
    const response = await correct(row);
    expect([response.status, response.body]).toEqual([409, inProgress]);
    expect(await recorded(row)).toEqual(nothingRecorded(row));

    // The refusal left the move intact.
    expect((await move(row)).status).toBe(200);
    expect(await recorded(row)).toEqual(operatorRecord(row));
    expect((await correct(row, libraries.movie[0])).status).toBe(200);
    expect(await recorded(row)).toMatchObject({ library: libraries.movie[0].id, status: 'corrected' });
  });

  test.each(['move_mapping_changed', 'move_files_left_behind', null])('a move that needs attention because of %s still refuses every correction', async reason => {
    const row = await sentTitle({ routing: null });
    arr.updateMoviePath.mockRejectedValueOnce(new Error('offline'));
    expect((await move(row)).status).toBe(503);
    await db.query("UPDATE reclassification_move_operations SET state='needs_attention', reason_code=$1", [reason]);
    const response = await correct(row);
    expect([response.status, response.body]).toEqual([409, inProgress]);
    const other = await move(row, { target_library_id: libraries.movie[0].id });
    expect([other.status, other.body]).toEqual([409, expect.objectContaining({ code: 'move_target_conflict', record_only: false })]);
    expect((await chooseLibrary(row)).followUp).toHaveBeenCalledWith({ content: inProgress.message, ephemeral: true });
    expect(await recorded(row)).toEqual(nothingRecorded(row));
  });

  test('a Discord correction that moves nothing is refused as well', async () => {
    const row = await sentTitle({ routing: null });
    arr.updateMoviePath.mockRejectedValueOnce(new Error('offline'));
    expect((await move(row)).status).toBe(503);
    const click = await chooseLibrary(row);
    expect(click.followUp).toHaveBeenCalledWith({ content: inProgress.message, ephemeral: true });
    expect(click.editReply).not.toHaveBeenCalled();
    expect(routeToArr).not.toHaveBeenCalled();
    expect(await recorded(row)).toEqual(nothingRecorded(row));
    expect(await recover()).toEqual({ status: 'completed' });
  });

  test('a move of another title does not matter, and an unknown or invalid ID answers as before', async () => {
    const moving = await sentTitle();
    arr.updateMoviePath.mockRejectedValueOnce(new Error('offline'));
    await move(moving);
    const other = await sentTitle();
    expect((await correct(other)).status).toBe(200);
    expect((await correct({ id: 987654321, media_type: 'movie' })).status).toBe(404);
    expect((await correct({ id: '1x', media_type: 'movie' })).status).toBe(400);
  });

  test('a correction saved after the plan and before the reservation: nothing is moved', async () => {
    const row = await sentTitle();
    const { prepare } = adapter;
    adapter.prepare = async (...args) => {
      const plan = await prepare(...args);
      expect((await correct(row)).status).toBe(200);
      return plan;
    };
    const response = await move(row);
    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ code: 'move_classification_changed', record_only: false });
    expect(await journal(row)).toEqual([]);
    expect(await listFiles(roots[0])).toEqual(['synthetic.txt']);
    expect(arr.updateMoviePath).not.toHaveBeenCalled();
    expect(await recorded(row)).toMatchObject({ status: 'corrected', corrections: [expect.anything()] });
  });

  test.each(['saves', 'gives up'])('a reservation waits for a correction that is being saved; the correction %s', async outcome => {
    const row = await sentTitle();
    const plan = await planFor(row);
    const holder = await db.pool.connect();
    try {
      await holder.query('BEGIN');
      expect(await hasUnfinishedMove(holder, row.id)).toBe(false);
      await holder.query("UPDATE classification_history SET status='corrected' WHERE id=$1", [row.id]);
      const reserving = moves.reserve(row.id, target().id, 'operator', plan).catch(error => error);
      await someoneWaits();
      await holder.query(outcome === 'saves' ? 'COMMIT' : 'ROLLBACK');
      const result = await reserving;
      if (outcome === 'saves') {
        expect(result).toMatchObject({ code: 'move_classification_changed' });
        expect(await journal(row)).toEqual([]);
      } else expect(result).toMatchObject({ state: 'moving' });
    } finally { holder.release(); }
  });

  test('a correction waits for a reservation that is being saved, and is then refused', async () => {
    const row = await sentTitle();
    const plan = await planFor(row);
    const batch = await batches.createBatch([{ classificationId: row.id, targetLibraryId: target().id }]);
    await db.query("UPDATE reclassification_batches SET status='executing' WHERE id=$1", [batch.id]);
    await db.query("UPDATE reclassification_batch_items SET status='executing' WHERE batch_id=$1", [batch.id]);
    // Somebody pausing the batch holds its lock, so the reservation stops while it holds the title and its journal row.
    let reserving, correcting;
    await inTransaction(async client => {
      await client.query('SELECT id FROM reclassification_batches WHERE id=$1 FOR UPDATE', [batch.id]);
      reserving = moves.reserve(row.id, target().id, 'operator', plan, batch.items[0].id);
      await someoneWaits();
      correcting = correct(row).then(response => response);
      await someoneWaits(2);
    });
    expect(await reserving).toMatchObject({ state: 'moving' });
    expect((await correcting).body).toEqual(inProgress);
    expect(await recorded(row)).toEqual(nothingRecorded(row));
  });

  test('moves and corrections that cross never deadlock, and never leave moved files without a record', async () => {
    const won = { move: 0, correction: 0 };
    for (let round = 0; round < 25; round++) {
      const [row, back] = [await sentTitle({ files: 'absent' }), await sentTitle({ files: 'absent' })];
      await db.query('UPDATE classification_history SET library_id=$1 WHERE id=$2', [target().id, back.id]);
      const plan = { mediaType: 'movie', configId: 1, remoteId: round + 1, originalLibraryId: row.library_id, targetLibraryId: target().id,
        localOldPath: `/generated/old/${round}`, localNewPath: `/generated/new/${round}`,
        classificationRevision: classificationMoveRevision(row),
        recording: { authorization: { version: 'policy.manual_correction_execution_authorization.v1', actorId: 'operator', authenticated: true } } };
      const [reserved, corrected, opposite] = await Promise.all([
        moves.reserve(row.id, target().id, 'operator', plan).catch(error => error), correct(row), correct(back, libraries.movie[0])]);
      expect(opposite.status).toBe(200);
      if (reserved instanceof Error) {
        expect([reserved.code, corrected.status]).toEqual(['move_classification_changed', 200]);
        won.correction++;
        continue;
      }
      expect([corrected.status, corrected.body.code]).toEqual([409, 'move_in_progress']);
      won.move++;
      // Completion crosses a second correction of this title and corrections into and out of the same library.
      const [completed, late, into] = await Promise.all([moves.complete(reserved).catch(error => error), correct(row, libraries.movie[0]), correct(back)]);
      expect(completed).toBeUndefined();
      expect([200, 409]).toContain(late.status);
      expect(into.status).toBe(200);
      expect((await db.query('SELECT 1 FROM classification_corrections WHERE classification_id=$1', [row.id])).rowCount)
        .toBe(late.status === 200 ? 2 : 1);
    }
    expect(won.move + won.correction).toBe(25);
  });
});

const batches = new ReclassificationBatchService({ reclassificationService });
const tick = async () => {
  await db.query('UPDATE reclassification_batches SET next_attempt_at=NOW()');
  return createBatchCoordinator({ database: db, service: reclassificationService }).runOnce();
};
const itemOf = async batch => (await batches.getBatchStatus(batch.id)).items[0];
async function startBatch(row) {
  const batch = await batches.createBatch([{ classificationId: row.id, targetLibraryId: target().id }], { createdBy: 'operator' });
  await batches.executeBatch(batch.id);
  return batch;
}

describe('a move that stopped because its title changed', () => {
  const answer = subject => ({ code: 'move_classification_changed', record_only: true, error: expect.any(String),
    message: `${subject} stopped because the title changed. Its files may be in the old or the new folder. Check where they are. You can then record the correct library without moving.` });
  const earlier = answer('An earlier move of this title');
  const changeTitle = row => db.query("UPDATE classification_history SET metadata = metadata || '{\"generated_rerun\": true}' WHERE id=$1", [row.id]);

  /** The files are in the new folder, Radarr still uses the old one, and recovery found the title changed. */
  async function stoppedMove(options) {
    const row = await sentTitle(options);
    arr.updateMoviePath.mockRejectedValueOnce(new Error('offline'));
    expect((await move(row)).status).toBe(503);
    await changeTitle(row);
    expect((await correct(row)).body).toMatchObject({ code: 'move_in_progress' });
    expect(await recover()).toEqual({ status: 'deferred' });
    const [operation, ...others] = await journal(row);
    expect(others).toEqual([]);
    expect(operation).toMatchObject({ state: 'needs_attention', reason_code: 'move_classification_changed', completed_at: null });
    return { row, operation };
  }
  /** Nothing but the correction happened: same journal row, same folders, no request to Radarr. */
  async function untouched({ row, operation }) {
    expect(await journal(row)).toEqual([operation]);
    expect([await listFiles(roots[0]), await listFiles(roots[1])]).toEqual([[], ['synthetic.txt']]);
    expect(remote.path).toBe(`${roots[0]}/item`);
    expect(arr.updateMoviePath).toHaveBeenCalledTimes(1);
    expect(routeToArr).not.toHaveBeenCalled();
  }

  test('is refused for every library, and the correction is then recorded with its outcome and memory', async () => {
    const stopped = await stoppedMove(), { row } = stopped;
    const { rows: [third] } = await db.query(`INSERT INTO libraries(name,external_id,media_type,is_active)
      VALUES('Generated movie C','Generated movie C','movie',true) RETURNING id`);
    for (const library of [target().id, third.id, libraries.movie[0].id]) {
      const response = await move(row, { target_library_id: library });
      expect([response.status, response.body]).toEqual([409, earlier]);
    }
    expect(await recorded(row)).toEqual(nothingRecorded(row));
    await untouched(stopped);

    expect((await correct(row)).status).toBe(200);
    expect(await recorded(row)).toEqual({ ...operatorRecord(row), status: 'corrected' });
    await untouched(stopped);

    // It is neither finished later nor joined by a second move, and it can be corrected again.
    expect(await recover()).toEqual({ status: 'idle' });
    const again = await move(row);
    expect([again.status, again.body]).toEqual([409, earlier]);
    expect(await journal(row)).toEqual([expect.objectContaining({ id: stopped.operation.id, state: 'needs_attention' })]);
    expect((await correct(row, libraries.movie[0])).status).toBe(200);
    expect(await recorded(row)).toMatchObject({ library: libraries.movie[0].id, status: 'corrected' });
  });

  test('is found by the request itself, before recovery', async () => {
    const row = await sentTitle();
    arr.updateMoviePath.mockRejectedValueOnce(new Error('offline'));
    expect((await move(row)).status).toBe(503);
    await changeTitle(row);
    const response = await move(row);
    expect([response.status, response.body]).toEqual([409, earlier]);
    expect((await correct(row)).status).toBe(200);
  });

  test('is found by the request that started it', async () => {
    const row = await sentTitle();
    const { updateMoviePath } = arr;
    const put = updateMoviePath.getMockImplementation();
    updateMoviePath.mockImplementationOnce(async (...args) => { await changeTitle(row); return put(...args); });
    const response = await move(row);
    expect([response.status, response.body]).toEqual([409, answer('The move')]);
    expect(await journal(row)).toEqual([expect.objectContaining({ state: 'needs_attention', reason_code: 'move_classification_changed' })]);
    expect((await correct(row)).status).toBe(200);
    expect(await recorded(row)).toEqual({ ...operatorRecord(row), status: 'corrected' });
  });

  test('a Discord correction of a title that was never sent is recorded, and the title is not sent', async () => {
    const stopped = await stoppedMove({ routing: null }), { row } = stopped;
    const click = await chooseLibrary(row);
    expect(shown(click)).toEqual([{ components: [], result: expect.stringMatching(/Not sent\. An earlier move of this title stopped, .+ Check where they are\.$/) }]);
    expect(click.followUp).not.toHaveBeenCalled();
    expect(await recorded(row)).toEqual({ ...discordRecord(row, 'channel-member'), status: 'corrected' });
    await untouched(stopped);
  });

  test('"Wrong library" for a title that was sent says what to do in Classifarr', async () => {
    const stopped = await stoppedMove(), { row } = stopped;
    const click = await chooseLibrary(row);
    expect(click.followUp).toHaveBeenCalledWith({ ephemeral: true, content: `Couldn't move it: ${earlier.message} Open Classifarr to do that.` });
    expect(click.editReply).not.toHaveBeenCalled();
    expect(await recorded(row)).toEqual(nothingRecorded(row));
    await untouched(stopped);
  });

  test('its batch item ends as failed with the same reference, before and after the correction', async () => {
    const row = await sentTitle();
    arr.updateMoviePath.mockRejectedValueOnce(new Error('offline'));
    const batch = await startBatch(row);
    expect(await tick()).toEqual({ status: 'failed' });
    const [{ id }] = await journal(row);
    await changeTitle(row);
    const retry = async () => {
      await batches.retryItem(batch.id, batch.items[0].id);
      await batches.resumeBatch(batch.id);
      expect(await tick()).toEqual({ status: 'failed' });
      expect((await batches.getBatchStatus(batch.id)).status).toBe('paused');
      expect(await itemOf(batch)).toMatchObject({ status: 'failed',
        error_message: `Classification changed or was removed during the move. Inspect history and actual placement before applying another correction. Recovery reference: ${id}.`,
        move_recovery: { operationId: id, state: 'needs_attention', reasonCode: 'move_classification_changed' } });
    };
    await retry();
    expect((await correct(row)).status).toBe(200);
    const saved = await recorded(row);
    await retry();
    expect(await recorded(row)).toEqual(saved);
    expect(arr.updateMoviePath).toHaveBeenCalledTimes(1);
    expect(await listFiles(roots[1])).toEqual(['synthetic.txt']);
  });

  test('a new batch item for the title fails without starting anything', async () => {
    const stopped = await stoppedMove(), { row, operation } = stopped;
    const batch = await startBatch(row);
    expect(await tick()).toEqual({ status: 'failed' });
    expect(await itemOf(batch)).toMatchObject({ status: 'failed', error_message: earlier.message, move_recovery: { operationId: operation.id } });
    await untouched(stopped);
  });
});

describe('decisions about different titles for one library', () => {
  test('two moves that finish together both record, without a deadlock', async () => {
    const operations = [];
    for (const number of [1, 2]) {
      const row = await sentTitle({ files: 'absent' });
      operations.push(await moves.reserve(row.id, target().id, 'signed-in-operator', { mediaType: 'movie', configId: 1, remoteId: number,
        originalLibraryId: row.library_id, targetLibraryId: target().id, localOldPath: `/generated/old/${number}`, localNewPath: `/generated/new/${number}`,
        classificationRevision: classificationMoveRevision(row), recording: { authorization: {
          version: 'policy.manual_correction_execution_authorization.v1', actorId: 'signed-in-operator', authenticated: true } } }));
    }
    // The first one stops while it holds the library, before it records the memory.
    const [held, go] = [Promise.withResolvers(), Promise.withResolvers()];
    const first = createReclassificationMoveRepository({ withTransaction: run => db.withTransaction(client => run({ query: async (sql, values) => {
      if (sql.includes('INSERT INTO classification_corrections')) { held.resolve(); await go.promise; }
      return client.query(sql, values);
    } })) }).complete(operations[0]);
    await held.promise;
    const second = moves.complete(operations[1]);
    try { await someoneWaits(); } finally { go.resolve(); }
    await expect(Promise.all([first, second])).resolves.toEqual([undefined, undefined]);
    const { rows } = await db.query('SELECT state FROM reclassification_move_operations');
    expect(rows).toEqual([{ state: 'completed' }, { state: 'completed' }]);
  });

  test('two Discord corrections hold the library together, and both are saved', async () => {
    const rows = [await sentTitle({ routing: null, files: 'absent' }), await sentTitle({ routing: null, files: 'absent' })];
    const [record, together] = [classificationOutcomeService.recordOutcome.bind(classificationOutcomeService), Promise.withResolvers()];
    let arrived = 0;
    jest.spyOn(classificationOutcomeService, 'recordOutcome').mockImplementation(async (...args) => {
      if (++arrived === 2) together.resolve();
      await together.promise;
      return record(...args);
    });
    await Promise.all(rows.map(chooseLibrary));
    for (const row of rows) expect(await recorded(row)).toMatchObject({ library: target().id, outcome: { source: 'discord_correction' } });
  });
});

describe('a batch item whose title has no files yet', () => {
  const download = async () => {
    await fs.mkdir(remote.path);
    await fs.writeFile(`${remote.path}/downloaded.txt`, 'synthetic content');
    remote.hasFile = true;
  };


  test('is completed by the move that was planned again after its files arrived', async () => {
    const row = await sentTitle({ files: 'absent' });
    arr.updateMoviePath.mockRejectedValueOnce(new Error('offline'));
    const batch = await startBatch(row);
    expect(await tick()).toEqual({ status: 'failed' });
    const [{ id }] = await journal(row);
    await download();

    // Retrying the item checks its own receipt only. It never plans or moves files.
    await batches.retryItem(batch.id, batch.items[0].id);
    await batches.resumeBatch(batch.id);
    expect(await tick()).toEqual({ status: 'failed' });
    expect(await itemOf(batch)).toMatchObject({ status: 'failed', error_message: expect.stringContaining('to the same library again'),
      move_recovery: { operationId: id, state: 'needs_attention', reasonCode: 'move_files_arrived' } });
    expect(await listFiles(roots[0])).toEqual(['downloaded.txt']);

    expect((await move(row)).status).toBe(200);
    expect(await listFiles(roots[1])).toEqual(['downloaded.txt']);
    expect(await journal(row)).toEqual([expect.objectContaining({ id, state: 'completed' })]);
    expect(await itemOf(batch)).toMatchObject({ status: 'completed', error_message: null, move_recovery: { operationId: id, state: 'completed' } });
    expect(await recorded(row)).toEqual(operatorRecord(row));
  });

  test('plans an unfinished move of the same title again itself, and is bound to it', async () => {
    const row = await sentTitle({ files: 'absent' });
    arr.updateMoviePath.mockRejectedValueOnce(new Error('offline'));
    expect((await move(row)).status).toBe(503);
    const [{ id }] = await journal(row);
    await download();
    const batch = await startBatch(row);
    expect(await tick()).toEqual({ status: 'completed' });
    expect(await listFiles(roots[1])).toEqual(['downloaded.txt']);
    expect(await journal(row)).toEqual([expect.objectContaining({ id, state: 'completed' })]);
    expect(await itemOf(batch)).toMatchObject({ status: 'completed', move_recovery: { operationId: id, state: 'completed' } });
    expect((await recorded(row)).corrections).toHaveLength(1);
  });
});
