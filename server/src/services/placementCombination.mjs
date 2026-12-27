/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { createLogger } from '../utils/logger.mjs';
import { REQUEST_QUALITY_IDS } from '../utils/requestQuality.mjs';
import { readAutomaticThresholdDetails } from './automaticPlacementThreshold.mjs';
import { readSelectedClassificationLibraryId } from './classificationSelectedLibrary.mjs';
import { buildContentsDecisionRecord } from './contentsDecisionRecord.mjs';
import {
  CONTENTS_DECISION_ACTION_IDS, CONTENTS_DECISION_BASIS_IDS, CONTENTS_DECISION_DETAIL_IDS, CONTENTS_PLACEMENT_METHOD_IDS,
} from './contentsPlacementIds.mjs';
import { issueContentsPlacementReceipt } from './contentsPlacementReceipt.mjs';
import { readContentsPlacementStates } from './contentsPlacementSwitch.mjs';
import {
  CONTENTS_DECISION_MS, CONTENTS_DECISION_STATUS_IDS, CONTENTS_UNAVAILABLE_IDS, QUEUED_CONTENTS_DECISION_MS, isDecidedByContents,
} from './libraryContentsDecision.mjs';
import { checkLibraryRules } from './libraryRulesCheck.mjs';
import { QUALITY_UNKNOWN_DETAIL, TIE_RULE_IDS, readTieRulePairs, readTieRules } from './libraryTieRules.mjs';
import { positiveDatabaseInteger } from './mediaIdentityValues.mjs';
import {
  POLICY_SIDE_IDS, SWITCH_UNKNOWN, askKnownTitle, combinePlacementDecision, decideKnownTitle, listPossibleLibraries,
} from './placementDecisionCombiner.mjs';
import { canBeMovedAfterwards, compareWithThreshold, describePolicySide } from './placementPolicySide.mjs';
import { QUESTION_REASON_IDS } from './placementQuestionReason.mjs';
import { hasRememberedPlacementReceipt } from './rememberedPlacementReceipt.mjs';
import { readHoldingLibraryIds } from './titleHoldingLibraries.mjs';

const defaultLogger = createLogger('placementCombination');
const ACTIONS = CONTENTS_DECISION_ACTION_IDS, DETAILS = CONTENTS_DECISION_DETAIL_IDS, REASONS = QUESTION_REASON_IDS;

/** What of the earlier result stays readable beside a placement from contents. Everything that asked, held or advised is left behind. */
const KEPT_EVIDENCE = Object.freeze(['libraries', 'policyResult', 'signalContext', 'signals', 'ragContext', 'ragLoopTrace', 'ragLoopLogContext',
  'decisionTrace', 'decision_trace', 'deterministic_ai_mode', 'current_library_candidate_retrieval_telemetry', 'candidate_contrastive_evidence']);

/** Saved as the reason of the History row. */
const PLACEMENT_REASONS = Object.freeze({
  [CONTENTS_PLACEMENT_METHOD_IDS.LIBRARY_CONTENTS]: 'What this library already holds is the closest match to this title.',
  [CONTENTS_PLACEMENT_METHOD_IDS.ONLY_POSSIBLE_LIBRARY]: 'This is the only library that can take this title.',
  [CONTENTS_PLACEMENT_METHOD_IDS.LIBRARY_TIE_RULE]: 'The title belongs to two libraries that hold the same kind of titles, and your rule for them chose this one.',
});
const KNOWN_TITLE_REASON = 'The request is for 4K, and your rule sends requests for 4K to this library. The title belongs to the other library of that rule.';
const KNOWN_TITLE_KEPT_OUT = 'The request is for 4K, but the library that your rule chooses for those can\'t take this title.';

/** What the title waits for, in words, for notifications. The question itself names the libraries. */
const PENDING_DETAILS = Object.freeze({
  [DETAILS.CONTENTS_NOT_CHECKED]: 'The library contents could not be checked in time.',
  [DETAILS.THRESHOLD_UNKNOWN]: 'Classifarr could not read the threshold for automatic placement.',
  [DETAILS.NO_TVDB_ID]: 'This title has no saved TVDB ID, so it may not be possible to move it afterwards.',
  [DETAILS.RULE_NOT_CHECKED]: 'A rule of the suggested library could not be checked for this title.',
  [DETAILS.ONLY_OTHER_AVOIDS]: 'Your rule for the only other library says to avoid this title.',
  [DETAILS.CHOSEN_AVOIDS]: 'Your rule for the suggested library says to avoid this title.',
  [DETAILS.QUALITY_UNKNOWN]: QUALITY_UNKNOWN_DETAIL,
  [DETAILS.RULED_LIBRARY_EXCLUDED]: 'The library that your rule chooses can\'t take this title.',
  [DETAILS.TIE_RULES_NOT_READ]: 'Classifarr could not read your rules for libraries that hold the same kind of titles.',
});
const PENDING_REASONS = Object.freeze({
  [REASONS.NOT_SEPARABLE]: 'Two of your libraries hold the same kind of titles.',
  [REASONS.SOURCES_DISAGREE]: 'The current scoring and what your libraries hold point to different libraries.',
  [REASONS.DECLARED_VS_OBSERVED]: 'Your rules and what your libraries hold point to different libraries.',
});
const NOT_CONFIRMED = 'What your libraries hold does not confirm the suggested library clearly enough.';

const HELD_BY_LIBRARY = 'existing_media';

const listCandidateIds = ({ candidates }) => (candidates ?? []).map(({ libraryId }) => libraryId);
const isSwitchedOn = ({ contents_placement_enabled_at: enabledAt }) => enabledAt !== null && enabledAt !== undefined;

/**
 * Lets the switch for placement from contents take part in a decision that current scoring has made, before it is
 * saved. Without any library that is switched on nothing is read and the result stays exactly as it is.
 *
 * Whatever can't be read is not known: then nothing is placed because of the contents, and a title for a library that
 * may be in use is asked.
 *
 * @param {object} dependencies
 * @param {{ query: Function, withTransaction: Function }} dependencies.database
 * @param {() => Function | null} dependencies.readDecider readContentsDecider
 */
export function createPlacementCombination({ database, readDecider, readStates = readContentsPlacementStates,
  readThresholds = readAutomaticThresholdDetails, readRules = readTieRules, readRulePairs = readTieRulePairs,
  readHolders = readHoldingLibraryIds, checkRules = checkLibraryRules, logger = defaultLogger }) {
  /** A switch that was turned on after the libraries were read for this title counts for the next one. */
  async function readPlacementState({ mediaType, switchedOn, signal }) {
    try {
      const states = await readStates({ database, mediaType, enabledOnly: true, signal });
      return new Map([...states].filter(([id]) => switchedOn.includes(id)));
    } catch (error) {
      logger.warn('Placement from library contents could not be checked for a request', { mediaType, error: error.message });
      return new Map(switchedOn.map(id => [id, { enabled: true, state: SWITCH_UNKNOWN }]));
    }
  }

  /** Null when nobody could read them. A library without a rule needs none of them. */
  async function readRulesFor(placementState, { mediaType }) {
    if (![...placementState.values()].some(({ pair }) => pair)) return [];
    try { return await readRules(database); } catch (error) {
      logger.warn('The rules for libraries that hold the same could not be read for a request', { mediaType, error: error.message });
      return null;
    }
  }

  /** What the operator set, as it is at this moment: the switches, and the rules between two libraries. */
  async function readSettings(request) {
    const placementState = await readPlacementState(request);
    return { placementState, tieRules: await readRulesFor(placementState, request) };
  }

  async function readAutomaticOnes(libraryIds) {
    try {
      return new Map([...await readThresholds(database, libraryIds)].map(([id, { automatic }]) => [id, automatic]));
    } catch (error) {
      logger.warn('The thresholds for a request could not be read', { error: error.message });
      return new Map();
    }
  }

  /** Null when no library that may take the title is in use, or when no answer could make it a placement. */
  async function compareContents({ policy, placementState, thresholds }, { metadata, mediaType, isQueued, signal }) {
    const { candidates, excluded } = policy;
    if (!candidates || thresholds.size === 0 || !isDecidedByContents({ candidates, states: placementState })) return null;
    const decide = readDecider();
    if (decide) {
      return decide({ request: { mediaType, metadata }, candidates, excluded, states: placementState, thresholds, signal,
        deadlineMs: isQueued ? QUEUED_CONTENTS_DECISION_MS : CONTENTS_DECISION_MS });
    }
    return { status: CONTENTS_DECISION_STATUS_IDS.UNAVAILABLE, unavailable: CONTENTS_UNAVAILABLE_IDS.NO_SNAPSHOT, libraryId: null, score: 0,
      reasons: [], result: null, knowledge: null, candidates, excluded };
  }

  async function decide(input, request) {
    const first = combinePlacementDecision(input);
    if (first.basis !== CONTENTS_DECISION_BASIS_IDS.CONTENTS_NOT_COMPARED) return { decided: first, contents: null, input };
    const contents = await compareContents(input, request);
    request.signal?.throwIfAborted();
    const decided = combinePlacementDecision({ ...input, contents });
    if (decided.action !== ACTIONS.PLACE) return { decided, contents, input };
    // The comparison can take a while, and the switch, a rule or a threshold may have been changed meanwhile.
    const current = { ...input, ...await readSettings(request) };
    return { decided: combinePlacementDecision({ ...current, contents }), contents, input: current };
  }

  async function ask(result, record, { metadata, libraries, ensureDecisionQuestion }) {
    result.needs_clarification = true;
    result.question_library_ids = [record.libraryId, record.policyLibraryId, record.contentsLibraryId, record.otherLibraryId].filter(Number.isInteger);
    const asked = await ensureDecisionQuestion({ metadata, result, policyResult: result.policyResult ?? null, libraries, ragContext: result.ragContext ?? null });
    asked.pending_reason = PENDING_DETAILS[record.detail] ?? PENDING_REASONS[record.reason] ?? NOT_CONFIRMED;
    return asked;
  }

  /** Null when no rule for the quality of a request concerns the title. Throws when that is not known. */
  async function readKnownTitle({ metadata, mediaType, libraries, switchedOn, signal }, rememberedId) {
    const activeIds = libraries.map(readSelectedClassificationLibraryId);
    const isForRequest = ({ rule, chosenLibraryId }) => rule === TIE_RULE_IDS.BY_REQUEST_QUALITY && switchedOn.includes(chosenLibraryId);
    const rules = (await readRules(database)).filter(isForRequest);
    if (rules.length === 0) return null;
    const holderIds = await readHolders(database, { tmdbId: positiveDatabaseInteger(metadata.tmdb_id), mediaType });
    const knownIds = rememberedId === null ? holderIds : [rememberedId], ruleAnswers = new Map();
    for (const { libraryIds, chosenLibraryId: id } of rules) {
      const isApplicable = !holderIds.includes(id) && libraryIds.some(other => other !== id && knownIds.includes(other));
      if (isApplicable && !ruleAnswers.has(id)) ruleAnswers.set(id, await checkRules(metadata, id));
    }
    // Last, so that a switch or a rule that was changed just now counts.
    const states = await readStates({ database, mediaType, enabledOnly: true, signal });
    const pairs = (await readRulePairs(database)).filter(({ libraryIds }) => libraryIds.every(id => activeIds.includes(id)));
    return decideKnownTitle({ knownIds, holderIds, pairs, ruleAnswers, canBeMoved: canBeMovedAfterwards(metadata),
      isOn: id => switchedOn.includes(id) && states.get(id)?.enabled === true });
  }

  /**
   * A request for 4K of a title that a library holds already, or that the operator put in one before. Null when nothing
   * changes about it. What can't be read leaves a title that is in a library where it is, and asks for one that would
   * be placed.
   */
  async function combineKnownTitle(result, request) {
    const { metadata, mediaType, signal } = request, isRemembered = hasRememberedPlacementReceipt(result, { metadata });
    if (metadata.request?.quality !== REQUEST_QUALITY_IDS.UHD || positiveDatabaseInteger(metadata.tmdb_id) === null) return null;
    if (!isRemembered && result.method !== HELD_BY_LIBRARY) return null;
    const knownId = readSelectedClassificationLibraryId(result.library);
    let decided;
    try {
      decided = await readKnownTitle(request, isRemembered ? knownId : null);
    } catch (error) {
      logger.warn('Whether a request for 4K goes to another library than the known one could not be checked', { mediaType, error: error.message });
      decided = isRemembered ? askKnownTitle(knownId) : null;
    }
    signal?.throwIfAborted();
    if (!decided) return null;

    const record = buildContentsDecisionRecord(decided, { policy: { libraryId: knownId, score: null }, contents: null, neededShare: null });
    logger.info('A rule for two libraries took part in a request for a known title', { action: record.action, libraryId: record.libraryId });
    if (decided.action === ACTIONS.PLACE) {
      return { result: place(result, { decided, contents: null, record, reason: KNOWN_TITLE_REASON }, request), contents: null, isPlaced: true };
    }
    // The question suggests the library of the rule, unless that can't take the title. When nobody knows whether there is a rule, it is about the title as it was.
    const open = decided.detail === DETAILS.TIE_RULES_NOT_READ ? Object.assign(result, { contents_decision: record })
      : describeChoice(result, { method: CONTENTS_PLACEMENT_METHOD_IDS.LIBRARY_TIE_RULE, libraryId: decided.libraryId, confidence: result.confidence,
        reason: decided.detail === DETAILS.RULED_LIBRARY_EXCLUDED ? KNOWN_TITLE_KEPT_OUT : KNOWN_TITLE_REASON, record }, request);
    return { result: await ask(open, record, request), contents: null, isPlaced: false };
  }

  /** A finished result for another library than before, with what stays true of the earlier one. */
  function describeChoice(result, { method, libraryId, confidence, reason, record }, { libraries }) {
    const evidence = Object.fromEntries(KEPT_EVIDENCE.filter(field => result[field] !== undefined).map(field => [field, result[field]]));
    return { ...evidence, library: libraries.find(row => readSelectedClassificationLibraryId(row) === libraryId), method, confidence, reason,
      needs_clarification: false, contents_decision: record };
  }

  function place(result, { decided, contents, record, reason = PLACEMENT_REASONS[decided.method] }, request) {
    const farBehindLibraryIds = (contents?.result?.unreadable ?? []).filter(({ standing }) => standing === 'behind').map(({ libraryId }) => libraryId);
    return issueContentsPlacementReceipt(describeChoice(result, { ...decided, reason, record }, request), request.metadata, { farBehindLibraryIds });
  }

  /**
   * @param {object} request
   * @param {object} request.result the finished result of current scoring
   * @param {object} request.metadata the title
   * @param {'movie' | 'tv'} request.mediaType
   * @param {object[]} request.libraries the rows of the active libraries of this kind
   * @param {{ shouldRoute: boolean, reason: string }} request.route what would place the result as it is
   * @param {boolean} request.isQueued nobody waits in front of a screen for the answer
   * @param {Function} request.ensureDecisionQuestion
   * @param {AbortSignal} [request.signal]
   * @returns {Promise<{ result: object, contents: object | null, isPlaced: boolean }>} `contents` is the answer of
   *   decideFromContents, to be saved with the title
   */
  return async function combine({ result, ...request }) {
    const { metadata, mediaType, libraries, route, signal } = request, unchanged = { result, contents: null, isPlaced: false };
    const switchedOn = libraries.filter(isSwitchedOn).map(readSelectedClassificationLibraryId).filter(id => id !== null);
    if (switchedOn.length === 0) return unchanged;
    const side = describePolicySide({ result, metadata, route });
    if (side.kind === POLICY_SIDE_IDS.STOP || side.kind === POLICY_SIDE_IDS.KNOWN) {
      // "Ask before every placement" stops a remembered placement here already. It stops one by a rule as well, afterwards.
      return await combineKnownTitle(result, { ...request, switchedOn }) ?? unchanged;
    }

    const { placementState, tieRules } = await readSettings({ mediaType, switchedOn, signal });
    signal?.throwIfAborted();
    if (placementState.size === 0) return unchanged;
    const chosenIds = side.kind === POLICY_SIDE_IDS.AUTOMATIC ? [side.libraryId] : [];
    const thresholds = await readAutomaticOnes([...new Set([...listCandidateIds(side), ...chosenIds])]);
    const policy = compareWithThreshold(side, { result, thresholds });
    // The score was compared just now. Nothing that is read later may turn this title into a placement.
    if (side.kind !== policy.kind && policy.kind === POLICY_SIDE_IDS.ASKS) result.is_below_automatic_threshold = true;
    const { decided, contents, input } = await decide({ policy, placementState, thresholds, tieRules,
      possibleLibraryIds: listPossibleLibraries({ libraries, candidates: side.candidates, excluded: side.excluded }),
      requestQuality: metadata.request?.quality ?? null }, { ...request, switchedOn });
    signal?.throwIfAborted();

    const judgedId = decided.action === ACTIONS.PLACE ? decided.libraryId : contents?.libraryId;
    const record = buildContentsDecisionRecord(decided, { policy: side, contents, neededShare: input.placementState.get(judgedId)?.neededShare ?? null });
    logger.info('Library contents took part in a decision', { action: record.action, basis: record.basis, libraryId: record.libraryId });
    if (decided.action === ACTIONS.PLACE) return { result: place(result, { decided, contents, record }, request), contents, isPlaced: true };
    result.contents_decision = record;
    return { result: decided.action === ACTIONS.ASK ? await ask(result, record, request) : result, contents, isPlaced: false };
  };
}
