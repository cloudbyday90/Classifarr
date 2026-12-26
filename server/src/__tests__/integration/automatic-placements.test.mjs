/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { afterEach, beforeEach, describe, expect, test } from '@jest/globals';
import { createRandom } from '../fixtures/generatedInstallations.mjs';
import { createPlacementHistory } from '../fixtures/placementHistory.mjs';
import { createMockLogger } from '../helpers/mockFactory.mjs';
import { createIntegrationDatabaseModuleMock } from './setup.mjs';

const { automaticPlacementSql, correctedPlacementSql, firstLibraryOfPlacementSql, placementStateSql } = await import('../../services/automaticPlacements.mjs');
const { ClassificationRetryService } = await import('../../services/classificationRetryService.mjs');
const { AUTOMATIC_METHODS, UNREVIEWED_PLACEMENT_DAYS, UNREVIEWED_PLACEMENTS_SQL } = await import('../../services/libraryContentsInventory.mjs');

const db = createIntegrationDatabaseModuleMock();
const retries = new ClassificationRetryService({ db, logger: createMockLogger() });
const history = await createPlacementHistory(db);
const { addLibrary, setStatus, move, correct, moves, routing } = history;
let first, second, third;
beforeEach(async () => { [first, second, third] = [await addLibrary('Library A'), await addLibrary('Library B'), await addLibrary('Library C')]; });
afterEach(history.clear);
const save = options => history.save({ libraryId: first, ...options });
const place = options => history.place({ libraryId: first, ...options });
const readPlacements = async (client = db) => (await client.query(`SELECT h.id, h.library_id, ${automaticPlacementSql('h')} IS TRUE AS automatic,
  ${firstLibraryOfPlacementSql('h')} AS first, ${correctedPlacementSql('h')} AS corrected, ${placementStateSql('h')} AS state
  FROM classification_history h ORDER BY h.id`)).rows;
const read = async id => (await readPlacements()).find(row => row.id === id);
const stateOf = async id => (await read(id)).state;
const leftOutOfExamples = async (client = db) => (await client.query(UNREVIEWED_PLACEMENTS_SQL,
  [0, 10_000, 'movie', [first, second, third], AUTOMATIC_METHODS, UNREVIEWED_PLACEMENT_DAYS])).rows.map(({ position }) => position);

describe('what an automatic placement is', () => {
  test('a title that was sent without asking', async () => {
    const sent = [await place(), await place({ tmdbId: 2, method: 'ai_verified', decision: false }), await place({ tmdbId: null })];
    const others = [
      await save({ tmdbId: 3 }),
      await place({ tmdbId: 4, method: 'exact_match' }),
      await place({ tmdbId: 5, metadata: { source_library_id: first } }),
      await save({ tmdbId: 6, method: 'source_library' }),
    ];
    // An answered question is sent as well. Its method says who chose, and its routing value still says why it was asked.
    const answered = await save({ tmdbId: 7, status: 'awaiting_decision', libraryId: null });
    await routing.persist({ classificationId: answered, routing: 'not_final' });
    await db.query("UPDATE classification_history SET status = 'routed', method = 'manual_classification', library_id = $2 WHERE id = $1", [answered, first]);
    const unconfirmed = await save({ tmdbId: 8 });
    await routing.persist({ classificationId: unconfirmed, routing: 'automatic_routing_pending' });
    const bare = await save({ tmdbId: 9 });
    await db.query('UPDATE classification_history SET metadata = NULL WHERE id = $1', [bare]);

    const automatic = (await readPlacements()).filter(row => row.automatic).map(({ id }) => id);
    expect(automatic).toEqual(sent);
    expect(automatic).not.toEqual(expect.arrayContaining([...others, answered, unconfirmed, bare]));
  });

  test('a re-run never starts from a title that was sent, and does not make one out of a question', async () => {
    const sent = await place();
    const asked = await save({ tmdbId: 2, status: 'awaiting_decision', libraryId: null });
    await routing.persist({ classificationId: asked, routing: 'policy_review_required' });
    const { results } = await retries.retryClassifications({ classificationIds: [sent, asked] });
    expect(results).toMatchObject([{ skipped: true, reasonCode: 'status_ineligible' }, { queued: true }]);
    expect((await moves.classification(asked)).status).toBe('reclassified');
    expect(await read(sent)).toMatchObject({ automatic: true, first, corrected: false, state: 'unreviewed' });
    expect(await read(asked)).toMatchObject({ automatic: false });
  });

  test('a sent title that an earlier version ran again is not a correction, and a moved one is', async () => {
    const [again, moved] = [await place(), await place({ tmdbId: 2 })];
    await setStatus(again, 'reclassified');
    await move(moved, second);
    expect((await moves.classification(moved)).status).toBe('reclassified');
    expect(await read(again)).toMatchObject({ automatic: true, first, corrected: false, state: 'aged' });
    expect(await read(moved)).toMatchObject({ automatic: true, first, library_id: second, corrected: true, state: 'corrected' });
    expect(await leftOutOfExamples()).toEqual([]);
  });
});

describe('the state of a placement', () => {
  test('is unreviewed until the last moment of the 14 days', async () => {
    const rows = await db.withTransaction(async (client) => {
      for (const [title, age] of [[1, "INTERVAL '14 days' - INTERVAL '1 microsecond'"], [2, "INTERVAL '14 days'"], [3, 'NULL::interval']]) {
        await client.query(`INSERT INTO classification_history (title, tmdb_id, media_type, library_id, method, status, metadata, created_at)
          VALUES ('Invented title', $1, 'movie', $2, 'policy_auto', 'routed', '{}', LOCALTIMESTAMP - (${age}))`, [title, first]); // sql-interpolation: the fixed list above
      }
      return { states: await readPlacements(client), leftOut: await leftOutOfExamples(client) };
    });
    expect(rows.states.map(({ state }) => state)).toEqual(['unreviewed', 'aged', 'aged']);
    expect(rows.leftOut).toEqual([rows.states[0].id]);
  });

  test('is right once an operator marks it, and corrected once it is moved, whichever comes first', async () => {
    const [marked, old, moved] = [await place(), await place({ tmdbId: 2, days: 30 }), await place({ tmdbId: 3, days: 30 })];
    await setStatus(marked, 'verified'); await setStatus(old, 'verified');
    expect([await stateOf(marked), await stateOf(old), await stateOf(moved)]).toEqual(['right', 'right', 'aged']);
    await move(marked, second); await correct(moved, second);
    expect([await stateOf(marked), await stateOf(moved)]).toEqual(['corrected', 'corrected']);
  });

  test('is right without a TMDB ID too, when the title itself is marked or moved back', async () => {
    const [marked, back] = [await place({ tmdbId: null }), await place({ tmdbId: null })];
    await setStatus(marked, 'verified');
    await move(back, second);
    expect(await stateOf(back)).toBe('corrected');
    await move(back, first);
    expect([await stateOf(marked), await stateOf(back)]).toEqual(['right', 'right']);
  });

  test('a move back, or a correction into the same library, says that the first library was right', async () => {
    const [back, same] = [await place(), await place({ tmdbId: 2 })];
    await move(back, second); await move(back, third); await move(back, first);
    await correct(same, first);
    for (const id of [back, same]) expect(await read(id)).toMatchObject({ first, corrected: false, state: 'right' });
  });

  test('is right when an operator decided the same for this title, and for no other title or library', async () => {
    await save({ tmdbId: 1, method: 'manual_classification' }); await save({ tmdbId: 2, method: 'manual_classification', libraryId: second });
    await save({ tmdbId: 3, method: 'manual_classification' });
    await db.query('INSERT INTO policy_feedback_log (tmdb_id, media_type, top_suggestion_library_id, selected_library_id, was_correction, responded_at) VALUES (4, $1, $2, $2, false, now())',
      ['movie', first]);
    const policy = (await db.query("INSERT INTO library_policies (library_id, name) VALUES ($1, 'Policy') RETURNING id", [first])).rows[0].id;
    await db.query('UPDATE policy_feedback_log SET selected_policy_id = $1', [policy]);
    const states = [];
    for (const tmdbId of [1, 2, 4, 5]) states.push(await stateOf(await place({ tmdbId })));
    states.push(await stateOf(await place({ tmdbId: 3, mediaType: 'tv' })));
    expect(states).toEqual(['right', 'unreviewed', 'right', 'unreviewed', 'unreviewed']);
  });
});

describe('a title that was requested and placed more than once', () => {
  test('is marked right for all its requests at once', async () => {
    const placements = [await place({ days: 5 }), await place({ days: 1 }), await place({ libraryId: second })];
    await setStatus(placements[0], 'verified');
    expect((await readPlacements()).map(({ state }) => state)).toEqual(['right', 'right', 'unreviewed']);
  });

  test('is corrected for all its requests at once, while only the moved one counts as a correction', async () => {
    const [earlier, moved, elsewhere] = [await place({ days: 20 }), await place(), await place({ libraryId: third })];
    await move(moved, second);
    expect((await readPlacements()).map(({ id, corrected, state }) => [id, corrected, state])).toEqual([
      [earlier, false, 'corrected'], [moved, true, 'corrected'], [elsewhere, false, 'unreviewed']]);
    await move(moved, first);
    expect((await readPlacements()).map(({ corrected, state }) => [corrected, state])).toEqual([[false, 'aged'], [false, 'right'], [false, 'unreviewed']]);
  });

  test('needs its own review when Classifarr places it in the same library again after the correction', async () => {
    await move(await place(), second);
    expect(await stateOf(await place({ days: 0 }))).toBe('unreviewed');
  });
});

describe('the library a title was first placed in', () => {
  test('is known after several moves, with and without the saved decision', async () => {
    const placements = [await place(), await place({ tmdbId: 2, decision: false })];
    for (const id of placements) {
      expect((await read(id)).first).toBe(first);
      await move(id, second); await correct(id, third);
      expect(await read(id)).toMatchObject({ first, library_id: third, corrected: true });
    }
  });

  test('is known after the libraries that the title was moved to are deleted', async () => {
    const [once, twice, unknown] = [await place(), await place({ tmdbId: 2 }), await place({ tmdbId: 3, decision: false })];
    await move(once, second); await move(twice, second); await move(twice, third); await move(unknown, second);
    await db.query('DELETE FROM libraries WHERE id = $1', [second]);
    expect(await read(once)).toMatchObject({ first, library_id: null, corrected: true, state: 'corrected' });
    expect(await read(twice)).toMatchObject({ first, library_id: third, corrected: true, state: 'corrected' });
    expect((await read(unknown)).first).toBeNull();
    await db.query('DELETE FROM libraries WHERE id = $1', [third]);
    expect(await read(twice)).toMatchObject({ first, library_id: null, corrected: true });
  });

  test('is not guessed from a saved decision that cannot be read', async () => {
    const placements = [];
    for (const libraryId of ['x', '0', '-1', '1.5', '99999999999', {}, null]) {
      const id = await place({ tmdbId: placements.length + 1 });
      await db.query("UPDATE classification_history SET metadata = jsonb_set(metadata, '{classification_details,destination_decision,libraryId}', $2) WHERE id = $1",
        [id, JSON.stringify(libraryId)]);
      placements.push(await read(id));
    }
    expect(new Set(placements.map(row => row.first))).toEqual(new Set([first]));
  });
});

test.each([1, 2, 3, 4])('the unreviewed placements are the ones kept out of the examples, in a made-up History (%i)', async (seed) => {
  const random = createRandom(seed), libraries = [first, second, third], placements = [], moved = new Set();
  const methods = [...AUTOMATIC_METHODS.slice(0, 4), 'manual_classification', 'exact_match', 'source_library'];
  for (let n = 0; n < 90; n += 1) {
    const options = { tmdbId: random.chance(0.1) ? null : 1 + Math.floor(random.next() * 25), libraryId: random.pick(libraries),
      method: random.pick(methods), days: random.next() * 28, decision: random.chance(0.7) };
    placements.push(random.chance(0.7) ? await place(options) : await save(options));
  }
  for (const id of random.sample(placements, 30)) {
    const target = random.pick(libraries.filter(library => library !== first));
    if (random.chance(0.4)) await setStatus(id, 'verified');
    else if ((await moves.classification(id)).library_id !== target) { await (random.chance(0.5) ? move : correct)(id, target); moved.add(id); }
  }
  const leftOut = await leftOutOfExamples(), rows = (await readPlacements()).filter(row => row.automatic);
  expect(rows.length).toBeGreaterThan(20);
  for (const { id, state, corrected } of rows) {
    // Another request of a title that was moved away is no example either: the inventory leaves it out by its correction.
    if (leftOut.includes(id)) expect(['unreviewed', 'corrected']).toContain(state);
    else expect(state).not.toBe('unreviewed');
    expect(corrected).toBe(moved.has(id));
  }
  expect(new Set(rows.map(({ state }) => state))).toEqual(new Set(['unreviewed', 'right', 'corrected', 'aged']));
});
