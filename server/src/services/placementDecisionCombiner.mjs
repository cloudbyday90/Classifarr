/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import {
  CONTENTS_DECISION_ACTION_IDS, CONTENTS_DECISION_BASIS_IDS, CONTENTS_DECISION_DETAIL_IDS, CONTENTS_PLACEMENT_METHOD_IDS, CONTENTS_PLACEMENT_REASONS,
  LIBRARY_RULES_ANSWER_IDS,
} from './contentsPlacementIds.mjs';
import { CONTENTS_PLACEMENT_STATE_IDS } from './contentsPlacementState.mjs';
import { readSelectedClassificationLibraryId } from './classificationSelectedLibrary.mjs';
import { EXCLUDED_LIBRARY_REASON_IDS } from './libraryContentsCandidates.mjs';
import { CONTENTS_DECISION_STATUS_IDS } from './libraryContentsDecision.mjs';
import { findPairWeaknesses, sumPairShare } from './libraryContentsReplayCounts.mjs';
import { LIBRARY_CONTENTS_SCORE_VERSION } from './libraryContentsScore.mjs';
import { CONTENTS_SCORE_LEVELS, WEAK_MATCH_REASON_IDS, libraryPairKey } from './libraryContentsStrength.mjs';
import { TIE_RULE_IDS, chooseByTieRule, findPairLevel, findTieRule } from './libraryTieRules.mjs';
import { QUESTION_REASON_IDS, selectQuestionReason } from './placementQuestionReason.mjs';

/** What current scoring says about a title before anybody looks at what the libraries hold. */
export const POLICY_SIDE_IDS = Object.freeze({
  /** Something stops the title, whatever any score says. */
  STOP: 'stop',
  /** Where the title already is, or where the operator already put it. */
  KNOWN: 'known',
  /** It would place the title, and the score reaches the automatic threshold. */
  AUTOMATIC: 'automatic',
  /** It would place the title, if somebody could read the automatic threshold. */
  THRESHOLD_UNKNOWN: 'threshold_unknown',
  ASKS: 'asks',
});

/** Beside the states of a library: nobody could read whether placement from contents is in use for it. */
export const SWITCH_UNKNOWN = 'unknown';

const ACTIONS = CONTENTS_DECISION_ACTION_IDS, BASIS = CONTENTS_DECISION_BASIS_IDS, DETAILS = CONTENTS_DECISION_DETAIL_IDS;
const METHODS = CONTENTS_PLACEMENT_METHOD_IDS, REASONS = QUESTION_REASON_IDS;
/** The confidence of a placement without a choice. */
const NO_CHOICE_CONFIDENCE = 100;

const nothing = { libraryId: null, otherLibraryId: null, method: null, confidence: null, reason: null, detail: null };
const keepPolicy = basis => ({ ...nothing, action: ACTIONS.KEEP_POLICY, basis });
const ask = (basis, reason, named = {}) => ({ ...nothing, action: ACTIONS.ASK, basis, reason, ...named });

const isCandidate = ({ candidates }, id) => candidates?.some(({ libraryId }) => libraryId === id) ?? false;
const isDeclared = ({ candidates }, id) => candidates?.some(({ libraryId, declared }) => libraryId === id && declared === 'match') ?? false;
const isExcludedFor = ({ excluded }, id, wanted) => excluded?.some(({ libraryId, reason }) => libraryId === id && reason === wanted) ?? false;
const otherOf = (pair, id) => pair.find(libraryId => libraryId !== id);
const roundDown = share => Math.floor(share * 100) / 100;

/**
 * The libraries that may take a title, or null when nobody knows it of each of them. A limit that could not be checked
 * and a rule to avoid a title leave a library possible; only a limit that the title is known to break does not.
 *
 * @param {{ libraries: object[], candidates: object[] | null, excluded: object[] | null }} input `libraries` are the rows of
 *   the active libraries of the title's kind
 */
export function listPossibleLibraries({ libraries, candidates, excluded }) {
  const usable = libraries.map(readSelectedClassificationLibraryId).filter(id => id !== null);
  const policy = { candidates, excluded }, ids = EXCLUDED_LIBRARY_REASON_IDS;
  const isBroken = id => isExcludedFor(policy, id, ids.HARD_LIMIT);
  const isPossible = id => isCandidate(policy, id) || isExcludedFor(policy, id, ids.HARD_LIMIT_UNKNOWN) || isExcludedFor(policy, id, ids.AVOID_RULE);
  return usable.every(id => isBroken(id) || isPossible(id)) ? usable.filter(isPossible) : null;
}

/** Places a title because of the switch of its library, unless something about the title itself speaks against it. */
function place(basis, method, { policy, libraryId, confidence }) {
  if (!isCandidate(policy, libraryId)) return keepPolicy(basis);
  const detail = policy.uncheckedLibraryIds.includes(libraryId) ? DETAILS.RULE_NOT_CHECKED
    // It could not be moved in one step afterwards.
    : !policy.canBeMoved && DETAILS.NO_TVDB_ID;
  if (detail) return ask(basis, REASONS.NOT_STRONG_ENOUGH, { libraryId, detail });
  return { ...nothing, action: ACTIONS.PLACE, basis, libraryId, method, confidence, reason: CONTENTS_PLACEMENT_REASONS[method] };
}

/** With one library that can take the title there is nothing to choose. The operator's switch for it says that this is enough. */
function decideWithoutChoice({ policy, isOn, isInUse, possibleLibraryIds }) {
  const possible = possibleLibraryIds ?? [], free = possible.filter(id => isCandidate(policy, id));
  if (free.length !== 1 || possible.length > 2) return null;
  const [libraryId] = free, otherLibraryId = possible.find(id => id !== libraryId) ?? null;
  const isAutomatic = policy.kind === POLICY_SIDE_IDS.AUTOMATIC;
  if (otherLibraryId !== null) {
    const isAvoided = isExcludedFor(policy, otherLibraryId, EXCLUDED_LIBRARY_REASON_IDS.AVOID_RULE);
    return isAvoided && (isAutomatic ? isInUse(policy.libraryId) : isOn(libraryId))
      ? ask(BASIS.ONLY_OTHER_AVOIDS, REASONS.DECLARED_VS_OBSERVED, { libraryId, otherLibraryId, detail: DETAILS.ONLY_OTHER_AVOIDS }) : null;
  }
  if (!isOn(libraryId)) return null;
  if (policy.kind === POLICY_SIDE_IDS.ASKS) {
    return place(BASIS.ONLY_POSSIBLE_LIBRARY, METHODS.ONLY_POSSIBLE_LIBRARY, { policy, libraryId, confidence: NO_CHOICE_CONFIDENCE });
  }
  return isAutomatic && policy.libraryId === libraryId ? keepPolicy(BASIS.ONLY_POSSIBLE_LIBRARY) : null;
}

/** The test showed that what they hold does not tell these two apart. Without a test nobody knows, and no rule counts. */
const isAlike = ({ knowledge }, [a, b]) => knowledge?.separablePairs.get(libraryPairKey(a, b)) === false;

/** The first two libraries of the contents score, when what they hold does not tell them apart. */
function findAlikePair(contents) {
  const pair = (contents?.result?.candidates ?? []).slice(0, 2).map(({ libraryId }) => libraryId);
  return pair.length === 2 && isAlike(contents, pair) ? pair : null;
}

/** The share with which a title belongs to one of the two, or null when the test did not show that this is enough. */
function readPairShare({ result, knowledge }, pair) {
  const share = sumPairShare(result), level = findPairLevel(knowledge, ...pair);
  return level !== null && share >= Math.max(CONTENTS_SCORE_LEVELS[0], level) && findPairWeaknesses(result).length === 0 ? share : null;
}

/** Without a detail, `libraryId` is the library that the rule chooses. */
const askWithinPair = (pair, libraryId, detail = null) => ask(BASIS.TIE_RULE, REASONS.NOT_SEPARABLE, { libraryId, otherLibraryId: otherOf(pair, libraryId), detail });

/** Current scoring would place the title outside the pair, and the pair would receive it. No rule decides against that. */
function askOutsidePair(policy, pair, receiverId) {
  const isRuled = isDeclared(policy, policy.libraryId) && !pair.some(id => isDeclared(policy, id));
  return isRuled ? ask(BASIS.DECLARED_ELSEWHERE, REASONS.DECLARED_VS_OBSERVED, { libraryId: receiverId, otherLibraryId: policy.libraryId })
    : ask(BASIS.SOURCES_DISAGREE, REASONS.SOURCES_DISAGREE, { libraryId: policy.libraryId, otherLibraryId: receiverId });
}

/**
 * The operator's rule for two libraries with the same contents, when these two lead. It places a title that belongs to
 * one of the two in the library that it chooses, also when current scoring chose the other one. Everything else that
 * is missing for that leads to a question. Null when no rule has a say.
 */
function decideByTieRule(input) {
  const { policy, contents, tieRules, requestQuality, thresholds, placementState, isOn, isInUse } = input;
  const pair = policy.kind === POLICY_SIDE_IDS.THRESHOLD_UNKNOWN ? null : findAlikePair(contents);
  if (!pair?.some(isOn)) return null;
  const share = readPairShare(contents, pair), [leaderId] = pair;
  if (tieRules === null) {
    const libraryId = policy.libraryId ?? leaderId;
    return share !== null && pair.some(isInUse)
      ? ask(BASIS.TIE_RULE, REASONS.SOURCE_FAILED, { libraryId, otherLibraryId: otherOf(pair.toReversed(), libraryId), detail: DETAILS.TIE_RULES_NOT_READ }) : null;
  }
  const rule = findTieRule(tieRules, ...pair);
  if (!rule) return null;

  const { libraryId: ruledId = null } = chooseByTieRule({ rule, requestQuality });
  const canReceive = id => share !== null && isInUse(id) &&
    share >= Math.max(thresholds.get(id) ?? Infinity, placementState.get(id).neededShare ?? Infinity);
  const isAutomatic = policy.kind === POLICY_SIDE_IDS.AUTOMATIC;
  if (isAutomatic && !pair.includes(policy.libraryId)) {
    const receiverId = (ruledId === null ? pair : [ruledId]).find(canReceive);
    return receiverId === undefined ? null : askOutsidePair(policy, pair, receiverId);
  }
  const isRuledElsewhere = policy.candidates?.some(({ libraryId, declared }) =>
    (libraryId === ruledId && declared === 'conflict') || (!pair.includes(libraryId) && declared === 'match'));
  if (ruledId !== null && isCandidate(policy, ruledId) && canReceive(ruledId) && !isRuledElsewhere) {
    return place(BASIS.TIE_RULE, METHODS.LIBRARY_TIE_RULE, { policy, libraryId: ruledId, confidence: roundDown(share) });
  }
  if (isAutomatic && !isInUse(policy.libraryId)) return null;
  if (explainWeakness(input).reason !== REASONS.NOT_SEPARABLE) return null;
  if (ruledId === null) return askWithinPair(pair, leaderId, DETAILS.QUALITY_UNKNOWN);
  return isCandidate(policy, ruledId) ? askWithinPair(pair, ruledId) : askWithinPair(pair, otherOf(pair, ruledId), DETAILS.RULED_LIBRARY_EXCLUDED);
}

/**
 * Places a title by its share, unless a rule sends it to a library that holds the same and that was left out for this
 * title. The contents score did not see that library, so its leader looks like the only one of its kind.
 */
function placeByShare(basis, { policy, contents, tieRules, requestQuality, placementState }, { libraryId, share }) {
  if (tieRules === null && placementState.get(libraryId).pair) {
    return ask(BASIS.TIE_RULE, REASONS.SOURCE_FAILED, { libraryId, detail: DETAILS.TIE_RULES_NOT_READ });
  }
  const against = (tieRules ?? []).filter(({ libraryIds }) => libraryIds.includes(libraryId) && isAlike(contents, libraryIds))
    .map(rule => ({ pair: rule.libraryIds, choice: chooseByTieRule({ rule, requestQuality }) })).find(({ choice }) => choice.libraryId !== libraryId);
  if (!against) return place(basis, METHODS.LIBRARY_CONTENTS, { policy, libraryId, confidence: share });
  return askWithinPair(against.pair, libraryId, against.choice.ask ? DETAILS.QUALITY_UNKNOWN : DETAILS.RULED_LIBRARY_EXCLUDED);
}

/** The leader of the contents score, and whether it is far enough ahead for a placement. Judged again here, whoever judged it before. */
function readContentsSide({ contents, policy, thresholds, placementState, isInUse }) {
  if (!contents) return { basis: BASIS.CONTENTS_NOT_COMPARED };
  const { STRONG, UNAVAILABLE } = CONTENTS_DECISION_STATUS_IDS, { status, libraryId, score, reasons } = contents;
  if (status === UNAVAILABLE) return { basis: BASIS.CONTENTS_UNAVAILABLE };
  // A library that is not in use receives nothing by its share, so what its test asks for beside that changes nothing.
  const testedShare = isInUse(libraryId) ? placementState.get(libraryId).neededShare ?? Infinity : 0;
  if (score >= Math.max(CONTENTS_SCORE_LEVELS[0], thresholds.get(libraryId) ?? Infinity, testedShare) && isCandidate(policy, libraryId)) {
    if (status === STRONG) return { basis: BASIS.CONTENTS_STRONG, libraryId, share: roundDown(score) };
    if (String(reasons) === WEAK_MATCH_REASON_IDS.DECLARED_ELSEWHERE) return { basis: BASIS.DECLARED_ELSEWHERE, libraryId };
  }
  return { basis: BASIS.CONTENTS_WEAK, libraryId };
}

/** The reason that the question for the same score shows, with the second library that it names. */
function explainWeakness({ contents: { libraryId, reasons, result, knowledge }, policy }) {
  const skipped = (policy.excluded ?? []).filter(({ reason }) => reason === EXCLUDED_LIBRARY_REASON_IDS.HARD_LIMIT_UNKNOWN);
  // There is nothing to compare with, because the others were left out for a limit that nobody could check.
  if (String(reasons) === WEAK_MATCH_REASON_IDS.ONE_CANDIDATE && skipped.length > 0) return { reason: REASONS.HARD_LIMIT_UNREADABLE };
  const found = selectQuestionReason({ contents: result && { status: result.status, scoreVersion: LIBRARY_CONTENTS_SCORE_VERSION, result },
    learned: knowledge });
  const otherLibraryId = found.ruledLibraryId ?? found.libraryIds?.find(id => id !== libraryId) ?? null;
  return { reason: found.reason === REASONS.AUTOMATIC_PLACEMENT_OFF ? REASONS.NOT_STRONG_ENOUGH : found.reason, otherLibraryId };
}

/** Current scoring would place the title. Into a library that is in use, only what the libraries hold may confirm it. */
function checkPlacement(input) {
  const { policy, isInUse, isUnknown } = input, chosenId = policy.libraryId, found = readContentsSide(input);
  if (isUnknown(chosenId)) return ask(BASIS.SWITCH_UNKNOWN, REASONS.SOURCE_FAILED, { libraryId: chosenId, detail: DETAILS.CONTENTS_NOT_CHECKED });
  const mayDecide = id => isInUse(id) || isUnknown(id);
  if (found.basis === BASIS.CONTENTS_STRONG) {
    if (found.libraryId !== chosenId) {
      return mayDecide(found.libraryId) || isInUse(chosenId)
        ? ask(BASIS.SOURCES_DISAGREE, REASONS.SOURCES_DISAGREE, { libraryId: chosenId, otherLibraryId: found.libraryId }) : keepPolicy(BASIS.SOURCES_DISAGREE);
    }
    return isInUse(chosenId) ? placeByShare(BASIS.BOTH_AGREE, input, found) : keepPolicy(BASIS.BOTH_AGREE);
  }
  if (found.basis === BASIS.DECLARED_ELSEWHERE && found.libraryId !== chosenId && isDeclared(policy, chosenId)) {
    return mayDecide(found.libraryId) || isInUse(chosenId)
      ? ask(BASIS.DECLARED_ELSEWHERE, REASONS.DECLARED_VS_OBSERVED, { libraryId: chosenId, otherLibraryId: chosenId }) : keepPolicy(BASIS.DECLARED_ELSEWHERE);
  }
  if (!isInUse(chosenId)) return keepPolicy(found.basis);
  if (found.libraryId !== undefined) return ask(BASIS.CONTENTS_WEAK, null, { libraryId: chosenId, ...explainWeakness(input) });
  if (found.basis === BASIS.CONTENTS_NOT_COMPARED && isExcludedFor(policy, chosenId, EXCLUDED_LIBRARY_REASON_IDS.AVOID_RULE)) {
    return ask(found.basis, REASONS.DECLARED_VS_OBSERVED, { libraryId: chosenId, detail: DETAILS.CHOSEN_AVOIDS });
  }
  return ask(found.basis, REASONS.SOURCE_FAILED, { libraryId: chosenId, detail: DETAILS.CONTENTS_NOT_CHECKED });
}

/** Current scoring would ask. Only a strong match with a library that is in use answers instead of the operator. */
function answerQuestion(input) {
  const { isInUse, isUnknown } = input, found = readContentsSide(input);
  if (found.basis !== BASIS.CONTENTS_STRONG) return keepPolicy(found.basis);
  if (isUnknown(found.libraryId)) return keepPolicy(BASIS.SWITCH_UNKNOWN);
  return isInUse(found.libraryId) ? placeByShare(found.basis, input, found) : keepPolicy(found.basis);
}

/**
 * Combines what current scoring decided with what the libraries hold. Pure: the same input gives the same answer.
 *
 * It can place a title only in a library that the policies left as a candidate and whose operator turned the switch
 * on, and never in another one than current scoring would, except between two libraries that the operator made a rule
 * for. Everything that it does not know leads to a question or to what current scoring decided. The holds for every
 * automatic placement are looked for afterwards and win.
 *
 * @param {object} input
 * @param {{ kind: string, libraryId: number | null, candidates: { libraryId: number, declared: string | null }[] | null,
 *   excluded: { libraryId: number, reason: string }[] | null, uncheckedLibraryIds: number[], canBeMoved: boolean }} input.policy
 *   what current scoring says: `kind` is one of POLICY_SIDE_IDS, `libraryId` the library that it would place the title in
 * @param {object | null} [input.contents] the answer of decideFromContents, null when nothing was compared
 * @param {Map<number, { enabled: boolean, state: string, neededShare: number | null, pair: object | null }>} [input.placementState]
 *   from readContentsPlacementStates, with SWITCH_UNKNOWN as the state that could not be read; a library without an entry is off
 * @param {Map<number, number>} [input.thresholds] the automatic threshold per library; one without is never placed by its share
 * @param {number[] | null} [input.possibleLibraryIds] from listPossibleLibraries
 * @param {object[] | null} [input.tieRules] from readTieRules; null when nobody could read them
 * @param {string | null} [input.requestQuality] one of REQUEST_QUALITY_IDS
 * @returns {{ action: string, basis: string, libraryId: number | null, otherLibraryId: number | null, method: string | null,
 *   confidence: number | null, reason: string | null, detail: string | null }} for a placement the library, its method and
 *   its confidence; for a question the reason, the library that would have received the title, and the second library that
 *   the reason names. IDs are those of contentsPlacementIds.mjs and QUESTION_REASON_IDS
 */
export function combinePlacementDecision({ policy, contents = null, placementState = new Map(), thresholds = new Map(),
  possibleLibraryIds = null, tieRules = [], requestQuality = null }) {
  if (policy.kind === POLICY_SIDE_IDS.STOP) return keepPolicy(BASIS.EXISTING_STOP);
  if (policy.kind === POLICY_SIDE_IDS.KNOWN) return keepPolicy(BASIS.KNOWN_TITLE);
  const stateOf = id => placementState.get(id)?.state ?? CONTENTS_PLACEMENT_STATE_IDS.OFF;
  const isUnknown = id => stateOf(id) === SWITCH_UNKNOWN, isInUse = id => stateOf(id) === CONTENTS_PLACEMENT_STATE_IDS.IN_USE;
  const isOn = id => !isUnknown(id) && placementState.get(id)?.enabled === true;
  if (![...placementState.keys()].some(id => isOn(id) || isUnknown(id))) return keepPolicy(BASIS.SWITCHED_OFF);

  const input = { policy, contents, placementState, thresholds, possibleLibraryIds, tieRules, requestQuality, isOn, isInUse, isUnknown };
  const decided = decideWithoutChoice(input) ?? decideByTieRule(input);
  if (decided) return decided;
  if (policy.kind === POLICY_SIDE_IDS.THRESHOLD_UNKNOWN) {
    return isInUse(policy.libraryId) || isUnknown(policy.libraryId)
      ? ask(BASIS.THRESHOLD_UNKNOWN, REASONS.SOURCE_FAILED, { libraryId: policy.libraryId, detail: DETAILS.THRESHOLD_UNKNOWN })
      : keepPolicy(BASIS.THRESHOLD_UNKNOWN);
  }
  return policy.kind === POLICY_SIDE_IDS.AUTOMATIC ? checkPlacement(input) : answerQuestion(input);
}

/**
 * A request for 4K of a title that is known: a library holds it, or the operator put it in one before. A rule that goes
 * by the quality of the request sends it to its other library, when that one does not hold the title yet. The operator
 * decided both which of the two libraries is for 4K and that the title belongs to this kind of titles, so no test and no
 * share has to show it. Pure.
 *
 * @param {object} input
 * @param {number[]} input.knownIds the libraries that the title belongs to: those that hold it, or the one it was put in
 * @param {number[]} input.holderIds every library that holds the title
 * @param {{ libraryIds: number[], notSeparable: boolean | null, rule: object | null }[]} input.pairs from readTieRulePairs;
 *   a rule that is no longer needed does not count
 * @param {(libraryId: number) => boolean} input.isOn
 * @param {boolean} input.canBeMoved
 * @param {Map<number, string>} input.ruleAnswers what checkLibraryRules said about each library that a rule can choose;
 *   hard limits count for a known title too
 * @returns {object | null} like combinePlacementDecision, or null when the title is treated like any other known one
 */
export function decideKnownTitle({ knownIds, holderIds, pairs, isOn, canBeMoved, ruleAnswers }) {
  const applicable = pairs.filter(({ libraryIds, notSeparable, rule }) => rule?.rule === TIE_RULE_IDS.BY_REQUEST_QUALITY &&
    notSeparable !== false && knownIds.includes(otherOf(libraryIds, rule.chosenLibraryId)));
  const chosen = new Set(applicable.map(({ rule }) => rule.chosenLibraryId));
  // Two rules that name different libraries leave open which one was meant.
  const [libraryId] = chosen;
  if (chosen.size !== 1 || holderIds.includes(libraryId) || !isOn(libraryId)) return null;
  const method = METHODS.LIBRARY_TIE_RULE, answer = ruleAnswers.get(libraryId);
  if (answer === LIBRARY_RULES_ANSWER_IDS.EXCLUDED) return askWithinPair(applicable[0].libraryIds, otherOf(applicable[0].libraryIds, libraryId), DETAILS.RULED_LIBRARY_EXCLUDED);
  if (answer !== LIBRARY_RULES_ANSWER_IDS.ALLOWED) return ask(BASIS.TIE_RULE, REASONS.NOT_STRONG_ENOUGH, { libraryId, detail: DETAILS.RULE_NOT_CHECKED });
  return canBeMoved
    ? { ...nothing, action: ACTIONS.PLACE, basis: BASIS.TIE_RULE, libraryId, method, confidence: NO_CHOICE_CONFIDENCE, reason: CONTENTS_PLACEMENT_REASONS[method] }
    : ask(BASIS.TIE_RULE, REASONS.NOT_STRONG_ENOUGH, { libraryId, detail: DETAILS.NO_TVDB_ID });
}

/** The same when something about it could not be read, for a title that would otherwise be placed. */
export const askKnownTitle = libraryId => ask(BASIS.TIE_RULE, REASONS.SOURCE_FAILED, { libraryId, detail: DETAILS.TIE_RULES_NOT_READ });
