/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 */

import { describe, expect, test } from '@jest/globals';

import {
  CLASSIFICATION_DETERMINISTIC_AI_MODE_IDS,
  CLASSIFICATION_DETERMINISTIC_AI_MODE_REASON_IDS,
  CLASSIFICATION_DETERMINISTIC_AI_MODE_VERSION,
  abstainWithoutAiProvider,
  buildDeterministicOutcomeAiAbstentionResult,
  buildDeterministicOutcomeAiModeProjection,
  resolveDeterministicOutcomeAiMode,
} from '../../services/classificationDeterministicAiMode.mjs';
import { buildPolicyCandidateAdjudicationContract } from '../../services/policyCandidateAdjudicationContract.mjs';
import { projectPolicyCandidateDecision } from '../../services/policyCandidateDecisionProjection.mjs';

const libraries = [
  { id: 1, name: 'Movies', media_type: 'movie' },
  { id: 2, name: 'Family', media_type: 'movie' },
];

function policyResult({
  action = 'prompt_confirm',
  ranked = [{ library_id: 1, score: 80 }],
  library = { library_id: 1, library_name: 'Movies' },
  decisionDiagnostics = null,
} = {}) {
  return {
    action,
    ranked,
    library,
    confidence: 80,
    ...(decisionDiagnostics ? { decisionDiagnostics } : {}),
  };
}

describe('classificationDeterministicAiMode', () => {
  test.each(['movie', 'tv'])('production weak-overlap decisions reach bounded %s comparison without clearing review', mediaType => {
    const available = libraries.map(library => ({ ...library, media_type: mediaType, is_active: true }));
    const decision = projectPolicyCandidateDecision({ ranked: available.map(library => ({
      library_id: library.id, score: 45,
      candidate_diagnostics: { primary_viability: 'profile_only' },
    })) });
    expect(decision).toMatchObject({ action: 'manual', decisionDiagnostics: {
      requires_manual_review: true, reason_code: 'weak_evidence_overlap',
    } });
    const before = structuredClone(decision);
    const contract = buildPolicyCandidateAdjudicationContract({ policyResult: decision, libraries: available, mediaType });
    expect(resolveDeterministicOutcomeAiMode({ policyResult: decision, libraries: available, candidateAdjudication: contract }))
      .toMatchObject({ mode: 'adjudicate', shouldInvoke: true, candidateCount: 2, reasonCode: 'manual_candidate_adjudication_ready' });
    expect(decision).toEqual(before);
  });

  test.each(['weak_evidence_primary', 'weak_evidence_overlap'])('known soft review %s still requires a valid contract', reason => {
    const decision = policyResult({ action: 'manual', ranked: [{ library_id: 1, score: 45 }, { library_id: 2, score: 44 }],
      decisionDiagnostics: { requires_manual_review: true, reason_code: reason } });
    for (const candidateAdjudication of [null, { valid: false, candidates: [] }]) {
      expect(resolveDeterministicOutcomeAiMode({ policyResult: decision, libraries, candidateAdjudication }))
        .toMatchObject({ mode: 'abstain', shouldInvoke: false });
    }
    const candidateAdjudication = buildPolicyCandidateAdjudicationContract({ policyResult: decision, libraries, mediaType: 'movie' });
    expect(resolveDeterministicOutcomeAiMode({ policyResult: decision, libraries, candidateAdjudication }))
      .toMatchObject({ mode: 'adjudicate', shouldInvoke: true });
  });

  test.each([undefined, null, '', 'operator_hold', 'policy_constraint_conflict', 'future_review_reason',
    ' weak_evidence_overlap', 'weak_evidence_overlap ', ['weak_evidence_overlap'], { reason_code: 'weak_evidence_overlap' }])(
    'unknown or explicit manual hold %j remains provider-free', reason => {
      const decision = policyResult({ action: 'manual', ranked: [{ library_id: 1, score: 45 }, { library_id: 2, score: 44 }],
        decisionDiagnostics: { requires_manual_review: true, reason_code: reason } });
      const candidateAdjudication = buildPolicyCandidateAdjudicationContract({ policyResult: decision, libraries, mediaType: 'movie' });
      expect(resolveDeterministicOutcomeAiMode({ policyResult: decision, libraries, candidateAdjudication }))
        .toMatchObject({ mode: 'abstain', shouldInvoke: false, reasonCode: 'manual_review_required' });
    });

  test.each([
    [
      'uses generic classification only when no policy outcome exists',
      { policyResult: null, libraries },
      CLASSIFICATION_DETERMINISTIC_AI_MODE_IDS.CLASSIFY,
      true,
      CLASSIFICATION_DETERMINISTIC_AI_MODE_REASON_IDS.NO_POLICY_CANDIDATE,
    ],
    [
      'asks the operator when a required policy result is missing',
      { policyResult: null, libraries, policyResultRequired: true },
      CLASSIFICATION_DETERMINISTIC_AI_MODE_IDS.ABSTAIN,
      false,
      CLASSIFICATION_DETERMINISTIC_AI_MODE_REASON_IDS.POLICY_RESULT_MISSING,
    ],
    [
      'skips AI for deterministic auto classification even without ranked diagnostics',
      { policyResult: policyResult({ action: 'auto_classify', ranked: [] }), libraries },
      CLASSIFICATION_DETERMINISTIC_AI_MODE_IDS.SKIP,
      false,
      CLASSIFICATION_DETERMINISTIC_AI_MODE_REASON_IDS.POLICY_AUTO,
    ],
    [
      'abstains when auto classification selects an unavailable destination',
      {
        policyResult: policyResult({
          action: 'auto_classify',
          ranked: [],
          library: { library_id: 999, library_name: 'Retired' },
        }),
        libraries,
      },
      CLASSIFICATION_DETERMINISTIC_AI_MODE_IDS.ABSTAIN,
      false,
      CLASSIFICATION_DETERMINISTIC_AI_MODE_REASON_IDS.INVALID_POLICY_DESTINATION,
    ],
    [
      'requests verification for a unique reviewable candidate',
      { policyResult: policyResult(), libraries },
      CLASSIFICATION_DETERMINISTIC_AI_MODE_IDS.VERIFY,
      true,
      CLASSIFICATION_DETERMINISTIC_AI_MODE_REASON_IDS.UNIQUE_REVIEW_CANDIDATE,
    ],
    [
      'abstains for ambiguous policy candidates',
      { policyResult: policyResult({ action: 'prompt_select' }), libraries },
      CLASSIFICATION_DETERMINISTIC_AI_MODE_IDS.ABSTAIN,
      false,
      CLASSIFICATION_DETERMINISTIC_AI_MODE_REASON_IDS.AMBIGUOUS_POLICY_CANDIDATES,
    ],
    [
      'adjudicates only when a bounded prompt-select contract is valid',
      {
        policyResult: policyResult({
          action: 'prompt_select',
          ranked: [{ library_id: 1, score: 71 }, { library_id: 2, score: 69 }],
        }),
        libraries,
        candidateAdjudication: {
          valid: true,
          candidates: [{ libraryId: 1 }, { libraryId: 2 }],
        },
      },
      CLASSIFICATION_DETERMINISTIC_AI_MODE_IDS.ADJUDICATE,
      true,
      CLASSIFICATION_DETERMINISTIC_AI_MODE_REASON_IDS.CANDIDATE_ADJUDICATION_READY,
    ],
    [
      'adjudicates a bounded manual candidate set without granting a route',
      {
        policyResult: policyResult({
          action: 'manual',
          ranked: [{ library_id: 1, score: 45 }, { library_id: 2, score: 43 }],
        }),
        libraries,
        candidateAdjudication: {
          valid: true,
          candidates: [{ libraryId: 1 }, { libraryId: 2 }],
        },
      },
      CLASSIFICATION_DETERMINISTIC_AI_MODE_IDS.ADJUDICATE,
      true,
      CLASSIFICATION_DETERMINISTIC_AI_MODE_REASON_IDS.MANUAL_CANDIDATE_ADJUDICATION_READY,
    ],
    [
      'abstains for manual policy evidence without a bounded candidate set',
      { policyResult: policyResult({ action: 'manual' }), libraries },
      CLASSIFICATION_DETERMINISTIC_AI_MODE_IDS.ABSTAIN,
      false,
      CLASSIFICATION_DETERMINISTIC_AI_MODE_REASON_IDS.INSUFFICIENT_POLICY_EVIDENCE,
    ],
    [
      'keeps a hard manual-review safeguard provider-free even with bounded candidates',
      {
        policyResult: policyResult({
          action: 'manual',
          ranked: [{ library_id: 1, score: 45 }, { library_id: 2, score: 43 }],
          decisionDiagnostics: { requires_manual_review: true },
        }),
        libraries,
        candidateAdjudication: {
          valid: true,
          candidates: [{ libraryId: 1 }, { libraryId: 2 }],
        },
      },
      CLASSIFICATION_DETERMINISTIC_AI_MODE_IDS.ABSTAIN,
      false,
      CLASSIFICATION_DETERMINISTIC_AI_MODE_REASON_IDS.MANUAL_REVIEW_REQUIRED,
    ],
    [
      'abstains when an otherwise unique result requires manual review',
      {
        policyResult: policyResult({
          decisionDiagnostics: { requires_manual_review: true },
        }),
        libraries,
      },
      CLASSIFICATION_DETERMINISTIC_AI_MODE_IDS.ABSTAIN,
      false,
      CLASSIFICATION_DETERMINISTIC_AI_MODE_REASON_IDS.MANUAL_REVIEW_REQUIRED,
    ],
    [
      'abstains when a review candidate is not an active destination',
      {
        policyResult: policyResult({
          ranked: [{ library_id: 999, score: 80 }],
          library: { library_id: 999, library_name: 'Retired' },
        }),
        libraries,
      },
      CLASSIFICATION_DETERMINISTIC_AI_MODE_IDS.ABSTAIN,
      false,
      CLASSIFICATION_DETERMINISTIC_AI_MODE_REASON_IDS.INVALID_POLICY_DESTINATION,
    ],
    [
      'abstains when policy evaluation failed instead of treating it as no policy',
      { policyEvaluationFailed: true, libraries },
      CLASSIFICATION_DETERMINISTIC_AI_MODE_IDS.ABSTAIN,
      false,
      CLASSIFICATION_DETERMINISTIC_AI_MODE_REASON_IDS.POLICY_EVALUATION_FAILED,
    ],
  ])('%s', (_label, input, mode, shouldInvoke, reasonCode) => {
    const decision = resolveDeterministicOutcomeAiMode(input);

    expect(decision).toMatchObject({
      version: CLASSIFICATION_DETERMINISTIC_AI_MODE_VERSION,
      mode,
      shouldInvoke,
      reasonCode,
    });
  });

  test('builds an operator-review result without granting an AI route', () => {
    const aiModeDecision = resolveDeterministicOutcomeAiMode({
      policyResult: policyResult({ action: 'prompt_select' }),
      libraries,
    });
    const result = buildDeterministicOutcomeAiAbstentionResult({
      policyResult: policyResult({ action: 'prompt_select' }),
      libraries,
      signalContext: { confidence: 80 },
      aiModeDecision,
    });

    expect(result).toMatchObject({
      library: libraries[0],
      confidence: 80,
      method: 'policy_engine',
      needs_clarification: true,
      deterministic_ai_mode: aiModeDecision,
    });
    expect(result.ai_authority).toBeUndefined();
  });

  test('without an AI provider every outcome that needs a model is for the operator, and no other changes', () => {
    const closeCandidates = { valid: true, candidates: [{}, {}] };
    for (const action of ['auto_classify', 'prompt_confirm', 'prompt_select', 'manual', 'a later action', undefined]) {
      for (const candidateAdjudication of [null, closeCandidates]) {
        const result = policyResult({ action: action ?? null });
        const decision = resolveDeterministicOutcomeAiMode({ policyResult: result, libraries, candidateAdjudication });
        const without = abstainWithoutAiProvider(decision);
        if (!decision.shouldInvoke) { expect(without).toBe(decision); continue; }
        expect(without).toEqual({ ...decision, mode: 'abstain', shouldInvoke: false, reasonCode: 'ai_provider_absent' });
        expect(Object.isFrozen(without)).toBe(true);
        expect(buildDeterministicOutcomeAiModeProjection(without)).toMatchObject({ mode: 'abstain', invoked: false, reason_code: 'ai_provider_absent' });
        const asked = buildDeterministicOutcomeAiAbstentionResult({ policyResult: result, libraries, aiModeDecision: without });
        expect(asked).toMatchObject({ library: libraries[0], method: 'policy_engine', needs_clarification: true });
        expect(asked.reason).toBe('The policy outcome requires an operator decision.');
      }
    }
  });

  test('projects only bounded deterministic mode facts', () => {
    const projection = buildDeterministicOutcomeAiModeProjection({
      ...resolveDeterministicOutcomeAiMode({ policyResult: policyResult(), libraries }),
      title: 'Do not persist this',
      providerOutput: 'Do not persist this either',
    });

    expect(projection).toEqual({
      version: CLASSIFICATION_DETERMINISTIC_AI_MODE_VERSION,
      mode: 'verify',
      invoked: true,
      reason_code: 'unique_review_candidate',
      policy_action: 'prompt_confirm',
      candidate_count: 1,
    });
  });
});
