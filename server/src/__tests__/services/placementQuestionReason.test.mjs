/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, test } from '@jest/globals';
import { QUESTION_HOLD_IDS, QUESTION_REASON_IDS, isCloseShare, readContentsResult, selectQuestionReason } from '../../services/placementQuestionReason.mjs';
import { GENERATED_SETUPS, createRandom } from '../fixtures/generatedInstallations.mjs';
import { learnFromReplay, replayInstallation } from '../fixtures/libraryContentsReplay.mjs';
import { NOT_SEPARABLE, REASON_EXAMPLES, contentsRecord, learnedAbout, savedDecision } from '../fixtures/placementQuestion.mjs';

const REASONS = Object.values(QUESTION_REASON_IDS);
const reasonOf = input => selectQuestionReason(input).reason;
const strong = REASON_EXAMPLES.automatic_placement_off;

describe('the reasons', () => {
  test('are a closed list with one example each', () => {
    expect(REASONS).toEqual(Object.keys(REASON_EXAMPLES));
    expect(REASONS).toHaveLength(13);
    expect(Object.isFrozen(QUESTION_REASON_IDS)).toBe(true);
  });

  test.each(Object.entries(REASON_EXAMPLES))('%s', (reason, input) => {
    expect(selectQuestionReason(input)).toMatchObject({ reason, source: 'library_contents' });
  });

  // Every title here has two reasons. The one that is checked first is given.
  test.each([
    ['destination_unavailable', 'source_failed', { ...REASON_EXAMPLES.source_failed, hold: 'destination_unavailable' }],
    ['source_failed', 'hard_limit_unreadable', { ...strong, contents: contentsRecord({ failed: ['rating'], unreadable: [{ libraryId: 9, standing: 'leads' }] }) }],
    ['hard_limit_unreadable', 'library_paused',
      { ...strong, contents: contentsRecord({ unreadable: [{ libraryId: 9, standing: 'close' }] }), hold: 'library_paused' }],
    ['library_paused', 'declared_vs_observed', { ...REASON_EXAMPLES.declared_vs_observed, hold: 'library_paused' }],
    ['confirmation_required', 'declared_vs_observed', { ...REASON_EXAMPLES.declared_vs_observed, hold: 'confirmation_required' }],
    ['hard_limit_unreadable', 'a pause that could not be checked', { ...REASON_EXAMPLES.hard_limit_unreadable, hold: 'placement_pause_unknown' }],
    ['source_failed', 'declared_vs_observed when the pause could not be checked', { ...REASON_EXAMPLES.declared_vs_observed, hold: 'placement_pause_unknown' }],
    ['library_paused', 'sources_disagree', { ...REASON_EXAMPLES.sources_disagree, hold: 'library_paused' }],
    ['source_failed', 'sources_disagree', { ...REASON_EXAMPLES.sources_disagree, contents: contentsRecord({ failed: ['rating'] }) }],
    ['sources_disagree', 'new_library', { ...REASON_EXAMPLES.sources_disagree, contents: contentsRecord({ items: [12] }) }],
    ['declared_vs_observed', 'new_library', { ...strong, contents: contentsRecord({ declared: [null, 'match'], items: [12] }) }],
    ['new_library', 'not_separable', { ...REASON_EXAMPLES.not_separable, contents: contentsRecord({ items: [12] }) }],
    ['not_separable', 'close_candidates', { ...REASON_EXAMPLES.not_separable, contents: contentsRecord({ shares: [60, 40] }) }],
    ['close_candidates', 'not_strong_enough', { ...strong, contents: contentsRecord({ shares: [60, 40] }), learned: null }],
  ])('%s comes before %s', (first, _second, input) => {
    expect(reasonOf(input)).toBe(first);
  });

  test.each(['library_paused', 'confirmation_required'])('%s explains the question whatever the comparison says', (hold) => {
    for (const [reason, input] of Object.entries(REASON_EXAMPLES)) {
      expect(reasonOf({ ...input, hold })).toBe(['source_failed', 'hard_limit_unreadable'].includes(reason) ? reason : hold);
    }
  });

  test('a pause that could not be checked explains the question whatever the comparison says', () => {
    for (const [reason, input] of Object.entries(REASON_EXAMPLES)) {
      const found = selectQuestionReason({ ...input, hold: 'placement_pause_unknown', heldLibraryId: 3 });
      if (reason === 'hard_limit_unreadable') expect(found.reason).toBe(reason);
      else if (reason === 'source_failed') expect(found).toMatchObject({ reason, sources: ['rating'] });
      else expect(found).toMatchObject({ reason: 'source_failed', sources: ['placement_pause'], libraryId: 3 });
    }
  });
});

describe('each condition', () => {
  test('close means at least half the share of the leader', () => {
    expect(isCloseShare(60, 30)).toBe(true);
    expect(isCloseShare(60, 29.9999)).toBe(false);
    expect(reasonOf({ ...strong, contents: contentsRecord({ shares: [66.6666, 33.3333] }) })).toBe('close_candidates');
    expect(reasonOf({ ...strong, contents: contentsRecord({ shares: [66.6667, 33.3332] }) })).not.toBe('close_candidates');
  });

  test('a source that failed is named, and a provider that failed counts without a contents score', () => {
    expect(selectQuestionReason({ ...strong, contents: contentsRecord({ failed: ['rating', 'similar_titles'] }) }).sources).toEqual(['rating', 'similar_titles']);
    expect(selectQuestionReason({ ...strong, contents: contentsRecord({ failed: ['similar_titles'],
      similarTitles: { status: 'failed', reason: 'index_incomplete' } }) }).sources).toEqual(['similar_titles_not_ready']);
    expect(selectQuestionReason({ hold: 'provider_recovery_required' })).toEqual({ reason: 'source_failed', sources: ['ai_provider'], source: 'current_scoring' });
  });

  test('what is missing or unusable has not failed', () => {
    for (const field of ['missing', 'unusable']) {
      expect(reasonOf({ ...strong, contents: contentsRecord({ [field]: ['similar_titles', 'rating', 'category'] }) })).toBe('automatic_placement_off');
    }
  });

  test('an unreadable limit counts when the library would lead or be close, or when the title was held for it', () => {
    const excluded = [{ libraryId: 8, reason: 'hard_limit' }, { libraryId: 9, reason: 'hard_limit_unknown' }];
    const behind = contentsRecord({ excluded, unreadable: [{ libraryId: 9, share: 1, standing: 'behind' }] });
    expect(reasonOf({ ...strong, contents: behind })).toBe('automatic_placement_off');
    expect(selectQuestionReason({ ...strong, contents: behind, hold: 'hard_limit_unreadable' })).toMatchObject({ reason: 'hard_limit_unreadable', libraryIds: [9] });
    expect(selectQuestionReason({ hold: 'hard_limit_unreadable' })).toMatchObject({ reason: 'hard_limit_unreadable', libraryIds: [], source: 'current_scoring' });
    const several = contentsRecord({ unreadable: [{ libraryId: 7, standing: 'behind' }, { libraryId: 9, standing: 'close' }, { libraryId: 8, standing: 'leads' }] });
    expect(selectQuestionReason({ ...strong, contents: several }).libraryIds).toEqual([9, 8]);
  });

  test.each([
    ['another library has a matching rule', { declared: [null, 'match'] }, { libraryId: 1, ruledLibraryId: 2 }],
    ['the matching rule is far down', { shares: [90, 6, 2, 1, 1], declared: [null, null, null, null, 'match'] }, { libraryId: 1, ruledLibraryId: 5 }],
    ['the rule of the leader does not match', { declared: ['conflict'] }, { libraryId: 1, ruledLibraryId: null }],
    ['the rule of the only library does not match', { shares: [100], declared: ['conflict'] }, { libraryId: 1, ruledLibraryId: null }],
    ['the leader has exactly twice the share', { shares: [66, 33], declared: [null, 'match'] }, { libraryId: 1, ruledLibraryId: 2 }],
  ])('a rule and the contents disagree when %s', (_name, change, expected) => {
    expect(selectQuestionReason({ ...strong, contents: contentsRecord(change) })).toMatchObject({ reason: 'declared_vs_observed', ...expected });
  });

  test.each([
    ['the rule of the leader matches too', { declared: ['match', 'match'] }],
    ['the library with the rule is not far behind', { shares: [65, 33], declared: [null, 'match'] }],
    ['another library has a rule that does not match', { declared: [null, 'conflict'] }],
  ])('a rule and the contents do not disagree when %s', (_name, change) => {
    expect(reasonOf({ ...strong, contents: contentsRecord(change) })).not.toBe('declared_vs_observed');
  });

  test('a library is new by what it holds, by its share beside the leader, or by how much of it was tested', () => {
    expect(selectQuestionReason({ ...strong, contents: contentsRecord({ items: [29] }) })).toMatchObject({ reason: 'new_library', libraryId: 1, count: 29 });
    expect(reasonOf({ ...strong, contents: contentsRecord({ items: [30] }) })).toBe('automatic_placement_off');
    expect(selectQuestionReason({ ...strong, contents: contentsRecord({ shares: [92, 5, 3], items: [200, 200, 4] }) }).reason).toBe('automatic_placement_off');
    expect(selectQuestionReason({ ...strong, contents: contentsRecord({ shares: [92, 5, 3], items: [200, 4, 4] }) }))
      .toMatchObject({ reason: 'new_library', libraryId: 2, count: 4 });
    expect(selectQuestionReason({ ...strong, learned: learnedAbout(4, { tested: new Map([[1, 12], [2, 90]]) }) }))
      .toMatchObject({ reason: 'new_library', libraryId: 1, tested: 12 });
  });

  test('without a leader, only what holds for every library explains the question', () => {
    const weak = change => contentsRecord({ status: 'too_little_evidence', shares: [0, 0, 0], ...change });
    expect(reasonOf({ contents: weak({ items: [3, 200, 200] }) })).toBe('too_little_evidence');
    expect(reasonOf({ contents: weak({ items: [3, 0, 12] }) })).toBe('new_library');
    expect(reasonOf({ contents: weak({}), learned: learnedAbout(3, NOT_SEPARABLE) })).toBe('too_little_evidence');
    expect(reasonOf({ contents: contentsRecord({ status: 'too_little_evidence', shares: [0, 0] }), learned: learnedAbout(2, NOT_SEPARABLE) })).toBe('not_separable');
  });

  test('nothing that separates two libraries needs two libraries', () => {
    expect(selectQuestionReason({ ...strong, contents: contentsRecord({ separating: [] }) })).toMatchObject({ reason: 'not_separable', libraryIds: [1, 2] });
    expect(reasonOf({ ...strong, contents: contentsRecord({ shares: [100] }) })).toBe('not_strong_enough');
  });

  test.each([
    ['nothing was tested yet', {}, null, 'not_tested'],
    ['nothing was tested yet and more is lacking', { shares: [80, 5] }, null, null],
    ['no level was reliable', {}, learnedAbout(2, { verifiedLevels: new Map(), unreliable: new Set([1]) }), 'not_reliable'],
    ['too few titles reached a level', {}, learnedAbout(2, { verifiedLevels: new Map() }), null],
    ['only a higher level was reliable', {}, learnedAbout(2, { verifiedLevels: new Map([[1, 98]]) }), 'not_reliable'],
    ['the pair was never tested', {}, learnedAbout(2, { separablePairs: new Map() }), null],
  ])('says what is lacking when %s', (_name, change, learned, shortfall) => {
    expect(selectQuestionReason({ ...strong, contents: contentsRecord(change), learned })).toMatchObject({ reason: 'not_strong_enough', shortfall });
  });
});

describe('without a contents score', () => {
  const current = { leadingLibraryId: 1, reasonId: null };
  test.each([
    ['a tie', { current: { leadingLibraryId: null, reasonId: 'policy_tie' } }, 'close_candidates'],
    ['a leading library', { current }, 'not_strong_enough'],
    ['no leading library', { current: { leadingLibraryId: null, reasonId: 'no_positive_evidence' } }, 'too_little_evidence'],
    ['nothing at all', {}, 'too_little_evidence'],
    ['a paused library', { current, hold: 'library_paused' }, 'library_paused'],
    ['the setting', { current, hold: 'confirmation_required' }, 'confirmation_required'],
    ['a pause that could not be checked', { current, hold: 'placement_pause_unknown' }, 'source_failed'],
    ['a threshold that could not be read', { current, hold: 'automatic_threshold_unknown' }, 'source_failed'],
    ['another routing value', { current, hold: 'threshold_not_met' }, 'not_strong_enough'],
    ['a confidence below a threshold', { current, hold: 'below_automatic_threshold' }, 'not_strong_enough'],
  ])('%s gives the reason of current scoring', (_name, input, reason) => {
    const absent = [null, undefined, { status: 'pending', scoreVersion: null, result: null, request: { excluded: [] } },
      { status: 'failed', scoreVersion: null, result: null }, { status: 'not_applicable', result: null, request: null },
      { ...contentsRecord(), scoreVersion: 'library_contents_score_v0' }, { ...contentsRecord(), result: { status: 'scored' } }];
    for (const contents of absent) expect(selectQuestionReason({ ...input, contents })).toMatchObject({ reason, source: 'current_scoring' });
  });

  test('a result that is not complete counts as absent', () => {
    const { result, ...record } = contentsRecord();
    expect(readContentsResult({ ...record, result })).toBe(result);
    for (const field of ['ranking', 'candidates', 'separating', 'missing', 'failed', 'unusable']) {
      expect(readContentsResult({ ...record, result: { ...result, [field]: undefined } })).toBeNull();
    }
    expect(readContentsResult({ ...record, result: { ...result, candidates: [{ libraryId: 1, score: 9 }] } })).toBeNull();
    const { unreadable: _later, ...earlier } = result;
    expect(reasonOf({ ...strong, contents: { ...record, result: earlier } })).toBe('automatic_placement_off');
  });
});

/** What a held title is asked for, unless a source failed or a limit was unreadable as well. */
const REASON_OF_HOLD = new Map([['destination_unavailable', 'destination_unavailable'], ['provider_recovery_required', 'source_failed'],
  ['hard_limit_unreadable', 'hard_limit_unreadable'], ['library_paused', 'library_paused'], ['confirmation_required', 'confirmation_required'],
  ['placement_pause_unknown', 'source_failed'], ['automatic_threshold_unknown', 'source_failed']]);

test('any input gives exactly one reason from the list and never an error', () => {
  expect([...REASON_OF_HOLD.keys()].sort()).toEqual(Object.values(QUESTION_HOLD_IDS).sort());
  const random = createRandom(20261225);
  const maybe = (value, other = null) => (random.chance(0.8) ? value : other);
  const junk = () => random.pick([null, undefined, 0, NaN, '', 'text', [], {}, [null], [{}], true, -1]);
  const seen = new Set();
  for (let run = 0; run < 20_000; run++) {
    const count = random.pick([1, 1, 2, 2, 3, 5, 50]);
    const shares = Array.from({ length: count }, () => random.next()).sort((a, b) => b - a);
    const total = shares.reduce((sum, share) => sum + share ** 4, 0);
    const pickDeclared = () => random.pick([null, null, null, 'match', 'conflict']);
    const record = contentsRecord({
      shares: shares.map(share => share ** 4 / total * 100), status: random.pick(['scored', 'scored', 'scored', 'too_little_evidence']),
      declared: random.chance(0.4) ? shares.map(pickDeclared) : [], items: shares.map(() => (random.chance(0.8) ? 200 : Math.floor(random.next() * 40))),
      ...(random.chance(0.1) ? { separating: [] } : {}), failed: random.chance(0.1) ? ['similar_titles'] : [],
      ...(random.chance(0.1) ? { unreadable: [{ libraryId: 99, standing: random.pick(['leads', 'close', 'behind']) }] } : {}),
    });
    if (random.chance(0.2)) record.result[random.pick(Object.keys(record.result))] = junk();
    if (random.chance(0.1)) record[random.pick(Object.keys(record))] = junk();
    const learned = random.pick([null, undefined, {}, learnedAbout(count), learnedAbout(count), learnedAbout(count, NOT_SEPARABLE),
      { verifiedLevels: new Map(), separablePairs: new Map() }]);
    const decision = random.pick([null, undefined, REASON_EXAMPLES.sources_disagree.decision, savedDecision({ action: 'keep_policy', reason: null })]);
    const hold = random.chance(0.3) ? random.pick([...Object.values(QUESTION_HOLD_IDS), 'routed', junk()]) : null;
    const found = selectQuestionReason({
      hold,
      current: maybe({ leadingLibraryId: maybe(1), reasonId: maybe(null, 'policy_tie') }, junk()),
      contents: maybe(record, junk()), learned, decision,
    });
    expect(REASONS).toContain(found.reason);
    expect(found.source).toMatch(/^(library_contents|current_scoring)$/);
    if (REASON_OF_HOLD.has(hold)) expect([REASON_OF_HOLD.get(hold), 'source_failed', 'hard_limit_unreadable']).toContain(found.reason);
    seen.add(found.reason);
  }
  expect([...seen].sort()).toEqual([...REASONS].sort());
  expect(REASONS).toContain(selectQuestionReason().reason);
});

describe('on generated installations', () => {
  const reasonsOf = (setup, learnedToo = true) => {
    const outcomes = replayInstallation(GENERATED_SETUPS[setup](7));
    const { levels, verifiedLevels, separablePairs } = learnFromReplay(outcomes);
    const learned = learnedToo ? { verifiedLevels, separablePairs,
      tested: new Map([...levels.keys()].map(id => [id, outcomes.filter(({ title }) => title.libraryIds.includes(id)).length])),
      unreliable: new Set([...levels].filter(([, { status }]) => status === 'not_reliable').map(([id]) => id)) } : null;
    const counts = {};
    for (const { result } of outcomes) {
      const { reason } = selectQuestionReason({ contents: { status: result.status, scoreVersion: result.version, result }, learned });
      counts[reason] = (counts[reason] ?? 0) + 1;
    }
    return { counts, total: outcomes.length };
  };

  test.each(['same_contents_halves', 'same_contents_80_20', 'twins'])('%s: the libraries cannot be told apart once that was tested', (setup) => {
    const { counts, total } = reasonsOf(setup);
    expect(counts).toEqual({ not_separable: total });
  });

  test('libraries with different contents are told apart, and some matches are strong', () => {
    const { counts, total } = reasonsOf('different_contents');
    expect(counts.not_separable ?? 0).toBe(0);
    expect(counts.automatic_placement_off).toBeGreaterThan(total / 4);
    expect(reasonsOf('different_contents', false).counts.automatic_placement_off).toBeUndefined();
  });

  test('libraries with five titles each are new', () => {
    const { counts, total } = reasonsOf('new_5_per_library');
    expect(counts.new_library).toBe(total);
  });

  test.each(['one_library_per_media_type', 'many_small_libraries', 'one_dominant_several_tiny'])('%s: every title gets a reason', (setup) => {
    const { counts } = reasonsOf(setup);
    expect(Object.keys(counts).every(reason => REASONS.includes(reason))).toBe(true);
    expect(counts.source_failed).toBeUndefined();
  });
});
