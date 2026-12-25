/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { expect, jest, test } from '@jest/globals';
import { ClassificationPolicyPathService } from '../../services/classificationPolicyPathService.mjs';
import { ClassificationService } from '../../services/classificationServiceCore.mjs';
import { buildPolicyCandidateAdjudicationContract } from '../../services/policyCandidateAdjudicationContract.mjs';
import { projectPolicyCandidateDecision } from '../../services/policyCandidateDecisionProjection.mjs';
import { evaluateClassificationRouteSafety } from '../../services/classificationRouteSafetyGate.mjs';
import { adjudicationFixture } from '../fixtures/policyCandidateAdjudicationFixture.mjs';
import { learnedReviewFixture } from '../fixtures/learnedEvidenceReviewFixture.mjs';

function weakOverlap(mediaType) {
  const input = learnedReviewFixture(mediaType);
  Object.assign(input.policyResult, projectPolicyCandidateDecision({ ranked: input.policyResult.ranked }));
  expect(input.policyResult).toMatchObject({ action: 'manual', decisionDiagnostics: { reason_code: 'weak_evidence_overlap' } });
  return input;
}

function setup(input) {
  input.contract ??= buildPolicyCandidateAdjudicationContract({ policyResult: input.policyResult,
    libraries: input.libraries, mediaType: input.metadata.media_type });
  const aiClassify = jest.fn(async () => input.aiMatch);
  const ensureDecisionQuestion = jest.fn(async ({ result }) => result);
  const service = new ClassificationPolicyPathService({
    policyEngine: { evaluateItem: async () => input.policyResult },
    policyScoringContextBuilder: { buildSignalContext: () => ({ confidence: input.policyResult.confidence }) },
    policyCandidateShortlistService: { build: async () => input.contract },
    classificationAiService: { aiClassify },
    policyCandidateAdjudicationEvidenceService: { build: async () => input.evidence },
    policyCandidateContrastiveRetriever: { retrieve: async () => null },
    classificationRoutingService: { ensureDecisionQuestion },
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
  });
  return { service, aiClassify, ensureDecisionQuestion };
}

const canRoute = (result, metadata) => [evaluateClassificationRouteSafety({ result }).automatic_route_allowed,
  ClassificationService.prototype.buildAutoRouteDecision({ result, metadata, policyAutoThreshold: 85 }).shouldRoute];

test.each([
  ['a weak overlap', 'movie', weakOverlap], ['a weak overlap', 'tv', weakOverlap],
  ['close libraries above the automatic threshold', 'movie', adjudicationFixture],
  ['close libraries above the automatic threshold', 'tv', adjudicationFixture],
])('%s is compared once for a %s and becomes a question, however strongly the evidence agrees', async (_name, mediaType, build) => {
  const input = build(mediaType), before = structuredClone(input.policyResult);
  const { service, aiClassify, ensureDecisionQuestion } = setup(input);

  const { result } = await service.execute({ metadata: input.metadata, libraries: input.libraries });

  expect(aiClassify).toHaveBeenCalledTimes(1);
  expect(aiClassify).toHaveBeenCalledWith(input.metadata, input.contract.candidates.map(row => row.library),
    expect.any(Object), expect.objectContaining({ mode: 'adjudicate' }));
  expect(result).toMatchObject({ method: 'policy_candidate_adjudication', needs_clarification: true, library: { id: 2 },
    candidate_adjudication: { statusId: 'proposed', proposedDestination: { library_id: 2 } } });
  expect(ensureDecisionQuestion).toHaveBeenCalledTimes(1);
  expect(canRoute(result, input.metadata)).toEqual([false, false]);
  expect(input.policyResult).toEqual(before);
});

test.each([
  ['a fallback model', 1, i => { i.aiMatch.ai_authority.isFallback = true; }],
  ['a remote model', 1, i => { i.aiMatch.ai_authority.providerId = 'remote'; }],
  ['a model that abstains', 1, i => { i.aiMatch.needs_clarification = true; }],
  ['a review an operator asked for', 0, i => { i.policyResult.decisionDiagnostics.reason_code = 'operator_hold'; }],
  ['no comparable libraries', 0, i => { i.contract = { valid: false, candidates: [] }; }],
])('a weak overlap also asks with %s', async (_name, calls, change) => {
  const input = weakOverlap('movie');
  change(input);
  const { service, aiClassify, ensureDecisionQuestion } = setup(input);

  const { result } = await service.execute({ metadata: input.metadata, libraries: input.libraries });

  expect(aiClassify).toHaveBeenCalledTimes(calls);
  expect(ensureDecisionQuestion).toHaveBeenCalledTimes(1);
  expect(result.needs_clarification).toBe(true);
  expect(canRoute(result, input.metadata)).toEqual([false, false]);
});

test('a method label cannot turn a comparison into a placement', () => {
  const input = adjudicationFixture();
  for (const method of ['library_consensus_auto', 'policy_auto', 'exact_match']) {
    const forged = { ...input.result, method, needs_clarification: false, confidence: 99, policyResult: input.policyResult };
    expect(canRoute(forged, input.metadata)).toEqual([false, false]);
  }
});
