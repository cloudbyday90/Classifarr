/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 */

import { jest } from '@jest/globals';
import { createMockModule, createNamedMockModule, createNamedStubModule, createServiceStubs } from './helpers/mockFactory.mjs';

const policyEngine = createServiceStubs(['evaluateItem']);

jest.unstable_mockModule('../services/policyEngine.mjs', () => createNamedMockModule('policyEngine', policyEngine));

const classificationAiService = createServiceStubs(['aiClassify']);

jest.unstable_mockModule('../services/classificationAiService.mjs', () => createNamedMockModule('classificationAiService', classificationAiService));
const ragRetriever = createServiceStubs(['getSuggestedLibrary'], {
  getSuggestedLibrary: jest.fn().mockReturnValue(null),
});

const classificationProgressStageServiceObj = createServiceStubs(['updateStage']);

const buildSignalContext = jest.fn();
const ensureDecisionQuestion = jest.fn();
const isAiTransientAvailabilityError = jest.fn();
const buildPendingRetryResult = jest.fn();
const evaluateRagLoopSecondPass = jest.fn();

const classificationUtilsService = createServiceStubs(['isAiTransientAvailabilityError', 'buildPendingRetryResult'], {
  isAiTransientAvailabilityError,
  buildPendingRetryResult,
});

const classificationRagLoopService = createServiceStubs(['evaluateRagLoopSecondPass'], {
  evaluateRagLoopSecondPass,
});

jest.unstable_mockModule('../services/policyScoringContextBuilder.mjs', () => createMockModule({ buildSignalContext }));

jest.unstable_mockModule('../services/classificationRagLoopService.mjs', () => createNamedStubModule('classificationRagLoopService', classificationRagLoopService));

jest.unstable_mockModule('../services/classificationUtilsService.mjs', () => createNamedMockModule('classificationUtilsService', classificationUtilsService));

jest.unstable_mockModule('../services/classificationProgressStageService.mjs', () => createNamedMockModule('classificationProgressStageService', classificationProgressStageServiceObj));

jest.unstable_mockModule('../services/ragRetriever.mjs', () => createNamedStubModule('ragRetriever', ragRetriever));

jest.unstable_mockModule('../services/classificationRoutingService.mjs', () => createNamedMockModule('classificationRoutingService', { ensureDecisionQuestion }));
const policyScoringContextBuilder = { buildSignalContext };
const classificationRoutingService = { ensureDecisionQuestion };
const { execute, ClassificationPolicyPathService } = await import('../services/classificationPolicyPathService.mjs');

it('observes the proposed destination without changing the score or the need for review', () => {
  const proposal = Object.freeze({ confidence: 45, needs_clarification: true, library: Object.freeze({ id: 2 }) });
  const observe = jest.fn(() => { throw new Error('optional observer unavailable'); });
  const owner = new ClassificationPolicyPathService({
    finalizePolicyCandidateAdjudication: jest.fn(() => proposal), observeRepresentativeDecision: observe,
  });
  const contract = { valid: true }, metadata = { tmdb_id: 1 };
  expect(owner.finalizeCandidateOutcome({ metadata, contract })).toBe(proposal);
  expect(observe).toHaveBeenCalledWith({ metadata, contract, result: proposal });
});

const libraries = [
  { id: 1, name: 'Movies' },
  { id: 2, name: 'Shows' },
];

const baseParams = {
  metadata: { title: 'Test Film', tmdb_id: 111, media_type: 'movie' },
  libraries,
  taskId: null,
  relatedEvidence: [],
};

beforeEach(() => {
  policyEngine.evaluateItem.mockReset().mockResolvedValue(null);
  policyScoringContextBuilder.buildSignalContext.mockReset().mockReturnValue(null);
  classificationAiService.aiClassify.mockReset();
  classificationRagLoopService.evaluateRagLoopSecondPass.mockReset();
  classificationUtilsService.isAiTransientAvailabilityError.mockReset().mockReturnValue(false);
  classificationUtilsService.buildPendingRetryResult.mockReset().mockReturnValue({ needs_retry: true });
  classificationRoutingService.ensureDecisionQuestion.mockReset().mockImplementation(async ({ result }) => result);
});

describe('classificationPolicyPathService.execute', () => {
  it('returns { handled: false } when policyEngine returns null (no ranked)', async () => {
    policyEngine.evaluateItem.mockResolvedValue(null);
    const out = await execute(baseParams);
    expect(out.handled).toBe(false);
  });

  it('requires an operator decision when policyEngine throws', async () => {
    policyEngine.evaluateItem.mockRejectedValue(new Error('DB offline'));
    const out = await execute(baseParams);
    expect(out.handled).toBe(true);
    expect(out.result).toMatchObject({
      method: 'policy_engine',
      needs_clarification: true,
      deterministic_ai_mode: {
        mode: 'abstain',
        reasonCode: 'policy_evaluation_failed',
      },
    });
    expect(classificationAiService.aiClassify).not.toHaveBeenCalled();
  });

  it('returns { handled: false } when policyEngine returns empty ranked list', async () => {
    policyEngine.evaluateItem.mockResolvedValue({ ranked: [], confidence: 0 });
    const out = await execute(baseParams);
    expect(out.handled).toBe(false);
  });

  it('returns policy_auto result immediately when action is auto_classify', async () => {
    policyEngine.evaluateItem.mockResolvedValue({
      action: 'auto_classify',
      confidence: 99,
      library: { library_id: 1, library_name: 'Movies', policy_name: 'Film Policy' },
    });
    const out = await execute(baseParams);
    expect(out.handled).toBe(true);
    expect(out.result.method).toBe('policy_auto');
    expect(out.result.library.id).toBe(1);
    expect(classificationAiService.aiClassify).not.toHaveBeenCalled();
  });

  it('requires an operator decision when auto_classify selects an unavailable library', async () => {
    policyEngine.evaluateItem.mockResolvedValue({
      action: 'auto_classify',
      confidence: 99,
      library: { library_id: 999, library_name: 'Unknown', policy_name: 'X' },
    });
    const out = await execute(baseParams);
    expect(out.handled).toBe(true);
    expect(out.result).toMatchObject({
      method: 'policy_engine',
      needs_clarification: true,
      deterministic_ai_mode: {
        reasonCode: 'invalid_policy_destination',
      },
    });
    expect(classificationAiService.aiClassify).not.toHaveBeenCalled();
  });

  it('uses verification mode for a unique deterministic review candidate', async () => {
    const ranked = [{ library_id: 1, score: 80 }];
    policyEngine.evaluateItem.mockResolvedValue({
      action: 'prompt_confirm',
      ranked,
      library: { library_id: 1, library_name: 'Movies' },
      confidence: 75,
      ragCache: null,
    });
    policyScoringContextBuilder.buildSignalContext.mockReturnValue({ confidence: 75, suggestedLibrary: libraries[0] });
    classificationAiService.aiClassify.mockResolvedValue({
      library: libraries[0], confidence: 80, verified_by_ai: false,
    });
    classificationRagLoopService.evaluateRagLoopSecondPass.mockResolvedValue({
      library: libraries[0], confidence: 80, method: 'ai_analysis',
    });

    const out = await execute(baseParams);
    expect(out.handled).toBe(true);
    expect(classificationAiService.aiClassify).toHaveBeenCalledWith(
      baseParams.metadata,
      libraries,
      expect.any(Object),
      {
        mode: 'verify',
        policyVerificationAdvice: null,
        ragContext: null,
        verificationCandidate: { library_id: 1, library_name: 'Movies' },
      },
    );
    expect(classificationRagLoopService.evaluateRagLoopSecondPass).toHaveBeenCalledWith(expect.objectContaining({
      baselineResult: expect.objectContaining({
        deterministic_ai_mode: expect.objectContaining({
          mode: 'verify',
          reasonCode: 'unique_review_candidate',
        }),
      }),
    }));
  });

  it.each([
    ['prompt_select', 'ambiguous_policy_candidates'],
    ['manual', 'insufficient_policy_evidence'],
  ])('does not call AI for %s policy outcomes', async (action, reasonCode) => {
    const ranked = [{ library_id: 1, score: 80 }];
    policyEngine.evaluateItem.mockResolvedValue({
      action,
      ranked,
      library: { library_id: 1, library_name: 'Movies' },
      confidence: 75,
      ragCache: null,
    });
    policyScoringContextBuilder.buildSignalContext.mockReturnValue({ confidence: 75, suggestedLibrary: libraries[0] });

    const out = await execute(baseParams);

    expect(out.handled).toBe(true);
    expect(classificationAiService.aiClassify).not.toHaveBeenCalled();
    expect(out.result).toMatchObject({
      method: 'policy_engine',
      needs_clarification: true,
      deterministic_ai_mode: {
        mode: 'abstain',
        reasonCode,
      },
    });
  });

  describe('when AI would be asked', () => {
    const uncertain = { action: 'prompt_confirm', ranked: [{ library_id: 1, score: 75 }], library: { library_id: 1, library_name: 'Movies' }, confidence: 75 };
    const createOwner = isAiProviderAbsent => new ClassificationPolicyPathService({ isAiProviderAbsent });
    beforeEach(() => {
      policyEngine.evaluateItem.mockResolvedValue(uncertain);
      policyScoringContextBuilder.buildSignalContext.mockReturnValue({ confidence: 75, suggestedLibrary: libraries[0] });
      classificationProgressStageServiceObj.updateStage.mockClear();
    });

    it('asks the operator at once when no provider is set up', async () => {
      const { handled, result } = await createOwner(async () => true).execute({ ...baseParams, taskId: 7 });
      expect(handled).toBe(true);
      expect(result).toMatchObject({ library: libraries[0], method: 'policy_engine', needs_clarification: true,
        deterministic_ai_mode: { mode: 'abstain', shouldInvoke: false, reasonCode: 'ai_provider_absent' } });
      expect(result).not.toHaveProperty('needs_retry');
      expect(result).not.toHaveProperty('provider_recovery');
      expect(classificationAiService.aiClassify).not.toHaveBeenCalled();
      expect(classificationProgressStageServiceObj.updateStage).toHaveBeenLastCalledWith(7, 'decision', expect.objectContaining({
        skippedStageMetadata: expect.objectContaining({ ai_analysis: { reason: 'ai_provider_absent' } }) }));
    });

    it('waits for a provider that is set up and fails', async () => {
      classificationAiService.aiClassify.mockRejectedValue(new Error('AI is not available'));
      classificationUtilsService.isAiTransientAvailabilityError.mockReturnValue(true);
      const { result } = await createOwner(async () => false).execute(baseParams);
      expect(result).toMatchObject({ needs_retry: true, provider_recovery: { mode: 'retry_queued' } });
    });

    it('does not look at the provider when no model is needed', async () => {
      const isAiProviderAbsent = jest.fn(async () => true);
      policyEngine.evaluateItem.mockResolvedValue({ ...uncertain, action: 'auto_classify', confidence: 99 });
      expect((await createOwner(isAiProviderAbsent).execute(baseParams)).result.method).toBe('policy_auto');
      policyEngine.evaluateItem.mockResolvedValue({ ...uncertain, action: 'manual' });
      expect((await createOwner(isAiProviderAbsent).execute(baseParams)).result.deterministic_ai_mode.reasonCode).toBe('insufficient_policy_evidence');
      expect(isAiProviderAbsent).not.toHaveBeenCalled();
    });
  });

  it('returns needs_retry result when AI is unavailable and confidence < 50', async () => {
    const ranked = [{ library_id: 1, score: 40 }];
    policyEngine.evaluateItem.mockResolvedValue({
      action: 'prompt_confirm',
      ranked,
      library: { library_id: 1, library_name: 'Movies' },
      confidence: 30,
    });
    const signalContext = { confidence: 30, suggestedLibrary: libraries[0] };
    policyScoringContextBuilder.buildSignalContext.mockReturnValue(signalContext);
    const transientError = Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' });
    classificationAiService.aiClassify.mockRejectedValue(transientError);
    classificationUtilsService.isAiTransientAvailabilityError.mockReturnValue(true);

    const out = await execute({ ...baseParams, metadata: { ...baseParams.metadata, retry_count: 2, max_retries: 4 } });
    expect(out.handled).toBe(true);
    expect(out.result.needs_retry).toBe(true);
    expect(classificationUtilsService.buildPendingRetryResult).toHaveBeenCalledTimes(1);
    expect(classificationUtilsService.buildPendingRetryResult).toHaveBeenCalledWith({ confidence: 30, libraries,
      signalContext, transientError, previousRetryCount: 2, maxRetries: 4 });
  });

  it('rejects an unbound policy recovery suggestion without adding a retry', async () => {
    const ranked = [{ library_id: 1, score: 70 }];
    policyEngine.evaluateItem.mockResolvedValue({
      action: 'prompt_confirm',
      ranked,
      library: { library_id: 1, library_name: 'Movies' },
      confidence: 65,
    });
    policyScoringContextBuilder.buildSignalContext.mockReturnValue({
      confidence: 65, suggestedLibrary: libraries[0],
    });
    classificationAiService.aiClassify.mockRejectedValue(new Error('AI error'));
    classificationUtilsService.isAiTransientAvailabilityError.mockReturnValue(false);
    classificationRoutingService.ensureDecisionQuestion.mockImplementation(async ({ result }) => result);

    const out = await execute(baseParams);
    expect(out.handled).toBe(true);
    expect(out.result.method).toBe('fallback');
    expect(out.result.library).toBeNull();
    expect(classificationUtilsService.buildPendingRetryResult).not.toHaveBeenCalled();
    expect(out.result.provider_recovery).toEqual({
      version: 'provider_recovery.v1',
      mode: 'review_required',
    });
  });

  it('returns fallback when AI fails, no suggestedLibrary, confidence >= 50 (not transient)', async () => {
    const ranked = [{ library_id: 1, score: 60 }];
    policyEngine.evaluateItem.mockResolvedValue({
      action: 'prompt_confirm',
      ranked,
      library: { library_id: 1, library_name: 'Movies' },
      confidence: 60,
    });
    policyScoringContextBuilder.buildSignalContext.mockReturnValue({ confidence: 60, suggestedLibrary: null });
    classificationAiService.aiClassify.mockRejectedValue(new Error('AI error'));
    classificationUtilsService.isAiTransientAvailabilityError.mockReturnValue(false);
    classificationRoutingService.ensureDecisionQuestion.mockImplementation(async ({ result }) => result);

    const out = await execute(baseParams);
    expect(out.handled).toBe(true);
    expect(out.result.method).toBe('fallback');
    expect(out.result.library).toBeNull();
  });
});
