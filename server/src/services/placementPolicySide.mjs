/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { getPolicyDecisionCandidateScore, policyDecisionAction, policyDecisionLeaderIdentifier } from '../utils/policyDecisionAuthority.mjs';
import { reachesAutomaticThreshold } from './automaticPlacementThreshold.mjs';
import { isProviderRecoveryRoutingBlocked } from './classificationProviderRecovery.mjs';
import { isAuthoritativePolicyMatch } from './classificationRouteSafetyGate.mjs';
import { SELECTED_LIBRARY_PENDING_REASONS, readSelectedClassificationLibraryId } from './classificationSelectedLibrary.mjs';
import { parseCanonicalDatabaseInt32Id } from './databaseIntegerValues.mjs';
import { EXCLUDED_LIBRARY_REASON_IDS, readContentsCandidates, readUncheckedLibraries } from './libraryContentsCandidates.mjs';
import { positiveDatabaseInteger } from './mediaIdentityValues.mjs';
import { POLICY_SIDE_IDS } from './placementDecisionCombiner.mjs';

const KNOWN_ROUTES = new Set(['already_in_library', 'remembered_placement']);
/** Current scoring is not certain enough. Every other reason why a title is not placed is a stop. */
const UNCERTAIN_ROUTES = new Set(['no_library', 'not_final', 'threshold_not_met']);
/** What the policy engine answers when it looked at every library and none was certain enough. */
const UNCERTAIN_ACTIONS = new Set(['manual', 'prompt_confirm', 'prompt_select']);

const pendingStops = new Set(Object.values(SELECTED_LIBRARY_PENDING_REASONS));

/** The library that current scoring leads with, and with how much. */
function readLeader({ policyResult }) {
  const libraryId = parseCanonicalDatabaseInt32Id(policyDecisionLeaderIdentifier(policyResult));
  return { libraryId, score: libraryId === null ? null : getPolicyDecisionCandidateScore(policyResult, { id: libraryId }) };
}

/**
 * The library that leads has a rule that nobody could check. One that leads without any evidence of its own, only
 * because its limit could not be read, says nothing: the hold for unreadable limits looks at it.
 */
function isLeaderUnchecked({ libraryId, score }, { excluded, unchecked }) {
  const isOnlySkipped = score === 0 && excluded.some(entry => entry.libraryId === libraryId &&
    entry.reason === EXCLUDED_LIBRARY_REASON_IDS.HARD_LIMIT_UNKNOWN);
  return unchecked.includes(libraryId) && !isOnlySkipped;
}

/** A title that was placed by mistake can be moved in one step. For a show that needs its TVDB ID. */
export const canBeMovedAfterwards = metadata => metadata.media_type !== 'tv' || positiveDatabaseInteger(metadata.tvdb_id) !== null;

/** Only a complete evaluation that ended without a certain library counts as a question about certainty. */
function isOnlyUncertain({ result, route, found, leader, uncheckedLibraryIds }) {
  return UNCERTAIN_ROUTES.has(route.reason) && !result.needs_retry && !isProviderRecoveryRoutingBlocked(result) &&
    !pendingStops.has(result.pending_reason) && result.method !== 'policy_auto' &&
    UNCERTAIN_ACTIONS.has(policyDecisionAction(result.policyResult)) && !found.unknown &&
    !isLeaderUnchecked(leader, { excluded: found.excluded, unchecked: uncheckedLibraryIds });
}

/**
 * What current scoring says about a title, for combinePlacementDecision. The threshold is not compared yet.
 *
 * @param {{ result: object, metadata: object, route: { shouldRoute: boolean, reason: string } }} decided `route` is what
 *   would place the result, from the one place that decides about it
 */
export function describePolicySide({ result, metadata, route }) {
  if (KNOWN_ROUTES.has(route.reason) || (route.shouldRoute && isAuthoritativePolicyMatch(result))) return { kind: POLICY_SIDE_IDS.KNOWN };
  const found = readContentsCandidates(result, metadata), uncheckedLibraryIds = readUncheckedLibraries(result, metadata);
  const side = {
    candidates: found.candidates ?? null, excluded: found.excluded ?? null, uncheckedLibraryIds,
    canBeMoved: canBeMovedAfterwards(metadata),
  };
  if (route.shouldRoute) {
    const libraryId = readSelectedClassificationLibraryId(result.library);
    return { ...side, kind: POLICY_SIDE_IDS.AUTOMATIC, libraryId, score: getPolicyDecisionCandidateScore(result.policyResult, result.library) ?? result.confidence };
  }
  const leader = readLeader(result);
  return isOnlyUncertain({ result, route, found, leader, uncheckedLibraryIds }) ? { ...side, ...leader, kind: POLICY_SIDE_IDS.ASKS }
    : { kind: POLICY_SIDE_IDS.STOP };
}

/** The same, once the thresholds are known. A score below the threshold leaves the title open, like any other question. */
export function compareWithThreshold(side, { result, thresholds }) {
  if (side.kind !== POLICY_SIDE_IDS.AUTOMATIC) return side;
  const threshold = thresholds.get(side.libraryId);
  if (threshold === undefined) return { ...side, kind: POLICY_SIDE_IDS.THRESHOLD_UNKNOWN };
  return reachesAutomaticThreshold({ result, threshold }) ? side : { ...side, kind: POLICY_SIDE_IDS.ASKS };
}
