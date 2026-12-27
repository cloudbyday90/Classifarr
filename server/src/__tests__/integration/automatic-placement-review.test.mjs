/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { EmbedBuilder } from 'discord.js';
import express from 'express';
import request from 'supertest';
import { contentsRecord } from '../fixtures/placementQuestion.mjs';
import { createIntegrationDatabaseModuleMock, createIntegrationTestApp, getPool } from './setup.mjs';

const routeToArr = jest.fn();
jest.unstable_mockModule('../../config/database.mjs', () => createIntegrationDatabaseModuleMock());
jest.unstable_mockModule('../../services/classificationRoutingService.mjs', () => ({ routeToArr }));

const { default: db } = await import('../../config/database.mjs');
const { createPlacementHistory } = await import('../fixtures/placementHistory.mjs');
const { requireReadWrite } = await import('../../middleware/apiKeyAuth.mjs');
const { registerPlacementRoutes } = await import('../../routes/classificationRoutePlacements.mjs');
const { classificationOutcomeService } = await import('../../services/classificationOutcomeService.mjs');
const { processVerification } = await import('../../services/discordVerificationHandler.mjs');
const { persistDiscordVerification } = await import('../../services/discordVerificationPersistence.mjs');
const { readLibraryContentsInventory } = await import('../../services/libraryContentsInventory.mjs');
const { insertContentsScoreRequest, saveContentsScore } = await import('../../services/libraryContentsScoreRepository.mjs');
const { scoreHistory } = await import('../../services/policyHistoryScoring.mjs');
const { executeSemanticVectorSearch, mapSearchResults } = await import('../../services/ragRetrieverQuery.mjs');
const { resolveRetrievalIdentity } = await import('../../services/ragRetrieverIdentity.mjs');

const history = await createPlacementHistory(db);
const router = express.Router();
registerPlacementRoutes(router, { db, requireReadWrite });
const app = createIntegrationTestApp({ basePath: '/api/classification', router,
  middleware: [(req, _res, next) => { req.user = { id: 1, username: 'operator-1' }; next(); }] });

let first, second, third;
beforeEach(async () => {
  [first, second, third] = [await history.addLibrary('Library A'), await history.addLibrary('Library B'), await history.addLibrary('Library C')];
});
afterEach(async () => {
  await history.clear();
  await db.query('DELETE FROM media_server');
});

const place = (options = {}) => history.place({ libraryId: first, ...options });
const save = (options = {}) => history.save({ libraryId: first, ...options });
const LIST = '/api/classification/automatic-placements';
const list = async (query = '') => (await request(app).get(LIST + query).expect(200)).body;
const idsOf = ({ items }) => items.map(({ classification_id: id }) => Number(id));
const markRight = id => request(app).post(`${LIST}/${id}/right`);
/** One after the other: the test database drops connections that are opened together. */
const inOrder = async (values, run) => {
  const results = [];
  for (const value of values) results.push(await run(value));
  return results;
};
const readRow = async id => (await db.query('SELECT * FROM classification_history WHERE id = $1', [id])).rows[0];

/** A move that began, and whose title was changed before it could be recorded. */
async function stopMove(id, target) {
  const operation = await history.startMove(id, target);
  await db.query("UPDATE classification_history SET title = 'Changed title' WHERE id = $1", [id]);
  await history.moves.defer(operation, 'move_classification_changed', true);
}

/** Saves what scoring from library contents said. `libraries` are the ones that the made-up record numbers from 1. */
async function saveContents(id, libraries, options) {
  const { request: asked, result } = JSON.parse(JSON.stringify(contentsRecord(options)),
    (key, value) => (key === 'libraryId' ? libraries[value - 1] : value));
  await insertContentsScoreRequest(db, { classificationId: id, status: 'pending', request: asked });
  await saveContentsScore(db, { classificationId: id, inventoryRevision: 'a'.repeat(64), result });
}

describe('the list of automatic placements', () => {
  test('shows a placement until it is marked right, and then as right', async () => {
    const id = await place({ title: 'Invented title A', year: 2031, confidence: 91.5, days: 2.5 });
    const expected = { classification_id: String(id), title: 'Invented title A', year: 2031, media_type: 'movie',
      placed_at: (await readRow(id)).created_at.toISOString(), library: { id: first, name: 'Library A' }, state: 'unreviewed', days_left: 12,
      corrected_to: null, move: 'none', score: 91.5, contents: null, unreadable_limit: [] };
    expect(await list()).toEqual({ version: 'automatic_placements.v1', review_days: 14, counts: { unreviewed: 1, right: 0, corrected: 0, aged: 0 },
      items: [expected], next: null });

    expect((await markRight(id).expect(200)).body).toEqual({ classification_id: String(id), state: 'right', changed: true });
    expect(await list()).toMatchObject({ counts: { unreviewed: 0, right: 1, corrected: 0, aged: 0 }, items: [{ ...expected, state: 'right', days_left: null }] });
  });

  test('is empty without any, and when all titles were asked about or imported', async () => {
    const empty = { version: 'automatic_placements.v1', review_days: 14, counts: { unreviewed: 0, right: 0, corrected: 0, aged: 0 }, items: [], next: null };
    expect(await list()).toEqual(empty);
    await save({ method: 'source_library' }); await save({ tmdbId: 2, method: 'manual_classification', status: 'routed' });
    expect(await list()).toEqual(empty);
  });

  test('says where scoring from library contents put the title, and what it could not check', async () => {
    const [scored, alone, unsure, elsewhere] = [await place({ days: 1 }), await place({ tmdbId: 2, days: 2 }), await place({ tmdbId: 3, days: 3 }), await place({ tmdbId: 4, days: 4 })];
    const removed = await history.addLibrary('Library D');
    await saveContents(scored, [first, removed, second, third], { shares: [71.29, 20, 8.71],
      unreadable: [{ libraryId: 4, share: 40, standing: 'close' }, { libraryId: 2, share: 90, standing: 'leads' }, { libraryId: 3, share: 1, standing: 'behind' }] });
    await saveContents(alone, [first], { shares: [100] });
    await saveContents(unsure, [first, second], { status: 'too_little_evidence' });
    await saveContents(elsewhere, [second, third], {});
    await db.query('DELETE FROM libraries WHERE id = $1', [removed]);
    const { items } = await list();
    expect(items.map(({ contents }) => contents)).toEqual([
      { share: 71.2, runner_up: { library_id: second, library_name: 'Library B', share: 8.7 } }, { share: 100, runner_up: null }, null, null]);
    expect(items.map(({ unreadable_limit: libraries }) => libraries)).toEqual([[{ library_id: third, library_name: 'Library C' }], [], [], []]);
  });

  test('says what became of a title that is or was moved', async () => {
    const [moving, stuck, moved, gone, back, stopped] = await inOrder([1, 2, 3, 4, 5, 6], tmdbId => place({ tmdbId, days: tmdbId }));
    const removed = await history.addLibrary('Library D');
    await history.startMove(moving, second);
    await history.moves.defer(await history.startMove(stuck, second), 'invented_reason', true);
    await history.move(moved, second); await history.move(gone, removed);
    await history.move(back, second); await history.move(back, first);
    await stopMove(stopped, second);
    await db.query('DELETE FROM libraries WHERE id = $1', [removed]);
    expect((await list()).items.map(({ library, state, corrected_to: to, move, days_left: days }) => [library.id, state, to, move, days])).toEqual([
      [first, 'unreviewed', null, 'in_progress', 13], [first, 'unreviewed', null, 'needs_attention', 12],
      [first, 'corrected', { id: second, name: 'Library B' }, 'none', null], [first, 'corrected', null, 'none', null], [first, 'right', null, 'none', null],
      [first, 'unreviewed', null, 'stopped', 8]]);
  });

  test('covers 90 days and libraries that still exist', async () => {
    const [recent, old] = [await place({ days: 89.9 }), await place({ tmdbId: 2, days: 90.1 })];
    const inRemoved = await place({ tmdbId: 3, libraryId: second }), movedOut = await place({ tmdbId: 4, libraryId: second });
    await history.move(movedOut, first);
    // Versions before this one could save a title that was sent without its library.
    const nowhere = await save({ tmdbId: 5, libraryId: null, status: 'awaiting_decision' });
    await history.routing.persist({ classificationId: nowhere, routing: 'routed', status: 'routed' });
    await db.query('DELETE FROM libraries WHERE id = $1', [second]);
    expect(await list()).toMatchObject({ counts: { unreviewed: 0, right: 0, corrected: 0, aged: 1 }, items: [{ classification_id: String(recent), state: 'aged' }] });
    for (const id of [inRemoved, movedOut, nowhere]) expect((await markRight(id).expect(409)).body).toMatchObject({ code: 'not_an_automatic_placement' });
    expect((await markRight(old).expect(200)).body.changed).toBe(true);
  });

  test('is read in pages, newest first, and one state at a time', async () => {
    const placements = [];
    for (let n = 0; n < 7; n += 1) placements.push(await place({ tmdbId: n + 1, days: 20 - n * 2 }));
    const newest = [...placements].reverse();
    const [waiting, aged] = [newest.slice(0, 3), newest.slice(3)];
    const pages = [];
    for (let before = ''; before !== null; before = pages.at(-1).next) pages.push(await list(`?limit=3&before=${before}`));
    expect(pages.map(idsOf)).toEqual([newest.slice(0, 3), newest.slice(3, 6), newest.slice(6)]);
    expect(pages.map(({ counts }) => counts)).toEqual(Array(3).fill({ unreviewed: 3, right: 0, corrected: 0, aged: 4 }));
    expect(idsOf(await list('?state=unreviewed'))).toEqual(waiting);
    expect(await list(`?state=aged&limit=2&before=${waiting[2]}`)).toMatchObject({ items: [{ classification_id: String(aged[0]) }, {}], next: String(aged[1]) });
    // Titles of one import share a moment.
    await db.query("UPDATE classification_history SET created_at = LOCALTIMESTAMP - INTERVAL '1 day'");
    expect(idsOf(await list(`?limit=2&before=${newest[1]}`))).toEqual(newest.slice(2, 4));
    expect(idsOf(await list('?before=999999999'))).toEqual([]);
  });
});

describe('marking a placement right', () => {
  test('saves who did it once, however often it is repeated', async () => {
    const id = await place();
    await markRight(id).expect(200);
    const saved = await readRow(id);
    expect(saved).toMatchObject({ status: 'verified', clarification_status: 'confirmed', library_id: first });
    expect(saved.metadata.classification_details.routing).toBe('routed');
    expect(saved.metadata.classification_details.outcome_link).toMatchObject({ type: 'verified', source: 'placement_review', actor: 'operator-1', final_library_id: first, final_library_name: 'Library A' });
    expect((await markRight(id).expect(200)).body).toEqual({ classification_id: String(id), state: 'right', changed: false });
    expect(await readRow(id)).toEqual(saved);
  });

  test('makes the title an example at once', async () => {
    const { rows: [{ id: serverId }] } = await db.query("INSERT INTO media_server (name, type, url, api_key) VALUES ('Server', 'plex', 'http://server.invalid', 'x') RETURNING id");
    await db.query(`INSERT INTO media_server_items (library_id, media_server_id, external_id, tmdb_id, media_type, title, metadata)
      VALUES ($1, $2, 'item', 1, 'movie', 'Invented title', '{}')`, [first, serverId]);
    const id = await place();
    const examples = async () => (await db.withTransaction(client => readLibraryContentsInventory(client, { mediaType: 'movie' }))).entries.length;
    expect(await examples()).toBe(0);
    await markRight(id).expect(200);
    expect(await examples()).toBe(1);
  });

  test('is possible for an old placement, and changes nothing for one that was moved back', async () => {
    const [old, back] = [await place({ days: 60 }), await place({ tmdbId: 2 })];
    expect((await markRight(old).expect(200)).body.changed).toBe(true);
    await history.move(back, second); await history.move(back, first);
    const saved = await readRow(back);
    expect((await markRight(back).expect(200)).body).toMatchObject({ state: 'right', changed: false });
    expect(await readRow(back)).toEqual(saved);
  });

  test('is refused for anything else, and saves nothing', async () => {
    const [asked, imported, unsent, corrected, elsewhere, other] = [await save({ status: 'awaiting_decision', libraryId: null }),
      await save({ tmdbId: 2, method: 'source_library' }), await save({ tmdbId: 3 }), await place({ tmdbId: 4 }), await place({ tmdbId: 5 }), await place({ tmdbId: 5 })];
    await history.move(corrected, second); await history.move(other, second);
    const rows = [asked, imported, unsent, corrected, elsewhere], before = await inOrder(rows, readRow);
    expect(await inOrder(rows, async id => (await markRight(id).expect(409)).body.code)).toEqual([...Array(3).fill('not_an_automatic_placement'), 'already_corrected', 'already_corrected']);
    expect(await inOrder(rows, readRow)).toEqual(before);
    await markRight(999999999).expect(404);
  });

  test('waits for the end of a move of this title, but not for one under another request', async () => {
    const [moving, other] = [await place(), await place({ libraryId: third })];
    const operation = await history.startMove(moving, second);
    const refused = await markRight(moving).expect(409);
    expect(refused.body).toMatchObject({ code: 'move_in_progress' });
    await history.moves.defer(operation, 'invented_reason', true);
    expect((await markRight(moving).expect(409)).body.code).toBe('move_in_progress');
    expect((await readRow(moving)).status).toBe('routed');
    await markRight(other).expect(200);
    await history.moves.complete(operation);
    expect((await markRight(moving).expect(409)).body.code).toBe('already_corrected');
  });

  test('is possible after a move of this title stopped, and keeps the record of that move', async () => {
    const id = await place();
    await stopMove(id, second);
    expect((await markRight(id).expect(200)).body).toEqual({ classification_id: String(id), state: 'right', changed: true });
    expect(await readRow(id)).toMatchObject({ status: 'verified', library_id: first });
    expect(await list()).toMatchObject({ counts: { unreviewed: 0, right: 1 }, items: [{ classification_id: String(id), state: 'right', move: 'stopped' }] });
  });

  test('sees a move that was being reserved when it was asked', async () => {
    const id = await place(), mover = await getPool().connect();
    try {
      await mover.query('BEGIN');
      await mover.query('SELECT id FROM classification_history WHERE id = $1 FOR UPDATE', [id]);
      const answer = markRight(id).then(response => response);
      const waiting = async () => (await db.query("SELECT count(*)::integer AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'")).rows[0].n;
      while (await waiting() === 0) await new Promise((resolve) => { setTimeout(resolve, 20); });
      await mover.query(`INSERT INTO reclassification_move_operations (id, classification_id, target_library_id, corrected_by, resource_key, plan)
        VALUES (gen_random_uuid(), $1, $2, 'operator', 'invented', '{}')`, [id, second]);
      await mover.query('COMMIT');
      const { status, body } = await answer;
      expect([status, body.code]).toEqual([409, 'move_in_progress']);
    } finally {
      mover.release();
    }
    expect((await readRow(id)).status).toBe('routed');
  });
});

const messageId = '111111111111111111', binding = { discordMessageId: messageId, notificationKind: 'confidence' };
/** What sending the message about an automatic placement leaves behind. */
async function notify(id, status) {
  await db.query('UPDATE classification_history SET discord_message_id = $2 WHERE id = $1', [id, messageId]);
  await db.query(`INSERT INTO discord_notification_deliveries (classification_id, nonce, bot_user_id, channel_id, notification_kind, state,
      message_id, previous_status, desired_clarification_status)
    VALUES ($1, $2, '444444444444444444', '555555555555555555', 'confidence', 'delivered', $3, $4, 'auto_route')`, [id, `cf_${String(id).padStart(22, '0')}`, messageId, status]);
}

test('"Looks right" in Discord marks a sent title once and never asks to send it again', async () => {
  const [sent, unsent] = [await place(), await save({ tmdbId: 2 })];
  await notify(sent, 'routed'); await notify(unsent, 'completed');
  const press = id => persistDiscordVerification(db, classificationOutcomeService, { classificationId: String(id), actor: 'channel-member', binding });
  expect(await press(sent)).toMatchObject({ sent: true, classification: { library_id: first } });
  expect(await press(unsent)).toMatchObject({ sent: false });
  expect((await readRow(sent)).metadata.classification_details.outcome_link).toMatchObject({ type: 'verified', source: 'discord_verification', actor: 'channel-member', final_library_id: first });
  for (const id of [sent, unsent]) {
    const saved = await readRow(id);
    expect(saved.status).toBe('verified');
    expect((await press(id)).message).toMatch(/Already processed/);
    expect(await readRow(id)).toEqual(saved);
  }
  expect(await list()).toMatchObject({ counts: { right: 1 }, items: [{ classification_id: String(sent), state: 'right' }] });

  const moving = await place({ tmdbId: 3 });
  await db.query('UPDATE classification_history SET discord_message_id = $2 WHERE id = $1', [moving, messageId]);
  await db.query('UPDATE discord_notification_deliveries SET classification_id = $1 WHERE classification_id = $2', [moving, sent]);
  await history.startMove(moving, second);
  expect((await press(moving)).message).toBe('A move of this title is not finished. Finish it or give it up in Command Center under Unfinished moves.');
  expect((await readRow(moving)).status).toBe('routed');
});

test.each([
  ['sends a title that was not sent', false], ['sends nothing when an earlier move of that title stopped', true],
])('"Looks right" in Discord %s', async (_name, stopped) => {
  routeToArr.mockReset().mockResolvedValue({ attempted: true, routed: true });
  const id = await save({ metadata: { title: 'Invented title' } });
  if (stopped) await stopMove(id, second);
  await notify(id, 'completed');
  const interaction = { user: { username: 'channel-member' }, message: { embeds: [new EmbedBuilder().setTitle('Invented title').toJSON()] },
    deferUpdate: jest.fn(), editReply: jest.fn(), followUp: jest.fn() };
  await processVerification(String(id), interaction, binding);

  const saved = await readRow(id);
  expect(saved.metadata.classification_details.outcome_link).toMatchObject({ type: 'verified', source: 'discord_verification', actor: 'channel-member', final_library_id: first });
  expect([saved.status, routeToArr.mock.calls.length]).toEqual(stopped ? ['verified', 0] : ['routed', 1]);
  const [{ embeds: [embed], components }] = interaction.editReply.mock.calls[0];
  expect(components).toEqual([]);
  expect(embed.toJSON().fields ?? []).toEqual(stopped ? [{ name: 'Routing', inline: false,
    value: '\u26A0\uFE0F Not sent. An earlier move of this title stopped, so its files may be in the old or the new folder. Check where they are.' }] : []);
  expect(interaction.followUp).toHaveBeenCalledWith({ content: expect.stringContaining('The outcome was recorded'), ephemeral: true });
});

describe('current scoring', () => {
  async function findSimilar(ids) {
    const { rows: [{ size }] } = await db.query("SELECT atttypmod AS size FROM pg_attribute WHERE attrelid = 'classification_embeddings'::regclass AND attname = 'embedding'");
    const vector = JSON.stringify(Array.from({ length: size }, (_, index) => Number(index === 0)));
    for (const id of ids) {
      await db.query(`INSERT INTO classification_embeddings (classification_id, embedding_dims, provider, model, embedding)
        VALUES ($1, $2, 'invented', 'invented', $3::vector)`, [id, size, vector]);
    }
    const { rows } = await executeSemanticVectorSearch(db, { vectorString: vector, imageVectorString: null, textWeight: 1, imageWeight: 0,
      candidateLimit: 50, limit: 20, identity: resolveRetrievalIdentity({ title: 'New title', media_type: 'movie', tmdb_id: 999 }) });
    const { matches } = mapSearchResults(rows, { textWeight: 1, imageWeight: 0, threshold: 0.7, applyThreshold: true });
    return new Map(matches.map(match => [match.classificationId, match]));
  }

  test('is told which similar titles were placed automatically and are not reviewed yet', async () => {
    const [waiting, marked, aged, moved] = [await place({ tmdbId: 1 }), await place({ tmdbId: 2 }), await place({ tmdbId: 3, days: 15 }), await place({ tmdbId: 4 })];
    const others = [await save({ tmdbId: 5, method: 'source_library' }), await save({ tmdbId: 6, method: 'manual_classification', status: 'routed' }), await save({ tmdbId: 7 })];
    await markRight(marked).expect(200); await history.move(moved, second);
    const found = await findSimilar([waiting, marked, aged, moved, ...others]);
    expect(found.size).toBe(7);
    expect([...found].filter(([, match]) => match.unreviewedAutomaticPlacement).map(([id]) => id)).toEqual([waiting]);
    for (const id of [marked, aged, moved, ...others]) expect(found.get(id)).not.toHaveProperty('unreviewedAutomaticPlacement');
  });

  test('never counted an automatic placement as an earlier decision about the same title', async () => {
    const title = { tmdb_id: 1, media_type: 'movie' };
    await place({ confidence: 95 });
    expect(await scoreHistory(first, title)).toBe(0);
    await markRight((await list()).items[0].classification_id).expect(200);
    expect(await scoreHistory(first, title)).toBe(0);
    await save({ confidence: 95 });
    expect(await scoreHistory(first, title)).toBeGreaterThan(0);
  });
});
