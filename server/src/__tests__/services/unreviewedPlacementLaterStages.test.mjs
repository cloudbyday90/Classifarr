/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { afterEach, expect, jest, test } from '@jest/globals';
import { buildAiProviderAuthorityProfile } from '../../services/aiProviderAuthority.mjs';
import { attachAiProviderAuthorityToClassificationResult } from '../../services/classificationAiAuthorityAttachment.mjs';
import { ClassificationPolicyPathService } from '../../services/classificationPolicyPathService.mjs';
import { classificationRagLoopService } from '../../services/classificationRagLoopService.mjs';
import { evaluateClassificationRouteSafety } from '../../services/classificationRouteSafetyGate.mjs';
import { ClassificationService } from '../../services/classificationServiceCore.mjs';
import { buildPolicyCandidateAdjudicationContract } from '../../services/policyCandidateAdjudicationContract.mjs';
import { policyEngine } from '../../services/policyEngine.mjs';
import { ragRetriever } from '../../services/ragRetriever.mjs';
import { validateAndNormalizeRagLoopConfig } from '../../utils/ragLoopConfig.mjs';
import { createPolicy, scoreRequest } from '../fixtures/generatedPolicyScoring.mjs';

afterEach(() => jest.restoreAllMocks());

const libraries = [1, 2].map(id => ({ id, name: `Library ${id}`, media_type: 'movie', is_active: true }));
const presets = [{ weight: 1, signals: { genres: { require_any: ['Drama'], weight: 1 } } }];
const policies = libraries.map(({ id }) => createPolicy(id, 'movie', { presets, trust_history: false, auto_classify_threshold: 80 }));
const similar = { libraryId: 2, libraryName: 'Library 2', title: 'Invented title', status: 'routed', method: 'policy_auto', similarity: 0.7 };
const scoreWith = (matches, patterns) => scoreRequest({ metadata: { title: 'Invented title', media_type: 'movie', genres: ['Drama'] },
  policies, matches, scorePatterns: id => patterns[id] });

/** Everything after the first scoring. The provider confirms the library but is not sure, and a second scoring would place the title. */
async function decide(firstScoring) {
  const metadata = { title: 'Invented title', tmdb_id: 1, media_type: 'movie', genres: ['Drama'] };
  const again = jest.spyOn(policyEngine, 'evaluateItem').mockResolvedValue(await scoreWith([], { 1: 90, 2: 0 }));
  jest.spyOn(ragRetriever, 'semanticSearchCandidates').mockResolvedValue([{ ...similar, libraryId: 1, libraryName: 'Library 1' }]);
  jest.spyOn(classificationRagLoopService, 'getRagLoopConfig').mockResolvedValue(validateAndNormalizeRagLoopConfig({}).normalizedConfig);
  jest.spyOn(classificationRagLoopService, 'maybeApplyRolloutAutomation').mockResolvedValue(undefined);
  const modes = [];
  const service = new ClassificationPolicyPathService({
    policyEngine: { evaluateItem: async () => firstScoring },
    isAiProviderAbsent: async () => false,
    policyCandidateShortlistService: { build: async options => buildPolicyCandidateAdjudicationContract({ ...options, mediaType: 'movie' }) },
    policyCandidateAdjudicationEvidenceService: { build: async () => null },
    policyCandidateContrastiveRetriever: { retrieve: async () => null },
    observeRepresentativeDecision: () => {},
    classificationRoutingService: { ensureDecisionQuestion: async ({ result }) => result },
    classificationAiService: { aiClassify: async (_metadata, _libraries, _context, { mode }) => {
      modes.push(mode);
      return attachAiProviderAuthorityToClassificationResult({ authority: buildAiProviderAuthorityProfile({ providerId: 'ollama', model: 'invented', requestedMode: 'verification' }),
        result: { library: libraries[0], confidence: 70, reason: 'Invented reason', verified_by_ai: mode === 'verify', needs_clarification: false } });
    } },
  });
  const { result } = await service.execute({ metadata, libraries, taskId: null, relatedEvidence: [] });
  const route = value => ClassificationService.prototype.buildAutoRouteDecision({ result: value, metadata, policyAutoThreshold: 80 });
  return { result, modes, route, scoredAgain: again.mock.calls.length };
}

test('a question that lowering changed can be scored again, but is still not placed without an operator', async () => {
  const patterns = { 1: 30, 2: 7.4 };
  const today = await scoreWith([similar], patterns);
  const lowered = await scoreWith([{ ...similar, unreviewedAutomaticPlacement: true }], patterns);
  expect([today.action, lowered.action, lowered.library.library_id]).toEqual(['prompt_select', 'prompt_confirm', 1]);

  const asked = await decide(today);
  expect(asked).toMatchObject({ modes: ['adjudicate'], scoredAgain: 0 });
  expect(asked.route(asked.result).shouldRoute).toBe(false);
  jest.restoreAllMocks();

  // Only the check of a single library is followed by a second scoring, and here that one would place the title.
  const { result, modes, route, scoredAgain } = await decide(lowered);
  expect({ modes, scoredAgain }).toEqual({ modes: ['verify'], scoredAgain: 1 });
  expect(result).toMatchObject({ method: 'policy_auto', needs_clarification: false, policyResult: { action: 'auto_classify' } });
  // The result still carries the authority of the provider's answer, which cannot send anything. Nothing else holds it.
  expect(route(result)).toEqual({ shouldRoute: false, reason: 'ai_authority_advisory' });
  expect(evaluateClassificationRouteSafety({ result }).blocking_gates.map(({ id }) => id)).toEqual(['ai_advisory_cannot_route']);
  expect(route({ ...result, ai_authority: undefined })).toEqual({ shouldRoute: true, reason: 'policy_auto' });
});