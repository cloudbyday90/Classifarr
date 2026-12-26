/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { CONTENTS_FIELDS } from './libraryContentsProjection.mjs';
import { CONTENTS_RESULT_STATUS_IDS, SMALL_LIBRARY_ITEMS } from './libraryContentsScore.mjs';
import {
  buildPolicyCandidateCorrectionRepresentativeReviewWilsonInterval as buildWilsonInterval,
} from './policyCandidateCorrectionRepresentativeReviewEvaluationReportContract.mjs';

/** The scores at which an installation tests how often a library's leading titles really belong to it. */
export const CONTENTS_SCORE_LEVELS = Object.freeze([85, 90, 95, 98, 99]);
const SCORE_FLOOR = CONTENTS_SCORE_LEVELS[0];
const COMPETITOR_SHARE = 5;
const MINIMUM_REPLAYED_TITLES = 30;
const MINIMUM_AGREEMENT = 0.95;
const MINIMUM_PAIR_ORDER = 0.65;
/** One-sided 95 %. */
const Z = 1.6448536269514722;

export const WEAK_MATCH_REASON_IDS = Object.freeze({
  ONE_CANDIDATE: 'one_candidate',
  TOO_LITTLE_EVIDENCE: 'too_little_evidence',
  SOURCE_FAILED: 'source_failed',
  BELOW_FLOOR: 'below_floor',
  BELOW_OPERATOR_THRESHOLD: 'below_operator_threshold',
  SMALL_LIBRARY: 'small_library',
  SMALL_COMPETITOR: 'small_competitor',
  EVIDENCE_DISAGREES: 'evidence_disagrees',
  NO_VERIFIED_LEVEL: 'no_verified_level',
  BELOW_VERIFIED_LEVEL: 'below_verified_level',
  NOT_SEPARABLE: 'not_separable',
  DECLARED_ELSEWHERE: 'declared_elsewhere',
});

function lowerBound(successfulCount, totalCount) {
  return buildWilsonInterval({ successfulCount, totalCount, z: Z })?.lowerBound ?? 0;
}

/** Fields and similar titles must both favour the leader; without similar titles, two fields must. */
function evidenceAgrees(leader, runnerUp) {
  const lead = terms => terms.reduce((sum, term) =>
    sum + (leader.contributions[term] ?? 0) - (runnerUp.contributions[term] ?? 0), 0);
  if (leader.contributions.neighborShare === null) return CONTENTS_FIELDS.filter(field => lead([field]) > 0).length >= 2;
  return lead(CONTENTS_FIELDS) > 0 && lead(['neighborMax', 'neighborShare']) > 0;
}

/**
 * The conditions of a strong match that the result itself answers. A replay counts the titles for which this
 * list is empty; what it learns from them answers the remaining conditions in assessStrongMatch.
 */
export function findWeaknesses(result) {
  const [leader, runnerUp] = result.candidates;
  const ids = WEAK_MATCH_REASON_IDS;
  if (!runnerUp) return [ids.ONE_CANDIDATE];
  return [
    result.status !== CONTENTS_RESULT_STATUS_IDS.SCORED && ids.TOO_LITTLE_EVIDENCE,
    result.failed.length > 0 && ids.SOURCE_FAILED,
    leader.score < SCORE_FLOOR && ids.BELOW_FLOOR,
    leader.itemCount < SMALL_LIBRARY_ITEMS && ids.SMALL_LIBRARY,
    // At the floor no library after the fourth can hold this share.
    result.candidates.slice(1).some(({ itemCount, score }) => itemCount < SMALL_LIBRARY_ITEMS && score >= COMPETITOR_SHARE) &&
      ids.SMALL_COMPETITOR,
    !evidenceAgrees(leader, runnerUp) && ids.EVIDENCE_DISAGREES,
  ].filter(Boolean);
}

export function libraryPairKey(left, right) {
  return left < right ? `${left}:${right}` : `${right}:${left}`;
}

/**
 * Whether the leader is a strong match. Only that can place a title because of what the libraries hold.
 *
 * @param {object} result from scoreLibraryContents
 * @param {object} learned what this installation's replay showed for the same formula version and libraries
 * @param {Map<number, number>} learned.verifiedLevels library ID to level; a library without one is never strong
 * @param {Map<string, boolean>} learned.separablePairs libraryPairKey to the answer of assessLibraryPair
 * @param {Map<number, number>} [learned.automaticThresholds] the operator's own threshold per library
 */
export function assessStrongMatch(result, { verifiedLevels, separablePairs, automaticThresholds = new Map() }) {
  const [leader, runnerUp] = result.candidates;
  const reasons = findWeaknesses(result);
  const ids = WEAK_MATCH_REASON_IDS;
  const level = verifiedLevels.get(leader?.libraryId) ?? null;
  if (runnerUp) {
    const separable = id => separablePairs.get(libraryPairKey(leader.libraryId, id));
    reasons.push(...[
      leader.score < (automaticThresholds.get(leader.libraryId) ?? 0) && ids.BELOW_OPERATOR_THRESHOLD,
      level === null && ids.NO_VERIFIED_LEVEL,
      level !== null && leader.score < level && ids.BELOW_VERIFIED_LEVEL,
      // The runner-up must be shown to be separable, and no other candidate may be shown not to be.
      (separable(runnerUp.libraryId) !== true || result.ranking.some(({ libraryId }) => separable(libraryId) === false)) &&
        ids.NOT_SEPARABLE,
      (leader.declared === 'conflict' ||
        (leader.declared !== 'match' && result.ranking.some(({ declared }) => declared === 'match'))) && ids.DECLARED_ELSEWHERE,
    ].filter(Boolean));
  }
  return { strong: reasons.length === 0, reasons, libraryId: leader?.libraryId ?? null, score: leader?.score ?? 0, verifiedLevel: level };
}

/** Per level: how many replayed titles reached it with this library leading, and how many of those belong to it. */
export function countAtLevels(outcomes) {
  return CONTENTS_SCORE_LEVELS.map((level) => {
    const reached = outcomes.filter(({ score }) => score >= level);
    return { level, titles: reached.length, agreed: reached.filter(({ agreed }) => agreed).length };
  });
}

/** The lowest level this installation has shown to be reliable for one library, or the reason that there is none. */
export function findVerifiedLevel(counts) {
  const measured = counts.map(({ level, titles, agreed }) => ({ level, titles, agreed, lowerBound: lowerBound(agreed, titles) }))
    .sort((a, b) => a.level - b.level);
  const enough = measured.filter(({ titles }) => titles >= MINIMUM_REPLAYED_TITLES);
  const verified = enough.find(entry => entry.lowerBound >= MINIMUM_AGREEMENT);
  if (verified) return { ...verified, status: 'verified' };
  const shown = enough[0] ?? measured[0] ?? { titles: 0, agreed: 0, lowerBound: 0 };
  return { ...shown, level: null, status: enough.length > 0 ? 'not_reliable' : 'too_few_titles' };
}

/**
 * Can the score tell two libraries apart? `sides` counts for each of them its titles, and how many of those had
 * more evidence for it than for the other one. A title that both hold counts on both sides, never as correct.
 * Both sides weigh the same: added together, a much larger library would pass by being ahead most of the time.
 * A library with too few titles shows nothing yet, so the other one decides. Otherwise one empty library would keep
 * every other library from ever having a strong match.
 */
export function assessLibraryPair(sides) {
  const established = sides.filter(({ titles }) => titles >= MINIMUM_REPLAYED_TITLES);
  const deciding = established.length > 0 ? established : sides;
  const bound = deciding.reduce((sum, { titles, correct }) => sum + lowerBound(correct, titles), 0) / deciding.length;
  return { separable: bound >= MINIMUM_PAIR_ORDER, lowerBound: bound };
}
