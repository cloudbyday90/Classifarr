/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { CLASSIFICATION_ROUTE_SAFETY_GATE_IDS, buildClassificationRouteSafetyProjection } from './classificationRouteSafetyGate.mjs';
import { readClassificationDestinationDecision } from './classificationDestinationDecision.mjs';
import { SELECTED_LIBRARY_PENDING_REASONS } from './classificationSelectedLibrary.mjs';
import { readContentsDecisionRecord } from './contentsDecisionRecord.mjs';
import { canonicalDatabaseBigintId } from './databaseIntegerValues.mjs';
import { HELD_PLACEMENT_SOURCE, readHeldRecommendation } from './heldPlacementRecommendation.mjs';
import { EXCLUDED_LIBRARY_REASON_IDS } from './libraryContentsCandidates.mjs';
import { toStrongMatchKnowledge } from './libraryContentsReplayCounts.mjs';
import { CONTENTS_RESULT_STATUS_IDS } from './libraryContentsScore.mjs';
import { CONTENTS_SCORE_STATUS_IDS, readContentsScoresFor } from './libraryContentsScoreRepository.mjs';
import { readSelfCheckStatus } from './libraryContentsSelfCheckStatus.mjs';
import { QUESTION_HOLD_IDS, QUESTION_REASON_IDS, readContentsResult, selectQuestionReason } from './placementQuestionReason.mjs';
import { describeDisagreement, describeFacts, describeQuestionReason, describeSeparatingTerms, nameSources } from './placementQuestionText.mjs';
import { readReviewMetadata } from './policyRuntimeReviewReference.mjs';
import { isAlreadyPlacedMethod } from './rememberedPlacementReceipt.mjs';

export const PLACEMENT_QUESTION_REASON_VERSION = 'placement_question_reason.v1';

const RECORDS_PER_READ = 200;
const FACTS_FOR = 3, FACTS_AGAINST = 2;
const ROUTING_HOLDS = new Set(Object.values(QUESTION_HOLD_IDS).filter(id => id !== QUESTION_HOLD_IDS.DESTINATION_UNAVAILABLE));
const NOT_COMPARED_REASONS = new Set(Object.values(EXCLUDED_LIBRARY_REASON_IDS));
const TRY_AGAIN_FIRST = new Set([QUESTION_REASON_IDS.SOURCE_FAILED, QUESTION_REASON_IDS.DESTINATION_UNAVAILABLE]);

const listOf = value => (Array.isArray(value) ? value : []);
const cleanName = value => (typeof value === 'string' && value.trim() ? value.replace(/\s+/g, ' ').trim() : null);
/** Rounded down like the score itself, so that shares never add up to more than 100. */
const toShare = score => Math.floor(score * 10) / 10;
const toShown = score => (score === null ? null : toShare(score));

/**
 * What stopped the title. The routing value alone does not tell: a title that needs an answer anyway is saved as "not
 * final", and the first Discord message is sent before there is a routing value. The saved safety check then names it.
 * "Ask before every placement" is saved as the routing value before anything else is looked at, so it counts only when
 * the safety check names nothing else and the title was not in a library already, as in the number that Settings shows.
 */
function readHold({ metadata, method, pending_reason: pendingReason }) {
  const holds = QUESTION_HOLD_IDS, ids = CLASSIFICATION_ROUTE_SAFETY_GATE_IDS;
  if (Object.values(SELECTED_LIBRARY_PENDING_REASONS).includes(pendingReason)) return holds.DESTINATION_UNAVAILABLE;
  const details = readReviewMetadata(metadata).classification_details, routing = details?.routing;
  if (ROUTING_HOLDS.has(routing) && routing !== holds.CONFIRMATION_REQUIRED) return routing;
  const gates = (buildClassificationRouteSafetyProjection(details?.route_safety)?.blocking_gates ?? []).map(({ id }) => id);
  if (gates.includes(ids.PROVIDER_RECOVERY_REVIEW_REQUIRED)) return holds.PROVIDER_FAILED;
  const isOnlyConfirmation = gates.length > 0 ? gates.every(id => id === ids.ADMINISTRATIVE_CONFIRMATION_REQUIRED)
    : routing === holds.CONFIRMATION_REQUIRED && !isAlreadyPlacedMethod(method);
  return isOnlyConfirmation ? holds.CONFIRMATION_REQUIRED : null;
}

/** The library that was chosen before the title was held. A title saved as waiting from the start names it only in the marker. */
function readHeldLibraryId({ metadata }) {
  const details = readReviewMetadata(metadata).classification_details;
  return readClassificationDestinationDecision(details?.destination_decision)?.libraryId ?? readHeldRecommendation(details)?.libraryId ?? null;
}

/** What the switch for placement from contents did while the title was decided, with its figures as they are shown. */
function readDecision({ metadata }) {
  const decision = readContentsDecisionRecord(readReviewMetadata(metadata).classification_details);
  return decision && { ...decision, policyScore: toShown(decision.policyScore), share: toShown(decision.share) };
}

/**
 * What the question suggests, and what the scores of the policies lead with. Both are the same library, unless the
 * suggestion is the library that a held title was meant for. A question without a recommendation offers the one library
 * that was chosen for the title.
 */
function readCurrentScoring({ recommendation, candidate_destinations: destinations }) {
  const leading = recommendation ? recommendation.leading_destination : destinations.length === 1 ? destinations[0] : null;
  const scored = recommendation?.source === HELD_PLACEMENT_SOURCE ? recommendation.policy_destination : leading;
  return { leadingLibraryId: leading?.library_id ?? null, scoredLibraryId: scored?.library_id ?? null,
    reasonId: recommendation?.why_not_automatic?.reason_id ?? null };
}

function describeCandidates(destinations, { result, contents, nameOf }) {
  const excluded = new Map(listOf(contents?.request?.excluded).map(entry => [entry?.libraryId, entry?.reason]));
  const isScored = result?.status === CONTENTS_RESULT_STATUS_IDS.SCORED;
  return destinations.map(({ library_id: libraryId }) => {
    const isThis = entry => entry.libraryId === libraryId;
    const ranked = isScored ? result.ranking.find(isThis) : null, described = result?.candidates.find(isThis);
    return {
      library_id: libraryId, library_name: nameOf(libraryId),
      share: ranked ? toShare(ranked.score) : null,
      not_compared: NOT_COMPARED_REASONS.has(excluded.get(libraryId)) ? excluded.get(libraryId) : null,
      supports: describeFacts(described?.supports ?? [], FACTS_FOR),
      against: describeFacts(described?.against ?? [], FACTS_AGAINST),
    };
  });
}

function findDisagreement({ result, current, destinations, nameOf }) {
  const [leader] = result?.status === CONTENTS_RESULT_STATUS_IDS.SCORED ? result.ranking : [];
  if (!leader || current.scoredLibraryId === null || leader.libraryId === current.scoredLibraryId) return null;
  const name = nameOf(leader.libraryId);
  if (name === null) return null;
  const own = result.ranking.find(({ libraryId }) => libraryId === current.scoredLibraryId);
  return describeDisagreement({
    current: { name: nameOf(current.scoredLibraryId), share: own ? toShare(own.score) : null },
    contents: { name, share: toShare(leader.score) },
    listed: destinations.some(({ library_id: libraryId }) => libraryId === leader.libraryId),
  });
}

/** Two libraries of one media type may have the same name. In a sentence that names one of them, both get their number. */
function tellApart(nameOf, ids) {
  const uses = new Map();
  for (const name of [...new Set(ids)].map(nameOf)) uses.set(name, (uses.get(name) ?? 0) + 1);
  return id => (nameOf(id) !== null && uses.get(nameOf(id)) > 1 ? `${nameOf(id)} (#${id})` : nameOf(id));
}

/** A category is a finding about few titles, so most titles without one lack nothing. */
function listMissing(result) {
  return result ? nameSources([...result.missing, ...result.unusable].filter(source => source !== 'category')) : [];
}

/**
 * Why a question is asked, with the facts about each library it offers. It is shown beside the answer contract and
 * never changes it: not the libraries, not their order, not the recommendation and not the fingerprint.
 *
 * @param {object} input
 * @param {{ metadata?: object | string, method?: string, pending_reason?: string }} input.classification the History row
 * @param {object | null} input.answerContract from buildPolicyRuntimeQuestionAnswerContract
 * @param {object | null} [input.contents] the record from readContentsScoresFor
 * @param {object | null} [input.learned] what selectQuestionReason takes
 * @param {Map<number, string>} [input.libraryNames] as they are now
 * @returns {object | null} null when the question cannot be answered
 */
export function buildPlacementQuestionReason({ classification, answerContract, contents = null, learned = null, libraryNames = new Map() }) {
  if (answerContract?.freshness?.status !== 'current') return null;
  const destinations = answerContract.candidate_destinations;
  const offered = new Map(destinations.map(({ library_id: id, library_name: name }) => [id, name]));
  const nameOf = id => cleanName(libraryNames.get(id)) ?? cleanName(offered.get(id));

  const result = readContentsResult(contents);
  const current = readCurrentScoring(answerContract);
  const decision = readDecision(classification);
  const found = selectQuestionReason({ hold: readHold(classification), heldLibraryId: readHeldLibraryId(classification), current, contents, learned, decision });
  const missing = listMissing(result);
  const nameInSentence = tellApart(nameOf, [...offered.keys(), ...[decision?.contentsLibraryId, decision?.libraryId, decision?.otherLibraryId].filter(Number.isInteger),
    ...[...(result?.ranking ?? []), ...listOf(contents?.request?.excluded)].map(entry => entry?.libraryId)]);
  const comparison = contents?.status === CONTENTS_SCORE_STATUS_IDS.PENDING ? 'waiting' : 'none';
  return {
    version: PLACEMENT_QUESTION_REASON_VERSION,
    reason: found.reason, source: found.source,
    score_state: result ? 'scored' : comparison,
    ...describeQuestionReason(found, { title: cleanName(answerContract.candidate_item.title), nameOf: nameInSentence, missing }),
    candidates: describeCandidates(destinations, { result, contents, nameOf }),
    // Terms that differ for one title do not separate two libraries that hold the same.
    separating: result?.status === CONTENTS_RESULT_STATUS_IDS.SCORED && found.reason !== QUESTION_REASON_IDS.NOT_SEPARABLE
      ? describeSeparatingTerms(result.separating.map(({ term }) => term)) : null,
    missing, failed: nameSources(found.sources ?? []),
    disagreement: found.reason === QUESTION_REASON_IDS.SOURCES_DISAGREE ? null
      : findDisagreement({ result, current, destinations, nameOf: nameInSentence }),
    try_again_first: TRY_AGAIN_FIRST.has(found.reason),
  };
}

/** The names that libraries have now. One that was removed or switched off cannot be chosen and is left out. */
export async function readLibraryNames(database) {
  const { rows } = await database.query('SELECT id, name FROM libraries WHERE is_active = true');
  return new Map(rows.map(({ id, name }) => [id, name]));
}

function toKnowledge(report) {
  return { ...toStrongMatchKnowledge(report),
    tested: new Map(report.libraries.map(({ libraryId, tested }) => [libraryId, tested])),
    unreliable: new Set(report.libraries.filter(({ verified }) => verified.status === 'not_reliable').map(({ libraryId }) => libraryId)) };
}

async function readLearned(database) {
  const { mediaTypes } = await readSelfCheckStatus(database);
  return new Map(mediaTypes.filter(({ report }) => report).map(({ mediaType, report }) => [mediaType, toKnowledge(report)]));
}

async function readRecords(database, ids) {
  const records = new Map();
  for (let start = 0; start < ids.length; start += RECORDS_PER_READ) {
    for (const [id, record] of await readContentsScoresFor(database, ids.slice(start, start + RECORDS_PER_READ))) records.set(id, record);
  }
  return records;
}

/**
 * The reasons for a list of questions, in its order; null for an item without a question that can be answered.
 * Reads only what was saved. Whatever cannot be read makes a reason say less and never fails the list.
 *
 * @param {{ query: Function, withTransaction: Function }} database
 * @param {object[]} items History rows, each with its answer contract as `policy_question_answer`
 * @param {{ logger?: { warn: Function } }} [options]
 */
export async function readPlacementQuestionReasons(database, items, { logger } = {}) {
  const questions = items.filter(({ policy_question_answer: contract }) => contract?.freshness?.status === 'current');
  if (questions.length === 0) return items.map(() => null);
  const orNothing = async (reasonId, read) => {
    try { return await read(); } catch {
      logger?.warn('Some facts for waiting questions are unavailable', { reasonId });
      return new Map();
    }
  };
  const idOf = ({ id }) => canonicalDatabaseBigintId(id);
  const records = await orNothing('question_contents_read_failed', () => readRecords(database, questions.map(idOf)));
  const libraryNames = await orNothing('question_library_names_read_failed', () => readLibraryNames(database));
  const learned = [...records.values()].some(record => readContentsResult(record) !== null)
    ? await orNothing('question_self_check_read_failed', () => readLearned(database)) : new Map();
  return items.map((item) => {
    try {
      return buildPlacementQuestionReason({ classification: item, answerContract: item.policy_question_answer,
        contents: records.get(idOf(item)) ?? null, learned: learned.get(item.media_type) ?? null, libraryNames });
    } catch {
      logger?.warn('The reason for a waiting question could not be built', { reasonId: 'question_reason_not_built', classificationId: item.id });
      return null;
    }
  });
}
