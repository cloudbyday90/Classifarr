/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { GENERATED_SETUPS, generateInstallation } from '../fixtures/generatedInstallations.mjs';
import { insertItems, toRequestBody } from '../fixtures/libraryContentsDatabase.mjs';
import {
  answer, base, claimTask, classificationService, classify, closeInstallation, db, detailsOf, itemOf, listWaiting, logger, model, openInstallation,
  poll, restartScoring, rowOf, scoreOf, sentTo, statements, turnOn, usePlacementInstallation, warmUp,
} from '../helpers/placementInstallation.mjs';

const { ClassificationRetryService } = await import('../../services/classificationRetryService.mjs');
const { hasQualityRule } = await import('../../services/libraryTieRuleQuality.mjs');
const { readTieRules, removeTieRule, setTieRule } = await import('../../services/libraryTieRules.mjs');
const { MediaSyncLibraryStateService } = await import('../../services/mediaSyncLibraryStateService.mjs');
const { readHoldingLibraryIds } = await import('../../services/titleHoldingLibraries.mjs');

const RULE_TEXT = 'The title belongs to two libraries that hold the same kind of titles, and your rule for them chose this one.';
const KNOWN_TEXT = 'The request is for 4K, and your rule sends requests for 4K to this library. The title belongs to the other library of that rule.';
/** Set for each installation: the library for standard requests, and the one for 4K. */
let requested, movies, movies4k, nextTitle;

const takeTitle = () => requested[nextTitle++];
const request = async (title, quality, change) => rowOf((await classify(title, { ...(quality && { request_quality: quality }), ...change })).classification_id);
const setRule = (rule = 'by_request_quality', chosenLibraryId = movies4k) => setTieRule(db, { libraryIds: [movies, movies4k], rule, chosenLibraryId, actorId: 1 });
const dropRule = async () => { for (const { id } of await readTieRules(db)) await removeTieRule(db, { id, actorId: 1 }); };
const askEveryTime = value => base.query("INSERT INTO settings (key, value) VALUES ('require_all_confirmations', $1) ON CONFLICT (key) DO UPDATE SET value = $1", [String(value)]);
const store = (title, ...libraryIds) => insertItems(base, libraryIds.map(libraryId => ({ title, libraryId })));
const suggestionOf = ({ policy_question_answer: { recommendation } }) => [recommendation.leading_destination?.library_id ?? null, recommendation.why_not_automatic.reason_id];
const offeredBy = ({ policy_question_answer: { candidate_destinations: offered } }) => offered.map(({ library_id: id }) => id);
const waitingIds = async () => (await listWaiting()).map(({ id }) => String(id)).toSorted();
const keyOf = (title, isOwn = false) => `tmdb:${title.mediaType}:${title.tmdbId}${isOwn ? ':4k' : ''}`;
const reconcile = libraryId => new MediaSyncLibraryStateService({ db, logger }).reconcileAwaitingDecisions(libraryId);

/** An installation whose two libraries hold the same, with names as an operator would give them. */
async function openPair(installation, options) {
  const opened = await openInstallation(installation, options);
  ({ requested, libraryIds: [movies, movies4k] } = opened);
  nextTitle = 0;
  for (const [id, name] of [[movies, 'Movies'], [movies4k, 'Movies 4K']]) await base.query('UPDATE libraries SET name = $2 WHERE id = $1', [id, name]);
  return opened;
}
const use = async (...libraryIds) => {
  expect(await turnOn(libraryIds)).toHaveLength(libraryIds.length);
  await warmUp(requested[0], [movies, movies4k]);
};

usePlacementInstallation();
afterEach(async () => {
  await base.query('DELETE FROM library_tie_rules');
  await askEveryTime(false);
});

describe.each(['twins', 'same_contents_80_20'])('two libraries that hold the same (%s)', (setup) => {
  beforeAll(() => openPair(GENERATED_SETUPS[setup](4), { count: 80 }), 120_000);
  afterAll(closeInstallation);

  test('with a rule for the quality, a request goes to the library for its quality, and one that does not name it is asked', async () => {
    await setRule();
    await use(movies, movies4k);
    for (let round = 0; round < 6; round++) {
      for (const [quality, libraryId] of [['4k', movies4k], ['standard', movies]]) {
        const row = await request(takeTitle(), quality);
        expect(row).toMatchObject({ status: 'routed', library_id: libraryId, method: 'library_tie_rule', reason: RULE_TEXT, pending_reason: null, policy_question: null });
        const { contents_decision: decision, routing } = detailsOf(row);
        expect(routing).toBe('routed');
        expect(decision).toMatchObject({ action: 'place_from_contents', basis: 'tie_rule', libraryId });
        expect(decision.share).toBeGreaterThanOrEqual(decision.neededShare);
        expect(Number(row.confidence)).toBe(decision.share);
        await poll(() => scoreOf(row.id), 'the score');
        expect(await scoreOf(row.id)).toMatchObject({ status: 'scored', attempts: 0 });
      }
    }
    expect(sentTo()).toEqual(Array.from({ length: 6 }, () => [movies4k, movies]).flat());

    classificationService.routeToArr.mockClear();
    for (const quality of ['unknown', undefined]) {
      const { id, status, library_id: libraryId, pending_reason: pendingReason } = await request(takeTitle(), quality);
      expect({ status, libraryId, pendingReason }).toEqual({ status: 'awaiting_decision', libraryId: null, pendingReason: 'The request does not say whether it is for 4K.' });
      const item = await itemOf(id);
      expect(item.policy_question_reason).toMatchObject({ reason: 'not_separable', detail: 'The request does not say whether it is for 4K.' });
      expect(offeredBy(item)).toEqual(expect.arrayContaining([movies, movies4k]));
      expect(suggestionOf(item)[1]).not.toBe('library_tie_rule');
    }
    expect(sentTo()).toEqual([]);
    expect(logger.warn).not.toHaveBeenCalled();
  }, 60_000);

  test('with a rule that always chooses the same library, every request goes there, and only its switch counts', async () => {
    await setRule('always', movies);
    // A library that no rule sends titles to can't be switched on.
    expect(await turnOn([movies4k])).toEqual([]);
    await use(movies);
    for (const quality of ['4k', 'standard', 'unknown']) expect(await request(takeTitle(), quality)).toMatchObject({ status: 'routed', library_id: movies, method: 'library_tie_rule' });
    expect(sentTo()).toEqual([movies, movies, movies]);
  });

  test('a request for the library whose switch is off is asked, with that library as the suggestion', async () => {
    await setRule();
    for (const [on, off, quality, other] of [[movies, movies4k, '4k', 'standard'], [movies4k, movies, 'standard', '4k']]) {
      await base.query('UPDATE libraries SET contents_placement_enabled_at = NULL, contents_placement_confirmed_version = NULL');
      await use(on);
      classificationService.routeToArr.mockClear();
      expect(await request(takeTitle(), other)).toMatchObject({ status: 'routed', library_id: on, method: 'library_tie_rule' });
      const { id, status } = await request(takeTitle(), quality), item = await itemOf(id);
      expect(status).toBe('awaiting_decision');
      expect(item.policy_question_reason).toMatchObject({ reason: 'not_separable', detail: expect.stringContaining(`Your rule for them chooses ${off === movies ? 'Movies' : 'Movies 4K'}.`) });
      expect(suggestionOf(item)).toEqual([off, 'library_tie_rule']);
      expect(sentTo()).toEqual([on]);
      await answer(id, off);
      expect(await rowOf(id)).toMatchObject({ status: 'routed', library_id: off, method: 'manual_classification' });
      expect(sentTo()).toEqual([on, off]);
    }
  });

  test('a rule that is removed while a title is compared places nothing', async () => {
    await setRule();
    await use(movies, movies4k);
    const untouched = model.create, change = jest.fn(dropRule);
    jest.spyOn(model, 'create').mockImplementation(() => {
      const local = untouched();
      return { ...local, inspect: async (...args) => { await change(); return local.inspect(...args); } };
    });
    const { id, status } = await request(takeTitle(), '4k');
    expect(change).toHaveBeenCalled();
    expect(status).toBe('awaiting_decision');
    expect(sentTo()).toEqual([]);
    expect((await itemOf(id)).policy_question_reason.detail ?? '').not.toContain('Your rule');
  });

  test('without a rule nothing more is read than before, and no switch can be turned on', async () => {
    expect(await turnOn([movies, movies4k])).toEqual([]);
    await restartScoring({ ...db, query: base.query, withTransaction: base.withTransaction });
    const measure = async (quality) => {
      const title = takeTitle();
      statements.length = 0;
      const { id, status, pending_identity_key: key } = await request(title, quality);
      expect({ status, key }).toEqual({ status: 'awaiting_decision', key: keyOf(title) });
      await poll(() => scoreOf(id), 'the note for the score');
      return statements.toSorted();
    };
    await measure('standard');
    const standard = await measure('standard'), uhd = await measure('4k');
    expect(standard.filter(sql => /library_tie_rules/.test(sql))).toEqual([]);
    // Whether a request for 4K gets a question of its own is asked once, when it is saved.
    const more = uhd.filter(sql => /library_tie_rules/.test(sql));
    expect(more).toEqual([expect.stringContaining('SELECT EXISTS')]);
    expect(uhd.filter(sql => !more.includes(sql))).toEqual(standard);
  });
});

describe('two libraries of which the second holds copies of the first', () => {
  beforeAll(() => openPair(GENERATED_SETUPS.twins(9), { count: 60 }), 120_000);
  afterAll(closeInstallation);

  describe('the holds for every automatic placement win over the rule', () => {
    test('a paused library, and the question of a request for the other quality stays', async () => {
      await setRule();
      await use(movies4k);
      const title = takeTitle();
      const standard = await request(title, 'standard');
      for (let index = 0; index < 3; index++) {
        const { rows: [{ id }] } = await base.query(`INSERT INTO classification_history (title, tmdb_id, media_type, library_id, method, status, metadata)
          VALUES ('Invented', $1, 'movie', $2, 'library_tie_rule', 'corrected', $3) RETURNING id`, [900_000 + index, movies,
          { classification_details: { routing: 'routed', destination_decision: { libraryId: movies4k } } }]);
        await base.query("INSERT INTO classification_corrections (classification_id, original_library_id, corrected_library_id, corrected_by) VALUES ($1, $2, $3, 'operator')", [id, movies4k, movies]);
      }
      const held = await request(title, '4k');
      expect(held).toMatchObject({ status: 'awaiting_decision', library_id: null, method: 'library_tie_rule', pending_identity_key: keyOf(title, true) });
      const item = await itemOf(held.id);
      expect(item.policy_question_reason).toMatchObject({ reason: 'library_paused', headline: expect.stringContaining('Movies 4K') });
      expect(suggestionOf(item)).toEqual([movies4k, 'library_paused']);
      expect(await rowOf(standard.id)).toEqual(standard);
      // The next request for 4K replaces its own earlier question and nothing else.
      const again = await request(title, '4k');
      expect(await waitingIds()).toEqual([standard.id, again.id].map(String).toSorted());
      expect((await rowOf(held.id)).status).toBe('reclassified');
      expect(sentTo()).toEqual([]);
    });

    test('the setting to ask before every placement, for a title that is new, known or remembered', async () => {
      await setRule();
      await use(movies, movies4k);
      const [fresh, known, remembered] = [takeTitle(), takeTitle(), takeTitle()];
      await store(known, movies);
      await base.query("INSERT INTO learned_corrections (tmdb_id, media_type, corrected_library_id, title, corrected_by) VALUES ($1, 'movie', $2, 'Invented', 'operator')", [remembered.tmdbId, movies]);
      await askEveryTime(true);
      for (const title of [fresh, known, remembered]) {
        const { id, status, library_id: libraryId } = await request(title, '4k');
        expect({ status, libraryId }).toEqual({ status: 'awaiting_decision', libraryId: null });
        const item = await itemOf(id);
        expect(suggestionOf(item)[0]).toBe(movies4k);
        expect(offeredBy(item)).toContain(movies4k);
      }
      expect(sentTo()).toEqual([]);
    });
  });

  describe('a request for 4K of a title that is known', () => {
    test('goes to the library for 4K while only the other one holds it', async () => {
      await setRule();
      await use(movies4k);
      const title = takeTitle();
      await store(title, movies);
      expect(await readHoldingLibraryIds(db, { tmdbId: title.tmdbId, mediaType: 'movie' })).toEqual([movies]);
      for (const quality of ['standard', 'unknown', undefined]) expect(await request(title, quality)).toMatchObject({ method: 'existing_media', library_id: movies });
      expect(sentTo()).toEqual([]);

      const placed = await request(title, '4k');
      expect(placed).toMatchObject({ status: 'routed', library_id: movies4k, method: 'library_tie_rule', confidence: '100.00', reason: KNOWN_TEXT });
      expect(detailsOf(placed).contents_decision).toMatchObject({ basis: 'tie_rule', libraryId: movies4k, policyLibraryId: movies, contents: 'not_run' });
      expect(sentTo()).toEqual([movies4k]);
      await poll(() => scoreOf(placed.id), 'the note for the score');
      expect(await scoreOf(placed.id)).toMatchObject({ status: 'not_applicable', reason_code: 'known_title' });

      // It has arrived by now.
      await store(title, movies4k);
      expect(await readHoldingLibraryIds(db, { tmdbId: title.tmdbId, mediaType: 'movie' })).toEqual([movies, movies4k]);
      expect((await request(title, '4k')).method).toBe('existing_media');
      expect(sentTo()).toEqual([movies4k]);
    });

    test('is already in a library without a rule, with one that does not go by quality, and while the switch is off', async () => {
      const title = takeTitle(), expectAsToday = async () => expect(await request(title, '4k')).toMatchObject({ method: 'existing_media', library_id: movies });
      await store(title, movies);
      await expectAsToday();
      await setRule('always', movies4k);
      await use(movies4k);
      await expectAsToday();
      await setRule('by_request_quality', movies4k);
      await base.query('UPDATE libraries SET contents_placement_enabled_at = NULL, contents_placement_confirmed_version = NULL');
      await expectAsToday();
      expect(sentTo()).toEqual([]);
    });

    test('is asked when a hard limit of the library for 4K keeps it out, or could not be checked', async () => {
      await setRule();
      await use(movies4k);
      const { rows: [{ id: presetId }] } = await base.query(`INSERT INTO content_presets (key, name, signals, is_system)
        VALUES ('limit-4k', 'Invented limit', $1, false) RETURNING id`, [{ certifications: { constraint_mode: 'strict', mode: 'max', max: 'PG' } }]);
      await base.query('INSERT INTO policy_presets (policy_id, preset_id, weight) SELECT id, $2, 1 FROM library_policies WHERE library_id = $1', [movies4k, presetId]);
      try {
        for (const [rating, detail, suggested] of [['R', 'ruled_library_excluded', null], [null, 'rule_not_checked', movies4k]]) {
          const title = takeTitle();
          await store(title, movies);
          const { id, status, metadata } = await request(title, '4k', { content_rating: rating });
          expect(status).toBe('awaiting_decision');
          expect(metadata.classification_details.contents_decision).toMatchObject({ action: 'ask', basis: 'tie_rule', detail });
          const item = await itemOf(id);
          expect(offeredBy(item)).toEqual(expect.arrayContaining([movies, movies4k]));
          expect(suggestionOf(item)[1] === 'library_tie_rule' ? suggestionOf(item)[0] : null).toBe(suggested);
        }
        expect(sentTo()).toEqual([]);
      } finally {
        await base.query('DELETE FROM policy_presets WHERE preset_id = $1', [presetId]);
        await base.query('DELETE FROM content_presets WHERE id = $1', [presetId]);
      }
    });

    test('also when the operator chose the other library for it before', async () => {
      const title = takeTitle();
      const { id } = await request(title, 'standard');
      await answer(id, movies);
      await setRule();
      await use(movies4k);
      expect(await request(title, 'standard')).toMatchObject({ method: 'exact_match', library_id: movies, status: 'routed' });
      expect(await request(title, '4k')).toMatchObject({ method: 'library_tie_rule', library_id: movies4k, status: 'routed', reason: KNOWN_TEXT });
      expect(sentTo()).toEqual([movies, movies, movies4k]);
    });
  });

  describe('two waiting questions for one title', () => {
    let title, standard, uhd;
    const ask = async () => {
      title = takeTitle();
      [standard, uhd] = [await request(title, 'standard'), await request(title, '4k')];
    };
    beforeEach(async () => {
      await setRule();
      await ask();
      expect([standard, uhd].map(row => [row.status, row.pending_identity_key])).toEqual([['awaiting_decision', keyOf(title)], ['awaiting_decision', keyOf(title, true)]]);
      expect(await waitingIds()).toEqual([standard.id, uhd.id].map(String).toSorted());
    });

    test.each([['the standard one first', false], ['the one for 4K first', true]])('are answered one by one, %s', async (_name, isReversed) => {
      const order = [[standard, movies], [uhd, movies4k]];
      if (isReversed) order.reverse();
      const [[first, firstLibrary], [second, secondLibrary]] = order;
      await answer(first.id, firstLibrary);
      expect(await rowOf(second.id)).toEqual(second);
      expect(await waitingIds()).toEqual([String(second.id)]);
      await answer(second.id, secondLibrary);
      expect(await waitingIds()).toEqual([]);
      for (const [{ id }, libraryId] of order) expect(await rowOf(id)).toMatchObject({ status: 'routed', library_id: libraryId, method: 'manual_classification' });
      expect(sentTo()).toEqual([firstLibrary, secondLibrary]);
    });

    test('each is replaced only by a request for its own quality', async () => {
      const newer4k = await request(title, '4k');
      expect(await waitingIds()).toEqual([standard.id, newer4k.id].map(String).toSorted());
      const newerStandard = await request(title, 'unknown');
      expect(await waitingIds()).toEqual([newerStandard.id, newer4k.id].map(String).toSorted());
      expect([await rowOf(uhd.id), await rowOf(standard.id)].map(({ metadata }) => metadata.pending_decision_lifecycle.superseded_by_classification_id))
        .toEqual([newer4k.id, newerStandard.id].map(Number));
    });

    test('one that is tried again comes back as itself', async () => {
      const retry = new ClassificationRetryService({ db, logger });
      for (const [before, other, isOwn] of [[uhd, standard, true], [standard, null, false]]) {
        const { queued, taskId } = await retry.retrySingle({ classificationId: before.id, actor: 'operator', taskSource: 'manual_retry' });
        expect(queued).toBe(true);
        const { rows: [task] } = await base.query('SELECT payload, source_classification_id, source FROM task_queue WHERE id = $1', [taskId]);
        await base.query('DELETE FROM task_queue WHERE id = $1', [taskId]);
        const { classification_id: id } = await classificationService.classifyQueueTask(await claimTask(), task.payload);
        expect(await rowOf(id)).toMatchObject({ status: 'awaiting_decision', pending_identity_key: keyOf(title, isOwn), metadata: { request: { quality: isOwn ? '4k' : 'standard' } } });
        if (other) expect(await rowOf(other.id)).toEqual(other);
      }
      expect(await waitingIds()).toHaveLength(2);
    });

    test('a title that arrives in the library for standard requests closes only that question', async () => {
      await store(title, movies);
      expect(await reconcile(movies)).toBe(1);
      expect(await rowOf(standard.id)).toMatchObject({ status: 'completed', library_id: movies, method: 'source_library' });
      expect(await rowOf(uhd.id)).toEqual(uhd);
      expect(await waitingIds()).toEqual([String(uhd.id)]);
      await store(title, movies4k);
      expect(await reconcile(movies4k)).toBe(1);
      expect(await rowOf(uhd.id)).toMatchObject({ status: 'completed', library_id: movies4k });
    });

    test('a title that arrives in the library for 4K closes both, as any library does today', async () => {
      await store(title, movies4k);
      expect(await reconcile(movies4k)).toBe(2);
      expect(await waitingIds()).toEqual([]);
    });

    test.each([
      ['the rule is removed', dropRule],
      ['the rule goes by something else', () => setRule('always', movies4k)],
      ['the library for 4K is not active', () => base.query('UPDATE libraries SET is_active = false WHERE id = $1', [movies4k])],
    ])('after %s, any library that holds the title closes both', async (_name, change) => {
      await store(title, movies);
      await change();
      expect(await hasQualityRule(db, 'movie')).toBe(false);
      const closed = await reconcile(movies);
      await base.query('UPDATE libraries SET is_active = true WHERE id = $1', [movies4k]);
      expect(closed).toBe(2);
    });

    test('after the rule is removed both can still be answered, and new requests share one question again', async () => {
      await dropRule();
      const later = await request(title, '4k');
      expect(later.pending_identity_key).toBe(keyOf(title));
      expect(await waitingIds()).toEqual([uhd.id, later.id].map(String).toSorted());
      await answer(uhd.id, movies4k);
      await answer(later.id, movies);
      expect(await waitingIds()).toEqual([]);
    });
  });

  test('a question from before the rule keeps the key that it shared', async () => {
    const title = takeTitle(), before = await request(title, '4k');
    expect(before.pending_identity_key).toBe(keyOf(title));
    await setRule();
    const uhd = await request(title, '4k');
    expect(await waitingIds()).toEqual([before.id, uhd.id].map(String).toSorted());
    const standard = await request(title, 'standard');
    expect(await waitingIds()).toEqual([uhd.id, standard.id].map(String).toSorted());
  });

  test('a rule for libraries of another kind changes nothing for movies', async () => {
    const { rows } = await base.query("INSERT INTO libraries (name, external_id, media_type, is_active) VALUES ('Series', 'series', 'tv', true), ('Series 4K', 'series-4k', 'tv', true) RETURNING id");
    const [first, second] = rows.map(({ id }) => id);
    try {
      await setTieRule(db, { libraryIds: [first, second], rule: 'by_request_quality', chosenLibraryId: second, actorId: 1 });
      expect([await hasQualityRule(db, 'movie'), await hasQualityRule(db, 'tv')]).toEqual([false, true]);
      const title = takeTitle();
      expect((await request(title, '4k')).pending_identity_key).toBe(keyOf(title));
    } finally { await base.query('DELETE FROM libraries WHERE id = ANY($1::integer[])', [[first, second]]); }
  });
});

describe('two libraries for series', () => {
  beforeAll(() => openPair(generateInstallation({ seed: 5, mediaTypes: ['tv'], place: (_, random) => (random.chance(0.7) ? [1, 2] : [1]) }),
    { count: 20, mediaTypes: ['tv'] }), 120_000);
  afterAll(closeInstallation);

  test('one without a TVDB ID could not be moved afterwards, so it is asked, also when a library holds it', async () => {
    await setRule();
    await use(movies, movies4k);
    const [fresh, known] = [takeTitle(), takeTitle()];
    await store(known, movies);
    for (const title of [fresh, known]) {
      const { id, status, pending_reason: pendingReason } = await request(title, '4k');
      expect({ status, pendingReason }).toEqual({ status: 'awaiting_decision', pendingReason: 'This title has no saved TVDB ID, so it may not be possible to move it afterwards.' });
      expect(suggestionOf(await itemOf(id))).toEqual([movies4k, 'library_tie_rule']);
      expect(sentTo()).toEqual([]);
    }
    for (const title of [fresh, known]) expect(await request(title, '4k', { tvdb_id: 700_000 + title.tmdbId })).toMatchObject({ status: 'routed', library_id: movies4k, method: 'library_tie_rule' });
  });
});

describe('several kinds of titles, each divided over two libraries', () => {
  let libraryIds;
  beforeAll(async () => { ({ libraryIds } = await openPair(GENERATED_SETUPS.different_contents_each_halved(7), { count: 120 })); }, 120_000);
  afterAll(closeInstallation);

  test('the rule places only what belongs to its own two libraries', async () => {
    await setRule();
    expect(await turnOn(libraryIds.slice(2))).toEqual([]);
    expect(await turnOn([movies, movies4k])).toHaveLength(2);
    await warmUp(requested[0], libraryIds);
    const placed = [], asked = [];
    for (const [index, title] of requested.entries()) {
      const quality = index % 2 === 0 ? '4k' : 'standard', row = await request(title, quality);
      if (row.status !== 'routed') { asked.push(title); continue; }
      expect(row).toMatchObject({ method: 'library_tie_rule', library_id: quality === '4k' ? movies4k : movies });
      placed.push(title);
    }
    // The kinds that these two hold. Two in a hundred titles were put in a library for another kind on purpose.
    const belongs = ({ kind }) => kind <= 3;
    expect(placed.length).toBeGreaterThan(20);
    expect(placed.filter(belongs).length / placed.length).toBeGreaterThanOrEqual(0.95);
    expect(asked.filter(title => !belongs(title)).length).toBeGreaterThan(20);
    expect(sentTo()).toHaveLength(placed.length);
  }, 120_000);

  test('a rule for two libraries that can be told apart is ignored', async () => {
    // Without the pair rule nothing here can be switched on, so both runs have it.
    await setRule();
    expect(await turnOn([movies, movies4k])).toHaveLength(2);
    await warmUp(requested[0], libraryIds);
    const run = async () => {
      const outcomes = [];
      for (const title of requested.slice(0, 30)) {
        const { status, library_id: libraryId, method } = await rowOf((await classificationService.classify({ ...toRequestBody(title), request_quality: '4k' })).classification_id);
        outcomes.push({ status, libraryId, method });
      }
      await base.query('DELETE FROM classification_history');
      return outcomes;
    };
    const before = await run();
    expect(before.some(({ status }) => status === 'routed')).toBe(true);
    await setTieRule(db, { libraryIds: [movies, libraryIds[2]], rule: 'by_request_quality', chosenLibraryId: libraryIds[2], actorId: 1 });
    expect(await run()).toEqual(before);
  }, 120_000);
});
