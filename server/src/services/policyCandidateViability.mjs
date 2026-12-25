/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

export const CANDIDATE_VIABILITY = Object.freeze({
  IDENTITY_EVIDENCE: 'identity_evidence',
  COMPATIBILITY_ONLY: 'compatibility_only',
  PROFILE_ONLY: 'profile_only',
  RAG_IMPROVED: 'rag_improved',
  MULTI_SOURCE_SUPPORT: 'multi_source_support',
  NO_POSITIVE_EVIDENCE: 'no_positive_evidence',
});

const WEAK_CANDIDATE_VIABILITY = new Set([
  CANDIDATE_VIABILITY.COMPATIBILITY_ONLY,
  CANDIDATE_VIABILITY.PROFILE_ONLY,
  CANDIDATE_VIABILITY.RAG_IMPROVED,
]);

/** A hard age-rating or genre limit whose answer is unknown for this item. */
export const UNRESOLVED_HARD_LIMIT_REASON = 'policy_constraint_unknown';

/** The library is only considered because one of its own rules cannot be checked for this item. */
export const UNCHECKED_RULE_REASON = 'policy_rule_not_checkable';

const OPERATOR_DECISION_REASONS = new Set([UNRESOLVED_HARD_LIMIT_REASON, UNCHECKED_RULE_REASON]);

/** No score, however high, may place the item without an operator. */
export function needsOperatorDecision(diagnostics) {
  return Array.isArray(diagnostics?.suppression_reasons) &&
    diagnostics.suppression_reasons.some(reason => OPERATOR_DECISION_REASONS.has(reason));
}

export function isWeakPrimaryViability(viability) {
  return WEAK_CANDIDATE_VIABILITY.has(viability);
}

export function isWeakCandidateViability(diagnostics) {
  const viability = diagnostics?.primary_viability || null;
  return diagnostics?.primary_anchor_eligible === false || isWeakPrimaryViability(viability);
}
