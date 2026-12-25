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
import { createNamedMockModule, createServiceStubs } from './helpers/mockFactory.mjs';

const classificationProgressStageService = createServiceStubs(['updateStage']);
const classificationEvidenceService = createServiceStubs(['buildRelatedEvidenceSummary']);
const classificationRoutingService = createServiceStubs(['ensureDecisionQuestion']);
// Each of these used to run before the same operator decision was returned.
const unused = {
  collectAll: jest.fn(),
  semanticSearch: jest.fn(),
  loadWeights: jest.fn(),
  aiClassify: jest.fn(),
};

jest.unstable_mockModule('../services/signalCollector.mjs', () => ({
  SignalCollector: jest.fn(() => ({ collectAll: unused.collectAll })),
  SIGNAL_TYPES: {},
}));
jest.unstable_mockModule('../services/ragRetriever.mjs', () => createNamedMockModule('ragRetriever', {
  semanticSearch: unused.semanticSearch,
}));
jest.unstable_mockModule('../services/confidenceCalculator.mjs', () => createNamedMockModule('confidenceCalculator', {
  loadWeights: unused.loadWeights,
}));
jest.unstable_mockModule('../services/classificationAiService.mjs', () => createNamedMockModule('classificationAiService', {
  aiClassify: unused.aiClassify,
}));
jest.unstable_mockModule('../services/classificationProgressStageService.mjs', () =>
  createNamedMockModule('classificationProgressStageService', classificationProgressStageService));
jest.unstable_mockModule('../services/classificationEvidenceService.mjs', () =>
  createNamedMockModule('classificationEvidenceService', classificationEvidenceService));
jest.unstable_mockModule('../services/classificationRoutingService.mjs', () =>
  createNamedMockModule('classificationRoutingService', classificationRoutingService));

const { execute } = await import('../services/classificationLegacySignalPathService.mjs');

const libraries = [{ id: 1, name: 'First' }, { id: 2, name: 'Second' }];
const metadata = { title: 'Invented title', tmdb_id: 111, media_type: 'movie' };
const relatedEvidence = [{ id: 'evidence' }];
const run = (overrides = {}) => execute({ metadata, libraries, taskId: null, relatedEvidence, policyResult: null, ...overrides });

beforeEach(() => {
  Object.values(unused).forEach(mock => mock.mockClear());
  classificationProgressStageService.updateStage.mockReset().mockResolvedValue(null);
  classificationEvidenceService.buildRelatedEvidenceSummary.mockReset().mockReturnValue({ count: 1 });
  classificationRoutingService.ensureDecisionQuestion.mockReset().mockImplementation(async ({ result }) => result);
});

afterEach(() => {
  for (const mock of Object.values(unused)) expect(mock).not.toHaveBeenCalled();
});

describe('classificationLegacySignalPathService.execute', () => {
  it('returns the operator decision for a policy result without candidates', async () => {
    const policyResult = { action: 'manual', confidence: 0, library: null, ranked: [] };

    const result = await run({ policyResult });

    expect(result).toEqual({
      library: null,
      confidence: 0,
      method: 'policy_engine',
      reason: 'AI abstained because the deterministic policy outcome requires an operator decision.',
      needs_clarification: true,
      libraries,
      signalContext: { relatedEvidenceSummary: { count: 1 } },
      policyResult,
      deterministic_ai_mode: {
        version: 'classification.deterministic_ai_mode.v1',
        mode: 'abstain',
        shouldInvoke: false,
        reasonCode: 'invalid_policy_destination',
        policyAction: 'manual',
        candidateCount: 0,
      },
    });
    expect(classificationEvidenceService.buildRelatedEvidenceSummary).toHaveBeenCalledWith(relatedEvidence, libraries);
    expect(classificationRoutingService.ensureDecisionQuestion)
      .toHaveBeenCalledWith({ metadata, result, policyResult, libraries });
  });

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['an empty object', {}],
    ['a result without an action', { ranked: [], confidence: 0 }],
  ])('asks the operator with its own reason when the policy result is %s', async (_label, policyResult) => {
    expect(await run({ policyResult })).toMatchObject({
      library: null,
      confidence: 0,
      method: 'policy_engine',
      needs_clarification: true,
      reason: 'Policy evaluation returned no result, so an operator decision is required.',
      deterministic_ai_mode: { mode: 'abstain', shouldInvoke: false, reasonCode: 'policy_result_missing', candidateCount: 0 },
    });
  });

  it('records the skipped stages for a tracked request', async () => {
    await run({ taskId: 9, policyResult: { action: 'manual', ranked: [] } });

    const reason = { reason: 'invalid_policy_destination' };
    expect(classificationProgressStageService.updateStage.mock.calls).toEqual([[9, 'decision', {
      confidence: 0,
      skippedStages: ['rag_analysis', 'signal_combine', 'ai_analysis'],
      skippedStageMetadata: { rag_analysis: reason, signal_combine: reason, ai_analysis: reason },
    }]]);
  });

  it.each([
    ['there is no task', { taskId: null }],
    ['the item came from a source library', { taskId: 9, metadata: { ...metadata, source_library_id: 1 } }],
  ])('does not track stages when %s', async (_label, overrides) => {
    await run(overrides);
    expect(classificationProgressStageService.updateStage).not.toHaveBeenCalled();
  });
});
