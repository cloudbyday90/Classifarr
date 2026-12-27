/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { GENERATED_SETUPS } from '../fixtures/generatedInstallations.mjs';
import { toRequestBody } from '../fixtures/libraryContentsDatabase.mjs';
import {
  admission, answer, base, claimTask, classificationService, classify, closeInstallation, db, detailsOf, forceOn, itemOf, logger, model,
  openInstallation, poll, restartScoring, rowOf, scoreOf, sentTo, statements, turnOff, turnOn, usePlacementInstallation, warmUp,
} from '../helpers/placementInstallation.mjs';

const { readPlacementPauses } = await import('../../services/automaticPlacementPause.mjs');
const { placementStateSql } = await import('../../services/automaticPlacements.mjs');
const { createContentsScoreWorker } = await import('../../services/libraryContentsScoreWorker.mjs');

const MARKER = 'invented marker';
const countRows = async (table = 'classification_history') => (await base.query(`SELECT count(*)::integer AS count FROM ${table}`)).rows[0].count; // sql-interpolation: fixed table names below
/** A TV title can only be moved afterwards with its TVDB ID. */
const withTvdbId = title => (title.mediaType === 'tv' ? { tvdb_id: 700_000 + title.tmdbId } : {});

usePlacementInstallation();

describe('with one library for each kind of title', () => {
  let requested, libraryIds, movies, series;
  beforeAll(async () => {
    ({ requested, libraryIds } = await openInstallation(GENERATED_SETUPS.one_library_per_media_type(3), { count: 24, mediaTypes: ['movie', 'tv'] }));
    [movies, series] = ['movie', 'tv'].map(mediaType => requested.filter(title => title.mediaType === mediaType));
  }, 120_000);
  afterAll(closeInstallation);

  test('every request is asked while the switches are off, and each switch lets its own library receive all of them', async () => {
    const waiting = [];
    for (const title of [...movies.slice(0, 12), ...series.slice(0, 12)]) waiting.push((await classify(title, withTvdbId(title))).classification_id);
    expect(sentTo()).toEqual([]);
    const before = await Promise.all(waiting.map(rowOf));
    expect(new Set(before.map(({ status }) => status))).toEqual(new Set(['awaiting_decision']));
    for (const row of before) expect(detailsOf(row)).not.toHaveProperty('contents_decision');

    expect((await turnOn([libraryIds[0]])).length).toBe(1);
    expect(await Promise.all(waiting.map(rowOf))).toEqual(before);
    for (const title of movies.slice(12)) {
      const { classification_id: id, method, confidence } = await classify(title);
      expect({ method, confidence }).toEqual({ method: 'only_possible_library', confidence: 100 });
      const row = await rowOf(id);
      expect(row).toMatchObject({ status: 'routed', library_id: libraryIds[0], method: 'only_possible_library', pending_reason: null, policy_question: null });
      expect(detailsOf(row)).toMatchObject({ routing: 'routed', contents_decision: { action: 'place_from_contents', basis: 'only_possible_library', contents: 'not_run' } });
    }
    for (const title of series.slice(12, 18)) expect((await classify(title, withTvdbId(title))).routingOutcome.shouldRoute).toBe(false);
    expect(sentTo()).toEqual(movies.slice(12).map(() => libraryIds[0]));

    classificationService.routeToArr.mockClear();
    expect((await turnOn(libraryIds)).length).toBe(1);
    for (const title of series.slice(18)) expect((await classify(title, withTvdbId(title))).method).toBe('only_possible_library');
    expect(sentTo()).toEqual(series.slice(18).map(() => libraryIds[1]));
    expect(await Promise.all(waiting.map(rowOf))).toEqual(before);
  });

  test('a TV title without a TVDB ID is asked, and the question says why', async () => {
    await turnOn(libraryIds);
    const { classification_id: id } = await classify(series[0]);
    expect(sentTo()).toEqual([]);
    expect(await rowOf(id)).toMatchObject({ status: 'awaiting_decision', library_id: null, pending_reason: 'This title has no saved TVDB ID, so it may not be possible to move it afterwards.' });
    const { policy_question_answer: answer, policy_question_reason: reason } = await itemOf(id);
    expect(answer.candidate_destinations.map(destination => destination.library_id)).toEqual([libraryIds[1]]);
    expect(reason).toMatchObject({ reason: 'not_strong_enough', detail: expect.stringContaining('TVDB') });
  });

  test('a title from before the switch that is still in the queue is asked while the switch is off', async () => {
    const task = await claimTask();
    const { routingOutcome } = await classificationService.classifyQueueTask(task, toRequestBody(movies[0]));
    expect(routingOutcome.shouldRoute).toBe(false);
    expect(sentTo()).toEqual([]);
  });
});

describe('with libraries that hold the same', () => {
  afterEach(closeInstallation);

  test.each(['twins', 'same_contents_halves', 'same_contents_80_20'])('%s: no request is placed in one of them without a rule, even with the switches forced on', async (setup) => {
    const { requested, libraryIds } = await openInstallation(GENERATED_SETUPS[setup](4), { count: 40 });
    expect(await turnOn(libraryIds)).toEqual([]);
    await forceOn(libraryIds);
    for (const title of requested) {
      const { routingOutcome, classification_id: id } = await classify(title);
      expect(routingOutcome.shouldRoute).toBe(false);
      expect(detailsOf(await rowOf(id)).contents_decision).toMatchObject({ action: 'keep_policy' });
    }
    expect(sentTo()).toEqual([]);
  }, 120_000);
});

describe('with libraries that hold different things', () => {
  let requested, libraryIds, inUse;
  beforeAll(async () => {
    ({ requested, libraryIds } = await openInstallation(GENERATED_SETUPS.different_contents(7), { count: 200 }));
  }, 120_000);
  afterAll(closeInstallation);

  const open = async () => {
    inUse = await turnOn(libraryIds);
    expect(inUse.length).toBeGreaterThan(1);
    inUse = (await base.query('SELECT id FROM libraries WHERE contents_placement_enabled_at IS NOT NULL ORDER BY id')).rows.map(({ id }) => id);
    await warmUp(requested[0], libraryIds);
  };
  /** Requests that are strong matches with a library that is in use, found by the saved scores of a first run. */
  async function findStrongOnes(count) {
    const found = [];
    for (const title of requested) {
      const { method, destination } = await classify(title);
      if (method === 'library_contents') found.push({ title, libraryId: destination.libraryId });
      if (found.length === count) break;
    }
    expect(found).toHaveLength(count);
    await base.query('DELETE FROM classification_history');
    classificationService.routeToArr.mockClear();
    return found;
  }
  /** The rules of a library now accept every title that carries the marker. */
  async function acceptMarker(libraryId) {
    const { rows: [{ id: presetId }] } = await base.query(`INSERT INTO content_presets (key, name, signals, is_system)
      VALUES ('combination-' || $1::text, 'Invented signals', $2, false) RETURNING id`, [libraryId, { keywords: { require_any: [MARKER], weight: 1 } }]);
    await base.query(`UPDATE library_policies SET auto_classify_threshold = 70, preset_weight = 1, profile_weight = 0, pattern_weight = 0, rag_weight = 0, history_weight = 0
      WHERE library_id = $1`, [libraryId]);
    await base.query('INSERT INTO policy_presets (policy_id, preset_id, weight) SELECT id, $2, 1 FROM library_policies WHERE library_id = $1', [libraryId, presetId]);
    return async () => {
      await base.query('DELETE FROM policy_presets WHERE preset_id = $1', [presetId]);
      await base.query('DELETE FROM content_presets WHERE id = $1', [presetId]);
      await base.query('UPDATE library_policies SET auto_classify_threshold = DEFAULT, preset_weight = DEFAULT, profile_weight = DEFAULT, pattern_weight = DEFAULT, rag_weight = DEFAULT, history_weight = DEFAULT WHERE library_id = $1', [libraryId]);
    };
  }

  test('only strong matches are placed, nearly all in the library of their own, and the score is saved with them', async () => {
    await open();
    const placed = [], asked = [];
    for (const title of requested) {
      const { classification_id: id, method, destination, confidence, routingOutcome } = await classify(title);
      if (routingOutcome.shouldRoute) placed.push({ id, title, method, confidence, libraryId: destination.libraryId });
      else asked.push(id);
    }
    expect(placed.length).toBeGreaterThan(50);
    expect(asked.length).toBeGreaterThan(10);
    expect(sentTo()).toEqual(placed.map(({ libraryId }) => libraryId));
    await poll(async () => await countRows('classification_contents_scores') === requested.length, 'the saved scores');
    for (const { id, method, confidence, libraryId } of placed) {
      const { status, attempts, result } = await scoreOf(id), { contents_decision: decision } = detailsOf(await rowOf(id));
      expect({ status, attempts, method }).toEqual({ status: 'scored', attempts: 0, method: 'library_contents' });
      expect(inUse).toContain(libraryId);
      expect(result.ranking[0].libraryId).toBe(libraryId);
      expect(confidence).toBe(Math.floor(result.ranking[0].score * 100) / 100);
      expect(decision).toMatchObject({ action: 'place_from_contents', libraryId, contentsLibraryId: libraryId });
      expect(result.ranking[0].score).toBeGreaterThanOrEqual(decision.neededShare);
    }
    const right = placed.filter(({ title, libraryId }) => title.own.includes(libraryId)).length;
    expect(right / placed.length).toBeGreaterThanOrEqual(0.97);
    expect(logger.warn).not.toHaveBeenCalled();
  }, 240_000);

  test('a classification sends the same statements and asks the model as often as before, while the switches are off', async () => {
    const measure = async (body) => {
      statements.length = 0;
      const askedBefore = model.asked, { classification_id: id } = await classify(requested[0], body);
      await poll(() => scoreOf(id), 'the note for the score');
      const seen = statements.toSorted();
      await base.query('DELETE FROM classification_history');
      return { seen, asked: model.asked - askedBefore };
    };
    await restartScoring({ ...db, query: base.query, withTransaction: base.withTransaction });
    await measure();
    const withIt = await measure();
    jest.spyOn(classificationService, 'combinePlacement').mockImplementation(async ({ result }) => ({ result, contents: null, isPlaced: false }));
    const without = await measure();
    expect(withIt.seen.length).toBeGreaterThan(5);
    expect(withIt).toEqual(without);
  });

  test('a policy that would place a title in a library that is in use needs the contents to agree', async () => {
    await open();
    const [{ title, libraryId: own }] = await findStrongOnes(1), other = inUse.find(id => id !== own), marked = { keywords: [...title.keywords, MARKER] };
    const unseen = requested.at(-1);
    const undo = await acceptMarker(own);
    try {
      expect(await classify(title, marked)).toMatchObject({ method: 'library_contents', destination: { libraryId: own }, routingOutcome: { shouldRoute: true, reason: 'contents_strong_match' } });
    } finally { await undo(); }
    await base.query('DELETE FROM classification_history');
    classificationService.routeToArr.mockClear();
    const undoOther = await acceptMarker(other);
    try {
      const { classification_id: id } = await classify(title, marked);
      expect(sentTo()).toEqual([]);
      expect(detailsOf(await rowOf(id)).contents_decision).toMatchObject({ action: 'ask', policyLibraryId: other, contentsLibraryId: own });
      const { policy_question_answer: contract, policy_question_reason: reason } = await itemOf(id);
      expect(['sources_disagree', 'declared_vs_observed']).toContain(reason.reason);
      expect(contract.candidate_destinations.map(destination => destination.library_id)).toEqual(expect.arrayContaining([own, other]));
      await answer(id, own);
      expect(sentTo()).toEqual([own]);
      expect(await rowOf(id)).toMatchObject({ status: 'routed', library_id: own, method: 'manual_classification' });

      // Without the switches the policy decides alone, as before.
      await turnOff();
      classificationService.routeToArr.mockClear();
      expect(await classify(unseen, { keywords: [...unseen.keywords, MARKER] })).toMatchObject({ method: 'policy_auto', destination: { libraryId: other }, routingOutcome: { shouldRoute: true } });
      expect(sentTo()).toEqual([other]);
    } finally { await undoOther(); }
  }, 120_000);

  test('nothing is placed while the contents cannot be compared, and the score follows later', async () => {
    inUse = await turnOn(libraryIds);
    // The first request after the switch was turned on finds nothing to compare with yet.
    const { rows: [{ id: libraryId }] } = await base.query('SELECT id FROM libraries WHERE contents_placement_enabled_at IS NOT NULL ORDER BY id LIMIT 1');
    const undo = await acceptMarker(libraryId);
    try {
      const { classification_id: id } = await classify(requested[1], { keywords: [MARKER] });
      expect(sentTo()).toEqual([]);
      expect(detailsOf(await rowOf(id)).contents_decision).toMatchObject({ action: 'ask', basis: 'contents_unavailable', contents: 'unavailable', unavailable: 'no_snapshot' });
      expect((await itemOf(id)).policy_question_reason).toMatchObject({ reason: 'source_failed' });
      await poll(() => scoreOf(id), 'the note for the score');
      await poll(async () => {
        await createContentsScoreWorker({ database: db, logger, admission }).run();
        return ['scored', 'too_little_evidence'].includes((await scoreOf(id)).status);
      }, 'the score');
    } finally { await undo(); }
  });

  test('a title that is cancelled while it is compared leaves nothing behind', async () => {
    await open();
    const controller = new AbortController(), untouched = model.create;
    const reached = new Promise((resolve) => {
      jest.spyOn(model, 'create').mockImplementation(() => ({ ...untouched(), inspect: ({ signal }) => new Promise((_resolve, reject) => {
        resolve();
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      }) }));
    });
    const classified = expect(classify(requested[2], { overview: 'A description that no vector is known for.' }, { signal: controller.signal })).rejects.toThrow('cancelled by the operator');
    await reached;
    controller.abort(new Error('cancelled by the operator'));
    await classified;
    expect(sentTo()).toEqual([]);
    expect(await countRows()).toBe(0);
    expect(await countRows('classification_contents_scores')).toBe(0);
  });

  describe('when the queue has to try a title again after a crash', () => {
    let title, libraryId;
    beforeEach(async () => {
      await open();
      [{ title, libraryId }] = await findStrongOnes(1);
    });
    const run = task => classificationService.classifyQueueTask(task, toRequestBody(title));
    const readHistory = async () => (await base.query('SELECT id, status, library_id, method FROM classification_history ORDER BY id')).rows;

    test('before the decision was saved: one row and one placement', async () => {
      const task = await claimTask();
      const crash = jest.spyOn(classificationService.classificationPersistenceService, 'logClassification').mockRejectedValueOnce(new Error('invented crash'));
      await expect(run(task)).rejects.toThrow('invented crash');
      expect(await readHistory()).toEqual([]);
      crash.mockRestore();
      expect(await run(task)).toMatchObject({ method: 'library_contents', destination: { libraryId } });
      expect(await readHistory()).toEqual([expect.objectContaining({ status: 'routed', library_id: libraryId, method: 'library_contents' })]);
      expect(sentTo()).toEqual([libraryId]);
    });

    test('after it was saved and before it was admitted: one placement, and the same rows as for a policy placement', async () => {
      const crashOnce = async (body) => {
        const task = await claimTask();
        const crash = jest.spyOn(classificationService.queuedRoutingReplayGuard, 'admit').mockRejectedValueOnce(new Error('invented crash'));
        await expect(classificationService.classifyQueueTask(task, body)).rejects.toThrow('invented crash');
        expect(sentTo()).toEqual([]);
        crash.mockRestore();
        const { method } = await classificationService.classifyQueueTask(task, body);
        const outcome = { sent: sentTo(), rows: (await readHistory()).map(row => row.status) };
        classificationService.routeToArr.mockClear();
        await base.query('DELETE FROM classification_history');
        return { method, outcome };
      };
      const fromContents = await crashOnce(toRequestBody(title));
      // The first row was never sent, so it counts neither as a placement nor for the pause.
      expect(fromContents).toEqual({ method: 'library_contents', outcome: { sent: [libraryId], rows: ['completed', 'routed'] } });
      await turnOff();
      const undo = await acceptMarker(libraryId);
      try {
        const fromPolicy = await crashOnce({ ...toRequestBody(title), keywords: [MARKER] });
        expect(fromPolicy).toEqual({ method: 'policy_auto', outcome: fromContents.outcome });
      } finally { await undo(); }
    });

    test('after it was admitted: the saved decision stands, and nothing is sent again', async () => {
      const task = await claimTask();
      classificationService.routeToArr.mockRejectedValueOnce(new Error('invented crash'));
      await expect(run(task)).rejects.toThrow('invented crash');
      expect(await readHistory()).toHaveLength(1);
      expect(await run(task)).toMatchObject({ recovered: true, method: 'library_contents', destination: { libraryId },
        routingOutcome: { routeResult: { routed: false, reason: 'automatic_routing_unconfirmed' } } });
      expect(await readHistory()).toHaveLength(1);
      expect(sentTo()).toHaveLength(1);
    });
  });

  test('a placement from contents waits for a review, counts for the pause of its library, and is held by it', async () => {
    await open();
    const [first] = await findStrongOnes(1);
    const { classification_id: id } = await classify(first.title);
    const { rows: [{ state }] } = await base.query(`SELECT ${placementStateSql('h')} AS state FROM classification_history h WHERE h.id = $1`, [id]); // sql-interpolation: fixed expression
    expect(state).toBe('unreviewed');
    expect((await readPlacementPauses(db, { libraryIds: [first.libraryId] })).get(first.libraryId)).toMatchObject({ paused: false, placements: 1 });

    // Three corrected ones pause the library.
    const target = libraryIds.find(libraryId => libraryId !== first.libraryId);
    await base.query('DELETE FROM classification_history');
    for (let index = 0; index < 3; index++) {
      const { rows: [{ id: saved }] } = await base.query(`INSERT INTO classification_history (title, tmdb_id, media_type, library_id, method, status, metadata)
        VALUES ('Invented', $1, 'movie', $2, 'library_contents', 'corrected', $3) RETURNING id`, [900_000 + index, target,
        { classification_details: { routing: 'routed', destination_decision: { libraryId: first.libraryId } } }]);
      await base.query(`INSERT INTO classification_corrections (classification_id, original_library_id, corrected_library_id, corrected_by)
        VALUES ($1, $2, $3, 'operator')`, [saved, first.libraryId, target]);
    }
    classificationService.routeToArr.mockClear();
    const held = await classify(first.title);
    expect(held).toMatchObject({ method: 'library_contents', routingOutcome: { shouldRoute: false, reason: 'library_paused' } });
    expect(sentTo()).toEqual([]);
    expect(await rowOf(held.classification_id)).toMatchObject({ status: 'awaiting_decision', library_id: null });
    const { policy_question_reason: reason, policy_question_answer: contract } = await itemOf(held.classification_id);
    expect(reason).toMatchObject({ reason: 'library_paused' });
    expect(contract.recommendation).toMatchObject({ leading_destination: { library_id: first.libraryId }, why_not_automatic: { reason_id: 'library_paused' } });
    // Nobody may read here that something was wrong with the comparison.
    expect(contract.decision_summary.deterministic.message).toContain('was meant for automatic placement, but it was not sent');
  });

  test('libraries with the same priority are always looked at in the same order', async () => {
    const seen = jest.spyOn(classificationService, 'combinePlacement');
    // A changed row moves to the end of its table.
    await base.query('UPDATE libraries SET updated_at = now() WHERE id = $1', [libraryIds[0]]);
    await classify(requested[3]);
    expect(seen.mock.calls[0][0].libraries.map(({ id }) => id)).toEqual(libraryIds);
    await base.query('UPDATE libraries SET priority = 5 WHERE id = $1', [libraryIds[2]]);
    await classify(requested[4]);
    expect(seen.mock.calls[1][0].libraries.map(({ id }) => id)).toEqual([libraryIds[2], ...libraryIds.filter(id => id !== libraryIds[2])]);
  });
});
