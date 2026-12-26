/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { LIBRARY_CONTENTS_SCORE_VERSION, SIMILAR_TITLES_STATUS_IDS } from './libraryContentsScore.mjs';
import { SELF_CHECK_REASON_IDS } from './libraryContentsSelfCheckReasons.mjs';
import { CONTENTS_SCORE_LEVELS, findVerifiedLevel } from './libraryContentsStrength.mjs';
import { TIE_RULE_IDS, findTieRule } from './libraryTieRules.mjs';

/** The test runs every day. After this long something keeps it from running, and the libraries may have changed. */
export const SELF_CHECK_MAXIMUM_AGE_DAYS = 7;
const DAY_MS = 86_400_000;

export const CONTENTS_PLACEMENT_STATE_IDS = Object.freeze({ OFF: 'off', IN_USE: 'in_use', NOT_IN_USE: 'not_in_use' });

/** Why placement from contents cannot be used for a library now, in the order in which they are checked. */
export const CONTENTS_PLACEMENT_REASON_IDS = Object.freeze({
  /** No test for the libraries and the formula as they are now. */
  NOT_TESTED: 'not_tested',
  TOO_MUCH_CONTENT: 'too_much_content',
  TOO_MANY_DESCRIPTIONS: 'too_many_descriptions',
  TOO_FEW_TITLES: 'too_few_titles',
  TEST_OUT_OF_DATE: 'test_out_of_date',
  NO_SIMILAR_TITLES: 'no_similar_titles',
  DESCRIPTIONS_CHANGED: 'descriptions_changed',
  NOT_SEPARABLE: 'not_separable',
  NOT_RELIABLE: 'not_reliable',
  /** The library's policy has no threshold, or the one in Settings is missing. */
  THRESHOLD_UNKNOWN: 'threshold_unknown',
  THRESHOLD_TOO_HIGH: 'threshold_too_high',
  /** Everything else is fine, but the scoring changed since an administrator looked at the test. Only for one that is on. */
  CONFIRM_AGAIN: 'confirm_again',
});
const ids = CONTENTS_PLACEMENT_REASON_IDS;

const UNTESTABLE = Object.freeze({
  [SELF_CHECK_REASON_IDS.NO_TITLES]: ids.TOO_FEW_TITLES,
  [SELF_CHECK_REASON_IDS.TOO_MUCH_CONTENT]: ids.TOO_MUCH_CONTENT,
  [SELF_CHECK_REASON_IDS.TOO_MANY_DESCRIPTIONS]: ids.TOO_MANY_DESCRIPTIONS,
});

/** The rules for this library and one that it cannot be told apart from. One that sends titles here comes first. */
function findPairs({ pairLevels }, { libraryId, alike, rules }) {
  return alike.flatMap((withLibraryId) => {
    const found = findTieRule(rules, libraryId, withLibraryId);
    if (!found) return [];
    const { levels, titles } = pairLevels.find(({ libraryIds }) => libraryIds.includes(libraryId) && libraryIds.includes(withLibraryId)) ??
      { levels: [], titles: 0 };
    return [{ withLibraryId, levels, testedTitles: titles, verifiedLevel: findVerifiedLevel(levels).level, rule: found.rule, chosenLibraryId: found.chosenLibraryId,
      receives: found.rule !== TIE_RULE_IDS.ALWAYS || found.chosenLibraryId === libraryId }];
  }).sort((a, b) => Number(b.receives) - Number(a.receives) || (a.verifiedLevel ?? Infinity) - (b.verifiedLevel ?? Infinity) ||
    a.withLibraryId - b.withLibraryId);
}

/**
 * What the test showed that this library can be judged by: its own titles, or those of a pair that a rule decides
 * within. `shown` is null when neither was right often enough at any score.
 */
function readFindings(report, libraryId, rules) {
  const own = report.libraries.find(entry => entry.libraryId === libraryId);
  const alike = report.pairs.filter(({ libraryIds, separable }) => !separable && libraryIds.includes(libraryId))
    .map(({ libraryIds: [left, right] }) => (left === libraryId ? right : left));
  const pairs = findPairs(report, { libraryId, alike, rules }), [pair] = pairs;
  let shown = null;
  if (alike.length === 0 && own.verified.level !== null) shown = { level: own.verified.level, levels: own.levels, testedTitles: own.tested };
  else if (pair?.receives && pair.verifiedLevel !== null) {
    shown = { level: pair.verifiedLevel, levels: pair.levels, testedTitles: pair.testedTitles, withLibraryId: pair.withLibraryId };
  }
  return { own, alike, pair: pair ?? null, shown };
}

/** `current` is undefined when a model is set up that Classifarr has not seen yet, and null when there is none. */
function isSameRepresentation(tested, current) {
  if (!tested || !current) return tested === null && current === null;
  return ['model', 'digest', 'dimensions'].every(key => tested[key] === current[key]);
}

const highestConfirmedLevel = levels => levels.findLast(entry => findVerifiedLevel([entry]).level !== null).level;

function findObstacle({ test, isActive, findings, representation, threshold, now }) {
  const { report } = test;
  if (!findings) return (isActive && test.status === 'not_possible' && UNTESTABLE[test.reason]) || ids.NOT_TESTED;
  const { own, alike, pair, shown } = findings;
  // A test that finds nothing changed keeps its report, so the last time that it was confirmed counts.
  if (now - test.confirmedAt > SELF_CHECK_MAXIMUM_AGE_DAYS * DAY_MS) return ids.TEST_OUT_OF_DATE;
  if (report.descriptions.status === SIMILAR_TITLES_STATUS_IDS.FAILED) return ids.NO_SIMILAR_TITLES;
  if (!isSameRepresentation(report.descriptions.representation, representation)) return ids.DESCRIPTIONS_CHANGED;
  if (own.small) return ids.TOO_FEW_TITLES;
  if (!shown) return alike.length > 0 && !pair?.receives ? ids.NOT_SEPARABLE : ids.NOT_RELIABLE;
  if (!threshold) return ids.THRESHOLD_UNKNOWN;
  return threshold.automatic > highestConfirmedLevel(shown.levels) ? ids.THRESHOLD_TOO_HIGH : null;
}

/** The saved counts at the lowest tested score that is not below the needed one. Nothing is tested again. */
function describeTest(test, { own, shown, threshold, neededShare }) {
  const reached = neededShare === null ? null : shown.levels.find(({ level }) => level >= neededShare);
  return {
    finishedAt: test.testedAt, confirmedAt: test.confirmedAt, verifiedLevel: shown?.level ?? null, threshold, neededShare,
    withLibraryId: shown?.withLibraryId ?? null, testedTitles: shown?.testedTitles ?? own.tested,
    wouldPlace: reached?.titles ?? null, wouldPlaceRight: reached?.agreed ?? null,
  };
}

/**
 * Whether one library receives titles by what the libraries hold. Pure: worked out each time from what was saved, so
 * a library is in use again by itself once nothing speaks against it.
 *
 * @param {object} input
 * @param {{ id: number, enabledAt: Date | null, confirmedVersion: string | null }} input.library
 * @param {object} input.test the entry of its media type from readSelfCheckStatus
 * @param {{ libraryIds: number[], rule: 'always' | 'by_request_quality', chosenLibraryId: number }[]} input.rules
 *   the operator's rules for two libraries with the same contents
 * @param {{ model: string, digest: string, dimensions: number } | null | undefined} input.representation what the
 *   description of a request would be compared with now; null without a local model, undefined when that is not known
 * @param {{ settings: number, policy: number, automatic: number } | null} input.threshold null when it is not known
 * @param {Date} input.now
 */
export function describeContentsPlacement({ library, test, rules, representation, threshold, now }) {
  const isActive = test.libraries.some(({ id }) => id === library.id);
  const findings = isActive && test.report ? readFindings(test.report, library.id, rules) : null;
  const { shown = null, alike = [], pair = null, own = null } = findings ?? {};
  // With one library of its kind there is nothing to tell apart, so no test result is needed and none can exist.
  const onlyOfItsKind = isActive && test.libraries.length === 1;
  const cannotEnable = onlyOfItsKind ? null : findObstacle({ test, isActive, findings, representation, threshold, now });
  const neededShare = shown && threshold ? Math.max(CONTENTS_SCORE_LEVELS[0], shown.level, threshold.automatic) : null;

  const enabled = library.enabledAt !== null;
  const isConfirmed = onlyOfItsKind || library.confirmedVersion === LIBRARY_CONTENTS_SCORE_VERSION;
  const notInUse = enabled ? cannotEnable ?? (isConfirmed ? null : ids.CONFIRM_AGAIN) : null;
  const states = CONTENTS_PLACEMENT_STATE_IDS;
  const usage = notInUse ? states.NOT_IN_USE : states.IN_USE;
  return {
    state: {
      enabled, enabledAt: library.enabledAt, state: enabled ? usage : states.OFF, notInUse,
      canEnable: cannotEnable === null, cannotEnable, onlyOfItsKind,
      verifiedLevel: own?.verified.level ?? null,
      pair: pair && { withLibraryId: pair.withLibraryId, verifiedLevel: pair.verifiedLevel, rule: pair.rule, chosenLibraryId: pair.chosenLibraryId },
      threshold, neededShare,
    },
    notSeparableFrom: alike,
    test: findings && !onlyOfItsKind ? describeTest(test, { own, shown, threshold, neededShare }) : null,
  };
}
