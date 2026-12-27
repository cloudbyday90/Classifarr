/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import { buildClassificationRouteSafetyProjection } from '../../services/classificationRouteSafetyGate.mjs';
import { readContentsCandidates } from '../../services/libraryContentsCandidates.mjs';
import { isDecidedByContents } from '../../services/libraryContentsDecision.mjs';
import { issueRememberedPlacementReceipt } from '../../services/rememberedPlacementReceipt.mjs';
import { contentsAnswer, libraryRow, placementEntry, policyTitle, tieRule } from '../fixtures/placementCombination.mjs';
import { contentsRecord, learnedAbout, learnedAboutPair } from '../fixtures/placementQuestion.mjs';
import { createMockLogger, createNamedMockModule } from '../helpers/mockFactory.mjs';

const database = { query: jest.fn(async () => ({ rows: [] })) };
const deliver = jest.fn(async () => ({ sent: true }));
jest.unstable_mockModule('../../config/database.mjs', () => createNamedMockModule('pool', database));
jest.unstable_mockModule('../../services/discordDelivery.mjs', () => ({ discordDelivery: { send: deliver } }));

const { ClassificationService } = await import('../../services/classificationServiceCore.mjs');
const { sendPendingDecisionNotification } = await import('../../services/discordPendingNotification.mjs');
const { ensureDecisionQuestion } = await import('../../services/classificationRoutingServiceShared.mjs');
const { createPlacementCombination } = await import('../../services/placementCombination.mjs');
const { buildPlacementQuestionReason } = await import('../../services/placementQuestionContents.mjs');
const { buildPolicyRuntimeQuestionAnswerContract } = await import('../../services/policyRuntimeQuestionAnswerContract.mjs');

const NAMES = new Map([[1, 'Movies'], [2, 'Movies 4K'], [3, 'Documentaries']]);
const IDS = [...NAMES.keys()];
const PAUSE = { corrected: 0, placements: 0, resumed_at: null };
const BY_QUALITY = tieRule('by_request_quality');
const PAIRS = { 1: { withLibraryId: 2 }, 2: { withLibraryId: 1 } };
const inUse = { 1: 'in_use', 2: 'in_use' };
/** Movies and Movies 4K hold the title together with 95 of 100. */
const both = contentsRecord({ shares: [55, 40, 5] });
const answer = (record = both, learned = learnedAboutPair(3)) => contentsAnswer(record, { learned });
const lost = () => jest.fn(async () => { throw new Error('connection lost'); });
let logger, pause;

/** What the database of the holds answers: the pause of a library and the threshold for automatic placement. */
const holdsDatabase = { query: jest.fn(async (sql, [ids] = []) => {
  if (!sql.includes('automatic_placement_resumed_at')) return { rows: ids.map(id => ({ library_id: id, auto_classify_threshold: 85, prompt_threshold: 60, setting_value: '85' })) };
  if (pause === null) throw new Error('connection lost');
  return { rows: [pause] };
}) };

beforeEach(() => { logger = createMockLogger(); pause = PAUSE; });

const readableRow = (id, options) => ({ ...libraryRow(id, options), name: NAMES.get(id) });
const entriesFor = (states, pairs = PAIRS) => new Map(Object.entries(states).filter(([, state]) => state !== 'off')
  .map(([id, state]) => [Number(id), placementEntry(state, { neededShare: 85, pair: pairs[id] ?? null })]));

/** One title from the end of current scoring to the answer whether it is placed, with rules, switches and holders as given. */
async function decide({ result, metadata }, { states = inUse, rules = [BY_QUALITY], quality = '4k', contents = answer(), holders = [1], notSeparable = true,
  activeIds = IDS, requireAllConfirmations = false, ...readers } = {}) {
  metadata.request = { quality };
  const libraries = activeIds.map(id => readableRow(id, { enabled: (states[id] ?? 'off') !== 'off', mediaType: metadata.media_type }));
  const reads = {
    readStates: jest.fn(async () => entriesFor(states, rules.length > 0 ? PAIRS : {})), readRules: jest.fn(async () => rules), readHolders: jest.fn(async () => holders),
    checkRules: jest.fn(async () => 'allowed'),
    readRulePairs: jest.fn(async () => rules.map(({ libraryIds, rule, chosenLibraryId }) => ({ libraryIds, notSeparable, rule: { rule, chosenLibraryId } }))),
    compare: jest.fn(async ({ candidates, states: entries }) => (isDecidedByContents({ candidates, states: entries }) ? contents : null)), ...readers,
  };
  const service = new ClassificationService({ db: holdsDatabase, createLogger: () => logger, classificationRoutingService: { ensureDecisionQuestion },
    combinePlacement: createPlacementCombination({ database: holdsDatabase, logger, ...reads, readDecider: () => reads.compare,
      readThresholds: async (_db, ids) => new Map([...ids].map(id => [id, { automatic: 85 }])) }) });
  const combined = await service.combineWithContents({ ...result, libraries, ...(result.library && { library: libraries.find(({ id }) => id === result.library.id) }) },
    { metadata, mediaType: metadata.media_type, isQueued: false });
  const route = await service.decideAutoRoute({ metadata, result: combined.result, requireAllConfirmations });
  return { ...combined, route, reads, metadata };
}

/** A title that current scoring leaves open, with its question. */
async function openTitle(options = {}) {
  const title = policyTitle({ chosen: 1, method: 'signal_calculation', asks: true, ...options });
  await ensureDecisionQuestion({ ...title, libraries: IDS.map(id => readableRow(id, { mediaType: title.metadata.media_type })) });
  return title;
}
const summarize = ({ route, result }) => (route.shouldRoute ? `place in ${NAMES.get(result.library.id)}, ${route.reason}` : 'ask');

/** The question as the operator reads it, from the History row. */
function explain({ result, metadata }, { contents = both, learned = learnedAboutPair(3) } = {}) {
  const row = JSON.parse(JSON.stringify({ id: 41, title: metadata.title, year: metadata.year, media_type: metadata.media_type, tmdb_id: metadata.tmdb_id, method: result.method,
    confidence: result.confidence, status: 'awaiting_decision', pending_reason: result.pending_reason, policy_question: result.policy_question,
    metadata: { classification_details: { routing: 'not_final', contents_decision: result.contents_decision, route_safety: buildClassificationRouteSafetyProjection(result.route_safety) } } }));
  const contract = buildPolicyRuntimeQuestionAnswerContract({ classification: row, question: row.policy_question });
  return { row, contract, reason: buildPlacementQuestionReason({ classification: row, answerContract: contract, contents, learned, libraryNames: NAMES }) };
}
const suggested = ({ contract: { recommendation } }) => [recommendation.leading_destination?.library_id ?? null, recommendation.why_not_automatic.reason_id];

describe('a rule for two libraries that hold the same', () => {
  test.each([
    ['4k', 'place in Movies 4K, library_tie_rule'], ['standard', 'place in Movies, library_tie_rule'], ['unknown', 'ask'],
  ])('by the quality of the request: %s', async (quality, outcome) => {
    for (const title of [await openTitle(), policyTitle({ chosen: 1 }), policyTitle({ chosen: 2 }), policyTitle({ chosen: 1, method: 'signal_calculation' })]) {
      const found = await decide(title, { quality });
      expect(summarize(found)).toBe(outcome);
      if (outcome === 'ask') continue;
      expect(found.isPlaced).toBe(true);
      expect(found.result).toMatchObject({ method: 'library_tie_rule', confidence: 95, needs_clarification: false,
        reason: 'The title belongs to two libraries that hold the same kind of titles, and your rule for them chose this one.',
        contents_decision: { action: 'place_from_contents', basis: 'tie_rule', share: 95, neededShare: 85, contentsLibraryId: 1 } });
    }
  });

  test('that always chooses the same one does not look at the quality', async () => {
    for (const quality of ['4k', 'standard', 'unknown']) {
      const found = await decide(await openTitle(), { quality, rules: [tieRule('always', { chosenLibraryId: 1 })], states: { 1: 'in_use' } });
      expect(summarize(found)).toBe('place in Movies, library_tie_rule');
    }
  });

  test('is read once with the switches and once more before the placement, and only for a library that has one', async () => {
    const placed = await decide(await openTitle());
    expect([placed.reads.readStates, placed.reads.readRules].map(({ mock }) => mock.calls.length)).toEqual([2, 2]);
    const asked = await decide(await openTitle(), { quality: 'unknown' });
    expect(asked.reads.readRules).toHaveBeenCalledTimes(1);

    const without = await decide(await openTitle(), { rules: [], contents: answer(contentsRecord(), learnedAbout(3)) });
    expect(summarize(without)).toBe('place in Movies, contents_strong_match');
    for (const read of ['readRules', 'readRulePairs', 'readHolders']) expect(without.reads[read]).not.toHaveBeenCalled();
    expect(without.reads.compare).toHaveBeenCalledTimes(1);
  });

  test.each([
    ['removed', [BY_QUALITY], [], 'ask'],
    ['turned around', [BY_QUALITY], [tieRule('by_request_quality', { chosenLibraryId: 1 })], 'place in Movies, library_tie_rule'],
  ])('that is %s while the title is compared', async (_name, before, after, outcome) => {
    let reads = 0;
    const readRules = jest.fn(async () => (reads++ === 0 ? before : after));
    expect(summarize(await decide(await openTitle(), { readRules }))).toBe(outcome);
    expect(readRules).toHaveBeenCalledTimes(2);
  });

  test('does not place a title when the switch of its library is turned off while the title is compared', async () => {
    let reads = 0;
    const readStates = jest.fn(async () => entriesFor(reads++ === 0 ? inUse : { 1: 'in_use' }));
    expect(summarize(await decide(await openTitle(), { readStates }))).toBe('ask');
  });

  test('that cannot be read places nothing, and the question says so', async () => {
    let reads = 0;
    const onlyOnce = () => jest.fn(async () => { if (reads++ > 0) throw new Error('connection lost'); return [BY_QUALITY]; });
    for (const [title, readRules] of [[await openTitle(), lost()], [policyTitle({ chosen: 1 }), lost()], [policyTitle({ chosen: 3 }), lost()], [await openTitle(), onlyOnce()]]) {
      const found = await decide(title, { readRules });
      expect(summarize(found)).toBe('ask');
      const { reason, contract, row } = explain(found);
      expect(reason).toMatchObject({ reason: 'source_failed', detail: "It couldn't read your rules for libraries that hold the same kind of titles.", try_again_first: true });
      expect(row.pending_reason).toBe('Classifarr could not read your rules for libraries that hold the same kind of titles.');
      expect(contract.candidate_destinations.map(({ library_id: id }) => id)).toEqual(expect.arrayContaining([1, 2]));
      expect(contract.recommendation.why_not_automatic.reason_id).not.toBe('library_tie_rule');
    }
    expect(JSON.stringify(logger.warn.mock.calls)).not.toMatch(/Movies|Invented/);
  });

  test('loses against current scoring that would place the title in a third library', async () => {
    const found = await decide(policyTitle({ chosen: 3 }));
    expect(summarize(found)).toBe('ask');
    const { reason, contract } = explain(found);
    expect(reason).toMatchObject({ reason: 'sources_disagree', headline: 'The current scoring points to Documentaries; what is already in your libraries points to Movies.' });
    expect(contract.candidate_destinations.map(({ library_id: id }) => id)).toEqual(expect.arrayContaining([1, 2, 3]));
  });

  describe('the holds for every automatic placement win', () => {
    test.each([
      ['a paused library', 'library_paused', {}, () => { pause = { ...PAUSE, corrected: 3, placements: 20 }; }],
      ['a pause that could not be read', 'placement_pause_unknown', {}, () => { pause = null; }],
      ['the setting to ask before every placement', 'confirmation_required', { requireAllConfirmations: true }, () => {}],
    ])('%s', async (_name, reason, options, prepare) => {
      prepare();
      const found = await decide(await openTitle(), options);
      expect(found.route).toEqual({ shouldRoute: false, reason });
      expect(found.result).toMatchObject({ method: 'library_tie_rule', library: { id: 2 } });
    });

    test('a limit of another library that nobody could check, when that library could be the right one', async () => {
      const skipped = standing => answer(contentsRecord({ shares: [55, 40], excluded: [{ libraryId: 3, reason: 'hard_limit_unknown' }],
        unreadable: [{ libraryId: 3, share: standing === 'close' ? 40 : 1, standing }] }), learnedAboutPair(2));
      const title = () => openTitle({ excluded: { 3: 'hard_limit_unknown' } });
      expect((await decide(await title(), { contents: skipped('close') })).route).toEqual({ shouldRoute: false, reason: 'hard_limit_unreadable' });
      expect(summarize(await decide(await title(), { contents: skipped('behind') }))).toBe('place in Movies 4K, library_tie_rule');
    });

    test('a series without a TVDB ID', async () => {
      const found = await decide(await openTitle({ mediaType: 'tv' }));
      expect(summarize(found)).toBe('ask');
      expect(explain(found).reason).toMatchObject({ reason: 'not_strong_enough', detail: 'This title has no saved TVDB ID, so it may not be possible to move it afterwards.' });
      expect(suggested(explain(found))).toEqual([2, 'library_tie_rule']);
      expect(summarize(await decide(await openTitle({ mediaType: 'tv', tvdbId: 4711 })))).toBe('place in Movies 4K, library_tie_rule');
    });
  });
});

describe('a question about two libraries that hold the same', () => {
  const HEADLINE = 'Movies 4K and Movies hold the same kind of titles.';
  const UNCLEAR = "Classifarr can't tell from their contents which one Invented title belongs in.";

  test('suggests the library that the rule chooses, in the app and on Discord', async () => {
    const found = await decide(await openTitle(), { states: { 1: 'in_use' } }), shown = explain(found);
    expect(shown.reason).toMatchObject({ reason: 'not_separable', headline: HEADLINE, detail: `${UNCLEAR} Your rule for them chooses Movies 4K.`, separating: null });
    expect(shown.contract.recommendation).toMatchObject({ source: 'held_placement', leading_destination: { library_id: 2 }, policy_destination: { library_id: 1 },
      why_not_automatic: { reason_id: 'library_tie_rule', message: 'Your rule for two libraries that hold the same kind of titles chooses this one.' } });
    expect(shown.row.pending_reason).toBe('Two of your libraries hold the same kind of titles.');
    // The same without the score, which can be missing: the reason was settled when the title was decided.
    expect(explain(found, { contents: null, learned: null }).reason).toMatchObject({ reason: 'not_separable', headline: HEADLINE });

    database.query.mockImplementation(async sql => ({ rows: sql.includes('discord_message_id') ? [{ discord_message_id: null }] : IDS.map(id => ({ id, name: NAMES.get(id) })) }));
    await sendPendingDecisionNotification({ ...shown.row.metadata, title: shown.row.title, year: shown.row.year, media_type: 'movie', tmdb_id: shown.row.tmdb_id },
      { ...found.result, classification_id: 41 }, { client: { channels: { fetch: async () => ({}) } }, channelId: 'invented', config: { enabled: true },
        warnFn: message => { throw new Error(message.category); } });
    database.query.mockImplementation(async () => ({ rows: [] }));
    const { payload } = deliver.mock.calls.at(-1)[0];
    expect(JSON.stringify(payload.embeds[0])).toContain('Your rule chooses Movies 4K. Confirm it or choose a different destination.');
    expect(JSON.stringify(payload.embeds[0])).not.toContain('was going to place');
  });

  test('says that the request does not name its quality, and suggests nothing by the rule', async () => {
    for (const quality of ['unknown', undefined]) {
      const found = await decide(await openTitle(), { quality: quality ?? null }), shown = explain(found);
      expect(shown.reason).toMatchObject({ reason: 'not_separable', headline: 'Movies and Movies 4K hold the same kind of titles.', detail: 'The request does not say whether it is for 4K.' });
      expect(shown.row.pending_reason).toBe('The request does not say whether it is for 4K.');
      expect(suggested(shown)[1]).not.toBe('library_tie_rule');
      expect(shown.contract.candidate_destinations.map(({ library_id: id }) => id)).toEqual(expect.arrayContaining([1, 2]));
    }
  });

  test('without a rule is the one that it was before', async () => {
    const today = await decide(await openTitle(), { states: {}, rules: [] });
    const found = await decide(await openTitle(), { rules: [] });
    expect(explain(found).reason).toEqual(explain(today).reason);
    expect(explain(found).reason.detail).toBe(UNCLEAR);
    expect(suggested(explain(found))).toEqual(suggested(explain(today)));
  });

  test('names the library that the rule chooses when it can\'t take the title', async () => {
    const record = contentsRecord({ shares: [96, 0, 4] });
    for (const field of ['ranking', 'candidates']) record.result[field] = record.result[field].filter(({ libraryId }) => libraryId !== 2);
    const found = await decide(await openTitle({ excluded: { 2: 'hard_limit' } }), { contents: answer(record) });
    expect(summarize(found)).toBe('ask');
    expect(explain(found, { contents: record }).reason).toMatchObject({ reason: 'not_separable', detail: "Your rule for them chooses Movies 4K, which can't take this title." });
  });
});

describe('a request for 4K of a title that is known', () => {
  const evidence = { libraries: IDS.map(id => readableRow(id)), relatedEvidence: [] };
  const known = (method, libraryId, options) => {
    const { metadata } = policyTitle({ chosen: null, ...options });
    const result = { method, library: readableRow(libraryId), confidence: 100, reason: 'Invented reason', ...evidence };
    return { metadata, result: method === 'existing_media' ? result : issueRememberedPlacementReceipt(result, metadata) };
  };
  const KNOWN = [['a library holds', 'existing_media'], ['the operator corrected', 'manual_correction'], ['was placed before', 'exact_match']];

  test.each(KNOWN)('that %s goes to the library for 4K by the rule', async (_name, method) => {
    // Only the switch of the library that receives it counts, and no test has to show anything about the pair.
    for (const options of [{}, { states: { 2: 'in_use' } }, { states: { 2: 'not_in_use' } }, { notSeparable: null }, { holders: [1, 3] }]) {
      const found = await decide(known(method, 1), options);
      expect(summarize(found)).toBe('place in Movies 4K, library_tie_rule');
      expect(found.result).toMatchObject({ confidence: 100, contents_decision: { action: 'place_from_contents', basis: 'tie_rule', libraryId: 2, policyLibraryId: 1, contents: 'not_run' },
        reason: 'The request is for 4K, and your rule sends requests for 4K to this library. The title belongs to the other library of that rule.' });
      expect(found.reads.compare).not.toHaveBeenCalled();
      // The switches and the rule are the last that is read.
      expect(found.reads.checkRules.mock.calls).toEqual([[found.metadata, 2]]);
      const order = ['readRules', 'readHolders', 'checkRules', 'readStates', 'readRulePairs'].map(name => found.reads[name].mock.invocationCallOrder[0]);
      expect(order).toEqual([...order].sort((a, b) => a - b));
      expect(readContentsCandidates(found.result, found.metadata)).toEqual({ unknown: 'known_title' });
    }
  });

  test.each([
    ['the request is for the standard quality', { quality: 'standard' }],
    ['the quality is not known', { quality: 'unknown' }],
    ['there is no rule', { rules: [] }],
    ['the rule always chooses the same library', { rules: [tieRule('always')] }],
    ['the switch of the library for 4K is off', { states: { 1: 'in_use' } }],
    ['the library for 4K holds it already', { holders: [1, 2] }],
    ['the two libraries can be told apart by now', { notSeparable: false }],
    ['the library for 4K is not active', { activeIds: [1, 3], states: { 1: 'in_use', 2: 'in_use' } }],
  ])('is treated as today when %s', async (_name, options) => {
    for (const [, method] of KNOWN) {
      const today = await decide(known(method, 1), { ...options, states: {} }), found = await decide(known(method, 1), options);
      expect(found.route).toEqual(today.route);
      expect(found.result).toMatchObject({ method, library: { id: 1 } });
      expect(found.result).not.toHaveProperty('contents_decision');
      expect(found.isPlaced).toBe(false);
    }
  });

  test('is in the library for 4K only, or was put there by the operator: that stays', async () => {
    expect((await decide(known('existing_media', 2), { holders: [2] })).route).toEqual({ shouldRoute: false, reason: 'already_in_library' });
    const remembered = await decide(known('manual_correction', 2), { holders: [] });
    expect([remembered.route.reason, remembered.result.library.id]).toEqual(['remembered_placement', 2]);
  });

  test('says nothing about a title from a media-server library that is being checked', async () => {
    const found = await decide({ ...known('existing_media', 1), result: { ...known('existing_media', 1).result, method: 'source_library' } });
    expect(found.route.reason).toBe('already_in_library');
    expect(found.reads.readRules).not.toHaveBeenCalled();
  });

  test('is read for nothing else than a request for 4K', async () => {
    const found = await decide(known('existing_media', 1), { quality: 'standard' });
    for (const read of ['readRules', 'readRulePairs', 'readHolders', 'checkRules', 'readStates']) expect(found.reads[read]).not.toHaveBeenCalled();
    const without = await decide(known('existing_media', 1), { rules: [] });
    expect(without.reads.readRules).toHaveBeenCalledTimes(1);
    for (const read of ['readRulePairs', 'readHolders', 'checkRules', 'readStates']) expect(without.reads[read]).not.toHaveBeenCalled();
  });

  test('the holds win', async () => {
    expect((await decide(known('existing_media', 1), { requireAllConfirmations: true })).route).toEqual({ shouldRoute: false, reason: 'confirmation_required' });
    pause = { ...PAUSE, corrected: 3, placements: 20 };
    expect((await decide(known('existing_media', 1))).route).toEqual({ shouldRoute: false, reason: 'library_paused' });
  });

  test('a series without a TVDB ID is asked about, with the library for 4K as the suggestion', async () => {
    const found = await decide(known('existing_media', 1, { mediaType: 'tv' }));
    expect(found.route).toEqual({ shouldRoute: false, reason: 'not_final' });
    const shown = explain(found, { contents: null, learned: null });
    expect(shown.reason).toMatchObject({ reason: 'not_strong_enough', detail: 'This title has no saved TVDB ID, so it may not be possible to move it afterwards.' });
    expect(suggested(shown)).toEqual([2, 'library_tie_rule']);
  });

  test.each(KNOWN)('that %s is asked about when a rule keeps it out of the library for 4K', async (_name, method) => {
    const found = await decide(known(method, 1), { checkRules: jest.fn(async () => 'excluded') });
    expect(found.route).toEqual({ shouldRoute: false, reason: 'not_final' });
    expect(found.result).toMatchObject({ reason: 'The request is for 4K, but the library that your rule chooses for those can\'t take this title.',
      pending_reason: 'The library that your rule chooses can\'t take this title.' });
    const shown = explain(found, { contents: null, learned: null });
    expect(shown.reason).toMatchObject({ reason: 'not_separable', detail: 'Your rule for them chooses Movies 4K, which can\'t take this title.' });
    expect(suggested(shown)[0]).not.toBe(2);
    expect(shown.contract.candidate_destinations.map(({ library_id: id }) => id)).toEqual(expect.arrayContaining([1, 2]));
  });

  test.each(KNOWN)('that %s is asked about when a rule of the library for 4K could not be checked', async (_name, method) => {
    const found = await decide(known(method, 1), { checkRules: jest.fn(async () => 'not_checked') });
    expect(found.route).toEqual({ shouldRoute: false, reason: 'not_final' });
    expect(found.result.pending_reason).toBe('A rule of the suggested library could not be checked for this title.');
    expect(suggested(explain(found, { contents: null, learned: null }))).toEqual([2, 'library_tie_rule']);
  });

  test.each(['readRules', 'readHolders', 'checkRules', 'readStates', 'readRulePairs'])('without an answer of %s, only a title that would be placed is asked about', async (read) => {
    const held = await decide(known('existing_media', 1), { [read]: lost() });
    expect(held.route).toEqual({ shouldRoute: false, reason: 'already_in_library' });
    const remembered = await decide(known('manual_correction', 1), { [read]: lost() });
    expect(remembered.route).toEqual({ shouldRoute: false, reason: 'not_final' });
    expect(explain(remembered, { contents: null, learned: null }).reason).toMatchObject({ reason: 'source_failed', try_again_first: true });
    expect(logger.warn).toHaveBeenCalledTimes(2);
  });
});
