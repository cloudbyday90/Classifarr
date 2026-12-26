/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, test } from '@jest/globals';
import { describeContentsPlacement } from '../../services/contentsPlacementState.mjs';
import { LIBRARY_CONTENTS_SCORE_VERSION } from '../../services/libraryContentsScore.mjs';
import { CONTENTS_SCORE_LEVELS, findVerifiedLevel } from '../../services/libraryContentsStrength.mjs';

const now = new Date('2027-01-20T12:00:00Z');
const daysAgo = days => new Date(now.getTime() - days * 86_400_000);
const model = { model: 'invented:latest', digest: 'a'.repeat(64), dimensions: 24 };

/** A model that was set up and that Classifarr has not seen yet. */
const UNSEEN = Symbol('unseen');

/** Titles and how many of them were right, at 85, 90, 95, 98 and 99. */
const GOOD = [[331, 328], [300, 298], [200, 199], [60, 60], [10, 10]];
const ONLY_AT_98 = [[331, 290], [300, 270], [200, 185], [100, 100], [10, 10]];
const POOR = [[331, 200], [300, 180], [200, 120], [60, 30], [10, 5]];
const levelsOf = counts => CONTENTS_SCORE_LEVELS.map((level, index) => ({ level, titles: counts[index][0], agreed: counts[index][1] }));

function reportOf({ counts = {}, small = [], alike = [], pairLevels = [], libraryIds = [1, 2, 3], representation = model, status = 'available' }) {
  return {
    descriptions: { status, titles: 400, prepared: 400, representation },
    libraries: libraryIds.map((libraryId) => {
      const levels = levelsOf(counts[libraryId] ?? GOOD);
      return { libraryId, titles: 420, tested: 412, right: 400, small: small.includes(libraryId), levels, verified: findVerifiedLevel(levels) };
    }),
    pairs: libraryIds.flatMap(left => libraryIds.filter(right => right > left).map(right => ({ libraryIds: [left, right],
      separable: !alike.some(pair => String(pair) === String([left, right])) }))),
    pairLevels: pairLevels.map(([pair, levels]) => ({ libraryIds: pair, titles: 700, levels: levelsOf(levels) })),
  };
}

/** Library 1 of three, turned on and confirmed, unless a test says otherwise. */
function describeLibrary({ id = 1, enabledAt = daysAgo(3), confirmedVersion = LIBRARY_CONTENTS_SCORE_VERSION, libraryIds = [1, 2, 3], report,
  status = 'complete', reason = null, tested = 1, rules = [], current = model, automatic = 85, threshold, ...changes } = {}) {
  const saved = report === undefined ? reportOf({ libraryIds, ...changes }) : report;
  return describeContentsPlacement({
    library: { id, enabledAt, confirmedVersion },
    test: { status, reason, report: saved, testedAt: saved && daysAgo(tested + 5), confirmedAt: saved && daysAgo(tested), libraries: libraryIds.map(libraryId => ({ id: libraryId })) },
    rules, representation: current === UNSEEN ? undefined : current, threshold: threshold === undefined ? { settings: 85, policy: automatic, automatic } : threshold, now });
}

describe('a library that passes its test', () => {
  test('is in use when it is on, and shows what the test found at the score that it needs', () => {
    const { state, test: found, notSeparableFrom } = describeLibrary();
    expect(state).toEqual({ enabled: true, enabledAt: daysAgo(3), state: 'in_use', notInUse: null, canEnable: true, cannotEnable: null, onlyOfItsKind: false,
      verifiedLevel: 85, pair: null, threshold: { settings: 85, policy: 85, automatic: 85 }, neededShare: 85 });
    expect(found).toEqual({ finishedAt: daysAgo(6), confirmedAt: daysAgo(1), verifiedLevel: 85, threshold: state.threshold, neededShare: 85,
      withLibraryId: null, testedTitles: 412, wouldPlace: 331, wouldPlaceRight: 328 });
    expect(notSeparableFrom).toEqual([]);
  });

  test('stays off until it is turned on', () => {
    expect(describeLibrary({ enabledAt: null, confirmedVersion: null }).state).toMatchObject({ enabled: false, state: 'off', notInUse: null, canEnable: true });
  });

  test.each([
    ['a threshold below 85 changes nothing', { automatic: 70 }, { neededShare: 85, wouldPlace: 331 }],
    ['a higher threshold raises the bar', { automatic: 90 }, { neededShare: 90, wouldPlace: 300 }],
    ['one between two tested scores counts at the next one', { automatic: 91 }, { neededShare: 91, wouldPlace: 200, wouldPlaceRight: 199 }],
    ['a library that is reliable only from 98 needs 98 whatever the threshold is', { counts: { 1: ONLY_AT_98 } }, { neededShare: 98, verifiedLevel: 98, wouldPlace: 100 }],
  ])('%s', (_name, change, expected) => {
    const { state, test: found } = describeLibrary(change);
    expect(state.state).toBe('in_use');
    expect(state.neededShare).toBe(expected.neededShare);
    expect(found).toMatchObject(expected);
  });
});

describe('a library that is on but not in use', () => {
  test.each([
    ['not_tested', 'no test counts for the libraries as they are', { report: null, status: 'waiting', reason: 'libraries_changed' }],
    ['not_tested', 'the test failed and left nothing', { report: null, status: 'failed', reason: 'test_failed' }],
    ['not_tested', 'it is switched off itself', { id: 9 }],
    ['not_tested', 'it is switched off itself, whatever is wrong with the others', { id: 9, report: null, status: 'not_possible', reason: 'too_much_content' }],
    ['too_much_content', 'there are too many titles', { report: null, status: 'not_possible', reason: 'too_much_content' }],
    ['too_many_descriptions', 'there are too many descriptions', { report: null, status: 'not_possible', reason: 'too_many_descriptions' }],
    ['too_few_titles', 'no library has titles', { report: null, status: 'not_possible', reason: 'no_titles' }],
    ['test_out_of_date', 'the test was last confirmed more than a week ago', { tested: 7.01 }],
    ['no_similar_titles', 'the test ran without similar titles', { status: 'complete', report: reportOf({ status: 'failed', representation: null }) }],
    ['descriptions_changed', 'the model is another one', { current: { ...model, model: 'other:latest' } }],
    ['descriptions_changed', 'the model of that name was replaced', { current: { ...model, digest: 'b'.repeat(64) } }],
    ['descriptions_changed', 'the model gives other vectors', { current: { ...model, dimensions: 32 } }],
    ['descriptions_changed', 'the model is not used any more', { current: null }],
    ['descriptions_changed', 'a model was set up since', { report: reportOf({ representation: null }) }],
    ['descriptions_changed', 'the new model was not seen yet', { current: UNSEEN, report: reportOf({ representation: null }) }],
    ['descriptions_changed', 'another model was not seen yet', { current: UNSEEN }],
    ['too_few_titles', 'it is small, although it looks like the others too', { small: [1], alike: [[1, 2]] }],
    ['not_reliable', 'it was not right often enough', { counts: { 1: POOR } }],
    ['not_separable', 'another library holds the same', { alike: [[1, 2]] }],
    ['threshold_unknown', 'its policy has no threshold', { threshold: null }],
    ['threshold_too_high', 'no score that high was confirmed', { automatic: 99 }],
    ['threshold_too_high', 'no score that high was tested', { automatic: 100 }],
  ])('%s: %s', (reason, _name, change) => {
    expect(describeLibrary(change).state).toMatchObject({ enabled: true, state: 'not_in_use', notInUse: reason, canEnable: false, cannotEnable: reason });
    expect(describeLibrary({ ...change, enabledAt: null, confirmedVersion: null }).state).toMatchObject({ state: 'off', notInUse: null, canEnable: false, cannotEnable: reason });
  });

  test('a test that is running or waiting changes nothing while the last one still counts', () => {
    for (const status of ['running', 'waiting', 'failed']) expect(describeLibrary({ status, tested: 6.9 }).state.state).toBe('in_use');
  });

  test('no local model is fine when the test ran without one', () => {
    expect(describeLibrary({ current: null, report: reportOf({ representation: null }) }).state.state).toBe('in_use');
  });

  test('asks for a confirmation once the scoring changed, but only when nothing else is wrong', () => {
    expect(describeLibrary({ confirmedVersion: 'older' }).state).toMatchObject({ state: 'not_in_use', notInUse: 'confirm_again', canEnable: true, cannotEnable: null });
    expect(describeLibrary({ confirmedVersion: 'older', counts: { 1: POOR } }).state).toMatchObject({ notInUse: 'not_reliable', canEnable: false });
  });

  test('shows no figures for a score that it has not reached', () => {
    expect(describeLibrary({ counts: { 1: POOR } }).test).toMatchObject({ testedTitles: 412, verifiedLevel: null, neededShare: null, wouldPlace: null, wouldPlaceRight: null });
    expect(describeLibrary({ automatic: 100 }).test).toMatchObject({ neededShare: 100, wouldPlace: null });
  });
});

describe('the only library of its kind', () => {
  test.each([
    ['without a test', { report: null, status: 'never_run' }], ['with too much content', { report: null, status: 'not_possible', reason: 'too_much_content' }],
    ['with a test of one library, which can show nothing', { counts: { 1: [[0, 0], [0, 0], [0, 0], [0, 0], [0, 0]] } }],
    ['after the scoring changed', { confirmedVersion: 'older' }], ['without a threshold', { threshold: null }],
  ])('can be turned on and is in use %s', (_name, change) => {
    const result = describeLibrary({ libraryIds: [1], ...change });
    expect(result.state).toMatchObject({ state: 'in_use', canEnable: true, cannotEnable: null, onlyOfItsKind: true });
    expect(result.test).toBeNull();
  });

  test('needs a test and a confirmation like any other once there is a second one', () => {
    expect(describeLibrary({ libraryIds: [1, 2], report: null, status: 'waiting', reason: 'libraries_changed' }).state)
      .toMatchObject({ state: 'not_in_use', notInUse: 'not_tested', onlyOfItsKind: false });
  });

  test('is not one that is switched off beside it', () => {
    expect(describeLibrary({ id: 2, libraryIds: [1] }).state).toMatchObject({ onlyOfItsKind: false, canEnable: false, cannotEnable: 'not_tested' });
  });
});

describe('a library that cannot be told apart from another one', () => {
  const alike = [[1, 2]], pairLevels = [[[1, 2], [[600, 598], [500, 499], [400, 399], [100, 100], [10, 10]]]];
  const always = { libraryIds: [1, 2], rule: 'always', chosenLibraryId: 1 }, byQuality = { libraryIds: [1, 2], rule: 'by_request_quality', chosenLibraryId: 2 };

  test('passes as a pair when a rule sends titles there and the test found a level for the two together', () => {
    const { state, test: found, notSeparableFrom } = describeLibrary({ alike, pairLevels, rules: [always], automatic: 90, counts: { 1: POOR } });
    expect(state).toMatchObject({ state: 'in_use', canEnable: true, verifiedLevel: null, neededShare: 90,
      pair: { withLibraryId: 2, verifiedLevel: 85, rule: 'always', chosenLibraryId: 1 } });
    expect(found).toMatchObject({ verifiedLevel: 85, neededShare: 90, withLibraryId: 2, testedTitles: 700, wouldPlace: 500, wouldPlaceRight: 499 });
    expect(notSeparableFrom).toEqual([2]);
  });

  test('is not passed by a rule that sends every title to the other one', () => {
    expect(describeLibrary({ id: 2, alike, pairLevels, rules: [always] }).state)
      .toMatchObject({ canEnable: false, cannotEnable: 'not_separable', pair: { withLibraryId: 1, chosenLibraryId: 1 }, neededShare: null });
  });

  test('passes on both sides when the request decides', () => {
    for (const id of [1, 2]) expect(describeLibrary({ id, alike, pairLevels, rules: [byQuality] }).state).toMatchObject({ canEnable: true, state: 'in_use' });
  });

  test.each([
    ['the test counted no titles for the two', []], ['the two together were not right often enough', [[[1, 2], POOR]]],
  ])('does not pass when %s', (_name, levels) => {
    expect(describeLibrary({ alike, pairLevels: levels, rules: [always] }).state).toMatchObject({ canEnable: false, cannotEnable: 'not_reliable', pair: { verifiedLevel: null } });
  });

  test('uses the operator’s threshold for the pair as well', () => {
    expect(describeLibrary({ alike, pairLevels, rules: [always], automatic: 99 }).state).toMatchObject({ canEnable: false, cannotEnable: 'threshold_too_high' });
  });

  test('is judged by itself again once the two can be told apart', () => {
    expect(describeLibrary({ rules: [always] }).state).toMatchObject({ state: 'in_use', pair: null, verifiedLevel: 85 });
  });

  test('uses the pair that has a level when it is part of several', () => {
    const { state } = describeLibrary({ alike: [[1, 2], [1, 3]], pairLevels: [[[1, 3], GOOD]], rules: [always, { ...always, libraryIds: [1, 3] }] });
    expect(state).toMatchObject({ canEnable: true, pair: { withLibraryId: 3, verifiedLevel: 85 } });
  });
});
