/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import { buildClassificationRouteSafetyProjection } from '../../services/classificationRouteSafetyGate.mjs';
import { SELECTED_LIBRARY_PENDING_REASONS } from '../../services/classificationSelectedLibrary.mjs';
import { issueContentsPlacementReceipt } from '../../services/contentsPlacementReceipt.mjs';
import { readContentsCandidates } from '../../services/libraryContentsCandidates.mjs';
import { isDecidedByContents } from '../../services/libraryContentsDecision.mjs';
import { NOT_SEPARABLE, contentsRecord, learnedAbout } from '../fixtures/placementQuestion.mjs';
import { contentsAnswer, libraryRow, noAnswer, placementEntry, policyTitle } from '../fixtures/placementCombination.mjs';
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
const { buildPolicyRuntimeQuestionAnswerContract, validatePolicyRuntimeQuestionAnswer } =
  await import('../../services/policyRuntimeQuestionAnswerContract.mjs');

const IDS = [1, 2, 3];
const PAUSE = { corrected: 0, placements: 0, resumed_at: null };
const LIBRARY_NAMES = new Map(IDS.map(id => [id, `Invented Shelf ${id}`]));
let logger, pause, setting;

/** What the database of the holds answers: the pause of a library and the threshold for automatic placement. */
const holdsDatabase = { query: jest.fn(async (sql, [ids] = []) => {
  if (sql.includes('automatic_placement_resumed_at')) {
    if (pause === null) throw new Error('connection lost');
    return { rows: [pause] };
  }
  return { rows: ids.map(id => ({ library_id: id, auto_classify_threshold: 85, prompt_threshold: 60, setting_value: String(setting) })) };
}) };

beforeEach(() => {
  logger = createMockLogger();
  pause = PAUSE; setting = 85;
  database.query.mockClear();
  holdsDatabase.query.mockClear();
});

/**
 * One title from the end of current scoring to the answer whether it is placed.
 *
 * @param {{ result: object, metadata: object }} title from policyTitle
 * @param {object} given
 * @param {Record<number, 'off' | 'in_use' | 'not_in_use'>} [given.states] per library; `off` when left out
 * @param {object | null} [given.contents] what the comparison answers when it is asked
 */
async function decide({ result, metadata }, { states = {}, contents = null, libraryIds = IDS, requireAllConfirmations = false, readStates, readThresholds, readDecider, ...request } = {}) {
  const libraries = libraryIds.map(id => libraryRow(id, { enabled: (states[id] ?? 'off') !== 'off', mediaType: metadata.media_type }));
  const compare = jest.fn(async ({ candidates, states: inUse }) => (isDecidedByContents({ candidates, states: inUse }) ? contents : null));
  const entries = new Map(libraryIds.map(id => [id, placementEntry(states[id] ?? 'off')]).filter(([, entry]) => entry));
  const service = new ClassificationService({ db: holdsDatabase, createLogger: () => logger, classificationRoutingService: { ensureDecisionQuestion },
    combinePlacement: createPlacementCombination({ database: holdsDatabase, logger,
      readDecider: readDecider ?? (() => compare), readStates: readStates ?? jest.fn(async () => entries),
      readThresholds: readThresholds ?? (async (_db, ids) => new Map([...ids].map(id => [id, { automatic: Math.max(85, setting) }]))) }) });
  const combined = await service.combineWithContents({ ...result, libraries }, { metadata, mediaType: metadata.media_type, isQueued: false, ...request });
  const route = await service.decideAutoRoute({ metadata, result: combined.result, requireAllConfirmations });
  return { ...combined, route, compare };
}

/** The History row of a title that waits for an answer, as it is read again later. */
function saveQuestion({ result, metadata }, { id = 41, routing = 'not_final' } = {}) {
  return JSON.parse(JSON.stringify({ id, title: metadata.title, year: metadata.year, media_type: metadata.media_type, tmdb_id: metadata.tmdb_id,
    method: result.method, confidence: result.confidence, reason: result.reason, status: 'awaiting_decision', pending_reason: result.pending_reason,
    policy_question: result.policy_question, metadata: { classification_details: { routing, contents_decision: result.contents_decision,
      route_safety: buildClassificationRouteSafetyProjection(result.route_safety), destination_decision: null } } }));
}
const explain = (row, { contents = null, learned = null } = {}) => {
  const answerContract = buildPolicyRuntimeQuestionAnswerContract({ classification: row, question: row.policy_question });
  return { contract: answerContract, reason: buildPlacementQuestionReason({ classification: row, answerContract, contents, learned, libraryNames: LIBRARY_NAMES }) };
};
const summarize = ({ route, result }) => (route.shouldRoute ? `place ${result.library.id} ${result.method}` : 'ask');
const withoutRecord = ({ result }) => JSON.stringify({ ...result, contents_decision: undefined, libraries: undefined }, (key, value) => (key === 'generated_at' ? undefined : value));

describe('the decision for a title, by what current scoring and the libraries say', () => {
  /** Both ways in which a score of the policies places a title, and three methods of a title that it leaves open. The advice of a model is one. */
  const METHODS = { 'auto(Lp)': ['policy_auto', 'signal_calculation'], 'none': ['signal_calculation', 'policy_recheck', 'ai_verified'] };
  const STATES = ['off', 'not_in_use', 'in_use'];
  // Library 1 leads by contents in every example. So Lp is 1 where both agree, and 2 where they do not.
  const strong = { contents: contentsRecord(), learned: learnedAbout(3) };
  const weak = {
    close_candidates: { contents: contentsRecord({ shares: [60, 40] }), learned: learnedAbout(3) },
    not_separable: { contents: contentsRecord(), learned: learnedAbout(3, NOT_SEPARABLE) },
    new_library: { contents: contentsRecord({ items: [12] }), learned: learnedAbout(3) },
    not_strong_enough: { contents: contentsRecord(), learned: null },
    too_little_evidence: { contents: contentsRecord({ status: 'too_little_evidence' }), learned: learnedAbout(3) },
    source_failed: { contents: contentsRecord({ failed: ['rating'] }), learned: learnedAbout(3) },
  };
  const unavailable = { answer: noAnswer() }, notRun = { answer: null };
  const agree = { Lp: 1, Lc: 1 }, differ = { Lp: 2, Lc: 1 };
  const declaredElsewhere = { contents: contentsRecord({ declared: [null, 'match'] }), learned: learnedAbout(3), declared: { 2: 'matched' } };
  const orDeclared = (...cases) => cases.flatMap(entry => [entry, { ...entry, declared: { [entry.Lp]: 'matched' } }]);
  const everyWeak = libraries => Object.entries(weak).map(([reason, found]) => ({ ...libraries, ...found, reason }));

  const IN_USE = {
    'Lp': ({ Lp }, inUse) => inUse(Lp),
    'not Lp': ({ Lp }, inUse) => !inUse(Lp),
    'Lc': ({ Lc }, inUse) => inUse(Lc),
    'not Lc': ({ Lc }, inUse) => !inUse(Lc),
    'Lc or Lp': ({ Lc, Lp }, inUse) => inUse(Lc) || inUse(Lp),
    'neither': ({ Lc, Lp }, inUse) => !inUse(Lc) && !inUse(Lp),
    'any': () => true,
  };

  /*
   * auto(Lp): current scoring places the title in Lp. none: it asks. Lc: the library that leads by contents.
   * An outcome "as today" is the result of the same title without any switch, in every field.
   */
  const TABLE = [
    //#  current scoring          library contents                         in use      outcome                      reason shown
    [1,  'auto(Lp)',              'strong(Lc), Lc = Lp',                   'Lp',       'place Lp, library_contents', null,                   orDeclared({ ...agree, ...strong })],
    [2,  'auto(Lp)',              'strong(Lc), Lc = Lp',                   'not Lp',   'place Lp as today',          null,                   orDeclared({ ...agree, ...strong })],
    [3,  'auto(Lp)',              'strong(Lc), Lc is not Lp',              'Lc or Lp', 'ask',                        'sources_disagree',     [{ ...differ, ...strong }]],
    [4,  'auto(Lp)',              'strong(Lc), Lc is not Lp',              'neither',  'place Lp as today',          null,                   [{ ...differ, ...strong }]],
    [5,  'auto(Lp), declared(Lp)', 'Lc leads, only declared_elsewhere',    'Lc or Lp', 'ask',                        'declared_vs_observed', [{ ...differ, ...declaredElsewhere }]],
    [6,  'auto(Lp), declared(Lp)', 'Lc leads, only declared_elsewhere',    'neither',  'place Lp as today',          null,                   [{ ...differ, ...declaredElsewhere }]],
    [7,  'auto(Lp)',              'weak for another reason',               'Lp',       'ask',                        'that of the weakness', [...orDeclared(...everyWeak(agree)), ...everyWeak(differ)]],
    [8,  'auto(Lp)',              'weak for another reason',               'not Lp',   'place Lp as today',          null,                   [...orDeclared(...everyWeak(agree)), ...everyWeak(differ)]],
    [9,  'auto(Lp)',              'unavailable',                           'Lp',       'ask',                        'source_failed',        orDeclared({ ...agree, ...unavailable })],
    [10, 'auto(Lp)',              'unavailable or not run',                'not Lp',   'place Lp as today',          null,                   orDeclared({ ...agree, ...unavailable }, { ...agree, ...notRun })],
    [11, 'none',                  'strong(Lc)',                            'Lc',       'place Lc, library_contents', null,                   [{ ...agree, ...strong }, { ...differ, ...strong }, { ...differ, Lp: null, ...strong }]],
    [12, 'none',                  'strong(Lc)',                            'not Lc',   'ask as today',               'automatic_placement_off', [{ ...agree, ...strong }, { ...differ, ...strong }]],
    [13, 'none',                  'weak, unavailable or not run',          'any',      'ask as today',               'as today',             [...everyWeak(agree), ...everyWeak(differ), { ...agree, ...unavailable }, { ...agree, ...notRun }]],
  ];

  test('is a table of 13 rows', () => { expect(TABLE.map(([row]) => row)).toEqual(Array.from({ length: 13 }, (_, index) => index + 1)); });

  test.each(TABLE.flatMap(row => METHODS[row[1].split(',')[0]].map(method => [...row.slice(0, 6), method, row[6]])))(
    'row %i: %s; %s; in use: %s -> %s (%s), by %s', async (_row, scoring, _contents, inUse, outcome, shown, method, examples) => {
      const seen = new Set();
      for (const { Lp, Lc, contents, learned, answer, declared, reason: ownReason } of examples) {
        const given = async () => {
          const title = policyTitle({ chosen: Lp, method, asks: scoring === 'none', declared });
          if (scoring === 'none') await ensureDecisionQuestion({ ...title, libraries: IDS.map(id => libraryRow(id)) });
          return title;
        };
        const today = await decide(await given());
        for (const states of STATES.flatMap(first => STATES.flatMap(second => STATES.map(third => ({ 1: first, 2: second, 3: third }))))) {
          if (!IN_USE[inUse]({ Lp, Lc }, id => states[id] === 'in_use')) continue;
          const title = await given(), found = await decide(title, { states, contents: answer === undefined ? contentsAnswer(contents, { learned }) : answer });
          const context = JSON.stringify({ Lp, states, reason: ownReason, found: summarize(found) });
          seen.add(JSON.stringify([states[Lp], states[Lc]]));

          if (outcome.endsWith('as today')) {
            expect([context, withoutRecord(found), found.route]).toEqual([context, withoutRecord(today), today.route]);
            expect(summarize(found)).toBe(outcome.startsWith('place') ? `place ${Lp} ${method}` : 'ask');
          } else if (outcome.startsWith('place')) {
            expect([context, summarize(found)]).toEqual([context, `place ${Lc} library_contents`]);
            expect(found.result).toMatchObject({ confidence: 96, needs_clarification: false, contents_decision: { action: 'place_from_contents', share: 96, neededShare: 90 } });
            expect(found.route.reason).toBe('contents_strong_match');
          } else {
            expect([context, summarize(found)]).toEqual([context, 'ask']);
          }
          if (!found.route.shouldRoute) {
            const reasonOf = ({ result }) => explain(saveQuestion({ result, metadata: title.metadata }), { contents: contents ?? null, learned }).reason.reason;
            expect([context, reasonOf(found)]).toEqual([context, ownReason ?? (shown === 'as today' ? reasonOf(today) : shown)]);
          }
          // Off and "on, but not in use" are the same, and no comparison is asked for without a library that is in use.
          if (!Object.values(states).includes('in_use')) expect(found.contents).toBeNull();
        }
      }
      expect(seen.size).toBeGreaterThan(0);
    });
});

const strongMatch = contentsAnswer(contentsRecord());
const inUse = { 1: 'in_use', 2: 'in_use', 3: 'in_use' };
/** A title that current scoring leaves open, with its question. */
async function openTitle(options = {}) {
  const title = policyTitle({ chosen: 1, method: 'signal_calculation', asks: true, ...options });
  await ensureDecisionQuestion({ ...title, libraries: (options.libraryIds ?? IDS).map(id => libraryRow(id, { mediaType: title.metadata.media_type })) });
  return title;
}

describe('what stops a title stays a stop, whatever the libraries hold', () => {
  const placed = change => policyTitle({ chosen: 1, ...change });
  test.each([
    ['a title that is tried again later', () => placed({ needs_retry: true })],
    ['a model that did not answer', () => placed({ provider_recovery: { version: 'provider_recovery.v1', mode: 'review_required' } })],
    ['a model that did not answer, for an open title', () => openTitle({ provider_recovery: { version: 'provider_recovery.v1', mode: 'review_required' } })],
    ['the advice of a model', () => placed({ method: 'ai_analysis' })],
    ['a policy that asks although the title looks finished', () => {
      const title = placed({ method: 'signal_calculation' });
      title.result.policyResult.action = 'prompt_confirm';
      return title;
    }],
    ['a policy placement that its evaluation does not support', () => {
      const title = placed({});
      title.result.policyResult.library = { library_id: 2 };
      return title;
    }],
    ['a chosen library that could not be verified', async () => {
      const title = await openTitle();
      title.result.pending_reason = SELECTED_LIBRARY_PENDING_REASONS.NOT_VERIFIED;
      return title;
    }],
    ['a rule of the suggested library that nobody could check', () => openTitle({ unchecked: [1] })],
    ['rules that were never looked at', async () => {
      const title = await openTitle();
      title.result.policyResult = { ...JSON.parse(JSON.stringify(title.result.policyResult)) };
      return title;
    }],
    ['a title that is in a library already', () => placed({ method: 'existing_media' })],
    ['a remembered placement without its proof', () => placed({ method: 'exact_match' })],
    ['a title from a media-server library that belongs to this one', () => {
      const title = placed({});
      title.result.policyResult.method = 'authoritative_source_library';
      return title;
    }],
  ])('%s', async (_name, prepare) => {
    const today = await decide(await prepare());
    const readStates = jest.fn(async () => new Map(IDS.map(id => [id, placementEntry('in_use')])));
    const found = await decide(await prepare(), { states: inUse, contents: strongMatch, readStates });
    expect(withoutRecord(found)).toBe(withoutRecord(today));
    expect(found.route).toEqual(today.route);
    expect(found.isPlaced).toBe(false);
    expect(found.result).not.toHaveProperty('contents_decision');
    // Nothing is read for it and nothing is compared.
    expect(readStates).not.toHaveBeenCalled();
    expect(found.compare).not.toHaveBeenCalled();
  });

  test('a rule of the library that leads by contents, when nobody could check it', async () => {
    const title = await openTitle({ chosen: 2, unchecked: [1] });
    const found = await decide(title, { states: inUse, contents: strongMatch });
    expect(summarize(found)).toBe('ask');
    expect(explain(saveQuestion({ ...found, metadata: title.metadata })).reason).toMatchObject({ reason: 'not_strong_enough',
      detail: 'A rule of Invented Shelf 1 could not be checked for this title.' });
  });
});

describe('the only library that can take a title', () => {
  const RULED_OUT = { 2: 'hard_limit', 3: 'hard_limit' };
  const AVOIDED = 'Your rule for Invented Shelf 2 says to avoid this title, and Invented Shelf 1 is the only other library.';
  const alone = contentsAnswer(contentsRecord({ shares: [100] }), { learned: learnedAbout(1) });

  test.each([
    ['is one that no limit rules out', RULED_OUT, 'place 1 only_possible_library'],
    ['is not known while a limit of another one could not be checked', { 2: 'hard_limit_unknown', 3: 'hard_limit' }, 'ask as today'],
    ['is asked about when a rule avoids the title in the one other library', { 2: 'avoid_rule', 3: 'hard_limit' }, 'ask', AVOIDED],
    ['is not the only one when a rule avoids the title in two others', { 2: 'avoid_rule', 3: 'avoid_rule' }, 'ask as today'],
    ['is not known while the rules of another one are not valid', { 2: 'rules_not_valid', 3: 'hard_limit' }, 'ask as today'],
    ['is not known while another one was not evaluated', { 2: 'not_evaluated', 3: 'hard_limit' }, 'ask as today'],
    ['is not chosen when its own limit could not be checked', { ...RULED_OUT, 1: 'hard_limit_unknown' }, 'ask as today'],
    ['is not chosen when a rule avoids the title there', { ...RULED_OUT, 1: 'avoid_rule' }, 'ask as today'],
    ['does not exist when every library is ruled out', { ...RULED_OUT, 1: 'hard_limit' }, 'ask as today'],
  ])('%s', async (_name, excluded, outcome, headline = null) => {
    const open = () => openTitle({ excluded, chosen: excluded[1] ? null : 1 });
    const today = await decide(await open());
    for (const state of ['in_use', 'not_in_use']) {
      const title = await open(), found = await decide(title, { states: { 1: state, 2: state, 3: state }, contents: alone });
      expect(summarize(found)).toBe(outcome.replace(' as today', ''));
      if (outcome.startsWith('place')) {
        expect(found.route).toEqual({ shouldRoute: true, reason: 'only_possible_library' });
        expect(found.result).toMatchObject({ confidence: 100, contents_decision: { basis: 'only_possible_library', libraryId: 1, contents: 'not_run' } });
        expect(found.compare).not.toHaveBeenCalled();
      } else if (headline) {
        expect(explain(saveQuestion({ ...found, metadata: title.metadata })).reason).toMatchObject({ reason: 'declared_vs_observed', headline });
      } else expect(withoutRecord(found)).toBe(withoutRecord(today));
    }
    // The switch of the library itself is what allows it.
    const others = await decide(await open(), { states: { 1: 'off', 2: 'in_use', 3: 'in_use' }, contents: alone });
    expect(withoutRecord(others)).toBe(withoutRecord(today));
  });

  test('is the only active one of its kind', async () => {
    const title = () => openTitle({ libraryIds: [1] });
    expect(summarize(await decide(await title(), { libraryIds: [1], states: { 1: 'in_use' } }))).toBe('place 1 only_possible_library');
    expect(summarize(await decide(await title(), { libraryIds: [1] }))).toBe('ask');
  });

  test.each(['policy_auto', 'signal_calculation'])('keeps %s when current scoring places the title there by itself', async (method) => {
    const found = await decide(policyTitle({ chosen: 1, method, excluded: RULED_OUT }), { states: inUse, contents: alone });
    expect(summarize(found)).toBe(`place 1 ${method}`);
    expect(found.compare).not.toHaveBeenCalled();
  });

  test('receives a title whose score is below the threshold, because there is nothing to choose', async () => {
    const found = await decide(policyTitle({ chosen: 1, score: 78, excluded: RULED_OUT }), { states: { 1: 'in_use' } });
    expect(summarize(found)).toBe('place 1 only_possible_library');
  });
});

describe('a series without a TVDB ID', () => {
  const TV = { mediaType: 'tv' }, DETAIL = 'This title has no saved TVDB ID, so it may not be possible to move it afterwards.';
  test.each([
    ['a strong match', TV, 'policy_auto'],
    ['a strong match for an open title', { ...TV, asks: true }, 'signal_calculation'],
    ['the only library', { ...TV, asks: true, excluded: { 2: 'hard_limit', 3: 'hard_limit' } }, 'signal_calculation'],
  ])('is asked: %s', async (_name, options, method) => {
    for (const [tvdbId, outcome] of [[null, 'ask'], ['', 'ask'], [0, 'ask'], ['text', 'ask'], [4711, 'place'], ['4711', 'place']]) {
      const title = policyTitle({ chosen: 1, method, tvdbId, ...options });
      const found = await decide(title, { states: inUse, contents: strongMatch });
      expect(summarize(found).split(' ')[0]).toBe(outcome);
      if (outcome === 'ask') {
        expect(explain(saveQuestion({ ...found, metadata: title.metadata })).reason).toMatchObject({ reason: 'not_strong_enough', detail: DETAIL });
        expect(found.result.pending_reason).toBe(DETAIL);
      } else expect(found.result.method).toMatch(/^(library_contents|only_possible_library)$/);
    }
  });

  test('is placed as today into a library that is not in use', async () => {
    for (const state of ['off', 'not_in_use']) {
      const found = await decide(policyTitle({ chosen: 1, ...TV }), { states: { 1: state, 2: 'in_use' }, contents: strongMatch });
      expect(summarize(found)).toBe('place 1 policy_auto');
    }
  });
});

describe('a library that was left out for a limit that nobody could check', () => {
  const skipped = standing => contentsAnswer(contentsRecord({ shares: [96, 3], excluded: [{ libraryId: 3, reason: 'hard_limit_unknown' }],
    unreadable: [{ libraryId: 3, share: standing === 'behind' ? 1 : 60, standing }] }));
  const titleFor = method => policyTitle({ chosen: 1, method, excluded: { 3: 'hard_limit_unknown' } });
  const held = { shouldRoute: false, reason: 'hard_limit_unreadable' };

  test.each(['policy_auto', 'signal_calculation'])('stops a title only when it could be the right one, in a library that is in use (%s)', async (method) => {
    for (const standing of ['leads', 'close']) {
      expect((await decide(titleFor(method), { states: inUse, contents: skipped(standing) })).route).toEqual(held);
    }
    expect(summarize(await decide(titleFor(method), { states: inUse, contents: skipped('behind') }))).toBe('place 1 library_contents');
  });

  test.each(['policy_auto', 'signal_calculation'])('stops every title for a library that is not in use, however far behind it is (%s)', async (method) => {
    for (const states of [{}, { 1: 'not_in_use' }, { 2: 'in_use' }, { 1: 'not_in_use', 2: 'in_use' }]) {
      expect((await decide(titleFor(method), { states, contents: skipped('behind') })).route).toEqual(held);
    }
  });

  test('stops every title while the comparison is not available', async () => {
    expect(summarize(await decide(titleFor('policy_auto'), { states: inUse, contents: noAnswer() }))).toBe('ask');
  });
});

describe('the holds for automatic placements win over a placement from contents', () => {
  const PLACED = {
    library_contents: () => decideWith(policyTitle({ chosen: 1 })),
    only_possible_library: () => decideWith(policyTitle({ chosen: 1, method: 'signal_calculation', asks: true, excluded: { 2: 'hard_limit', 3: 'hard_limit' } })),
  };
  let options;
  const decideWith = title => decide(title, { states: inUse, contents: strongMatch, ...options });
  beforeEach(() => { options = {}; });

  test.each(Object.entries(PLACED).flatMap(([method, run]) => [
    [method, 'nothing', null, () => {}, run],
    [method, 'a paused library', 'library_paused', () => { pause = { ...PAUSE, corrected: 3, placements: 20 }; }, run],
    [method, 'a pause that could not be read', 'placement_pause_unknown', () => { pause = null; }, run],
    [method, 'the setting to ask before every placement', 'confirmation_required', () => { options = { requireAllConfirmations: true }; }, run],
  ]))('%s with %s', async (method, _name, reason, prepare, run) => {
    prepare();
    const { route, result } = await run();
    expect(result).toMatchObject({ method, library: { id: 1 } });
    expect(route.shouldRoute).toBe(reason === null);
    if (reason) expect(route.reason).toBe(reason);
  });

  test('also for a rule between two libraries', async () => {
    const { metadata, result } = policyTitle({ chosen: 1 });
    const tied = issueContentsPlacementReceipt({ ...result, method: 'library_tie_rule' }, metadata);
    const service = new ClassificationService({ db: holdsDatabase, createLogger: () => logger });
    const route = requireAllConfirmations => service.decideAutoRoute({ metadata, result: tied, requireAllConfirmations });
    expect(await route(false)).toEqual({ shouldRoute: true, reason: 'library_tie_rule' });
    expect(await route(true)).toEqual({ shouldRoute: false, reason: 'confirmation_required' });
    pause = { ...PAUSE, corrected: 3, placements: 20 };
    expect(await route(false)).toEqual({ shouldRoute: false, reason: 'library_paused' });
  });

  test('the share is not compared with the score that the policies ask for', async () => {
    const { route, result } = await decideWith(policyTitle({ chosen: 2, method: 'signal_calculation', asks: true, score: 40 }));
    expect(result.library.id).toBe(1);
    expect(route).toEqual({ shouldRoute: true, reason: 'contents_strong_match' });
  });
});

describe('the automatic threshold', () => {
  test('is asked of the score as well, before the libraries are looked at', async () => {
    setting = 95;
    const title = policyTitle({ chosen: 1, score: 88 });
    // Below the threshold the title is open, so only the library that leads by contents can receive it.
    expect(summarize(await decide(title, { states: { 2: 'in_use' }, contents: strongMatch }))).toBe('ask');
    expect(summarize(await decide(policyTitle({ chosen: 1, score: 88 }), { states: inUse, contents: strongMatch }))).toBe('place 1 library_contents');
  });

  test('is asked of the share', async () => {
    setting = 97;
    const found = await decide(policyTitle({ chosen: 1, score: 99 }), { states: inUse, contents: contentsAnswer(contentsRecord(), { threshold: 97 }) });
    expect(summarize(found)).toBe('ask');
  });

  test('that was not reached when the title was decided holds it, also when it is lowered right after that', async () => {
    const found = await decide(policyTitle({ chosen: 1, score: 80 }), { states: { 2: 'in_use' }, readThresholds: async (_db, ids) => new Map([...ids].map(id => [id, { automatic: 90 }])) });
    setting = 70;
    expect(found.route).toEqual({ shouldRoute: false, reason: 'below_automatic_threshold' });
  });
});

describe('when something cannot be read', () => {
  const fails = () => jest.fn(async () => { throw new Error('connection lost'); });

  test.each(['policy_auto', 'signal_calculation'])('the switches: only a title for a library that may be in use is asked, and nothing is placed from contents (%s)', async (method) => {
    const readStates = fails();
    const asked = policyTitle({ chosen: 1, method }), found = await decide(asked, { states: { 1: 'in_use' }, contents: strongMatch, readStates });
    expect(summarize(found)).toBe('ask');
    expect(explain(saveQuestion({ ...found, metadata: asked.metadata })).reason).toMatchObject({ reason: 'source_failed', detail: 'The library contents could not be checked in time.' });
    expect(found.compare).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('Invented');

    // Library 2 is known to be switched off, so nothing changes for it.
    expect(summarize(await decide(policyTitle({ chosen: 2, method }), { states: { 1: 'in_use' }, contents: strongMatch, readStates }))).toBe(`place 2 ${method}`);
    for (const excluded of [{}, { 2: 'hard_limit', 3: 'hard_limit' }]) {
      expect(summarize(await decide(await openTitle({ excluded }), { states: inUse, contents: strongMatch, readStates }))).toBe('ask');
    }
  });

  test('the switches of an installation without any that is on are not read at all', async () => {
    const readStates = fails();
    expect(summarize(await decide(policyTitle({ chosen: 1 }), { readStates }))).toBe('place 1 policy_auto');
    expect(readStates).not.toHaveBeenCalled();
  });

  test('the thresholds: a title for a library in use is asked, for another one it is held as today', async () => {
    const readThresholds = fails();
    const title = policyTitle({ chosen: 1 }), found = await decide(title, { states: { 1: 'in_use' }, contents: strongMatch, readThresholds });
    expect(summarize(found)).toBe('ask');
    expect(explain(saveQuestion({ ...found, metadata: title.metadata })).reason).toMatchObject({ reason: 'source_failed',
      detail: "It couldn't read the threshold for automatic placement. Check it in Settings → Classification → Confidence." });
    setting = 'not a number';
    expect((await decide(policyTitle({ chosen: 2 }), { states: { 1: 'in_use' }, contents: strongMatch, readThresholds })).route)
      .toEqual({ shouldRoute: false, reason: 'automatic_threshold_unknown' });
  });

  test('the threshold of one library: its share is never enough', async () => {
    const readThresholds = async (_db, ids) => new Map([...ids].filter(id => id !== 1).map(id => [id, { automatic: 85 }]));
    expect(summarize(await decide(await openTitle({ chosen: 2 }), { states: inUse, contents: strongMatch, readThresholds }))).toBe('ask');
  });

  test('the comparison, because it has not started yet: a title for a library in use is asked', async () => {
    const title = policyTitle({ chosen: 1 }), found = await decide(title, { states: inUse, readDecider: () => null });
    expect(found.result.contents_decision).toMatchObject({ action: 'ask', contents: 'unavailable', unavailable: 'no_snapshot' });
  });
});

describe('while a title is decided', () => {
  const changing = (before, after) => {
    let reads = 0;
    return jest.fn(async () => new Map(Object.entries(reads++ === 0 ? before : after).map(([id, state]) => [Number(id), placementEntry(state)])));
  };

  test('a switch that is turned off meanwhile no longer places it', async () => {
    const readStates = changing(inUse, {});
    expect(summarize(await decide(policyTitle({ chosen: 1 }), { states: inUse, contents: strongMatch, readStates }))).toBe('place 1 policy_auto');
    expect(readStates).toHaveBeenCalledTimes(2);
    expect(summarize(await decide(await openTitle(), { states: inUse, contents: strongMatch, readStates: changing(inUse, { 1: 'not_in_use' }) }))).toBe('ask');
  });

  test('switches that cannot be read a second time no longer place it', async () => {
    let reads = 0;
    const readStates = async () => { if (reads++ > 0) throw new Error('connection lost'); return new Map(IDS.map(id => [id, placementEntry('in_use')])); };
    expect(summarize(await decide(policyTitle({ chosen: 1 }), { states: inUse, contents: strongMatch, readStates }))).toBe('ask');
  });

  test('a switch that is turned on meanwhile counts for the next title', async () => {
    const readStates = async () => new Map(IDS.map(id => [id, placementEntry('in_use')]));
    expect(summarize(await decide(await openTitle(), { states: { 2: 'in_use' }, contents: strongMatch, readStates }))).toBe('ask');
  });

  test.each(['before', 'during'])('a cancelled title ends with the reason for it, %s the comparison', async (when) => {
    const controller = new AbortController(), reason = new Error('cancelled');
    if (when === 'before') controller.abort(reason);
    const readDecider = () => async () => { controller.abort(reason); return strongMatch; };
    await expect(decide(policyTitle({ chosen: 1 }), { states: inUse, contents: strongMatch, signal: controller.signal, ...(when === 'during' && { readDecider }) })).rejects.toBe(reason);
  });

  test('a title from the queue may wait longer than one that somebody waits for', async () => {
    const deadlineOf = async isQueued => (await decide(policyTitle({ chosen: 1 }), { states: inUse, contents: strongMatch, isQueued })).compare.mock.calls[0][0].deadlineMs;
    expect(await deadlineOf(true)).toBeGreaterThan(await deadlineOf(false));
  });
});

describe('a title that is placed from contents', () => {
  test('carries nothing of the question that it would have been, and keeps its evidence', async () => {
    const title = await openTitle({ chosen: 2, declared: { 1: 'matched' }, excluded: { 3: 'hard_limit' }, ai_advisory: { suggestion: 2 }, candidate_adjudication: { status: 'applied' },
      pending_reason: 'Invented', retry_reason_code: 'invented', signals: { invented: 1 }, signalContext: { evidence: 'kept' } });
    const before = title.result, found = await decide(title, { states: inUse, contents: contentsAnswer(contentsRecord({ declared: ['match'] })) });
    expect(summarize(found)).toBe('place 1 library_contents');
    expect(Object.keys(JSON.parse(JSON.stringify(found.result))).sort()).toEqual(['confidence', 'contents_decision', 'libraries', 'library', 'method',
      'needs_clarification', 'policyResult', 'reason', 'signalContext', 'signals']);
    expect(found.result.needs_clarification).toBe(false);
    expect(found.result.policyResult).toBe(before.policyResult);
    expect(readContentsCandidates(found.result, title.metadata)).toEqual({ candidates: [{ libraryId: 1, declared: 'match' }, { libraryId: 2, declared: null }],
      excluded: [{ libraryId: 3, reason: 'hard_limit' }] });
    expect(found.contents).toEqual(expect.objectContaining({ status: 'strong' }));
  });

  test('says afterwards what was decided and why, without a title or a name', async () => {
    const { result } = await decide(await openTitle({ chosen: 2 }), { states: inUse, contents: strongMatch });
    expect(result.contents_decision).toEqual({ version: 1, action: 'place_from_contents', basis: 'contents_strong', reason: null, detail: null, libraryId: 1,
      otherLibraryId: null, policyLibraryId: 2, policyScore: 55, contents: 'strong', unavailable: null, contentsLibraryId: 1, share: 96, neededShare: 90 });
    expect(JSON.stringify([result.contents_decision, logger.info.mock.calls])).not.toContain('Invented');
  });
});

describe('a title that is asked instead of placed', () => {
  const many = [1, 2, 3, 4, 5, 6];
  /** The message that is sent as soon as the question is saved, with what was decided. */
  async function announce(row, result) {
    database.query.mockImplementation(async sql => ({ rows: sql.includes('discord_message_id') ? [{ discord_message_id: null }]
      : many.map(id => ({ id, name: `Invented Shelf ${id}` })) }));
    await sendPendingDecisionNotification({ ...row.metadata, title: row.title, year: row.year, media_type: row.media_type, tmdb_id: row.tmdb_id },
      { ...result, classification_id: row.id }, { client: { channels: { fetch: async () => ({}) } }, channelId: 'invented', config: { enabled: true },
        warnFn: message => { throw new Error(message.category); } });
    database.query.mockImplementation(async () => ({ rows: [] }));
    const { payload } = deliver.mock.calls.at(-1)[0];
    return { reason: payload.embeds[0].toJSON().fields.find(({ name }) => name === 'Reason').value,
      libraries: payload.components.flatMap(list => list.toJSON().components).map(({ custom_id: id }) => Number(id.split('_')[4])) };
  }

  test.each([
    ['sources_disagree', { chosen: 6 }, contentsRecord(), 'The current scoring points to Invented Shelf 6; what is already in your libraries points to Invented Shelf 1.',
      'Invented Shelf 6: score 88 of 100 by your rules. Invented Shelf 1: share 96 of 100 by contents.'],
    ['declared_vs_observed', { chosen: 6, declared: { 6: 'matched' } }, contentsRecord({ shares: [96, 1, 1, 1, 1, 0], declared: [null, null, null, null, null, 'match'] }),
      'Your rule and your libraries disagree about Invented title.', 'Your rule points to Invented Shelf 6. What Invented Shelf 1 holds is closer to this title.'],
  ])('offers both libraries in the app and on Discord, and each answer works: %s', async (reasonId, options, contents, headline, detail) => {
    // Library 1 has the lowest score of six by the policies, so it is not among those that a question usually offers.
    const title = policyTitle({ libraryIds: many, ...options });
    title.result.policyResult.ranked.find(({ library_id: id }) => id === 1).score = 1;
    title.result.policyResult.ranked.sort((a, b) => b.score - a.score);
    const found = await decide(title, { libraryIds: many, states: { 1: 'in_use' }, contents: contentsAnswer(contents, { learned: learnedAbout(6) }) });
    const row = saveQuestion({ ...found, metadata: title.metadata }), { contract, reason } = explain(row, { contents, learned: learnedAbout(6) });
    expect(reason).toMatchObject({ reason: reasonId, headline, detail, source: 'library_contents' });
    // Both figures are in the reason already.
    if (reasonId === 'sources_disagree') expect(reason.disagreement).toBeNull();
    expect(contract.candidate_destinations.map(({ library_id: id }) => id)).toEqual(expect.arrayContaining([1, 6]));
    expect(contract.candidate_destinations).toHaveLength(4);
    for (const libraryId of [1, 6]) {
      expect(validatePolicyRuntimeQuestionAnswer({ classification: row, question: row.policy_question, answer: { contract_version: contract.version,
        contract_fingerprint: contract.fingerprint, action_id: 'confirm_destination', destination_library_id: libraryId } })).toMatchObject({ ok: true });
    }
    // The same without the score, which can be missing: the reason was settled when the title was decided.
    expect(explain(row).reason).toMatchObject({ reason: reasonId, headline, detail });
    expect(await announce(row, found.result)).toEqual({ reason: headline, libraries: contract.candidate_destinations.map(({ library_id: id }) => id) });
    expect(row.pending_reason).toMatch(/^[A-Z].*point to different libraries\.$/);
  });

  test('is told that a rule avoids the title in the library that current scoring chose', async () => {
    const title = policyTitle({ chosen: 1, excluded: { 1: 'avoid_rule' } });
    const found = await decide(title, { states: { 1: 'in_use' } });
    expect(explain(saveQuestion({ ...found, metadata: title.metadata })).reason).toMatchObject({ reason: 'declared_vs_observed',
      headline: 'Your rule for Invented Shelf 1 says to avoid this title, but the current scoring points to it.' });
  });

  test('is told about the limits when every other library was left out for one that nobody could check', async () => {
    const title = policyTitle({ chosen: 1, excluded: { 2: 'hard_limit_unknown', 3: 'hard_limit_unknown' } });
    const contents = contentsRecord({ shares: [100], excluded: [2, 3].map(libraryId => ({ libraryId, reason: 'hard_limit_unknown' })) });
    const found = await decide(title, { states: { 1: 'in_use' }, contents: contentsAnswer(contents, { learned: learnedAbout(1) }) });
    expect(explain(saveQuestion({ ...found, metadata: title.metadata }), { contents }).reason).toMatchObject({ reason: 'hard_limit_unreadable',
      headline: "Classifarr couldn't check a limit of Invented Shelf 2 and Invented Shelf 3 for Invented title." });
  });

  test('keeps its reason when the score of a later test would be enough', async () => {
    const title = policyTitle({ chosen: 1 }), contents = contentsRecord();
    const reasonAfter = answer => decide(title, { states: { 1: 'in_use' }, contents: answer })
      .then(found => explain(saveQuestion({ ...found, metadata: title.metadata }), { contents, learned: learnedAbout(3) }).reason);
    expect(await reasonAfter(contentsAnswer(contents, { learned: null }))).toMatchObject({ reason: 'not_strong_enough' });
    expect(await reasonAfter(noAnswer())).toMatchObject({ reason: 'source_failed', detail: 'The library contents could not be checked in time.' });
  });
});
