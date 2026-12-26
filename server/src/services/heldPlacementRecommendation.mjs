/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { CLASSIFICATION_ROUTE_SAFETY_GATE_IDS } from './classificationRouteSafetyGate.mjs';
import { readSelectedClassificationLibraryId } from './classificationSelectedLibrary.mjs';
import { readContentsDecisionRecord } from './contentsDecisionRecord.mjs';
import { CONTENTS_DECISION_ACTION_IDS, CONTENTS_DECISION_BASIS_IDS, CONTENTS_DECISION_DETAIL_IDS } from './contentsPlacementIds.mjs';
import { listUnreadableLimits } from './contentsPlacementReceipt.mjs';
import { parseCanonicalDatabaseInt32Id } from './databaseIntegerValues.mjs';
import { QUESTION_HOLD_IDS } from './placementQuestionReason.mjs';

/** Marks a recommendation that names the library a title was held for, and not the one that a score leads with. */
export const HELD_PLACEMENT_SOURCE = 'held_placement';

/** The same, for a library that the operator's rule for two alike libraries chooses. The title was never meant to be placed there without asking. */
export const TIE_RULE_SUGGESTION = 'library_tie_rule';

const HELD_RECOMMENDATION_VERSION = 1;

/**
 * The holds after which the chosen library is still the best answer, each with what to tell the operator. An answer is
 * checked against the sentence too, so a question that is open while its sentence changes has to be loaded again.
 */
const HOLD_SENTENCES = new Map([
  [QUESTION_HOLD_IDS.LIBRARY_PAUSED, 'Automatic placement into this library is paused.'],
  [QUESTION_HOLD_IDS.CONFIRMATION_REQUIRED, 'You asked Classifarr to check with you before every placement.'],
  [QUESTION_HOLD_IDS.PLACEMENT_PAUSE_UNKNOWN, 'Classifarr could not check whether automatic placement into this library is paused.'],
  [QUESTION_HOLD_IDS.AUTOMATIC_THRESHOLD_UNKNOWN, 'Classifarr could not read the threshold for automatic placement.'],
  ['below_automatic_threshold', 'The confidence for this title is below the threshold for automatic placement.'],
]);

/** The library that was left out for a limit that could not be read may be the right one, so then none is recommended. */
const HOLDS_WITHOUT_RECOMMENDATION = new Map([
  [QUESTION_HOLD_IDS.HARD_LIMIT_UNREADABLE,
    'A library was left out because one of its limits could not be checked for this title. Choose the destination for this item.'],
]);

/**
 * What is saved with a question about a held title, as `classification_details.held_recommendation`.
 *
 * @param {{ holdReason: string | null, libraryId: number | string | null }} hold why it was held, and the library chosen before that
 * @returns {{ version: 1, libraryId: number | null, holdReason: string } | null} without a library when the question must
 *   not recommend any; null when the hold says nothing about the recommendation
 */
export function buildHeldRecommendation({ holdReason, libraryId }) {
  if (HOLDS_WITHOUT_RECOMMENDATION.has(holdReason)) return { version: HELD_RECOMMENDATION_VERSION, libraryId: null, holdReason };
  const id = parseCanonicalDatabaseInt32Id(libraryId);
  return id !== null && HOLD_SENTENCES.has(holdReason) ? { version: HELD_RECOMMENDATION_VERSION, libraryId: id, holdReason } : null;
}

/**
 * Whether nothing but "ask before every placement" stops a title. That setting holds a title before anything else is
 * looked at, so it also holds titles that would have been asked anyway, and those have no chosen library.
 */
function isOnlyUnconfirmed(result, metadata) {
  const gates = result.route_safety?.blocking_gates ?? [];
  if (gates.length === 0 || gates.some(({ id }) => id !== CLASSIFICATION_ROUTE_SAFETY_GATE_IDS.ADMINISTRATIVE_CONFIRMATION_REQUIRED)) return false;
  return listUnreadableLimits(result, metadata).length === 0;
}

/**
 * The same for a finished result.
 *
 * @param {{ holdReason: string | null, result: object, metadata: object }} held
 */
export function recommendHeldLibrary({ holdReason, result, metadata }) {
  if (holdReason === QUESTION_HOLD_IDS.CONFIRMATION_REQUIRED && !isOnlyUnconfirmed(result, metadata)) return null;
  return buildHeldRecommendation({ holdReason, libraryId: readSelectedClassificationLibraryId(result.library) });
}

/**
 * For a title whose question exists before it is saved for the first time. Only "ask before every placement" does that
 * to a title that would have been placed; every other hold is found after the save.
 */
export function recommendUnconfirmedLibrary(result, metadata) {
  return result.needs_clarification && !result.needs_retry
    ? recommendHeldLibrary({ holdReason: QUESTION_HOLD_IDS.CONFIRMATION_REQUIRED, result, metadata }) : null;
}

/** What keeps a rule for two alike libraries from choosing one, by the detail of the saved decision. */
const WITHOUT_CHOICE = new Set([CONTENTS_DECISION_DETAIL_IDS.QUALITY_UNKNOWN, CONTENTS_DECISION_DETAIL_IDS.RULED_LIBRARY_EXCLUDED,
  CONTENTS_DECISION_DETAIL_IDS.TIE_RULES_NOT_READ]);

/** The library that the operator's rule for two alike libraries chose for a title that was asked all the same, or null. */
function readRuledLibrary(classificationDetails) {
  const decision = readContentsDecisionRecord(classificationDetails);
  const isRuled = decision?.action === CONTENTS_DECISION_ACTION_IDS.ASK && decision.basis === CONTENTS_DECISION_BASIS_IDS.TIE_RULE &&
    decision.libraryId !== null && !WITHOUT_CHOICE.has(decision.detail);
  return isRuled ? { version: HELD_RECOMMENDATION_VERSION, libraryId: decision.libraryId, holdReason: TIE_RULE_SUGGESTION,
    sentence: 'Your rule for two libraries that hold the same kind of titles chooses this one.' } : null;
}

/** What a question suggests beside the scores: the saved marker, or what a rule of the operator chose. Null when neither can be read. */
export function readHeldRecommendation(classificationDetails) {
  const saved = classificationDetails?.held_recommendation;
  const marker = saved?.version === HELD_RECOMMENDATION_VERSION ? buildHeldRecommendation(saved) : null;
  if (!marker) return readRuledLibrary(classificationDetails);
  return { ...marker, sentence: HOLD_SENTENCES.get(marker.holdReason) ?? HOLDS_WITHOUT_RECOMMENDATION.get(marker.holdReason) };
}
