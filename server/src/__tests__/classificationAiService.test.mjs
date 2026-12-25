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
import { createMockModule, createNamedMockModule, createNamedStubModule, createLoggerModuleMock, createServiceStubs } from './helpers/mockFactory.mjs';
import { buildAiProviderAuthorityProfile } from '../services/aiProviderAuthority.mjs';

const mockDb = { query: jest.fn() };

const mockOllamaService = createServiceStubs([
  'generate',
  'generateWithProgress',
  'setGenerationStatus',
  'updateTokenCount',
]);

const mockAiRouter = createServiceStubs(['getProvider', 'classify', 'clearCache']);
const mockProviderAdmission = createServiceStubs(['admit', 'failed', 'succeeded']);
jest.unstable_mockModule('../services/classificationProviderAdmissionService.mjs', () => ({
  classificationProviderAdmissionService: mockProviderAdmission,
}));
const mockAiProviderCapabilityMetricsService = createServiceStubs(['record']);
mockAiProviderCapabilityMetricsService.record.mockResolvedValue(undefined);
const mockOllamaVerificationCapabilityRuntimeInvalidationService = createServiceStubs([
  'invalidateFromGenerationError',
]);
mockOllamaVerificationCapabilityRuntimeInvalidationService.invalidateFromGenerationError
  .mockResolvedValue(false);

const mockProviderLock = createServiceStubs(['acquireLock', 'releaseLock', 'heartbeat'], {
  config: { heartbeatInterval: 5000 },
});
mockProviderLock.acquireLock.mockResolvedValue(undefined);

const mockAiPromptBuilder = createServiceStubs(['buildPrompt']);
mockAiPromptBuilder.buildPrompt.mockResolvedValue('SIGNAL_SECTIONS');

const mockAiResponseParser = createServiceStubs(['parse']);

const mockLibraryProfileService = createServiceStubs(['getProfileStats']);

const mockClassificationMetadataService = createServiceStubs(['enrichWithWebSearch']);
mockClassificationMetadataService.enrichWithWebSearch.mockResolvedValue(null);

const mockClassificationUtilsService = createServiceStubs(
  ['isAiTransientAvailabilityError', 'sleep', 'buildParseDiagnostics'],
  {
    isAiTransientAvailabilityError: jest.fn().mockReturnValue(false),
    sleep: jest.fn().mockResolvedValue(undefined),
    buildParseDiagnostics: jest.fn((p) => ({ ...p, _diagnostics: true })),
  }
);
const mockLoggerModule = createLoggerModuleMock();

jest.unstable_mockModule('../config/database.mjs', () => createNamedMockModule('pool', mockDb));

jest.unstable_mockModule('../services/ollama.mjs', () => createNamedMockModule('ollamaService', mockOllamaService));

jest.unstable_mockModule('../services/aiRouter.mjs', () => createNamedMockModule('aiRouterService', mockAiRouter));

jest.unstable_mockModule('../services/aiProviderCapabilityMetricsService.mjs', () => createNamedMockModule(
  'aiProviderCapabilityMetricsService',
  mockAiProviderCapabilityMetricsService,
));

jest.unstable_mockModule('../services/ollamaVerificationCapabilityRuntimeInvalidationService.mjs', () => createNamedMockModule(
  'ollamaVerificationCapabilityRuntimeInvalidationService',
  mockOllamaVerificationCapabilityRuntimeInvalidationService,
));

jest.unstable_mockModule('../services/providerLock.mjs', () => createNamedMockModule('providerLock', mockProviderLock));

jest.unstable_mockModule('../services/aiPromptBuilder.mjs', () => createNamedStubModule('aiPromptBuilder', mockAiPromptBuilder));

jest.unstable_mockModule('../services/aiResponseParser.mjs', () => createNamedStubModule('aiResponseParser', mockAiResponseParser));

jest.unstable_mockModule('../services/libraryProfileService.mjs', () => createNamedMockModule('libraryProfileService', mockLibraryProfileService));

jest.unstable_mockModule('../services/classificationMetadataService.mjs', () => createNamedMockModule('classificationMetadataService', mockClassificationMetadataService));
jest.unstable_mockModule('../services/classificationUtilsService.mjs', () => createMockModule(mockClassificationUtilsService));

jest.unstable_mockModule('../utils/logger.mjs', () => mockLoggerModule.module);

const { classificationAiService } = await import('../services/classificationAiService.mjs');
const db = mockDb;
const ollamaService = mockOllamaService;
const aiRouter = mockAiRouter;
const aiProviderCapabilityMetricsService = mockAiProviderCapabilityMetricsService;
const ollamaVerificationCapabilityRuntimeInvalidationService =
  mockOllamaVerificationCapabilityRuntimeInvalidationService;
const providerLock = mockProviderLock;
const aiPromptBuilder = mockAiPromptBuilder;
const aiResponseParser = mockAiResponseParser;
const libraryProfileService = mockLibraryProfileService;
const classificationMetadataService = mockClassificationMetadataService;
const classificationUtilsService = mockClassificationUtilsService;
const logger = mockLoggerModule.logger;

const baseMetadata = { title: 'Test Movie', tmdb_id: 111, year: 2024 };
const baseLibraries = [
  { id: 1, name: 'Movies', media_type: 'movie' },
  { id: 2, name: 'TV Shows', media_type: 'tv' },
];

const defaultProviderRow = {
  ollama_model: 'llama3.2',
  temperature: 0.3,
  ai_response_repair_enabled: true,
  classification_disallow_partial_stream_response: true,
};

const goodParseResult = {
  format: 'CONFIDENT',
  libraryId: 1,
  confidence: 85,
  method: 'ai',
  reason: 'genre match',
};

const fallbackParseResult = {
  format: 'fallback',
  parse_failure_reason: 'no_format_matched',
  method: 'fallback',
};

const contractViolationParseResult = {
  format: 'contract_violation',
  method: 'ai',
  policy_question: {
    meta: {
      violation_reason: 'no_format_matched',
    },
  },
};

const ollamaProvider = {
  type: 'ollama',
  config: { host: '192.168.50.95', model: 'llama3.2' },
};

const cloudProvider = {
  type: 'openai',
  config: { model: 'gpt-4o' },
};

const verificationSignalContext = {
  confidence: 90,
  suggestedLibrary: { id: 1, name: 'Movies' },
};

function candidateBoundVerificationOptions(overrides = {}) {
  return {
    mode: 'verify',
    verificationCandidate: { id: 1, name: 'Movies' },
    ...overrides,
  };
}

function setupHappyPath({
  providerRow = defaultProviderRow,
  provider = ollamaProvider,
  parseResult = goodParseResult,
  generatedResponse = 'CONFIDENT|1|85|genre match',
} = {}) {
  db.query.mockResolvedValueOnce({ rows: providerRow ? [providerRow] : [] });
  aiRouter.getProvider.mockResolvedValueOnce(provider);
  ollamaService.generateWithProgress.mockResolvedValueOnce(generatedResponse);
  aiResponseParser.parse.mockReturnValueOnce({ ...parseResult });
}

describe('normalizeAiResponseLine', () => {
  test('returns "" for null', () => {
    expect(classificationAiService.normalizeAiResponseLine(null)).toBe('');
  });

  test('returns "" for undefined', () => {
    expect(classificationAiService.normalizeAiResponseLine(undefined)).toBe('');
  });

  test('returns "" for non-string value', () => {
    expect(classificationAiService.normalizeAiResponseLine(42)).toBe('');
  });

  test('returns "" for empty string', () => {
    expect(classificationAiService.normalizeAiResponseLine('')).toBe('');
  });

  test('returns first non-empty line from a multi-line string', () => {
    expect(classificationAiService.normalizeAiResponseLine('CONFIDENT|1|85|match\nExtra line'))
      .toBe('CONFIDENT|1|85|match');
  });

  test('trims whitespace from lines', () => {
    expect(classificationAiService.normalizeAiResponseLine('  CONFIDENT|1|85|match  '))
      .toBe('CONFIDENT|1|85|match');
  });

  test('skips blank lines and returns first non-empty line', () => {
    expect(classificationAiService.normalizeAiResponseLine('\n\nCONFIDENT|1|85|match\nOther'))
      .toBe('CONFIDENT|1|85|match');
  });

  test('returns trimmed value when only whitespace lines exist', () => {
    expect(classificationAiService.normalizeAiResponseLine('   \n   \n   ')).toBe('');
  });

  test('returns single-line string as-is (after trim)', () => {
    expect(classificationAiService.normalizeAiResponseLine('CONFIRM|1|looks right'))
      .toBe('CONFIRM|1|looks right');
  });
});

describe('buildAiRepairPrompt', () => {
  const libraries = [
    { id: 1, name: 'Movies', media_type: 'movie' },
    { id: 2, name: 'TV Shows', media_type: 'tv' },
  ];
  const rawResponse = 'uhh I think it goes in movies?';

  test('includes CONFIDENT format for classify mode', () => {
    const prompt = classificationAiService.buildAiRepairPrompt({
      response: rawResponse, libraries, signalContext: null, mode: 'classify'
    });
    expect(prompt).toContain('CONFIDENT|<library_number>|<confidence_integer>|<brief_reason>');
  });

  test('includes CONFIRM format for verify mode', () => {
    const prompt = classificationAiService.buildAiRepairPrompt({
      response: rawResponse, libraries, signalContext: null, mode: 'verify'
    });
    expect(prompt).toContain('CONFIRM|<library_number>|<brief_verification_reason>');
  });

  test('does NOT include CONFIRM format for classify mode', () => {
    const prompt = classificationAiService.buildAiRepairPrompt({
      response: rawResponse, libraries, signalContext: null, mode: 'classify'
    });
    expect(prompt).not.toContain('CONFIRM|<library_number>');
  });

  test('does NOT include CONFIDENT format for verify mode', () => {
    const prompt = classificationAiService.buildAiRepairPrompt({
      response: rawResponse, libraries, signalContext: null, mode: 'verify'
    });
    expect(prompt).not.toContain('CONFIDENT|<library_number>');
  });

  test('lists libraries with 1-based index', () => {
    const prompt = classificationAiService.buildAiRepairPrompt({
      response: rawResponse, libraries, signalContext: null, mode: 'classify'
    });
    expect(prompt).toContain('1. Movies (movie)');
    expect(prompt).toContain('2. TV Shows (tv)');
  });

  test('includes the raw response in the prompt', () => {
    const prompt = classificationAiService.buildAiRepairPrompt({
      response: rawResponse, libraries, signalContext: null, mode: 'classify'
    });
    expect(prompt).toContain(rawResponse);
  });

  test('includes verify context when mode=verify and signalContext provided', () => {
    const signalContext = { confidence: 75, suggestedLibrary: { name: 'Movies' } };
    const prompt = classificationAiService.buildAiRepairPrompt({
      response: rawResponse, libraries, signalContext, mode: 'verify'
    });
    expect(prompt).toContain('Pre-calculated confidence: 75%');
    expect(prompt).toContain('Suggested library: Movies');
  });

  test('uses "unknown" for suggestedLibrary name when not set', () => {
    const signalContext = { confidence: 60 };
    const prompt = classificationAiService.buildAiRepairPrompt({
      response: rawResponse, libraries, signalContext, mode: 'verify'
    });
    expect(prompt).toContain('Suggested library: unknown');
  });

  test('omits verify context for classify mode even with signalContext', () => {
    const signalContext = { confidence: 75, suggestedLibrary: { name: 'Movies' } };
    const prompt = classificationAiService.buildAiRepairPrompt({
      response: rawResponse, libraries, signalContext, mode: 'classify'
    });
    expect(prompt).not.toContain('Pre-calculated confidence');
  });

  test('uses "unknown" for missing media_type', () => {
    const libsNoType = [{ id: 1, name: 'Movies' }];
    const prompt = classificationAiService.buildAiRepairPrompt({
      response: rawResponse, libraries: libsNoType, signalContext: null, mode: 'classify'
    });
    expect(prompt).toContain('1. Movies (unknown)');
  });

  test('includes CLARIFY format in both modes', () => {
    const classifyPrompt = classificationAiService.buildAiRepairPrompt({
      response: rawResponse, libraries, signalContext: null, mode: 'classify'
    });
    const verifyPrompt = classificationAiService.buildAiRepairPrompt({
      response: rawResponse, libraries, signalContext: null, mode: 'verify'
    });
    expect(classifyPrompt).toContain('CLARIFY|');
    expect(verifyPrompt).toContain('CLARIFY|');
  });
});

describe('attemptAiResponseRepair', () => {
  beforeEach(() => {
    ollamaService.generate.mockReset();
  });

  const libraries = baseLibraries;
  const response = 'garbled output here';

  test('calls ollamaService.generate with the repair prompt', async () => {
    ollamaService.generate.mockResolvedValueOnce('CONFIDENT|1|80|match');
    await classificationAiService.attemptAiResponseRepair({
      response, libraries, signalContext: null, mode: 'classify', model: 'llama3.2', temperature: 0.3
    });
    expect(ollamaService.generate).toHaveBeenCalledWith(
      expect.stringContaining('CONFIDENT|<library_number>'),
      'llama3.2',
      expect.any(Number)
    );
  });

  test('defaults model to "llama3.2" when not provided', async () => {
    ollamaService.generate.mockResolvedValueOnce('CONFIRM|1|match');
    await classificationAiService.attemptAiResponseRepair({
      response, libraries, signalContext: null, mode: 'verify', model: null, temperature: 0.1
    });
    expect(ollamaService.generate).toHaveBeenCalledWith(
      expect.any(String),
      'llama3.2',
      expect.any(Number)
    );
  });

  test('clamps temperature to max 0.2', async () => {
    ollamaService.generate.mockResolvedValueOnce('CONFIDENT|1|85|match');
    await classificationAiService.attemptAiResponseRepair({
      response, libraries, signalContext: null, mode: 'classify', model: 'llama3.2', temperature: 0.9
    });
    const [[, , temp]] = ollamaService.generate.mock.calls;
    expect(temp).toBe(0.2);
  });

  test('clamps temperature to min 0', async () => {
    ollamaService.generate.mockResolvedValueOnce('CONFIDENT|1|85|match');
    await classificationAiService.attemptAiResponseRepair({
      response, libraries, signalContext: null, mode: 'classify', model: 'llama3.2', temperature: -1
    });
    const [[, , temp]] = ollamaService.generate.mock.calls;
    expect(temp).toBe(0);
  });

  test('uses 0.1 as default temperature when non-finite given', async () => {
    ollamaService.generate.mockResolvedValueOnce('CONFIDENT|1|85|match');
    await classificationAiService.attemptAiResponseRepair({
      response, libraries, signalContext: null, mode: 'classify', model: 'llama3.2', temperature: 'bad'
    });
    const [[, , temp]] = ollamaService.generate.mock.calls;
    expect(temp).toBe(0.1);
  });

  test('returns normalised single-line response', async () => {
    ollamaService.generate.mockResolvedValueOnce('CONFIDENT|1|85|match\nExtra junk');
    const result = await classificationAiService.attemptAiResponseRepair({
      response, libraries, signalContext: null, mode: 'classify', model: 'llama3.2', temperature: 0.1
    });
    expect(result).toBe('CONFIDENT|1|85|match');
  });

  test('returns "" when ollamaService.generate returns null', async () => {
    ollamaService.generate.mockResolvedValueOnce(null);
    const result = await classificationAiService.attemptAiResponseRepair({
      response, libraries, signalContext: null, mode: 'classify', model: 'llama3.2', temperature: 0.1
    });
    expect(result).toBe('');
  });

  test('propagates errors from ollamaService.generate', async () => {
    ollamaService.generate.mockRejectedValueOnce(new Error('Ollama down'));
    await expect(
      classificationAiService.attemptAiResponseRepair({
        response, libraries, signalContext: null, mode: 'classify', model: 'llama3.2', temperature: 0.1
      })
    ).rejects.toThrow('Ollama down');
  });
});

describe('aiClassify', () => {
  beforeEach(() => {
    mockProviderAdmission.admit.mockReset().mockResolvedValue(null);
    mockProviderAdmission.failed.mockReset().mockResolvedValue(false);
    mockProviderAdmission.succeeded.mockReset().mockResolvedValue(undefined);
    db.query.mockReset();
    ollamaService.generate.mockReset();
    ollamaService.generateWithProgress.mockReset();
    ollamaService.setGenerationStatus.mockReset();
    ollamaService.updateTokenCount.mockReset();
    aiRouter.getProvider.mockReset();
    aiRouter.classify.mockReset();
    aiRouter.clearCache.mockReset();
    aiProviderCapabilityMetricsService.record.mockReset().mockResolvedValue(undefined);
    ollamaVerificationCapabilityRuntimeInvalidationService.invalidateFromGenerationError
      .mockReset().mockResolvedValue(false);
    providerLock.acquireLock.mockReset().mockResolvedValue(undefined);
    providerLock.releaseLock.mockReset();
    providerLock.heartbeat.mockReset();
    aiPromptBuilder.buildPrompt.mockReset().mockResolvedValue('SIGNAL_SECTIONS');
    aiResponseParser.parse.mockReset();
    classificationMetadataService.enrichWithWebSearch.mockReset().mockResolvedValue(null);
    classificationUtilsService.isAiTransientAvailabilityError.mockReset().mockReturnValue(false);
    classificationUtilsService.sleep.mockReset().mockResolvedValue(undefined);
    classificationUtilsService.buildParseDiagnostics.mockReset().mockImplementation((p) => ({ ...p, _diagnostics: true }));
    libraryProfileService.getProfileStats.mockReset();
    logger.warn.mockReset();
  });

  test('throws when no provider is available', async () => {
    db.query.mockResolvedValueOnce({ rows: [defaultProviderRow] });
    aiRouter.getProvider.mockResolvedValueOnce(null);
    await expect(
      classificationAiService.aiClassify(baseMetadata, baseLibraries)
    ).rejects.toThrow('AI is not available');
  });

  test('waits before enrichment, locks and generation when the provider circuit is open', async () => {
    setupHappyPath({ generatedResponse: 'CONFIDENT|1|85|match' });
    const deferred = new Error('synthetic provider wait');
    mockProviderAdmission.admit.mockRejectedValue(deferred);
    await expect(classificationAiService.aiClassify(baseMetadata, baseLibraries)).rejects.toBe(deferred);
    expect(classificationMetadataService.enrichWithWebSearch).not.toHaveBeenCalled();
    expect(providerLock.acquireLock).not.toHaveBeenCalled();
    expect(ollamaService.generateWithProgress).not.toHaveBeenCalled();
    expect(aiRouter.classify).not.toHaveBeenCalled();
  });

  test('reports a shared outage once instead of immediately retrying the same provider', async () => {
    setupHappyPath({ generatedResponse: 'CONFIDENT|1|85|match' });
    const ticket = { key: 'synthetic', epoch: 1 };
    const failure = Object.assign(new Error('synthetic outage'), { code: 'ECONNREFUSED' });
    mockProviderAdmission.admit.mockResolvedValue(ticket);
    mockProviderAdmission.failed.mockResolvedValue(true);
    ollamaService.generateWithProgress.mockReset().mockRejectedValue(failure);
    classificationUtilsService.isAiTransientAvailabilityError.mockReturnValue(true);
    await expect(classificationAiService.aiClassify(baseMetadata, baseLibraries)).rejects.toBe(failure);
    expect(ollamaService.generateWithProgress).toHaveBeenCalledTimes(1);
    expect(mockProviderAdmission.failed).toHaveBeenCalledWith(ticket, failure);
    expect(providerLock.releaseLock).toHaveBeenCalled();
    expect(classificationUtilsService.sleep).not.toHaveBeenCalled();
  });

  test('reports actual generation success independently of semantic confidence', async () => {
    setupHappyPath({ generatedResponse: 'CONFIDENT|1|85|match' });
    const ticket = { key: 'synthetic', epoch: 1 };
    mockProviderAdmission.admit.mockResolvedValue(ticket);
    await classificationAiService.aiClassify(baseMetadata, baseLibraries);
    expect(mockProviderAdmission.succeeded).toHaveBeenCalledWith(ticket);
  });

  test('normalizes every provider output and records a safe authority view', async () => {
    setupHappyPath({
      generatedResponse: '<think>hidden reasoning</think>\nCONFIDENT|1|85|genre match',
    });

    const result = await classificationAiService.aiClassify(baseMetadata, baseLibraries);

    expect(aiResponseParser.parse).toHaveBeenCalledWith(
      'CONFIDENT|1|85|genre match',
      expect.any(Object),
      expect.any(Object),
    );
    expect(result.ai_authority).toEqual(expect.objectContaining({
      effectiveMode: 'proposal',
      sideEffects: expect.objectContaining({
        canRoute: false,
        canLearn: false,
        canMutatePolicy: false,
      }),
    }));
    expect(aiProviderCapabilityMetricsService.record).toHaveBeenCalledWith(expect.objectContaining({
      thinkingTraceDetected: true,
      parseResult: result,
    }));
  });

  test('uses "classify" mode when no signalContext', async () => {
    setupHappyPath();
    await classificationAiService.aiClassify(baseMetadata, baseLibraries, null, {});
    const [[promptArg]] = aiResponseParser.parse.mock.calls;
    expect(promptArg).not.toContain('VERIFY');
    expect(aiPromptBuilder.buildPrompt).toHaveBeenCalledWith(
      expect.any(Object),
      { mode: 'classify' }
    );
  });

  test('does not infer verification mode from signal context', async () => {
    db.query.mockResolvedValueOnce({ rows: [defaultProviderRow] });
    aiRouter.getProvider.mockResolvedValueOnce(ollamaProvider);
    ollamaService.generateWithProgress.mockResolvedValueOnce('CONFIDENT|1|80|looks right');
    aiResponseParser.parse.mockReturnValueOnce({ ...goodParseResult, format: 'CONFIDENT' });
    const signalContext = { confidence: 90, suggestedLibrary: { id: 1, name: 'Movies' } };
    await classificationAiService.aiClassify(baseMetadata, baseLibraries, signalContext, {});
    expect(aiPromptBuilder.buildPrompt).toHaveBeenCalledWith(
      expect.any(Object),
      { mode: 'classify' }
    );
    expect(aiRouter.getProvider).toHaveBeenCalledWith('classification', {
      authorityMode: 'proposal',
      configuration: defaultProviderRow,
    });
  });

  describe('detected categories in prompts', () => {
    const detected = { ...baseMetadata, contentAnalysis: { analyzed: true, status: 'detected',
      detections: [{ type: 'documentary', strength: 'strong', evidence: [{ kind: 'genre', value: 'documentary' }] }] } };
    const settingsRow = value => ({ rows: [{ key: 'content_categories_in_ai_prompts', value }] });
    const includedIn = async (metadata, mode) => {
      await classificationAiService.aiClassify(metadata, baseLibraries, null, { mode });
      return aiPromptBuilder.buildPrompt.mock.calls.at(-1)[0].includeContentCategories;
    };

    test.each(['classify', 'adjudicate'])('are off by default and follow the setting in %s mode', async mode => {
      for (const [answer, expected] of [[{ rows: [] }, false], [settingsRow('false'), false], [settingsRow('yes'), false], [settingsRow('true'), true]]) {
        setupHappyPath();
        db.query.mockResolvedValueOnce(answer);
        expect(await includedIn(detected, mode)).toBe(expected);
      }
    });

    test('stay out when the setting cannot be read', async () => {
      setupHappyPath();
      db.query.mockRejectedValueOnce(new Error('synthetic outage'));
      expect(await includedIn(detected, 'classify')).toBe(false);
      expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('left out'), { error: 'synthetic outage' });
    });

    test('need no settings read for a title without one', async () => {
      setupHappyPath();
      expect(await includedIn({ ...baseMetadata, contentAnalysis: { analyzed: false, status: 'error', error: 'x' } }, 'classify')).toBe(false);
      expect(db.query).toHaveBeenCalledTimes(1);
    });
  });

  test('does not invoke an unadmitted provider for verification', async () => {
    db.query.mockResolvedValueOnce({ rows: [defaultProviderRow] });
    aiRouter.getProvider.mockResolvedValueOnce(ollamaProvider);

    const result = await classificationAiService.aiClassify(
      baseMetadata,
      baseLibraries,
      verificationSignalContext,
      candidateBoundVerificationOptions(),
    );

    expect(aiRouter.getProvider).toHaveBeenCalledWith('classification', {
      authorityMode: 'verification',
      configuration: defaultProviderRow,
    });
    expect(aiPromptBuilder.buildPrompt).not.toHaveBeenCalled();
    expect(ollamaService.generateWithProgress).not.toHaveBeenCalled();
    expect(aiRouter.classify).not.toHaveBeenCalled();
    expect(result.candidate_bound_verification).toEqual({
      version: 'classification.candidate_bound_verification.v1',
      status_id: 'provider_capability_unavailable',
    });
  });

  test('uses an explicit caller-selected mode', async () => {
    db.query.mockResolvedValueOnce({ rows: [defaultProviderRow] });
    aiRouter.getProvider.mockResolvedValueOnce(ollamaProvider);
    ollamaService.generateWithProgress.mockResolvedValueOnce('CONFIDENT|1|80|match');
    aiResponseParser.parse.mockReturnValueOnce({ ...goodParseResult });
    const signalContext = { confidence: 90 };
    await classificationAiService.aiClassify(baseMetadata, baseLibraries, signalContext, { mode: 'classify' });
    expect(aiPromptBuilder.buildPrompt).toHaveBeenCalledWith(
      expect.any(Object),
      { mode: 'classify' }
    );
  });

  test('uses aggregate-only evidence and a proposal-only schema for remote adjudication', async () => {
    db.query.mockResolvedValueOnce({ rows: [defaultProviderRow] });
    aiRouter.getProvider.mockResolvedValueOnce(cloudProvider);
    aiRouter.classify.mockResolvedValueOnce('{"decision":"PROPOSE","library_number":1}');
    aiResponseParser.parse.mockReturnValueOnce({ ...goodParseResult });

    await classificationAiService.aiClassify(
      baseMetadata,
      baseLibraries,
      { confidence: 71, suggestedLibrary: baseLibraries[0] },
      {
        mode: 'adjudicate',
        ragContext: { similarItems: [{ title: 'Existing Movie', library_id: 1, similarity: 0.91 }] },
        candidateAdjudicationEvidence: {
          version: 'policy.candidate_adjudication.v1',
          candidates: [
            {
              libraryNumber: 1,
              libraryName: 'Movies',
              mediaType: 'movie',
              policyScore: 71,
              profile: { available: true, itemCountBand: '100-499', topGenres: [{ label: 'Drama', percentage: 55 }] },
              rag: { matchCount: 1, topSimilarity: 91, titles: ['Existing Movie'] },
              currentLibrary: {
                statusId: 'available',
                matchCount: 1,
                directMatch: true,
                topMatchKind: 'identifier',
                topRelevance: 100,
                items: [{ title: 'Current Catalog Movie', year: 2026, matchKind: 'identifier', relevance: 100 }],
              },
            },
            {
              libraryNumber: 2,
              libraryName: 'TV Shows',
              mediaType: 'tv',
              policyScore: 69,
              profile: { available: false, itemCountBand: 'empty_or_unavailable' },
              rag: { matchCount: 0, titles: [] },
            },
          ],
        },
      },
    );

    const [promptContext, modeOptions] = aiPromptBuilder.buildPrompt.mock.calls[0];
    expect(modeOptions).toEqual({ mode: 'adjudicate' });
    expect(promptContext.ragContext).toBeNull();
    expect(JSON.stringify(promptContext.candidateAdjudicationEvidence)).not.toContain('Existing Movie');
    expect(JSON.stringify(promptContext.candidateAdjudicationEvidence)).not.toContain('Current Catalog Movie');
    expect(JSON.stringify(promptContext.candidateAdjudicationEvidence)).not.toContain('Drama');
    expect(libraryProfileService.getProfileStats).not.toHaveBeenCalled();
    expect(aiRouter.classify).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
      requestType: 'classification_adjudication',
      format: expect.objectContaining({
        properties: expect.objectContaining({
          decision: expect.objectContaining({ enum: ['PROPOSE', 'ABSTAIN'] }),
          library_number: expect.objectContaining({ anyOf: [
            { type: 'integer', minimum: 1, maximum: baseLibraries.length }, { type: 'null' },
          ] }),
        }),
      }),
    }));
  });

  test('keeps bounded detail for adjudication at the configured private Ollama endpoint', async () => {
    db.query.mockResolvedValueOnce({ rows: [defaultProviderRow] });
    aiRouter.getProvider.mockResolvedValueOnce(ollamaProvider);
    ollamaService.generateWithProgress.mockResolvedValueOnce('{"decision":"PROPOSE","library_number":1}');
    aiResponseParser.parse.mockReturnValueOnce({ ...goodParseResult });

    await classificationAiService.aiClassify(
      baseMetadata,
      baseLibraries,
      { confidence: 71, suggestedLibrary: baseLibraries[0] },
      {
        mode: 'adjudicate',
        candidateAdjudicationEvidence: {
          version: 'policy.candidate_adjudication.v1',
          candidates: [{
            libraryNumber: 1,
            libraryName: 'Movies',
            mediaType: 'movie',
            policyScore: 71,
            profile: {
              available: true,
              itemCountBand: '100-499',
              topGenres: [{ label: 'Drama', percentage: 55 }],
            },
            rag: { matchCount: 1, topSimilarity: 91, titles: ['Existing Movie'] },
            currentLibrary: {
              statusId: 'available',
              matchCount: 1,
              directMatch: true,
              topMatchKind: 'identifier',
              topRelevance: 100,
              items: [{ title: 'Current Catalog Movie', year: 2026, matchKind: 'identifier', relevance: 100 }],
            },
          }],
        },
      },
    );

    const [promptContext] = aiPromptBuilder.buildPrompt.mock.calls[0];
    expect(JSON.stringify(promptContext.candidateAdjudicationEvidence)).toContain('Existing Movie');
    expect(JSON.stringify(promptContext.candidateAdjudicationEvidence)).toContain('Current Catalog Movie');
    expect(JSON.stringify(promptContext.candidateAdjudicationEvidence)).toContain('Drama');
  });

  test('uses default model+temperature when ai_provider_config has no row', async () => {
    db.query.mockResolvedValueOnce({ rows: [] });
    aiRouter.getProvider.mockResolvedValueOnce(ollamaProvider);
    ollamaService.generateWithProgress.mockResolvedValueOnce('CONFIDENT|1|80|match');
    aiResponseParser.parse.mockReturnValueOnce({ ...goodParseResult });
    await classificationAiService.aiClassify(baseMetadata, baseLibraries);
    expect(ollamaService.generateWithProgress).toHaveBeenCalled();
  });

  test('provider model overrides config model for generation', async () => {
    const providerRow = { ...defaultProviderRow, ollama_model: 'mistral' };
    db.query.mockResolvedValueOnce({ rows: [providerRow] });
    aiRouter.getProvider.mockResolvedValueOnce({ type: 'ollama', config: { model: 'llama3.3' } });
    ollamaService.generateWithProgress.mockResolvedValueOnce('CONFIDENT|1|80|match');
    aiResponseParser.parse.mockReturnValueOnce({ ...goodParseResult });
    await classificationAiService.aiClassify(baseMetadata, baseLibraries);
    const [[, modelArg]] = ollamaService.generateWithProgress.mock.calls;
    expect(modelArg).toBe('llama3.3');
  });

  test('reasoning model (qwen3.5) bypasses structured grammar and gets larger stall budget', async () => {
    db.query.mockResolvedValueOnce({ rows: [defaultProviderRow] });
    aiRouter.getProvider.mockResolvedValueOnce({ type: 'ollama', config: { model: 'qwen3.5:4b' } });
    ollamaService.generateWithProgress.mockResolvedValueOnce('CONFIDENT|1|80|match');
    aiResponseParser.parse.mockReturnValueOnce({ ...goodParseResult });
    await classificationAiService.aiClassify(baseMetadata, baseLibraries);
    const [[, , , , , options]] = ollamaService.generateWithProgress.mock.calls;
    expect(options.format).toBeUndefined();
    expect(options.initialTimeout).toBe(240000);
    expect(options.heartbeatTimeout).toBe(90000);
    expect(options.hardTimeout).toBe(600000);
  });

  test('non-reasoning model keeps structured grammar and default stall budget', async () => {
    db.query.mockResolvedValueOnce({ rows: [defaultProviderRow] });
    aiRouter.getProvider.mockResolvedValueOnce({ type: 'ollama', config: { model: 'gemma3:12b' } });
    ollamaService.generateWithProgress.mockResolvedValueOnce('CONFIDENT|1|80|match');
    aiResponseParser.parse.mockReturnValueOnce({ ...goodParseResult });
    await classificationAiService.aiClassify(baseMetadata, baseLibraries);
    const [[, , , , , options]] = ollamaService.generateWithProgress.mock.calls;
    expect(options.format).toBeDefined();
    expect(options.initialTimeout).toBeUndefined();
    expect(options.heartbeatTimeout).toBeUndefined();
    expect(options.hardTimeout).toBeUndefined();
  });

  test('includes web search results in prompt when enrichWithWebSearch returns data', async () => {
    db.query.mockResolvedValueOnce({ rows: [defaultProviderRow] });
    aiRouter.getProvider.mockResolvedValueOnce(ollamaProvider);
    classificationMetadataService.enrichWithWebSearch.mockResolvedValueOnce({
      imdb: {
        provider: 'brave',
        query: 'Test Movie IMDb',
        results: [{ title: 'IMDb', url: 'https://www.imdb.com/title/tt1/', snippet: 'IMDb data', rank: 1 }],
      },
      advisory: {
        provider: 'brave',
        query: 'Test Movie parents guide',
        results: [{ title: 'Guide', url: 'https://www.imdb.com/title/tt1/parentalguide', snippet: 'Advisory data', rank: 1 }],
      },
      anime: {
        provider: 'serper',
        query: 'Test Movie anime',
        results: [{ title: 'Anime', url: 'https://anilist.co/anime/1', snippet: 'Anime data', rank: 1 }],
      },
    });
    ollamaService.generateWithProgress.mockResolvedValueOnce('CONFIDENT|1|80|match');
    aiResponseParser.parse.mockReturnValueOnce({ ...goodParseResult });
    await classificationAiService.aiClassify(baseMetadata, baseLibraries);
    const [[promptArg]] = ollamaService.generateWithProgress.mock.calls;
    expect(promptArg).toContain('ADDITIONAL WEB RESEARCH');
    expect(promptArg).toContain('Web Search Results (brave):');
    expect(promptArg).toContain('Web Search Results (serper):');
  });

  test('skips web research section when enrichWithWebSearch returns null', async () => {
    setupHappyPath();
    await classificationAiService.aiClassify(baseMetadata, baseLibraries);
    const [[promptArg]] = ollamaService.generateWithProgress.mock.calls;
    expect(promptArg).not.toContain('ADDITIONAL WEB RESEARCH');
  });

  test('includes only imdb section when only imdb data available', async () => {
    db.query.mockResolvedValueOnce({ rows: [defaultProviderRow] });
    aiRouter.getProvider.mockResolvedValueOnce(ollamaProvider);
    classificationMetadataService.enrichWithWebSearch.mockResolvedValueOnce({
      imdb: {
        provider: 'tavily',
        query: 'Test Movie IMDb',
        results: [{ title: 'IMDb', url: 'https://www.imdb.com/title/tt1/', snippet: 'IMDb data', rank: 1 }],
      },
    });
    ollamaService.generateWithProgress.mockResolvedValueOnce('CONFIDENT|1|80|match');
    aiResponseParser.parse.mockReturnValueOnce({ ...goodParseResult });
    await classificationAiService.aiClassify(baseMetadata, baseLibraries);
    const [[promptArg]] = ollamaService.generateWithProgress.mock.calls;
    expect(promptArg).toContain('Web Search Results (tavily):');
  });

  test('loads library profile when signalContext.suggestedLibrary set', async () => {
    db.query.mockResolvedValueOnce({ rows: [defaultProviderRow] });
    aiRouter.getProvider.mockResolvedValueOnce(ollamaProvider);
    libraryProfileService.getProfileStats.mockResolvedValueOnce({ totalItems: 50, topGenres: ['action'] });
    ollamaService.generateWithProgress.mockResolvedValueOnce('CONFIRM|1|match');
    aiResponseParser.parse.mockReturnValueOnce({ ...goodParseResult, format: 'CONFIRM' });
    const signalContext = { confidence: 90, suggestedLibrary: { id: 1, name: 'Movies' } };
    await classificationAiService.aiClassify(baseMetadata, baseLibraries, signalContext, {});
    expect(libraryProfileService.getProfileStats).toHaveBeenCalledWith(1);
  });

  test('skips library profile when totalItems is 0', async () => {
    db.query.mockResolvedValueOnce({ rows: [defaultProviderRow] });
    aiRouter.getProvider.mockResolvedValueOnce(ollamaProvider);
    libraryProfileService.getProfileStats.mockResolvedValueOnce({ totalItems: 0 });
    ollamaService.generateWithProgress.mockResolvedValueOnce('CONFIRM|1|match');
    aiResponseParser.parse.mockReturnValueOnce({ ...goodParseResult, format: 'CONFIRM' });
    const signalContext = { confidence: 90, suggestedLibrary: { id: 1, name: 'Movies' } };
    await classificationAiService.aiClassify(baseMetadata, baseLibraries, signalContext, {});
    expect(libraryProfileService.getProfileStats).toHaveBeenCalled();
  });

  test('swallows library profile load error and continues', async () => {
    db.query.mockResolvedValueOnce({ rows: [defaultProviderRow] });
    aiRouter.getProvider.mockResolvedValueOnce(ollamaProvider);
    libraryProfileService.getProfileStats.mockRejectedValueOnce(new Error('DB error'));
    ollamaService.generateWithProgress.mockResolvedValueOnce('CONFIRM|1|match');
    aiResponseParser.parse.mockReturnValueOnce({ ...goodParseResult, format: 'CONFIRM' });
    const signalContext = { confidence: 90, suggestedLibrary: { id: 1, name: 'Movies' } };
    const result = await classificationAiService.aiClassify(baseMetadata, baseLibraries, signalContext, {});
    expect(result.format).toBe('CONFIRM');
  });

  test('acquires and releases the provider lock', async () => {
    setupHappyPath();
    await classificationAiService.aiClassify(baseMetadata, baseLibraries);
    expect(providerLock.acquireLock).toHaveBeenCalledWith('classification', 'high');
    expect(providerLock.releaseLock).toHaveBeenCalledWith('classification');
  });

  test('releases lock even when generation throws', async () => {
    db.query.mockResolvedValueOnce({ rows: [defaultProviderRow] });
    aiRouter.getProvider.mockResolvedValueOnce(ollamaProvider);
    ollamaService.generateWithProgress.mockRejectedValueOnce(new Error('GPU OOM'));
    ollamaService.setGenerationStatus.mockImplementation(() => {});
    await expect(classificationAiService.aiClassify(baseMetadata, baseLibraries)).rejects.toThrow('GPU OOM');
    expect(providerLock.releaseLock).toHaveBeenCalledWith('classification');
  });

  test('invalidates only the matching tested Ollama capability after a digest mismatch', async () => {
    const verificationProvider = {
      type: 'ollama',
      config: {
        model: 'gemma4:e4b',
        verificationModelDigest: 'a'.repeat(64),
        verificationConfigurationRevision: 4,
        verificationConfigurationFingerprint: 'b'.repeat(64),
      },
      authority: buildAiProviderAuthorityProfile({
        providerId: 'ollama',
        model: 'gemma4:e4b',
        requestedMode: 'verification',
        ollamaVerificationCapability: {
          providerId: 'ollama',
          model: 'gemma4:e4b',
          verified: true,
          modelDigest: 'a'.repeat(64),
        },
      }),
    };
    const mismatch = Object.assign(new Error('The configured Ollama model changed after its verification test.'), {
      code: 'MODEL_DIGEST_MISMATCH',
    });

    db.query.mockResolvedValueOnce({ rows: [defaultProviderRow] });
    aiRouter.getProvider.mockResolvedValueOnce(verificationProvider);
    ollamaService.generateWithProgress.mockRejectedValueOnce(mismatch);
    ollamaVerificationCapabilityRuntimeInvalidationService.invalidateFromGenerationError
      .mockResolvedValueOnce(true);

    await expect(classificationAiService.aiClassify(
      baseMetadata,
      baseLibraries,
      verificationSignalContext,
      candidateBoundVerificationOptions(),
    )).rejects.toThrow('changed after its verification test');

    expect(ollamaVerificationCapabilityRuntimeInvalidationService.invalidateFromGenerationError)
      .toHaveBeenCalledWith({
        provider: verificationProvider,
        authority: verificationProvider.authority,
        generationError: mismatch,
      });
    expect(aiRouter.clearCache).toHaveBeenCalledTimes(1);
    expect(aiProviderCapabilityMetricsService.record).toHaveBeenCalledWith(expect.objectContaining({
      authority: verificationProvider.authority,
      generationError: mismatch,
    }));
  });

  test('uses generateWithProgress for ollama provider', async () => {
    setupHappyPath({ provider: ollamaProvider });
    await classificationAiService.aiClassify(baseMetadata, baseLibraries);
    expect(ollamaService.generateWithProgress).toHaveBeenCalled();
    expect(aiRouter.classify).not.toHaveBeenCalled();
  });

  test('uses aiRouter.classify for cloud provider', async () => {
    db.query.mockResolvedValueOnce({ rows: [defaultProviderRow] });
    aiRouter.getProvider.mockResolvedValueOnce(cloudProvider);
    aiRouter.classify.mockResolvedValueOnce('CONFIDENT|1|80|match');
    aiResponseParser.parse.mockReturnValueOnce({ ...goodParseResult });
    await classificationAiService.aiClassify(baseMetadata, baseLibraries);
    expect(aiRouter.classify).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ taskType: 'classification', requestType: 'classification' })
    );
    expect(ollamaService.generateWithProgress).not.toHaveBeenCalled();
  });

  test('cloud provider requestType is "classification_verify" in verify mode', async () => {
    db.query.mockResolvedValueOnce({ rows: [defaultProviderRow] });
    aiRouter.getProvider.mockResolvedValueOnce(cloudProvider);
    aiRouter.classify.mockResolvedValueOnce('CONFIRM|1|ok');
    aiResponseParser.parse.mockReturnValueOnce({ ...goodParseResult, format: 'CONFIRM' });
    libraryProfileService.getProfileStats.mockResolvedValueOnce({ totalItems: 0 });
    await classificationAiService.aiClassify(
      baseMetadata,
      baseLibraries,
      verificationSignalContext,
      candidateBoundVerificationOptions(),
    );
    expect(aiRouter.classify).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        requestType: 'classification_verify',
        requireAuthorityMode: true,
        format: expect.objectContaining({
          properties: expect.objectContaining({
            decision: expect.objectContaining({ enum: ['CONFIRM', 'ABSTAIN'] }),
          }),
        }),
      })
    );
    expect(aiPromptBuilder.buildPrompt).toHaveBeenCalledWith(
      expect.objectContaining({
        ragContext: null,
        verificationContract: expect.objectContaining({
          valid: true,
          candidate: expect.objectContaining({ libraryId: 1, libraryName: 'Movies' }),
        }),
      }),
      { mode: 'verify' },
    );
  });

  test('does not repair malformed candidate-bound verification output', async () => {
    db.query.mockResolvedValueOnce({ rows: [defaultProviderRow] });
    aiRouter.getProvider.mockResolvedValueOnce(cloudProvider);
    aiRouter.classify.mockResolvedValueOnce('not valid verification JSON');
    aiResponseParser.parse.mockReturnValueOnce({
      format: 'verify_advisory',
      library: baseLibraries[0],
      candidate_bound_verification: {
        version: 'classification.candidate_bound_verification.v1',
        status_id: 'contract_violation',
      },
    });

    const result = await classificationAiService.aiClassify(
      baseMetadata,
      baseLibraries,
      verificationSignalContext,
      candidateBoundVerificationOptions(),
    );

    expect(result.parse_diagnostics).toMatchObject({ attemptCount: 1, repairAttempted: false });
    expect(ollamaService.generate).not.toHaveBeenCalled();
  });

  test('retries once on transient stream error then succeeds', async () => {
    db.query.mockResolvedValueOnce({ rows: [defaultProviderRow] });
    aiRouter.getProvider.mockResolvedValueOnce(ollamaProvider);
    classificationUtilsService.isAiTransientAvailabilityError.mockReturnValueOnce(true);
    ollamaService.generateWithProgress
      .mockRejectedValueOnce(Object.assign(new Error('ECONNRESET'), { code: 'ECONNRESET' }))
      .mockResolvedValueOnce('CONFIDENT|1|80|match');
    aiResponseParser.parse.mockReturnValueOnce({ ...goodParseResult });
    const result = await classificationAiService.aiClassify(baseMetadata, baseLibraries);
    expect(result.format).toBe('CONFIDENT');
    expect(ollamaService.generateWithProgress).toHaveBeenCalledTimes(2);
    expect(classificationUtilsService.sleep).toHaveBeenCalled();
  });

  test('throws on second transient stream error (maxAttempts=2)', async () => {
    db.query.mockResolvedValueOnce({ rows: [defaultProviderRow] });
    aiRouter.getProvider.mockResolvedValueOnce(ollamaProvider);
    classificationUtilsService.isAiTransientAvailabilityError
      .mockReturnValueOnce(true)
      .mockReturnValueOnce(true);
    const err = Object.assign(new Error('ECONNRESET'), { code: 'ECONNRESET' });
    ollamaService.generateWithProgress.mockRejectedValue(err);
    await expect(classificationAiService.aiClassify(baseMetadata, baseLibraries)).rejects.toThrow('ECONNRESET');
    expect(ollamaService.generateWithProgress).toHaveBeenCalledTimes(2);
  });

  test('throws immediately on non-transient stream error', async () => {
    db.query.mockResolvedValueOnce({ rows: [defaultProviderRow] });
    aiRouter.getProvider.mockResolvedValueOnce(ollamaProvider);
    classificationUtilsService.isAiTransientAvailabilityError.mockReturnValueOnce(false);
    ollamaService.generateWithProgress.mockRejectedValueOnce(new Error('Fatal GPU error'));
    await expect(classificationAiService.aiClassify(baseMetadata, baseLibraries)).rejects.toThrow('Fatal GPU error');
    expect(ollamaService.generateWithProgress).toHaveBeenCalledTimes(1);
  });

  test('returns parse result with diagnostics when first parse succeeds', async () => {
    setupHappyPath({ parseResult: goodParseResult });
    const result = await classificationAiService.aiClassify(baseMetadata, baseLibraries);
    expect(result.format).toBe('CONFIDENT');
    expect(result.parse_diagnostics).toMatchObject({ mode: 'classify', attemptCount: 1 });
    expect(result.parse_diagnostics._diagnostics).toBe(true);
  });

  test('adjudication diagnostics omit private inventory text and never request a model repair', async () => {
    db.query.mockResolvedValueOnce({ rows: [defaultProviderRow] });
    aiRouter.getProvider.mockResolvedValueOnce(ollamaProvider);
    ollamaService.generateWithProgress.mockResolvedValueOnce('PRIVATE inventory synopsis');
    aiResponseParser.parse.mockReturnValue({ ...fallbackParseResult });
    ollamaService.generate.mockResolvedValueOnce('PRIVATE repaired inventory synopsis');
    const result = await classificationAiService.aiClassify(baseMetadata, baseLibraries, {}, { mode: 'adjudicate' });
    expect(JSON.stringify(result.parse_diagnostics)).not.toContain('PRIVATE');
    expect(JSON.stringify(aiProviderCapabilityMetricsService.record.mock.calls)).not.toContain('PRIVATE');
    expect(JSON.stringify(mockLoggerModule.logger.warn.mock.calls)).not.toContain('PRIVATE');
    expect(ollamaService.generate).not.toHaveBeenCalled();
    expect(result.parse_diagnostics.attemptCount).toBe(1);
  });

  test('adjudication passes raw output to validation without salvaging JSON inside prose', async () => {
    db.query.mockResolvedValueOnce({ rows: [defaultProviderRow] });
    aiRouter.getProvider.mockResolvedValueOnce(ollamaProvider);
    const raw = 'PRIVATE prose\n```json\n{"decision":"PROPOSE","library_number":1}\n```';
    ollamaService.generateWithProgress.mockResolvedValueOnce(raw);
    aiResponseParser.parse.mockReturnValueOnce({ ...fallbackParseResult, format: 'contract_violation' });
    await classificationAiService.aiClassify(baseMetadata, baseLibraries, {}, { mode: 'adjudicate' });
    expect(aiResponseParser.parse.mock.calls[0][0]).toBe(raw);
    expect(ollamaService.generate).not.toHaveBeenCalled();
  });

  test.each([undefined, [], [baseLibraries[0]], [...baseLibraries, ...baseLibraries]])('invalid adjudication candidate count fails before generation: %j', async libraries => {
    await expect(classificationAiService.aiClassify(baseMetadata, libraries, {}, { mode: 'adjudicate' }))
      .rejects.toThrow('adjudication_candidate_count_invalid');
    expect(ollamaService.generateWithProgress).not.toHaveBeenCalled();
    expect(aiRouter.classify).not.toHaveBeenCalled();
  });

  test('does NOT call attemptAiResponseRepair when first parse succeeds', async () => {
    setupHappyPath({ parseResult: goodParseResult });
    await classificationAiService.aiClassify(baseMetadata, baseLibraries);
    expect(ollamaService.generate).not.toHaveBeenCalled();
  });

  test('calls repair when first parse is fallback and repair enabled', async () => {
    db.query.mockResolvedValueOnce({ rows: [defaultProviderRow] });
    aiRouter.getProvider.mockResolvedValueOnce(ollamaProvider);
    ollamaService.generateWithProgress.mockResolvedValueOnce('garbled response');
    aiResponseParser.parse
      .mockReturnValueOnce({ ...fallbackParseResult })
      .mockReturnValueOnce({ ...goodParseResult });
    ollamaService.generate.mockResolvedValueOnce('CONFIDENT|1|85|match');
    const result = await classificationAiService.aiClassify(baseMetadata, baseLibraries);
    expect(result.format).toBe('CONFIDENT');
    expect(result.parse_diagnostics).toMatchObject({ repairSucceeded: true, attemptCount: 2 });
  });

  test('downgrades a cloud classification response repaired by Ollama and records both executions', async () => {
    db.query.mockResolvedValueOnce({ rows: [defaultProviderRow] });
    aiRouter.getProvider.mockResolvedValueOnce(cloudProvider);
    aiRouter.classify.mockResolvedValueOnce('garbled response');
    aiResponseParser.parse
      .mockReturnValueOnce({ ...fallbackParseResult })
      .mockReturnValueOnce({ ...goodParseResult, format: 'CONFIRM' });
    ollamaService.generate.mockResolvedValueOnce('CONFIRM|1|match');

    const result = await classificationAiService.aiClassify(
      baseMetadata,
      baseLibraries,
      null,
      { mode: 'classify' },
    );

    expect(result.ai_authority).toEqual(expect.objectContaining({
      providerId: 'ollama',
      model: 'llama3.2',
      requestedMode: 'proposal',
      effectiveMode: 'fallback_advisory',
      isFallback: true,
      capabilities: expect.objectContaining({ contractGrade: false }),
      sideEffects: expect.objectContaining({ canRoute: false }),
    }));
    expect(aiProviderCapabilityMetricsService.record).toHaveBeenCalledTimes(2);
    expect(aiProviderCapabilityMetricsService.record).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        authority: expect.objectContaining({ providerId: 'openai', effectiveMode: 'proposal' }),
        parseResult: expect.objectContaining({ format: 'fallback' }),
        diagnostics: expect.objectContaining({ repairSucceeded: true }),
      }),
    );
    expect(aiProviderCapabilityMetricsService.record).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        authority: expect.objectContaining({ providerId: 'ollama', effectiveMode: 'fallback_advisory' }),
        parseResult: expect.objectContaining({ format: 'CONFIRM' }),
      }),
    );
    expect(logger.warn).not.toHaveBeenCalledWith(
      'AI response malformed after parse/repair attempts',
      expect.any(Object),
    );
  });

  test('preserves direct Ollama authority when the accepted repair uses the same model', async () => {
    db.query.mockResolvedValueOnce({ rows: [defaultProviderRow] });
    aiRouter.getProvider.mockResolvedValueOnce(ollamaProvider);
    ollamaService.generateWithProgress.mockResolvedValueOnce('garbled response');
    aiResponseParser.parse
      .mockReturnValueOnce({ ...fallbackParseResult })
      .mockReturnValueOnce({ ...goodParseResult });
    ollamaService.generate.mockResolvedValueOnce('CONFIDENT|1|85|match');

    const result = await classificationAiService.aiClassify(baseMetadata, baseLibraries);

    expect(result.ai_authority).toEqual(expect.objectContaining({
      providerId: 'ollama',
      model: 'llama3.2',
      effectiveMode: 'proposal',
      isFallback: false,
    }));
    expect(aiProviderCapabilityMetricsService.record).toHaveBeenCalledTimes(2);
  });

  test('keeps the original cloud authority when no classification repair response is accepted', async () => {
    db.query.mockResolvedValueOnce({ rows: [defaultProviderRow] });
    aiRouter.getProvider.mockResolvedValueOnce(cloudProvider);
    aiRouter.classify.mockResolvedValueOnce('garbled response');
    aiResponseParser.parse.mockReturnValueOnce({ ...fallbackParseResult });
    ollamaService.generate.mockRejectedValueOnce(new Error('repair model unavailable'));

    const result = await classificationAiService.aiClassify(
      baseMetadata,
      baseLibraries,
      null,
      { mode: 'classify' },
    );

    expect(result.ai_authority).toEqual(expect.objectContaining({
      providerId: 'openai',
      model: 'gpt-4o',
      effectiveMode: 'proposal',
      isFallback: false,
    }));
    expect(result.parse_diagnostics).toMatchObject({
      repairAttempted: true,
      repairSucceeded: false,
      repairProvenance: expect.objectContaining({
        cross_provider: true,
        repair: expect.objectContaining({ provider_id: 'ollama' }),
      }),
    });
    expect(aiProviderCapabilityMetricsService.record).toHaveBeenCalledTimes(2);
  });

  test('calls repair when first parse is repair-eligible contract_violation and repair enabled', async () => {
    db.query.mockResolvedValueOnce({ rows: [defaultProviderRow] });
    aiRouter.getProvider.mockResolvedValueOnce(ollamaProvider);
    ollamaService.generateWithProgress.mockResolvedValueOnce('garbled response');
    aiResponseParser.parse
      .mockReturnValueOnce({ ...contractViolationParseResult })
      .mockReturnValueOnce({ ...goodParseResult });
    ollamaService.generate.mockResolvedValueOnce('CONFIDENT|1|85|match');
    const result = await classificationAiService.aiClassify(baseMetadata, baseLibraries);
    expect(result.format).toBe('CONFIDENT');
    expect(result.parse_diagnostics).toMatchObject({
      repairSucceeded: true,
      attemptCount: 2,
      failureReason: 'no_format_matched',
      responseArtifact: expect.objectContaining({
        preview: 'garbled response',
        truncated: false,
      }),
      repairResponseArtifact: expect.objectContaining({
        preview: 'CONFIDENT|1|85|match',
        truncated: false,
      }),
    });
  });

  test('returns fallback with repair diagnostics when repair parse also fails', async () => {
    db.query.mockResolvedValueOnce({ rows: [defaultProviderRow] });
    aiRouter.getProvider.mockResolvedValueOnce(ollamaProvider);
    ollamaService.generateWithProgress.mockResolvedValueOnce('garbled response');
    aiResponseParser.parse
      .mockReturnValueOnce({ ...fallbackParseResult })
      .mockReturnValueOnce({ ...fallbackParseResult });
    ollamaService.generate.mockResolvedValueOnce('still garbled');
    const result = await classificationAiService.aiClassify(baseMetadata, baseLibraries);
    expect(result.format).toBe('fallback');
    expect(result.parse_diagnostics).toMatchObject({ repairAttempted: true, repairSucceeded: false });
  });

  test('returns contract_violation with repair diagnostics when repair-eligible contract_violation still fails', async () => {
    db.query.mockResolvedValueOnce({ rows: [defaultProviderRow] });
    aiRouter.getProvider.mockResolvedValueOnce(ollamaProvider);
    ollamaService.generateWithProgress.mockResolvedValueOnce('garbled response');
    aiResponseParser.parse
      .mockReturnValueOnce({ ...contractViolationParseResult })
      .mockReturnValueOnce({ ...contractViolationParseResult });
    ollamaService.generate.mockResolvedValueOnce('still garbled');
    const result = await classificationAiService.aiClassify(baseMetadata, baseLibraries);
    expect(result.format).toBe('contract_violation');
    expect(result.parse_diagnostics).toMatchObject({
      repairAttempted: true,
      repairSucceeded: false,
      failureReason: 'no_format_matched',
      responseArtifact: expect.objectContaining({
        preview: 'garbled response',
        truncated: false,
      }),
      repairResponseArtifact: expect.objectContaining({
        preview: 'STILL GARBLED',
        truncated: false,
      }),
    });
  });

  test('passes Zod validation errors to attemptAiResponseRepair and buildAiRepairPrompt', async () => {
    db.query.mockResolvedValueOnce({ rows: [defaultProviderRow] });
    aiRouter.getProvider.mockResolvedValueOnce(ollamaProvider);
    ollamaService.generateWithProgress.mockResolvedValueOnce('garbled response');
    
    const zodViolationResult = {
      format: 'contract_violation',
      method: 'ai',
      policy_question: {
        meta: {
          violation_reason: 'validation_failed',
          validation_errors: '- [library_number]: library_number is required for CONFIDENT decision'
        }
      },
      validation_errors: '- [library_number]: library_number is required for CONFIDENT decision'
    };

    aiResponseParser.parse
      .mockReturnValueOnce({ ...zodViolationResult })
      .mockReturnValueOnce({ ...goodParseResult });

    ollamaService.generate.mockResolvedValueOnce('CONFIDENT|1|85|match');

    await classificationAiService.aiClassify(baseMetadata, baseLibraries);

    expect(ollamaService.generate).toHaveBeenCalledWith(
      expect.stringContaining('- [library_number]: library_number is required for CONFIDENT decision'),
      'llama3.2',
      expect.any(Number)
    );
  });

  test('skips repair when ai_response_repair_enabled is false', async () => {
    const noRepairRow = { ...defaultProviderRow, ai_response_repair_enabled: false };
    db.query.mockResolvedValueOnce({ rows: [noRepairRow] });
    aiRouter.getProvider.mockResolvedValueOnce(ollamaProvider);
    ollamaService.generateWithProgress.mockResolvedValueOnce('garbled');
    aiResponseParser.parse.mockReturnValueOnce({ ...fallbackParseResult });
    const result = await classificationAiService.aiClassify(baseMetadata, baseLibraries);
    expect(ollamaService.generate).not.toHaveBeenCalled();
    expect(result.parse_diagnostics).toMatchObject({
      repairAttempted: false,
      responseArtifact: expect.objectContaining({
        preview: 'garbled',
        truncated: false,
      }),
    });
  });

  test('continues with fallback result when repair throws', async () => {
    db.query.mockResolvedValueOnce({ rows: [defaultProviderRow] });
    aiRouter.getProvider.mockResolvedValueOnce(ollamaProvider);
    ollamaService.generateWithProgress.mockResolvedValueOnce('garbled');
    aiResponseParser.parse.mockReturnValueOnce({ ...fallbackParseResult });
    ollamaService.generate.mockRejectedValueOnce(new Error('repair model unavailable'));
    const result = await classificationAiService.aiClassify(baseMetadata, baseLibraries);
    expect(result.format).toBe('fallback');
    expect(result.parse_diagnostics).toMatchObject({ repairAttempted: true, repairSucceeded: false });
  });

  test('continues with fallback when repair returns empty string', async () => {
    db.query.mockResolvedValueOnce({ rows: [defaultProviderRow] });
    aiRouter.getProvider.mockResolvedValueOnce(ollamaProvider);
    ollamaService.generateWithProgress.mockResolvedValueOnce('garbled');
    aiResponseParser.parse.mockReturnValueOnce({ ...fallbackParseResult });
    ollamaService.generate.mockResolvedValueOnce('');
    const result = await classificationAiService.aiClassify(baseMetadata, baseLibraries);
    expect(result.format).toBe('fallback');
  });

  test('attaches parse_diagnostics with mode and attemptCount=1 on success', async () => {
    setupHappyPath();
    await classificationAiService.aiClassify(baseMetadata, baseLibraries);
    expect(classificationUtilsService.buildParseDiagnostics).toHaveBeenCalledWith(
      expect.objectContaining({ mode: 'classify', attemptCount: 1 })
    );
  });

  test('attaches parse_diagnostics with attemptCount=2 on repair success', async () => {
    db.query.mockResolvedValueOnce({ rows: [defaultProviderRow] });
    aiRouter.getProvider.mockResolvedValueOnce(ollamaProvider);
    ollamaService.generateWithProgress.mockResolvedValueOnce('garbled');
    aiResponseParser.parse
      .mockReturnValueOnce({ ...fallbackParseResult })
      .mockReturnValueOnce({ ...goodParseResult });
    ollamaService.generate.mockResolvedValueOnce('CONFIDENT|1|80|match');
    await classificationAiService.aiClassify(baseMetadata, baseLibraries);
    expect(classificationUtilsService.buildParseDiagnostics).toHaveBeenCalledWith(
      expect.objectContaining({ attemptCount: 2, repairSucceeded: true })
    );
  });

  test('normalizes repair output before parsing or retaining diagnostics', async () => {
    db.query.mockResolvedValueOnce({ rows: [defaultProviderRow] });
    aiRouter.getProvider.mockResolvedValueOnce(ollamaProvider);
    ollamaService.generateWithProgress.mockResolvedValueOnce('garbled');
    aiResponseParser.parse
      .mockReturnValueOnce({ ...fallbackParseResult })
      .mockReturnValueOnce({ ...goodParseResult });
    ollamaService.generate.mockResolvedValueOnce('<think>private repair trace</think>\nCONFIDENT|1|80|match');

    const result = await classificationAiService.aiClassify(baseMetadata, baseLibraries);

    expect(aiResponseParser.parse).toHaveBeenLastCalledWith(
      'CONFIDENT|1|80|match',
      expect.any(Object),
      expect.any(Object),
    );
    expect(result.parse_diagnostics.repairResponseArtifact).toEqual(expect.objectContaining({
      preview: 'CONFIDENT|1|80|match',
    }));
    expect(result.parse_diagnostics.repairResponseArtifact.preview).not.toContain('private repair trace');
    expect(aiProviderCapabilityMetricsService.record).toHaveBeenCalledWith(expect.objectContaining({
      thinkingTraceDetected: true,
    }));
  });

  test('does not retain a thinking trace in malformed-response diagnostics', async () => {
    db.query.mockResolvedValueOnce({ rows: [defaultProviderRow] });
    aiRouter.getProvider.mockResolvedValueOnce(ollamaProvider);
    ollamaService.generateWithProgress.mockResolvedValueOnce('<think>private initial trace</think>\ngarbled');
    aiResponseParser.parse.mockReturnValueOnce({ ...fallbackParseResult });
    ollamaService.generate.mockResolvedValueOnce('');

    const result = await classificationAiService.aiClassify(baseMetadata, baseLibraries);

    expect(result.parse_diagnostics.responseArtifact).toEqual(expect.objectContaining({
      preview: 'garbled',
    }));
    expect(result.parse_diagnostics.responseArtifact.preview).not.toContain('private initial trace');
  });

  test('sets generation status to true before and false after generation', async () => {
    setupHappyPath();
    await classificationAiService.aiClassify(baseMetadata, baseLibraries);
    expect(ollamaService.setGenerationStatus).toHaveBeenCalledWith(true, expect.any(String), expect.any(String));
    expect(ollamaService.setGenerationStatus).toHaveBeenCalledWith(false);
  });

  test('clears generation status even when generation throws', async () => {
    db.query.mockResolvedValueOnce({ rows: [defaultProviderRow] });
    aiRouter.getProvider.mockResolvedValueOnce(ollamaProvider);
    ollamaService.generateWithProgress.mockRejectedValueOnce(new Error('crash'));
    await expect(classificationAiService.aiClassify(baseMetadata, baseLibraries)).rejects.toThrow('crash');
    expect(ollamaService.setGenerationStatus).toHaveBeenCalledWith(false);
  });

  test('passes ragContext from options to promptContext', async () => {
    setupHappyPath();
    const ragContext = { items: [{ title: 'Similar Movie' }] };
    await classificationAiService.aiClassify(baseMetadata, baseLibraries, null, { ragContext });
    expect(aiPromptBuilder.buildPrompt).toHaveBeenCalledWith(
      expect.objectContaining({ ragContext }),
      expect.any(Object)
    );
  });

  test('passes policySignals from options to promptContext', async () => {
    setupHappyPath();
    const policySignals = { genre_boost: 0.8 };
    await classificationAiService.aiClassify(baseMetadata, baseLibraries, null, { policySignals });
    expect(aiPromptBuilder.buildPrompt).toHaveBeenCalledWith(
      expect.objectContaining({ policySignals }),
      expect.any(Object)
    );
  });
});
