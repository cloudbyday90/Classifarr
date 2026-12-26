/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { CONTENTS_DECISION_ACTION_IDS, CONTENTS_DECISION_BASIS_IDS, CONTENTS_DECISION_DETAIL_IDS } from './contentsPlacementIds.mjs';
import { EXCLUDED_LIBRARY_REASON_IDS } from './libraryContentsCandidates.mjs';
import { CONTENTS_RESULT_STATUS_IDS, LIBRARY_CONTENTS_SCORE_VERSION, SMALL_LIBRARY_ITEMS } from './libraryContentsScore.mjs';
import { WEAK_MATCH_REASON_IDS, assessStrongMatch, findWeaknesses, libraryPairKey } from './libraryContentsStrength.mjs';

/** Why Classifarr asks. Every question has exactly one: the first of these that holds. */
export const QUESTION_REASON_IDS = Object.freeze({
  DESTINATION_UNAVAILABLE: 'destination_unavailable',
  SOURCE_FAILED: 'source_failed',
  HARD_LIMIT_UNREADABLE: 'hard_limit_unreadable',
  LIBRARY_PAUSED: 'library_paused',
  CONFIRMATION_REQUIRED: 'confirmation_required',
  DECLARED_VS_OBSERVED: 'declared_vs_observed',
  SOURCES_DISAGREE: 'sources_disagree',
  NEW_LIBRARY: 'new_library',
  NOT_SEPARABLE: 'not_separable',
  CLOSE_CANDIDATES: 'close_candidates',
  NOT_STRONG_ENOUGH: 'not_strong_enough',
  TOO_LITTLE_EVIDENCE: 'too_little_evidence',
  AUTOMATIC_PLACEMENT_OFF: 'automatic_placement_off',
});
export const QUESTION_REASON_SOURCE_IDS = Object.freeze({ LIBRARY_CONTENTS: 'library_contents', CURRENT_SCORING: 'current_scoring' });

/** What stopped a title, whatever the scores say. All but the first are saved as the routing value of its History row. */
export const QUESTION_HOLD_IDS = Object.freeze({
  DESTINATION_UNAVAILABLE: 'destination_unavailable',
  PROVIDER_FAILED: 'provider_recovery_required',
  HARD_LIMIT_UNREADABLE: 'hard_limit_unreadable',
  LIBRARY_PAUSED: 'library_paused',
  CONFIRMATION_REQUIRED: 'confirmation_required',
  PLACEMENT_PAUSE_UNKNOWN: 'placement_pause_unknown',
  AUTOMATIC_THRESHOLD_UNKNOWN: 'automatic_threshold_unknown',
});

/** Names of what did not answer that are not sources of the contents score itself. */
export const AI_PROVIDER = 'ai_provider';
export const SIMILAR_TITLES_NOT_READY = 'similar_titles_not_ready';
export const PLACEMENT_PAUSE = 'placement_pause';
export const AUTOMATIC_THRESHOLD = 'automatic_threshold';
/** The comparison with the libraries' contents while the title was decided. */
export const CONTENTS_CHECK = 'contents_check';
/** The operator's rules for two libraries with the same contents. */
export const TIE_RULES = 'tie_rules';

/** Why a leader is not placed, where the operator can be told more than that Classifarr is not sure enough. */
export const SHORTFALL_IDS = Object.freeze({ NOT_TESTED: 'not_tested', NOT_RELIABLE: 'not_reliable',
  NO_TVDB_ID: CONTENTS_DECISION_DETAIL_IDS.NO_TVDB_ID, RULE_NOT_CHECKED: CONTENTS_DECISION_DETAIL_IDS.RULE_NOT_CHECKED });

/** What did not answer while the title was decided, by the detail that was saved. Everything else is the comparison. */
const FAILED_SOURCES = new Map([[CONTENTS_DECISION_DETAIL_IDS.THRESHOLD_UNKNOWN, AUTOMATIC_THRESHOLD],
  [CONTENTS_DECISION_DETAIL_IDS.TIE_RULES_NOT_READ, TIE_RULES]]);

const POLICY_TIE = 'policy_tie';

/** The only definition of "close" for shares of 100. */
export function isCloseShare(leader, runnerUp) {
  return runnerUp >= leader / 2;
}

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isListOf = (value, check) => Array.isArray(value) && value.every(check);
const isRanked = value => isObject(value) && Number.isInteger(value.libraryId) && Number.isFinite(value.score);
const isDescribed = value => isRanked(value) && Number.isFinite(value.itemCount) && isObject(value.contributions) &&
  isListOf(value.supports, isObject) && isListOf(value.against, isObject);

/** The saved contents score, or null when there is none that can be read as one of this formula version. */
export function readContentsResult(contents) {
  const result = contents?.result;
  const readable = Object.values(CONTENTS_RESULT_STATUS_IDS).includes(contents?.status) && isObject(result) &&
    contents.scoreVersion === LIBRARY_CONTENTS_SCORE_VERSION && result.status === contents.status &&
    isListOf(result.ranking, isRanked) && isListOf(result.candidates, isDescribed) && result.candidates.length > 0 &&
    isListOf(result.separating, isObject) &&
    ['missing', 'failed', 'unusable'].every(field => isListOf(result[field], value => typeof value === 'string'));
  return readable ? result : null;
}

const isScored = ({ status }) => status === CONTENTS_RESULT_STATUS_IDS.SCORED;
const isSmall = ({ itemCount }) => itemCount < SMALL_LIBRARY_ITEMS;

/** The libraries left out for a limit that the title gives no value for: those that would lead or be close, or else all. */
function listSkippedLibraries(contents, result) {
  const unreadable = isListOf(result?.unreadable, isObject) ? result.unreadable : [];
  const contending = unreadable.filter(({ standing }) => standing === 'leads' || standing === 'close').map(({ libraryId }) => libraryId);
  const excluded = isListOf(contents?.request?.excluded, isObject) ? contents.request.excluded : [];
  return { contending, all: excluded.filter(({ reason }) => reason === EXCLUDED_LIBRARY_REASON_IDS.HARD_LIMIT_UNKNOWN)
    .map(({ libraryId }) => libraryId) };
}

function explainStop({ hold, contents, result, decision }) {
  const reasons = QUESTION_REASON_IDS, holds = QUESTION_HOLD_IDS;
  if (hold === holds.DESTINATION_UNAVAILABLE) return { reason: reasons.DESTINATION_UNAVAILABLE };
  const notReady = result?.similarTitles?.reason === 'index_incomplete';
  const sources = [...(hold === holds.PROVIDER_FAILED ? [AI_PROVIDER] : []),
    ...(result?.failed ?? []).map(source => (source === 'similar_titles' && notReady ? SIMILAR_TITLES_NOT_READY : source))];
  if (sources.length > 0) return { reason: reasons.SOURCE_FAILED, sources };
  const { contending, all } = listSkippedLibraries(contents, result);
  const isUnreadable = hold === holds.HARD_LIMIT_UNREADABLE || decision?.reason === reasons.HARD_LIMIT_UNREADABLE;
  if (!isUnreadable && contending.length === 0) return null;
  return { reason: reasons.HARD_LIMIT_UNREADABLE, libraryIds: contending.length > 0 ? contending : all };
}

/** The leader is far ahead, although the operator's own rules point elsewhere or against it. */
function findRuleConflict({ ranking: [leader, ...others] }) {
  if (!leader || leader.declared === 'match') return null;
  const ruled = others.find(({ declared }) => declared === 'match');
  if (!ruled && leader.declared !== 'conflict') return null;
  const rivalShare = (ruled ?? others[0])?.score ?? 0;
  return leader.score >= 2 * rivalShare ? { libraryId: leader.libraryId, ruledLibraryId: ruled?.libraryId ?? null } : null;
}

/**
 * A library that is too small to judge by. When the evidence is too weak to name a leader, the order of the libraries
 * means nothing, so there only what holds for all of them explains the question.
 */
function findNewLibrary(result, tested) {
  const [leader, ...others] = result.candidates;
  let small = null;
  if (!isScored(result)) small = result.candidates.every(isSmall) ? leader : null;
  else if (isSmall(leader)) small = leader;
  else if (findWeaknesses(result).includes(WEAK_MATCH_REASON_IDS.SMALL_COMPETITOR)) small = others.find(isSmall);
  if (small) return { libraryId: small.libraryId, count: small.itemCount };
  // It has grown since the last test, which therefore says too little about it.
  return isScored(result) && tested.get(leader.libraryId) < SMALL_LIBRARY_ITEMS
    ? { libraryId: leader.libraryId, tested: tested.get(leader.libraryId) } : null;
}

/** Two libraries whose contents do not tell them apart. */
function findAlikeLibraries({ ranking, separating, ...result }, separablePairs) {
  if (ranking.length < 2) return null;
  const isAlike = (left, right) => separablePairs.get(libraryPairKey(left.libraryId, right.libraryId)) === false;
  const alike = isScored(result) ? isAlike(ranking[0], ranking[1]) || separating.length === 0
    : ranking.every((left, index) => ranking.slice(index + 1).every(right => isAlike(left, right)));
  return alike ? ranking.slice(0, 2).map(({ libraryId }) => libraryId) : null;
}

function findShortfall({ reasons, libraryId }, { tested, unreliable }) {
  const ids = WEAK_MATCH_REASON_IDS;
  const only = (...known) => reasons.every(reason => known.includes(reason));
  if (tested.size === 0) return only(ids.NO_VERIFIED_LEVEL, ids.NOT_SEPARABLE) ? SHORTFALL_IDS.NOT_TESTED : null;
  return only(ids.BELOW_VERIFIED_LEVEL) || (only(ids.NO_VERIFIED_LEVEL) && unreliable.has(libraryId)) ? SHORTFALL_IDS.NOT_RELIABLE : null;
}

/** What the comparison with the libraries' contents says, or null when its leader is a strong match. */
function explainComparison(result, learned) {
  const reasons = QUESTION_REASON_IDS;
  const conflict = isScored(result) ? findRuleConflict(result) : null;
  if (conflict) return { reason: reasons.DECLARED_VS_OBSERVED, ...conflict };
  const newLibrary = findNewLibrary(result, learned.tested);
  if (newLibrary) return { reason: reasons.NEW_LIBRARY, ...newLibrary };
  const alike = findAlikeLibraries(result, learned.separablePairs);
  if (alike) return { reason: reasons.NOT_SEPARABLE, libraryIds: alike };
  if (!isScored(result)) return { reason: reasons.TOO_LITTLE_EVIDENCE };
  const [leader, runnerUp] = result.candidates;
  if (runnerUp && isCloseShare(leader.score, runnerUp.score)) return { reason: reasons.CLOSE_CANDIDATES };
  const match = assessStrongMatch(result, learned);
  return match.strong ? null : { reason: reasons.NOT_STRONG_ENOUGH, shortfall: findShortfall(match, learned) };
}

/** A hold that alone stopped a title is the reason, also when the comparison leaves the title open. */
function explainHold(hold, libraryId) {
  const reasons = QUESTION_REASON_IDS, holds = QUESTION_HOLD_IDS;
  if (hold === holds.LIBRARY_PAUSED) return { reason: reasons.LIBRARY_PAUSED, libraryId };
  if (hold === holds.PLACEMENT_PAUSE_UNKNOWN) return { reason: reasons.SOURCE_FAILED, sources: [PLACEMENT_PAUSE], libraryId };
  if (hold === holds.AUTOMATIC_THRESHOLD_UNKNOWN) return { reason: reasons.SOURCE_FAILED, sources: [AUTOMATIC_THRESHOLD] };
  return hold === holds.CONFIRMATION_REQUIRED ? { reason: reasons.CONFIRMATION_REQUIRED } : null;
}

/** A reason that was settled when the title was decided. A later look at the scores can't tell it and does not change it. */
function explainDecision(decision) {
  if (decision?.action !== CONTENTS_DECISION_ACTION_IDS.ASK) return null;
  const reasons = QUESTION_REASON_IDS;
  const { basis, reason, detail, libraryId, otherLibraryId, policyLibraryId, policyScore, contentsLibraryId, share } = decision;
  switch (reason) {
    case reasons.SOURCES_DISAGREE: return { reason, policyLibraryId, policyScore, contentsLibraryId, share };
    case reasons.DECLARED_VS_OBSERVED:
      return detail ? { reason, avoids: detail, libraryId, otherLibraryId } : { reason, libraryId: contentsLibraryId, ruledLibraryId: otherLibraryId };
    case reasons.NOT_STRONG_ENOUGH: return detail && { reason, shortfall: detail, libraryId };
    // Without a rule for the two, the saved score explains it.
    case reasons.NOT_SEPARABLE:
      return basis === CONTENTS_DECISION_BASIS_IDS.TIE_RULE && libraryId !== null && otherLibraryId !== null
        ? { reason, libraryIds: [libraryId, otherLibraryId], undecided: detail } : null;
    case reasons.SOURCE_FAILED:
      return detail && { reason, sources: [FAILED_SOURCES.get(detail) ?? CONTENTS_CHECK] };
    default: return null;
  }
}

/**
 * What was found when the title was decided, for a question that the saved score does not explain: it was not saved, or
 * it is a strong match by now. Only what can be said without the score.
 */
function recallDecision(decision, result) {
  const reasons = QUESTION_REASON_IDS, basis = CONTENTS_DECISION_BASIS_IDS;
  if (decision?.action === CONTENTS_DECISION_ACTION_IDS.ASK) {
    const { reason, contentsLibraryId, otherLibraryId } = decision;
    if (reason === reasons.NOT_SEPARABLE && otherLibraryId !== null) return { reason, libraryIds: [contentsLibraryId, otherLibraryId] };
    if (reason === reasons.SOURCE_FAILED) return { reason, sources: [] };
    const isEnough = [reasons.CLOSE_CANDIDATES, reasons.TOO_LITTLE_EVIDENCE].includes(reason);
    return isEnough ? { reason } : { reason: reasons.NOT_STRONG_ENOUGH, shortfall: null };
  }
  if (!result) return null;
  if (decision?.basis === basis.CONTENTS_UNAVAILABLE || decision?.action === CONTENTS_DECISION_ACTION_IDS.PLACE) {
    return { reason: reasons.SOURCE_FAILED, sources: [CONTENTS_CHECK] };
  }
  return decision?.basis === basis.CONTENTS_WEAK ? { reason: reasons.NOT_STRONG_ENOUGH, shortfall: null } : null;
}

function explainCurrentScoring(current) {
  if (current?.reasonId === POLICY_TIE) return { reason: QUESTION_REASON_IDS.CLOSE_CANDIDATES };
  return { reason: (current?.leadingLibraryId ?? null) === null ? QUESTION_REASON_IDS.TOO_LITTLE_EVIDENCE
    : QUESTION_REASON_IDS.NOT_STRONG_ENOUGH, shortfall: null };
}

/**
 * The one reason for a question. Pure and synchronous, and it accepts missing and older data: whatever cannot be read
 * counts as absent. It explains a question that is asked anyway and never permits or prevents a placement.
 *
 * @param {object} input
 * @param {string | null} [input.hold] one of QUESTION_HOLD_IDS; anything else says nothing
 * @param {number | null} [input.heldLibraryId] the library chosen before the hold; without one it is what current scoring leads with
 * @param {{ leadingLibraryId: number | null, reasonId: string | null } | null} [input.current] what current scoring found
 * @param {object | null} [input.contents] the record from readContentsScoresFor
 * @param {object | null} [input.decision] from readContentsDecisionRecord: what the switch for placement from contents
 *   changed when the title was decided
 * @param {{ verifiedLevels: Map<number, number>, separablePairs: Map<string, boolean>, tested?: Map<number, number>,
 *   unreliable?: Set<number> } | null} [input.learned] what the installation's own test showed: as for assessStrongMatch,
 *   and per library how many of its titles were tested and whether no level was reliable
 * @returns {{ reason: string, source: string } & object} beside them what the sentence for this reason needs:
 *   library IDs, counts or the names of what failed
 */
export function selectQuestionReason({ hold = null, heldLibraryId = null, current = null, contents = null, learned = null, decision = null } = {}) {
  const result = readContentsResult(contents);
  const known = { verifiedLevels: new Map(), separablePairs: new Map(), tested: new Map(), unreliable: new Set(), ...learned };
  const found = explainStop({ hold, contents, result, decision }) ??
    explainHold(hold, heldLibraryId ?? current?.leadingLibraryId ?? null) ??
    explainDecision(decision) ??
    (result ? explainComparison(result, known) : null) ??
    recallDecision(decision, result) ??
    (result ? { reason: QUESTION_REASON_IDS.AUTOMATIC_PLACEMENT_OFF } : explainCurrentScoring(current));
  const isFromContents = result !== null || found.reason === QUESTION_REASON_IDS.SOURCES_DISAGREE;
  return { ...found, source: isFromContents ? QUESTION_REASON_SOURCE_IDS.LIBRARY_CONTENTS : QUESTION_REASON_SOURCE_IDS.CURRENT_SCORING };
}
