/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 */

import { isWeakCandidateViability, needsOperatorDecision } from './policyCandidateViability.mjs';
import { resolvePolicyCandidateDecisionBand } from './policyCandidateDecisionBand.mjs';
import {
  normalizePolicyDecisionThresholds,
  POLICY_CLOSE_SCORE_MARGIN,
  POLICY_PROMPT_SELECT_MIN_CONFIDENCE,
} from '../utils/policyThresholds.mjs';

function normalizeRankedEvaluation(evaluation = {}) {
  const normalizedThresholds = normalizePolicyDecisionThresholds(evaluation);

  return {
    ...evaluation,
    auto_classify_threshold: normalizedThresholds.autoClassifyThreshold,
    prompt_threshold: normalizedThresholds.promptThreshold,
  };
}

export function allPolicyCandidatesUseWeakEvidence(candidates) {
  return Array.isArray(candidates)
    && candidates.length > 0
    && candidates.every((candidate) => isWeakCandidateViability(candidate?.candidate_diagnostics));
}

export function getAmbiguousTopPolicyCandidates(ranked) {
  if (!Array.isArray(ranked) || ranked.length < 2) {
    return [];
  }

  const topScore = ranked[0].score;
  return ranked.filter((candidate) => Math.abs(topScore - candidate.score) <= POLICY_CLOSE_SCORE_MARGIN);
}

/**
 * Projects the deterministic candidate action without finalizing a decision.
 * Callers that persist metrics or route media must retain their own explicit
 * authority boundary after this function returns.
 */
export function projectPolicyCandidateDecision({ ranked = [] } = {}) {
  const normalizedRanked = Array.isArray(ranked)
    ? ranked.map((evaluation) => normalizeRankedEvaluation(evaluation))
    : [];

  if (normalizedRanked.length === 0) {
    return {
      action: 'manual',
      top: null,
      ranked: normalizedRanked,
      decisionDiagnostics: null,
    };
  }

  const top = normalizedRanked[0];
  // Admission without evidence is comparison-only, even with a zero threshold.
  if (top.score === 0) {
    return { action: 'manual', top, ranked: normalizedRanked, decisionDiagnostics: null };
  }
  const ambiguousTopCandidates = getAmbiguousTopPolicyCandidates(normalizedRanked);
  const topUsesWeakEvidence = isWeakCandidateViability(top?.candidate_diagnostics);
  const weakEvidenceOverlap = allPolicyCandidatesUseWeakEvidence(ambiguousTopCandidates);

  if (ambiguousTopCandidates.length > 1) {
    return {
      action: weakEvidenceOverlap
        ? 'manual'
        : top.score >= POLICY_PROMPT_SELECT_MIN_CONFIDENCE ? 'prompt_select' : 'manual',
      top,
      ranked: normalizedRanked,
      decisionDiagnostics: weakEvidenceOverlap
        ? {
          requires_manual_review: true,
          reason_code: 'weak_evidence_overlap',
          candidate_count: ambiguousTopCandidates.length,
        }
        : null,
    };
  }

  const decisionBand = resolvePolicyCandidateDecisionBand({
    score: top.score,
    promptThreshold: top.prompt_threshold,
    autoClassifyThreshold: top.auto_classify_threshold,
  });
  // A low automatic threshold cannot waive a rule nobody could check.
  const ruleNeedsOperator = decisionBand.action === 'auto_classify' &&
    needsOperatorDecision(top.candidate_diagnostics);

  if ((topUsesWeakEvidence && top.score >= POLICY_PROMPT_SELECT_MIN_CONFIDENCE) || ruleNeedsOperator) {
    return {
      action: 'prompt_select',
      top,
      ranked: normalizedRanked,
      decisionDiagnostics: {
        requires_manual_review: true,
        reason_code: 'weak_evidence_primary',
        candidate_count: 1,
      },
    };
  }

  return {
    // Inventory can remove a weak-evidence discount, but cannot authorize a
    // new automatic route: the operator chooses.
    action: decisionBand.action === 'auto_classify' && top.candidate_diagnostics?.primary_viability === 'learned_inventory_support'
      ? 'prompt_select' : decisionBand.action,
    top,
    ranked: normalizedRanked,
    decisionDiagnostics: null,
  };
}
