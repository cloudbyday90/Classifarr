/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
/*
 * A frozen copy of how Classifarr decided to place a title without asking before one threshold applied to every path.
 * Taken unchanged from commit cda9e7fe4: classificationServiceCore.mjs (resolvePolicyAutoThreshold,
 * buildAutoRouteDecision, findPlacementHold, findQueueHold, decideAutoRoute), automaticPlacementThreshold.mjs,
 * aiProviderAbsence.mjs, classificationRouteSafetyGate.mjs, classificationProviderRecovery.mjs,
 * classificationPersistenceServiceShared.mjs, policyDecisionAuthority.mjs and policyThresholds.mjs. Only the methods
 * became functions and the unused parts were left out. Tests compare the present decision with it, so do not correct
 * or update it.
 *
 * Three things are not copied. A remembered placement is proven by a receipt that exists only inside the running
 * module, the evaluation behind a result is attached under a private symbol, and the pause is read from History.
 */
import { isPlacementPaused } from '../../services/automaticPlacementPause.mjs';
import { readContentsCandidates } from '../../services/libraryContentsCandidates.mjs';
import { hasRememberedPlacementReceipt, isAlreadyPlacedMethod, isRememberedPlacementMethod } from '../../services/rememberedPlacementReceipt.mjs';

const HOLDABLE_PLACEMENTS = new Set(['policy_auto', 'policy_threshold_met']);

const POLICY_MAX_DECISION_THRESHOLD = 95;

function parseFiniteThreshold(value) {
  if (value === null || value === undefined || (typeof value === 'string' && value.trim() === '')) return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

function normalizeAutoClassifyThreshold(rawThresholds = {}) {
  let autoClassifyThreshold = parseFiniteThreshold(rawThresholds.auto_classify_threshold);
  let promptThreshold = parseFiniteThreshold(rawThresholds.prompt_threshold);
  if (!Number.isFinite(autoClassifyThreshold) || autoClassifyThreshold < 0 || autoClassifyThreshold > POLICY_MAX_DECISION_THRESHOLD) {
    autoClassifyThreshold = POLICY_MAX_DECISION_THRESHOLD;
  }
  if (!Number.isFinite(promptThreshold) || promptThreshold < 0 || promptThreshold > POLICY_MAX_DECISION_THRESHOLD) {
    promptThreshold = autoClassifyThreshold;
  }
  return promptThreshold > autoClassifyThreshold ? promptThreshold : autoClassifyThreshold;
}

function normalizeIdentifier(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'string' && value.trim()) return value.trim();
  return null;
}

function policyDecisionLibraryIdentifier(library = null) {
  if (library && typeof library === 'object' && !Array.isArray(library)) return normalizeIdentifier(library.library_id ?? library.id);
  return normalizeIdentifier(library);
}

function isPolicyDecisionReviewRequired(policyResult = null) {
  const action = typeof policyResult?.action === 'string' ? policyResult.action.trim().toLowerCase() : null;
  return action === 'prompt_confirm' || action === 'prompt_select';
}

function getPolicyDecisionCandidate(policyResult = null, library = null) {
  const libraryIdentifier = policyDecisionLibraryIdentifier(library);
  if (!libraryIdentifier || !Array.isArray(policyResult?.ranked)) return null;
  return policyResult.ranked.find(candidate => policyDecisionLibraryIdentifier(candidate) === libraryIdentifier) || null;
}

function getPolicyDecisionCandidateScore(policyResult = null, library = null) {
  const candidateScore = Number(getPolicyDecisionCandidate(policyResult, library)?.score);
  return Number.isFinite(candidateScore) && candidateScore >= 0 && candidateScore <= 100 ? candidateScore : null;
}

function isCurrentDeterministicPolicyAuto(result = {}) {
  if (result?.method !== 'policy_auto' || result?.policyResult?.action !== 'auto_classify') return false;
  const { policyResult } = result;
  const resultLibrary = normalizeIdentifier(result?.library?.id ?? result?.library?.library_id ?? result?.library_id);
  const policyLibrary = normalizeIdentifier(policyResult?.library?.library_id ?? policyResult?.library?.id)
    ?? normalizeIdentifier(policyResult?.ranked?.[0]?.library_id ?? policyResult?.ranked?.[0]?.id);
  return Boolean(resultLibrary && policyLibrary && resultLibrary === policyLibrary);
}

function isAiAuthorityRoutingBlocked(result = {}) {
  const method = typeof result?.method === 'string' ? result.method : '';
  return Boolean(/^ai(?:_|$)/.test(method) || result?.ai_authority?.sideEffects?.canRoute === false);
}

function isProviderRecoveryRoutingBlocked(result = {}) {
  return Boolean(result?.provider_recovery && typeof result.provider_recovery === 'object' && !Array.isArray(result.provider_recovery));
}

const isSavedAsWaiting = result =>
  Boolean(result.needs_clarification || result.method === 'fallback' || (result.confidence && result.confidence < 70));

export function buildAutoRouteDecision({ result = {}, metadata, requireAllConfirmations = false, policyAutoThreshold = null } = {}) {
  if (isAlreadyPlacedMethod(result.method) && !result.needs_retry && !result.needs_clarification) {
    return { shouldRoute: false, reason: 'already_in_library' };
  }
  if (!result.library) return { shouldRoute: false, reason: 'no_library' };
  if (result.needs_retry || result.needs_clarification) return { shouldRoute: false, reason: 'not_final' };
  if (requireAllConfirmations) return { shouldRoute: false, reason: 'confirmation_required' };
  if (isProviderRecoveryRoutingBlocked(result)) return { shouldRoute: false, reason: 'provider_recovery_required' };
  if (isAiAuthorityRoutingBlocked(result)) return { shouldRoute: false, reason: 'ai_authority_advisory' };
  if (isPolicyDecisionReviewRequired(result.policyResult)) return { shouldRoute: false, reason: 'policy_review_required' };
  if (isRememberedPlacementMethod(result.method)) {
    return metadata && hasRememberedPlacementReceipt(result, { metadata })
      ? { shouldRoute: true, reason: 'remembered_placement' }
      : { shouldRoute: false, reason: 'remembered_placement_unverified' };
  }
  if (isCurrentDeterministicPolicyAuto(result)) return { shouldRoute: true, reason: 'policy_auto' };
  if (result.method === 'policy_auto') return { shouldRoute: false, reason: 'invalid_policy_auto_provenance' };
  if (typeof policyAutoThreshold === 'number' && result.confidence >= policyAutoThreshold) {
    return { shouldRoute: true, reason: 'policy_threshold_met' };
  }
  return { shouldRoute: false, reason: 'threshold_not_met' };
}

function resolvePolicyAutoThreshold(result = {}) {
  const row = getPolicyDecisionCandidate(result?.policyResult, result.library);
  return row ? normalizeAutoClassifyThreshold(row) : null;
}

async function findPlacementHold(db, result, metadata) {
  const { excluded = [] } = readContentsCandidates(result, metadata);
  if (excluded.some(({ reason }) => reason === 'hard_limit_unknown')) return 'hard_limit_unreadable';
  try {
    return await isPlacementPaused(db, result.library.id ?? result.library.library_id) ? 'library_paused' : null;
  } catch { return 'placement_pause_unknown'; }
}

async function isAiProviderConfigured(db) {
  try {
    const { rows: [config] } = await db.query(
      'SELECT primary_provider, ollama_fallback_enabled FROM ai_provider_config WHERE id = 1');
    return (config?.primary_provider ?? 'none') !== 'none' || config?.ollama_fallback_enabled === true;
  } catch { return false; }
}

async function reachesAutomaticThresholds(db, { result, policyThreshold }) {
  if (typeof policyThreshold !== 'number') throw new Error('The policy of the chosen library has no threshold for automatic placement');
  const { rows: [setting] } = await db.query(
    "SELECT setting_value FROM confidence_settings WHERE setting_key = 'policy_auto_classify_threshold'");
  const savedThreshold = parseFiniteThreshold(setting?.setting_value);
  if (savedThreshold === null || savedThreshold < 1 || savedThreshold > 100) {
    throw new Error('The saved threshold for automatic placement is missing or is not a percentage');
  }
  const confidence = Math.min(result.confidence, getPolicyDecisionCandidateScore(result.policyResult, result.library) ?? 100);
  return confidence >= Math.max(policyThreshold, savedThreshold);
}

async function findQueueHold(db, { result, policyAutoThreshold, hadAiProvider }) {
  if (isSavedAsWaiting(result)) return 'low_confidence';
  if (hadAiProvider && await isAiProviderConfigured(db)) return null;
  try {
    return await reachesAutomaticThresholds(db, { result, policyThreshold: policyAutoThreshold }) ? null : 'below_automatic_threshold';
  } catch { return 'automatic_threshold_unknown'; }
}

/**
 * Whether a finished result was placed without asking.
 *
 * @param {{ query: Function }} db the pause, the AI provider and the slider in Settings are read from it
 * @param {object} placement
 * @param {object} placement.result as `routeClassificationResult` received it
 * @param {boolean} placement.isQueued whether the title came through the queue
 * @param {boolean} placement.hadAiProvider whether an AI provider was set up when its classification began
 * @returns {Promise<{ shouldRoute: boolean, reason: string }>}
 */
export async function decidePlacementBefore(db, { metadata, result, requireAllConfirmations = false, isQueued, hadAiProvider }) {
  const policyAutoThreshold = resolvePolicyAutoThreshold(result);
  const decision = buildAutoRouteDecision({ result, metadata, requireAllConfirmations, policyAutoThreshold });
  if (!decision.shouldRoute || !HOLDABLE_PLACEMENTS.has(decision.reason)) return decision;
  const hold = await findPlacementHold(db, result, metadata) ??
    (isQueued ? await findQueueHold(db, { result, policyAutoThreshold, hadAiProvider }) : null);
  return hold ? { shouldRoute: false, reason: hold } : decision;
}
