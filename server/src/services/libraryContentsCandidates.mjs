/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { isContentsPlacementMethod } from './contentsPlacementIds.mjs';
import { needsOperatorDecision } from './policyCandidateViability.mjs';
import { POLICY_NATIVE_INTENT_RUNTIME_STATUS_IDS, evaluateAvoidRules } from './policyNativeIntentRuntimeEvaluator.mjs';
import { isAlreadyPlacedMethod, isRememberedPlacementMethod } from './rememberedPlacementReceipt.mjs';

/** Why a library cannot be a candidate, whatever it holds. */
export const EXCLUDED_LIBRARY_REASON_IDS = Object.freeze({
  /** Its rules could not be evaluated, so nobody knows whether a hard limit applies. */
  NOT_EVALUATED: 'not_evaluated',
  RULES_NOT_VALID: 'rules_not_valid',
  HARD_LIMIT: 'hard_limit',
  HARD_LIMIT_UNKNOWN: 'hard_limit_unknown',
  AVOID_RULE: 'avoid_rule',
});

/** Why there is no list of candidates at all. */
export const NO_CANDIDATES_REASON_IDS = Object.freeze({
  /** The title was already known, so the libraries' rules were never evaluated. */
  KNOWN_TITLE: 'known_title',
  NOT_EVALUATED: 'candidates_unknown',
});

const DECLARED = Object.freeze({ matched: 'match', not_matched: 'conflict' });

// Like the other evidence of an evaluation: an enumerable symbol survives object spread and is absent from JSON.
const evaluationsKey = Symbol('libraryContentsEvaluations');

/** Remembers each library's evaluation. Nothing is worked out until the decision has been saved. */
export function createContentsEvaluationCollector(item) {
  const evaluations = [];
  return {
    record(policy, evaluation) {
      evaluations.push({ policy, evaluation });
      return evaluation;
    },
    attachTo(result) {
      if (result && Object.isExtensible(result)) result[evaluationsKey] = { item, evaluations };
      return result;
    },
  };
}

function findExclusion({ policy, evaluation }, item, conflictingPolicyIds) {
  const reasons = EXCLUDED_LIBRARY_REASON_IDS;
  const limits = evaluation.candidate_diagnostics?.policy_constraints;
  if (!limits) return reasons.NOT_EVALUATED;
  if (limits.failed || conflictingPolicyIds.has(policy.id)) return reasons.HARD_LIMIT;
  const runtime = evaluation.native_intent_runtime;
  if (!runtime) return null;
  if (runtime.statusId === POLICY_NATIVE_INTENT_RUNTIME_STATUS_IDS.AUTHORITY_BLOCKED) return reasons.RULES_NOT_VALID;
  if (limits.unknown_count > 0) return reasons.HARD_LIMIT_UNKNOWN;
  // Current scoring only lowers the score for these, and does not look at them for a library without declared contents.
  return evaluateAvoidRules(policy.policy_intent_contract?.avoid, item).matchedCount > 0 ? reasons.AVOID_RULE : null;
}

const findEvaluatedPolicy = (result, metadata) => [result?.policyResult, result?.signalContext?.policyResult, metadata?.policyResult]
  .find(value => value?.[evaluationsKey]);

/** The libraries with a rule that nobody could check for the title. No score, however high, may place it there. */
export function readUncheckedLibraries(result, metadata) {
  const evaluations = findEvaluatedPolicy(result, metadata)?.[evaluationsKey].evaluations ?? [];
  return evaluations.filter(({ evaluation }) => needsOperatorDecision(evaluation.candidate_diagnostics)).map(({ policy }) => policy.library_id);
}

/**
 * The libraries that may receive a title, read from the evaluation behind a decision.
 *
 * @returns {{ candidates: { libraryId: number, declared: 'match' | 'conflict' | null }[],
 *   excluded: { libraryId: number, reason: string }[] } | { unknown: string }}
 */
export function readContentsCandidates(result, metadata) {
  const policyResult = findEvaluatedPolicy(result, metadata);
  if (!policyResult) {
    // Of the placements from contents, only that of a known title comes without an evaluation.
    const known = isAlreadyPlacedMethod(result?.method) || isRememberedPlacementMethod(result?.method) || isContentsPlacementMethod(result?.method);
    return { unknown: known ? NO_CANDIDATES_REASON_IDS.KNOWN_TITLE : NO_CANDIDATES_REASON_IDS.NOT_EVALUATED };
  }
  const { item, evaluations } = policyResult[evaluationsKey];
  if (evaluations.length === 0 && policyResult.action === 'auto_classify') return { unknown: NO_CANDIDATES_REASON_IDS.KNOWN_TITLE };

  const conflictingPolicyIds = new Set([...(policyResult.constraintConflicts ?? []), ...(policyResult.languageConflicts ?? [])]
    .map(conflict => conflict.policy_id));
  const candidates = [], excluded = [];
  for (const entry of evaluations) {
    const libraryId = entry.policy.library_id;
    const reason = findExclusion(entry, item, conflictingPolicyIds);
    if (reason) excluded.push({ libraryId, reason });
    else candidates.push({ libraryId, declared: DECLARED[entry.evaluation.native_intent_runtime?.purposeEvidence?.declaredMatch] ?? null });
  }
  return { candidates, excluded };
}
