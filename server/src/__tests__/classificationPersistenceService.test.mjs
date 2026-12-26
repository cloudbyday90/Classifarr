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
import { createNamedMockModule, createLoggerModuleMock, createServiceStubs } from './helpers/mockFactory.mjs';
import { extractQuestionContext } from '../utils/policyQuestionContext.mjs';

const mockDb = { query: jest.fn() };
const mockEmbeddingService = createServiceStubs(['generateAndStore', 'isProviderBusyError'], {
  isProviderBusyError: jest.fn().mockReturnValue(false),
});
const mockClassificationOutcomeService = createServiceStubs(['recordOutcome']);
const mockRagLogger = createServiceStubs(['logStageEvent', 'logOperation']);
const mockRagGraphExtractor = createServiceStubs(['extract'], {
  extract: jest.fn().mockReturnValue({
    director_name: null,
    primary_studio_name: null,
    genre_names: [],
    cast_ids: [],
    cast_names: [],
  }),
});
const mockLibraryProfileService = createServiceStubs(['getProfileStats']);
const mockDiscordBotService = {
  isInitialized: false,
  sendPendingDecisionNotification: jest.fn(),
};

jest.unstable_mockModule('../config/database.mjs', () => createNamedMockModule('pool', mockDb));

jest.unstable_mockModule('../services/embeddingService.mjs', () => createNamedMockModule('embeddingService', mockEmbeddingService));

jest.unstable_mockModule('../services/classificationOutcomeService.mjs', () => createNamedMockModule('classificationOutcomeService', mockClassificationOutcomeService));

jest.unstable_mockModule('../utils/ragLogger.mjs', () => createNamedMockModule('ragLogger', mockRagLogger));

jest.unstable_mockModule('../services/ragGraphExtractor.mjs', () => createNamedMockModule('ragGraphExtractor', mockRagGraphExtractor));

jest.unstable_mockModule('../services/libraryProfileService.mjs', () => createNamedMockModule('libraryProfileService', mockLibraryProfileService));

jest.unstable_mockModule('../services/discordBot.mjs', () => ({
  discordBotService: mockDiscordBotService,
}));

const loggerModuleMock = createLoggerModuleMock();
jest.unstable_mockModule('../utils/logger.mjs', () => loggerModuleMock.module);

const db = mockDb;
const embeddingService = mockEmbeddingService;
const ragLogger = mockRagLogger;
const libraryProfileService = mockLibraryProfileService;

const { classificationPersistenceService } = await import('../services/classificationPersistenceService.mjs');
const { inventoryRankingShadowFixture } = await import('./fixtures/inventoryRankingShadowFixture.mjs');
const { mintPolicyEvaluationFixture } = await import('./fixtures/policyEvaluationCaptureFixture.mjs');
const { purposeMatchFixture } = await import('./fixtures/purposeMatchEvidenceFixture.mjs');
const policyQuestionContext = {
  extractQuestionContext: jest.fn().mockReturnValue({}),
  getPolicyQuestionContextVersion: jest.fn().mockResolvedValue(1),
  stampPolicyQuestionContext: jest.fn((parsed, _version, _ctx) => ({ ...parsed, _context_version: 1 })),
};
const ragErrorHandler = {
  mapSecondPassError: jest.fn().mockReturnValue({ reasonCode: null, sqlState: null, recoverable: true }),
};

beforeEach(() => {
  jest.clearAllMocks();
  policyQuestionContext.extractQuestionContext.mockReset();
  policyQuestionContext.extractQuestionContext.mockReturnValue({});
  policyQuestionContext.getPolicyQuestionContextVersion.mockReset();
  policyQuestionContext.getPolicyQuestionContextVersion.mockResolvedValue(1);
  policyQuestionContext.stampPolicyQuestionContext.mockReset();
  policyQuestionContext.stampPolicyQuestionContext.mockImplementation((parsed, _version, _ctx) => ({ ...parsed, _context_version: 1 }));
  classificationPersistenceService.policyQuestionContext = policyQuestionContext;
  ragErrorHandler.mapSecondPassError.mockReset();
  ragErrorHandler.mapSecondPassError.mockReturnValue({ reasonCode: null, sqlState: null, recoverable: true });
  classificationPersistenceService.ragErrorHandler = ragErrorHandler;
  mockDiscordBotService.isInitialized = false;
  mockDiscordBotService.sendPendingDecisionNotification.mockReset();
});

describe('isRealtimeEmbeddingEnabled', () => {
  test('returns true when db row has realtime_embedding_enabled = true', async () => {
    db.query.mockResolvedValue({ rows: [{ realtime_embedding_enabled: true }] });
    expect(await classificationPersistenceService.isRealtimeEmbeddingEnabled()).toBe(true);
  });

  test('returns false when db row has realtime_embedding_enabled = false', async () => {
    db.query.mockResolvedValue({ rows: [{ realtime_embedding_enabled: false }] });
    expect(await classificationPersistenceService.isRealtimeEmbeddingEnabled()).toBe(false);
  });

  test('returns true when no rows found (defaults to enabled)', async () => {
    db.query.mockResolvedValue({ rows: [] });
    expect(await classificationPersistenceService.isRealtimeEmbeddingEnabled()).toBe(true);
  });

  test('returns true when db throws (fail-open default)', async () => {
    db.query.mockRejectedValue(new Error('column not found'));
    expect(await classificationPersistenceService.isRealtimeEmbeddingEnabled()).toBe(true);
  });
});

describe('normalizePolicyQuestion', () => {
  test('returns null for null/undefined input', async () => {
    expect(await classificationPersistenceService.normalizePolicyQuestion(null)).toBeNull();
    expect(await classificationPersistenceService.normalizePolicyQuestion(undefined)).toBeNull();
    expect(await classificationPersistenceService.normalizePolicyQuestion('')).toBeNull();
  });

  test('returns null for non-JSON plain strings', async () => {
    expect(await classificationPersistenceService.normalizePolicyQuestion('just a string')).toBeNull();
    expect(await classificationPersistenceService.normalizePolicyQuestion('123')).toBeNull();
  });

  test('returns null for invalid JSON string', async () => {
    expect(await classificationPersistenceService.normalizePolicyQuestion('{bad json')).toBeNull();
  });

  test('replaces legacy JSON questions with a stamped cleanup contract', async () => {
    const input = JSON.stringify({ question: 'Is this anime?', options: ['yes', 'no'] });
    const result = await classificationPersistenceService.normalizePolicyQuestion(input);
    expect(result).not.toBeNull();
    const parsed = JSON.parse(result);
    expect(parsed).toHaveProperty('question', 'Retry classification before making a destination decision.');
    expect(parsed.meta.runtime_question_normalization.cleanup_required).toBe(true);
    expect(policyQuestionContext.stampPolicyQuestionContext).toHaveBeenCalled();
  });

  test('replaces a legacy object directly', async () => {
    const input = { question: 'Genre?', options: ['drama', 'action'] };
    const result = await classificationPersistenceService.normalizePolicyQuestion(input);
    expect(result).not.toBeNull();
    const parsed = JSON.parse(result);
    expect(parsed).toHaveProperty('question', 'Retry classification before making a destination decision.');
    expect(parsed.meta.runtime_question_normalization.cleanup_required).toBe(true);
  });

  test('saves a retry placeholder without a freshness lookup for an invalid context reference', async () => {
    policyQuestionContext.extractQuestionContext.mockImplementation(extractQuestionContext);
    const saved = JSON.parse(await classificationPersistenceService.normalizePolicyQuestion({
      question: 'Earlier question',
      options: [{ library_id: { toString: null } }],
      meta: { ai_rationale: 'Earlier rationale' },
    }));
    expect(saved.options).toEqual([]);
    expect(saved.meta).toEqual({ runtime_question_normalization: expect.objectContaining({
      cleanup_required: true,
      cleanup_reason: 'policy_context_invalid',
    }) });
    expect(policyQuestionContext.getPolicyQuestionContextVersion).not.toHaveBeenCalled();
    expect(policyQuestionContext.stampPolicyQuestionContext).not.toHaveBeenCalled();
  });

  test('returns stamped JSON string with _context_version attached', async () => {
    const input = { question: 'Is this anime?' };
    const result = await classificationPersistenceService.normalizePolicyQuestion(input);
    const parsed = JSON.parse(result);
    expect(parsed._context_version).toBe(1);
  });

  test('returns stringified result even when stamp throws (graceful fallback)', async () => {
    policyQuestionContext.stampPolicyQuestionContext.mockImplementationOnce(() => {
      throw new Error('stamp failed');
    });
    const input = { question: 'Is this anime?' };
    const result = await classificationPersistenceService.normalizePolicyQuestion(input);
    expect(result).not.toBeNull();
    const parsed = JSON.parse(result);
    expect(parsed).toHaveProperty('question', 'Retry classification before making a destination decision.');
    expect(parsed.meta.runtime_question_normalization.cleanup_required).toBe(true);
  });
});

describe('buildRagLoopSummary', () => {
  test('returns null when result has no trace or events', () => {
    expect(classificationPersistenceService.buildRagLoopSummary({})).toBeNull();
    expect(classificationPersistenceService.buildRagLoopSummary()).toBeNull();
  });

  test('returns null when ragLoopLogContext has empty events', () => {
    const result = { ragLoopLogContext: { events: [] } };
    expect(classificationPersistenceService.buildRagLoopSummary(result)).toBeNull();
  });

  test('builds summary from ragLoopLogContext events', () => {
    const result = {
      ragLoopLogContext: {
        mode: 'apply',
        trigger: 'policy_prompt_select',
        strategy: 'hybrid',
        correlationId: 'abc-123',
        events: [
          { stage: 'gate', outcome: 'run', reason_code: 'policy_prompt_select' },
          { stage: 'retrieval_pass2', outcome: 'applied', reason_code: 'hybrid' },
          { stage: 'ai_rerun', outcome: 'applied', reason_code: 'material_improvement' },
        ],
      },
    };

    const summary = classificationPersistenceService.buildRagLoopSummary(result);
    expect(summary).not.toBeNull();
    expect(summary.ran).toBe(true);
    expect(summary.mode).toBe('apply');
    expect(summary.trigger).toBe('policy_prompt_select');
    expect(summary.strategy).toBe('hybrid');
    expect(summary.had_error).toBe(false);
    expect(summary.stages.gate.outcome).toBe('run');
    expect(summary.stages.retrieval_pass2.outcome).toBe('applied');
    expect(summary.stages.ai_rerun.outcome).toBe('applied');
  });

  test('builds summary from ragLoopTrace when logContext absent', () => {
    const result = {
      ragLoopTrace: {
        ran: true,
        mode: 'shadow',
        trigger: 'low_confidence',
        strategy: 'semantic',
        decision: { outcome: 'pass2', reason: 'improved confidence', comparator: 'confidence_delta' },
        diagnostics: {
          pass1: { match_count: 3, top_similarity: 0.72 },
          pass2: { match_count: 5, top_similarity: 0.91 },
        },
        events: [
          { stage: 'gate', outcome: 'run', reason_code: 'low_confidence' },
          { stage: 'retrieval_pass2', outcome: 'applied', reason_code: 'semantic' },
        ],
      },
    };

    const summary = classificationPersistenceService.buildRagLoopSummary(result);
    expect(summary.ran).toBe(true);
    expect(summary.mode).toBe('shadow');
    expect(summary.decision_outcome).toBe('pass2');
    expect(summary.adopted).toBe(true);
    expect(summary.pass1_match_count).toBe(3);
    expect(summary.pass1_top_similarity).toBeCloseTo(0.72);
    expect(summary.pass2_match_count).toBe(5);
    expect(summary.pass2_top_similarity).toBeCloseTo(0.91);
  });

  test('had_error is true when any event has outcome === error', () => {
    const result = {
      ragLoopLogContext: {
        events: [
          { stage: 'gate', outcome: 'run', reason_code: 'low_confidence' },
          { stage: 'retrieval_pass2', outcome: 'error', reason_code: 'rag_pass2_failed' },
        ],
      },
    };

    const summary = classificationPersistenceService.buildRagLoopSummary(result);
    expect(summary.had_error).toBe(true);
  });

  test('adopted is false when decision_outcome is baseline', () => {
    const result = {
      ragLoopTrace: {
        ran: true,
        decision: { outcome: 'baseline', reason: 'no improvement' },
        events: [{ stage: 'gate', outcome: 'run' }],
      },
    };

    const summary = classificationPersistenceService.buildRagLoopSummary(result);
    expect(summary.adopted).toBe(false);
  });

  test('pickStageEvent skips retry events and prefers final outcome', () => {
    const result = {
      ragLoopLogContext: {
        events: [
          { stage: 'gate', outcome: 'retry', reason_code: 'rag_pass1_candidate_timeout' },
          { stage: 'gate', outcome: 'run', reason_code: 'low_confidence' },
        ],
      },
    };

    const summary = classificationPersistenceService.buildRagLoopSummary(result);
    expect(summary.stages.gate.outcome).toBe('run');
  });
});

describe('deriveClassificationPersistenceState', () => {
  test('status is completed for high-confidence result with library', async () => {
    libraryProfileService.getProfileStats.mockResolvedValue({ total: 10 });
    const result = {
      library: { id: 1, name: 'Movies' },
      confidence: 85,
      method: 'ai_analysis',
      needs_clarification: false,
    };

    const state = await classificationPersistenceService.deriveClassificationPersistenceState(result);
    expect(state.status).toBe('completed');
    expect(state.libraryId).toBe(1);
    expect(state.libraryName).toBe('Movies');
    expect(state.pendingReason).toBeNull();
    expect(state.policyQuestion).toBeNull();
    expect(state.profileSnapshot).not.toBeNull();
  });

  test('status is awaiting_decision when confidence < 70', async () => {
    const result = {
      library: { id: 2, name: 'Family' },
      confidence: 55,
      method: 'ai_analysis',
      needs_clarification: false,
    };

    const state = await classificationPersistenceService.deriveClassificationPersistenceState(result);
    expect(state.status).toBe('awaiting_decision');
    expect(state.libraryId).toBeNull();
    expect(state.libraryName).toBeNull();
  });

  test('status is awaiting_decision when needs_clarification is true', async () => {
    const result = {
      library: { id: 1, name: 'Movies' },
      confidence: 90,
      needs_clarification: true,
      policy_question: { question: 'Anime?' },
      reason: 'Need more info',
    };

    const state = await classificationPersistenceService.deriveClassificationPersistenceState(result);
    expect(state.status).toBe('awaiting_decision');
    expect(state.policyQuestion).not.toBeNull();
  });

  test('status is awaiting_decision when method is fallback', async () => {
    const result = {
      library: { id: 1, name: 'Movies' },
      confidence: 80,
      method: 'fallback',
      needs_clarification: false,
    };

    const state = await classificationPersistenceService.deriveClassificationPersistenceState(result);
    expect(state.status).toBe('awaiting_decision');
  });

  test('status is pending_retry when needs_retry is true', async () => {
    const result = {
      library: null,
      confidence: 0,
      needs_retry: true,
      pending_reason: 'AI temporarily unavailable',
    };

    const state = await classificationPersistenceService.deriveClassificationPersistenceState(result);
    expect(state.status).toBe('pending_retry');
    expect(state.libraryId).toBeNull();
  });

  test('profileSnapshot is null when getProfileStats throws', async () => {
    libraryProfileService.getProfileStats.mockRejectedValue(new Error('db error'));
    const result = {
      library: { id: 5, name: 'Anime' },
      confidence: 88,
      needs_clarification: false,
    };

    const state = await classificationPersistenceService.deriveClassificationPersistenceState(result);
    expect(state.status).toBe('completed');
    expect(state.profileSnapshot).toBeNull();
  });

  test('profileSnapshot is null for awaiting_decision (no profile fetched)', async () => {
    const result = {
      library: { id: 1, name: 'Movies' },
      confidence: 50,
      needs_clarification: false,
    };

    const state = await classificationPersistenceService.deriveClassificationPersistenceState(result);
    expect(state.status).toBe('awaiting_decision');
    expect(libraryProfileService.getProfileStats).not.toHaveBeenCalled();
    expect(state.profileSnapshot).toBeNull();
  });
});

describe('logClassification', () => {
  const baseMetadata = {
    tmdb_id: 123,
    media_type: 'movie',
    title: 'Test Movie',
    year: 2024,
  };

  beforeEach(() => {
    db.query.mockImplementation((sql) => {
      if (sql.includes('realtime_embedding_enabled')) {
        return Promise.resolve({ rows: [{ realtime_embedding_enabled: false }] });
      }
      if (sql.includes('INSERT INTO classification_history')) {
        return Promise.resolve({ rows: [{ id: 42 }] });
      }
      if (sql.includes('INSERT INTO app_notifications')) {
        return Promise.resolve({ rows: [] });
      }
      return Promise.resolve({ rows: [] });
    });
    libraryProfileService.getProfileStats.mockResolvedValue({ total: 5 });
  });

  test('returns the new classification id', async () => {
    const result = {
      library: { id: 1, name: 'Movies' },
      confidence: 80,
      method: 'ai_analysis',
      reason: 'Matched movies library',
      needs_clarification: false,
    };

    const id = await classificationPersistenceService.logClassification(baseMetadata, result, Date.now());
    expect(id).toBe(42);
  });

  test('tells the caller about the saved decision once, after it was saved and only when asked to', async () => {
    const result = { library: { id: 1, name: 'Movies' }, confidence: 80, method: 'ai_analysis', reason: 'Matched movies library' };
    const onPersisted = jest.fn(() => {
      expect(db.query.mock.calls.some(([sql]) => sql.includes('INSERT INTO classification_history'))).toBe(true);
    });
    await expect(classificationPersistenceService.logClassification(baseMetadata, result, null, { onPersisted })).resolves.toBe(42);
    expect(onPersisted.mock.calls).toEqual([[{ classificationId: 42, status: expect.any(String) }]]);

    const query = db.query.getMockImplementation();
    db.query.mockImplementation(sql => (sql.includes('INSERT INTO classification_history') ? Promise.reject(new Error('refused')) : query(sql)));
    await expect(classificationPersistenceService.logClassification(baseMetadata, result, null, { onPersisted })).rejects.toThrow('refused');
    expect(onPersisted).toHaveBeenCalledTimes(1);
  });

  test('saves what the library contents decided, and names the policy of the library that the title goes to', async () => {
    const ranked = [{ library_id: 2, policy_name: 'Leading policy', score: 60 }, { library_id: 1, policy_name: 'Own policy', score: 40 }];
    const decided = { library: { id: 1, name: 'Movies' }, confidence: 96, reason: 'Invented', policyResult: { action: 'prompt_select', library: ranked[0], ranked } };
    const contentsDecision = { version: 1, action: 'place_from_contents', basis: 'contents_strong', libraryId: 1 };
    await classificationPersistenceService.logClassification(baseMetadata, { ...decided, method: 'library_contents', contents_decision: contentsDecision });
    await classificationPersistenceService.logClassification(baseMetadata, { ...decided, method: 'signal_calculation' });
    const [placed, asToday] = db.query.mock.calls.filter(([sql]) => sql.includes('INSERT INTO classification_history'))
      .map(([, values]) => JSON.parse(values[9]).classification_details);
    expect(placed).toMatchObject({ contents_decision: contentsDecision, policy_name: 'Own policy' });
    expect(asToday.policy_name).toBe('Leading policy');
    expect(asToday).not.toHaveProperty('contents_decision');
  });

  test('retains the bound purpose diagnostic in the classifier-owned final candidate projection', async () => {
    const fixture = purposeMatchFixture();
    await classificationPersistenceService.logClassification({ ...baseMetadata, ...fixture.item }, {
      policyResult: { ranked: [fixture.candidate] }, method: 'policy_engine', library: { id: 4 }, confidence: 70 });
    const metadata = JSON.parse(db.query.mock.calls.find(call => call[0].includes('INSERT INTO classification_history'))[1][9]);
    expect(metadata.classification_details.ranked_candidates[0].candidate_diagnostics.purpose_evidence).toEqual(fixture.proof);
    expect(metadata.classification_details.candidate_capture).toMatchObject({ method: 'policy_engine', source: 'policy_ranked', status: 'recorded' });
  });

  test('policy evaluation child writes follow History persistence and failure leaves classification valid', async () => {
    const { item, result: captured } = mintPolicyEvaluationFixture();
    const originalQuery = db.query.getMockImplementation();
    db.query.mockImplementation(async (...args) => {
      if (args[0].includes('INSERT INTO classification_policy_evaluation_captures')) throw new Error('PRIVATE DATABASE DETAIL');
      return originalQuery(...args);
    });
    const result = { ...captured, library: { id: 1 }, method: 'policy_engine', confidence: 80 };
    await expect(classificationPersistenceService.logClassification({ ...baseMetadata, ...item, policyResult: captured.policyResult }, result)).resolves.toBe(42);
    const calls = db.query.mock.calls.map(call => call[0]);
    expect(calls.findIndex(sql => sql.includes('INSERT INTO classification_policy_evaluation_captures')))
      .toBeGreaterThan(calls.findIndex(sql => sql.includes('INSERT INTO classification_history')));
    const history = db.query.mock.calls.find(call => call[0].includes('INSERT INTO classification_history'))[1][9];
    expect(history).not.toContain('policy_evaluation.v1');
  });

  test('retained second-pass policy capture is held before awaits and ranking mutation becomes a gap', async () => {
    const original = mintPolicyEvaluationFixture(undefined, { policyId: 1 }), second = mintPolicyEvaluationFixture(undefined, { policyId: 2 });
    const result = { ...original.result, policyResult: second.retained, library: { id: 1 }, method: 'policy_engine', confidence: 80 };
    libraryProfileService.getProfileStats.mockImplementationOnce(async () => {
      result.policyResult.ranked[0].score++;
      return {};
    });
    await classificationPersistenceService.logClassification({ ...baseMetadata, ...second.item }, result);
    const params = db.query.mock.calls.find(call => call[0].includes('INSERT INTO classification_policy_evaluation_captures'))[1];
    expect(params[4]).toBe('binding_failure'); expect(params[5]).toBeNull();
  });

  test('persists only the live frozen ranking receipt, not client-supplied or copied metadata', async () => {
    const { item, capture, result: policy } = inventoryRankingShadowFixture();
    await classificationPersistenceService.logClassification({ ...baseMetadata, ...item }, {
      ...policy, method: 'policy_engine', library: { id: 1 }, confidence: 80,
    });
    const params = db.query.mock.calls.find(call => call[0].includes('INSERT INTO classification_history'))[1];
    expect(JSON.parse(params[9]).classification_details).toMatchObject({
      inventory_ranking_shadow: capture,
      inventory_ranking_shadow_status_id: 'captured',
      inventory_ranking_shadow_reason_id: null,
    });
    db.query.mockClear();
    await classificationPersistenceService.logClassification({ ...baseMetadata,
      classification_details: { inventory_ranking_shadow: capture } }, {
      ...structuredClone(policy), method: 'policy_engine', library: { id: 1 }, confidence: 80,
    });
    const forged = db.query.mock.calls.find(call => call[0].includes('INSERT INTO classification_history'))[1];
    expect(JSON.parse(forged[9]).classification_details).toMatchObject({
      inventory_ranking_shadow: null,
      inventory_ranking_shadow_status_id: 'not_captured',
      inventory_ranking_shadow_reason_id: 'identity_mismatch',
    });
  });

  test('late identity drift drops the held ranking capture without replacing it or changing the classification', async () => {
    const { item, result: policy } = inventoryRankingShadowFixture();
    const metadata = { ...baseMetadata, ...item };
    const result = { ...policy, method: 'policy_engine', library: { id: 1 }, confidence: 80 };
    libraryProfileService.getProfileStats.mockImplementationOnce(async () => {
      metadata.tmdb_id = 124;
      result.policyResult.inventoryRankingShadow = inventoryRankingShadowFixture('movie', 124).capture;
      return {};
    });
    await classificationPersistenceService.logClassification(metadata, result);
    const params = db.query.mock.calls.find(call => call[0].includes('INSERT INTO classification_history'))[1];
    expect(params[0]).toBe(124); expect(params[4]).toBe(1);
    expect(JSON.parse(params[9]).classification_details).toMatchObject({
      inventory_ranking_shadow: null, inventory_ranking_shadow_status_id: 'not_captured',
      inventory_ranking_shadow_reason_id: 'identity_mismatch',
    });
  });

  test('captures an AI proposal before awaits without inheriting caller evidence or making a policy ranking', async () => {
    const result = { method: 'ai_analysis', library: { id: 1 }, confidence: 80 };
    libraryProfileService.getProfileStats.mockImplementationOnce(async () => {
      result.library.id = 2;
      return {};
    });
    await classificationPersistenceService.logClassification({ ...baseMetadata,
      classification_details: { candidate_capture: { library_id: 999 } } }, result);
    const params = db.query.mock.calls.find(call => call[0].includes('INSERT INTO classification_history'))[1];
    const details = JSON.parse(params[9]).classification_details;
    expect(details.candidate_capture).toMatchObject({ status: 'recorded', source: 'decision_proposal', library_id: 1 });
    expect(details.ranked_candidates).toEqual([]);
  });

  test('a missing first policy candidate is not removed to promote the next candidate', async () => {
    await classificationPersistenceService.logClassification(baseMetadata, {
      method: 'policy_auto', library: { id: 2 }, confidence: 80,
      policyResult: { ranked: [null, { library_id: 2 }] },
    });
    const params = db.query.mock.calls.find(call => call[0].includes('INSERT INTO classification_history'))[1];
    const details = JSON.parse(params[9]).classification_details;
    expect(details.candidate_capture).toMatchObject({ status: 'invalid_candidate', source: 'policy_ranked', library_id: null });
    expect(details.ranked_candidates[0]).toBeNull();
    expect(details.ranked_candidates[1].library_id).toBe(2);
    expect(details.destination_decision).toMatchObject({ status: 'completed', libraryId: 2 });
  });

  test.each([
    [{ confidence: 90 }, 'completed', 2],
    [{ confidence: 45 }, 'awaiting_decision', null],
    [{ confidence: 90, needs_clarification: true }, 'awaiting_decision', null],
    [{ confidence: 90, needs_retry: true }, 'pending_retry', null],
  ])('captures the actual saved state instead of the policy leader or supplied metadata: %j', async (flags, status, libraryId) => {
    await classificationPersistenceService.logClassification({ ...baseMetadata,
      classification_details: { destination_decision: { libraryId: 999, token: 'SECRET' } } }, {
      method: 'ai_analysis', library: { id: 2 }, policyResult: { ranked: [{ library_id: 1 }] }, ...flags,
    });
    const params = db.query.mock.calls.find(call => call[0].includes('INSERT INTO classification_history'))[1];
    const details = JSON.parse(params[9]).classification_details;
    expect(details.candidate_capture.library_id).toBe(1);
    expect(details.destination_decision).toMatchObject({ status, libraryId, method: 'ai_analysis', tmdbId: 123 });
    expect(JSON.stringify(details.destination_decision)).not.toMatch(/SECRET|999/);
    expect(params[4]).toBe(libraryId);
    expect(params[10]).toBe(status);
  });

  test('persists a bounded queue decision witness only after history receives an id', async () => {
    const queueDecisionWitnessRepository = {
      persist: jest.fn().mockResolvedValue({ persisted: true, reason: null }),
    };
    const originalRepository = classificationPersistenceService.queueDecisionWitnessRepository;
    const recordClassification = jest.spyOn(classificationPersistenceService.intakeReceiptService,
      'recordClassification').mockResolvedValue(true);
    classificationPersistenceService.queueDecisionWitnessRepository = queueDecisionWitnessRepository;

    try {
      await classificationPersistenceService.logClassification(baseMetadata, {
        library: { id: 1, name: 'Movies' },
        confidence: 80,
        method: 'ai_analysis',
        reason: 'Matched movies library',
        needs_clarification: false,
        raw_provider_payload: 'must not persist',
      }, Date.now(), {
        queueTask: { id: 16 },
      });

      expect(queueDecisionWitnessRepository.persist).toHaveBeenCalledWith(expect.objectContaining({
        classificationId: 42,
        witness: expect.objectContaining({
          queueTaskId: 16,
          outcome: expect.objectContaining({
            method: 'ai_analysis',
            library: { id: 1, name: 'Movies' },
          }),
        }),
      }));
      expect(JSON.stringify(queueDecisionWitnessRepository.persist.mock.calls[0][0]))
        .not.toContain('must not persist');
      expect(recordClassification).toHaveBeenCalledWith(16, 42,
        { statusId: 'not_captured', reasonId: 'no_policy_result' },
        expect.objectContaining({ method: 'ai_analysis', status: 'completed', libraryId: 1 }));
    } finally {
      recordClassification.mockRestore();
      classificationPersistenceService.queueDecisionWitnessRepository = originalRepository;
    }
  });

  test('inserts into classification_history with correct fields', async () => {
    const result = {
      library: { id: 1, name: 'Movies' },
      confidence: 85,
      method: 'ai_analysis',
      reason: 'Matched',
      needs_clarification: false,
      policyResult: {
        decisionDiagnostics: {
          requires_manual_review: true,
          reason_code: 'weak_evidence_overlap',
        },
        scores: { preset: 0, profile: 72, pattern: 0, rag: 61, history: 0 },
        weights: { preset: 0.35, profile: 0.25, pattern: 0.15, rag: 0.15, history: 0.10 },
        candidateDiagnostics: {
          primary_viability: 'multi_source_support',
          positive_sources: { preset: null, profile: true, pattern: false, rag: true, history: false },
          drivers: ['profile_supported', 'rag_improved'],
          agreement_boosted: false,
        },
        ranked: [{
          library_id: 1,
          library_name: 'Movies',
          policy_id: 11,
          policy_name: 'Movies Policy',
          score: 85,
          candidate_diagnostics: {
            primary_viability: 'multi_source_support',
            positive_sources: { preset: null, profile: true, pattern: false, rag: true, history: false },
            drivers: ['profile_supported', 'rag_improved'],
            agreement_boosted: false,
          },
        }],
      },
      ragLoopTrace: {
        trace_version: 1,
        trace_context: {
          schema_version: 1,
          trace_id: '4bf92f3577b34da6a3ce929d0e0e4736',
          root_span_id: '00f067aa0ba902b7',
          trace_flags: '01',
          traceparent: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01',
          correlation_id: '95f95cb5-fce5-4d84-9ac4-5f2838f307f4',
          source: 'classification_rag_loop',
        },
        stage_spans: [
          {
            schema_version: 1,
            name: 'retrieval_pass2',
            trace_id: '4bf92f3577b34da6a3ce929d0e0e4736',
            span_id: '1111111111111111',
            parent_span_id: '00f067aa0ba902b7',
            duration_ms: 405,
            outcome: 'applied',
            reason_code: 'hybrid',
            status: 'ok',
          },
        ],
        timing_ms: {
          total: 1200,
          stages: [
            { name: 'retrieval_pass2', span_id: '1111111111111111', duration_ms: 405, outcome: 'applied', reason_code: 'hybrid' },
          ],
        },
        retrieval_evidence: {
          schema_version: 1,
          pass1: [{ title: 'Similar Movie', library_id: 1, library_name: 'Movies', similarity: 0.82 }],
          pass2: [],
          library_counts: { pass1: [{ library_id: 1, library_name: 'Movies', count: 1, max_similarity: 0.82 }], pass2: [] },
        },
      },
    };

    await classificationPersistenceService.logClassification(baseMetadata, result);

    const insertCall = db.query.mock.calls.find(c => c[0].includes('INSERT INTO classification_history'));
    expect(insertCall).toBeDefined();
    const params = insertCall[1];
    expect(params[0]).toBe(123);
    expect(params[1]).toBe('movie');
    expect(params[2]).toBe('Test Movie');
    expect(params[6]).toBe(85);
    expect(params[7]).toBe('ai_analysis');
    expect(params[10]).toBe('completed');
    const persistedMetadata = JSON.parse(params[9]);
    expect(persistedMetadata.classification_details.candidate_diagnostics).toEqual(
      expect.objectContaining({ primary_viability: 'multi_source_support' })
    );
    expect(persistedMetadata.classification_details.decision_diagnostics).toEqual({
      requires_manual_review: true,
      reason_code: 'weak_evidence_overlap',
    });
    expect(persistedMetadata.classification_details.ranked_candidates).toEqual([
      expect.objectContaining({
        library_id: 1,
        policy_name: 'Movies Policy',
        candidate_diagnostics: expect.objectContaining({
          primary_viability: 'multi_source_support',
        }),
      }),
    ]);
    expect(persistedMetadata.classification_details.rag_evidence).toEqual(expect.objectContaining({
      schema_version: 1,
      pass1: [expect.objectContaining({ title: 'Similar Movie', library_id: 1 })],
    }));
    expect(persistedMetadata.classification_details.decision_trace).toEqual(expect.objectContaining({
      schema_version: 1,
      trace_id: '4bf92f3577b34da6a3ce929d0e0e4736',
      root_span_id: '00f067aa0ba902b7',
      traceparent: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01',
      correlation_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      sampled: true,
      source: 'classification_persistence',
      outcome: expect.objectContaining({
        status: 'completed',
        method: 'ai_analysis',
        confidence: 85,
        library_id: 1,
        library_name: 'Movies',
      }),
      stages: expect.arrayContaining([
        expect.objectContaining({ name: 'classification', outcome: 'completed' }),
        expect.objectContaining({ name: 'rag_loop' }),
      ]),
      spans: [
        expect.objectContaining({
          name: 'retrieval_pass2',
          span_id: '1111111111111111',
          parent_span_id: '00f067aa0ba902b7',
          duration_ms: 405,
        }),
      ],
    }));
  });

  test('generates decision trace metadata when no rag loop trace exists', async () => {
    const result = {
      library: { id: 1, name: 'Movies' },
      confidence: 88,
      method: 'ai_analysis',
      reason: 'Matched',
      needs_clarification: false,
    };

    await classificationPersistenceService.logClassification(baseMetadata, result);

    const insertCall = db.query.mock.calls.find(c => c[0].includes('INSERT INTO classification_history'));
    const persistedMetadata = JSON.parse(insertCall[1][9]);
    const decisionTrace = persistedMetadata.classification_details.decision_trace;

    expect(decisionTrace).toEqual(expect.objectContaining({
      schema_version: 1,
      trace_id: expect.stringMatching(/^[0-9a-f]{32}$/),
      root_span_id: expect.stringMatching(/^[0-9a-f]{16}$/),
      traceparent: expect.stringMatching(/^00-[0-9a-f]{32}-[0-9a-f]{16}-00$/),
      sampled: false,
      outcome: expect.objectContaining({
        status: 'completed',
        method: 'ai_analysis',
        library_id: 1,
      }),
      stages: expect.arrayContaining([
        expect.objectContaining({ name: 'classification', outcome: 'completed' }),
        expect.objectContaining({ name: 'rag_loop', outcome: 'not_recorded' }),
      ]),
    }));
  });

  test('creates awaiting_decision notification when status is awaiting_decision', async () => {
    const result = {
      library: { id: 1, name: 'Movies' },
      confidence: 50,
      method: 'ai_analysis',
      reason: 'Low confidence',
      needs_clarification: false,
    };

    await classificationPersistenceService.logClassification(baseMetadata, result);

    const notifCall = db.query.mock.calls.find(c => c[0].includes('INSERT INTO app_notifications'));
    expect(notifCall).toBeDefined();
    expect(notifCall[0]).toContain('active_pending_decision');
    expect(notifCall[0]).toContain('FOR UPDATE');
    expect(notifCall[1][4]).toBe(42);
  });

  test('persists only the bounded AI advisory projection', async () => {
    const result = {
      library: { id: 1, name: 'Movies' },
      confidence: 88,
      method: 'ai_analysis',
      reason: 'Matched',
      ai_advisory: {
        version: 'classification.ai_advisory.v1',
        status_id: 'alternative_selected',
        message: 'The model proposed "Drama" instead of "Movies". The deterministic policy candidate was retained.',
        mode: 'verification',
        source_format: 'confirm',
        deterministic_candidate: { library_id: 1, library_name: 'Movies' },
        proposed_destination: { library_id: 2, library_name: 'Drama' },
        raw_response: 'CONFIRM|2|Free-form provider rationale that must not persist',
      },
    };

    await classificationPersistenceService.logClassification(baseMetadata, result);

    const insertCall = db.query.mock.calls.find(c => c[0].includes('INSERT INTO classification_history'));
    const persistedMetadata = JSON.parse(insertCall[1][9]);
    expect(persistedMetadata.classification_details.ai_advisory).toEqual({
      version: 'classification.ai_advisory.v1',
      status_id: 'alternative_selected',
      message: 'The model proposed "Drama" instead of "Movies". The deterministic policy candidate was retained.',
      mode: 'verification',
      source_format: 'confirm',
      deterministic_candidate: { library_id: 1, library_name: 'Movies' },
      proposed_destination: { library_id: 2, library_name: 'Drama' },
    });
    expect(JSON.stringify(persistedMetadata)).not.toContain('raw_response');
    expect(JSON.stringify(persistedMetadata)).not.toContain('Free-form provider rationale');
  });

  test('persists only the bounded candidate-bound verification status', async () => {
    const result = {
      library: { id: 1, name: 'Movies' },
      confidence: 88,
      method: 'ai_analysis',
      reason: 'Matched',
      candidate_bound_verification: {
        version: 'classification.candidate_bound_verification.v1',
        status_id: 'confirmed',
        candidate_library_id: 1,
        provider_reason: 'The detailed model explanation must not persist',
      },
    };

    await classificationPersistenceService.logClassification(baseMetadata, result);

    const insertCall = db.query.mock.calls.find(c => c[0].includes('INSERT INTO classification_history'));
    const persistedMetadata = JSON.parse(insertCall[1][9]);
    expect(persistedMetadata.classification_details.candidate_bound_verification).toEqual({
      version: 'classification.candidate_bound_verification.v1',
      status_id: 'confirmed',
    });
    expect(JSON.stringify(persistedMetadata)).not.toContain('candidate_library_id');
    expect(JSON.stringify(persistedMetadata)).not.toContain('detailed model explanation');
  });

  test('persists only the bounded candidate-adjudication projection', async () => {
    const result = {
      library: { id: 1, name: 'Movies' },
      confidence: 71,
      method: 'policy_candidate_adjudication',
      reason: 'Operator review required',
      needs_clarification: true,
      candidate_adjudication: {
        version: 'policy.candidate_adjudication.v1',
        status_id: 'proposed',
        candidate_count: 2,
        proposed_destination: { library_id: 2, library_name: 'Family' },
        raw_reasoning: 'Do not retain this model thinking.',
        profile_evidence: { title: 'Also do not retain this.' },
      },
    };

    await classificationPersistenceService.logClassification(baseMetadata, result);

    const insertCall = db.query.mock.calls.find(c => c[0].includes('INSERT INTO classification_history'));
    const persistedMetadata = JSON.parse(insertCall[1][9]);
    expect(persistedMetadata.classification_details.candidate_adjudication).toEqual({
      version: 'policy.candidate_adjudication.v1',
      status_id: 'proposed',
      candidate_count: 2,
      proposed_destination: { library_id: 2, library_name: 'Family' },
    });
    expect(JSON.stringify(persistedMetadata)).not.toContain('model thinking');
    expect(JSON.stringify(persistedMetadata)).not.toContain('Also do not retain this');
  });

  test('persists only the allow-listed current-library retrieval telemetry projection', async () => {
    const result = {
      library: { id: 1, name: 'Movies' },
      confidence: 71,
      method: 'policy_candidate_adjudication',
      reason: 'Operator review required',
      needs_clarification: true,
      current_library_candidate_retrieval_telemetry: {
        version: 'current_library.candidate_retrieval_telemetry.v1',
        statusId: 'available',
        latencyBand: '25_to_99ms',
        candidateCount: 2,
        matchingCandidateCount: 1,
        directMatchCandidateCount: 1,
        title: 'Private catalog title',
        provider: 'Private provider',
        exactElapsedMs: 67,
      },
      candidate_contrastive_evidence: {
        version: 'policy.candidate_contrastive_evidence.v1',
        provenance_id: 'exact_tmdb_current_library_inventory',
        status_id: 'alternative_identity_match',
        library_ids: [2],
        catalog_title: 'Private catalog title',
      },
    };

    await classificationPersistenceService.logClassification(baseMetadata, result);

    const insertCall = db.query.mock.calls.find(c => c[0].includes('INSERT INTO classification_history'));
    const persistedMetadata = JSON.parse(insertCall[1][9]);
    expect(persistedMetadata.classification_details.current_library_candidate_retrieval_telemetry).toEqual({
      version: 'current_library.candidate_retrieval_telemetry.v1',
      status_id: 'available',
      latency_band: '25_to_99ms',
      candidate_count: 2,
      matched_candidate_count: 1,
      direct_match_candidate_count: 1,
    });
    expect(persistedMetadata.classification_details.candidate_contrastive_evidence).toEqual({
      version: 'policy.candidate_contrastive_evidence.v1',
      provenance_id: 'exact_tmdb_current_library_inventory',
      status_id: 'alternative_identity_match',
    });
    expect(JSON.stringify(persistedMetadata)).not.toContain('Private catalog title');
    expect(JSON.stringify(persistedMetadata)).not.toContain('Private provider');
    expect(JSON.stringify(persistedMetadata)).not.toContain('exactElapsedMs');
  });

  test('persists only a fixed leading-candidate correction signal snapshot', async () => {
    const result = {
      library: { id: 1, name: 'Movies' },
      confidence: 71,
      method: 'policy_candidate_adjudication',
      reason: 'Operator review required',
      needs_clarification: true,
      policyResult: {
        ranked: [
          {
            library_id: 1,
            library_name: 'Movies',
            score: 80,
            policy_terms: ['Private policy term'],
            candidate_diagnostics: {
              identity_evidence: { status_id: 'positive_specialized_evidence' },
              positive_sources: { profile: true, rag: true, pattern: true },
              rag_evidence_quality: { matches: [{ title: 'Private catalog title' }] },
            },
          },
          { library_id: 2, library_name: 'Documentaries', score: 68 },
        ],
      },
    };

    await classificationPersistenceService.logClassification(baseMetadata, result, Date.now());

    const insertCall = db.query.mock.calls.find(c => c[0].includes('INSERT INTO classification_history'));
    const persistedMetadata = JSON.parse(insertCall[1][9]);
    expect(persistedMetadata.classification_details.policy_candidate_correction_signal_snapshot)
      .toEqual({
        version: 'policy.candidate_correction_signal_snapshot.v1',
        score_margin_band_id: '5_to_14',
        evidence_source_states: [
          { source_id: 'item_identity', state_id: 'anchored' },
          { source_id: 'declared_policy', state_id: 'supporting' },
          { source_id: 'observed_library_profile', state_id: 'contextual' },
          { source_id: 'similar_item_retrieval', state_id: 'supporting' },
          { source_id: 'confirmed_outcomes', state_id: 'supporting' },
        ],
      });
    const snapshot = persistedMetadata.classification_details.policy_candidate_correction_signal_snapshot;
    expect(JSON.stringify(snapshot)).not.toContain('Private policy term');
    expect(JSON.stringify(snapshot)).not.toContain('Private catalog title');
  });

  test('sends Discord pending notification when bot is initialized and status is awaiting_decision', async () => {
    mockDiscordBotService.isInitialized = true;
    const result = {
      library: { id: 1, name: 'Movies' },
      confidence: 50,
      method: 'ai_analysis',
      reason: 'Low confidence',
      needs_clarification: false,
    };

    await classificationPersistenceService.logClassification(baseMetadata, result);

    expect(mockDiscordBotService.sendPendingDecisionNotification).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Test Movie', media_type: 'movie' }),
      expect.objectContaining({
        classification_id: 42,
        pending_reason: 'Low confidence',
      }),
    );
  });

  test('does not create notification when status is completed', async () => {
    libraryProfileService.getProfileStats.mockResolvedValue({ total: 5 });
    const result = {
      library: { id: 1, name: 'Movies' },
      confidence: 90,
      method: 'ai_analysis',
      reason: 'Strong match',
      needs_clarification: false,
    };

    await classificationPersistenceService.logClassification(baseMetadata, result);

    const notifCall = db.query.mock.calls.find(c => c[0].includes('INSERT INTO app_notifications'));
    expect(notifCall).toBeUndefined();
  });

  test('queues embedding generation via setImmediate when realtime is disabled', async () => {
    const setImmediateSpy = jest.spyOn(global, 'setImmediate').mockImplementation((fn) => { fn(); return { ref: jest.fn() }; });

    db.query.mockImplementation((sql) => {
      if (sql.includes('realtime_embedding_enabled')) return Promise.resolve({ rows: [{ realtime_embedding_enabled: false }] });
      if (sql.includes('INSERT INTO classification_history')) return Promise.resolve({ rows: [{ id: 10 }] });
      return Promise.resolve({ rows: [] });
    });
    libraryProfileService.getProfileStats.mockResolvedValue({ total: 5 });

    const result = {
      library: { id: 1, name: 'Movies' },
      confidence: 90,
      method: 'ai_analysis',
      needs_clarification: false,
    };

    await classificationPersistenceService.logClassification(baseMetadata, result);
    setImmediateSpy.mockRestore();
  });

  test('calls embeddingService.generateAndStore when realtime is enabled', async () => {
    db.query.mockImplementation((sql) => {
      if (sql.includes('realtime_embedding_enabled')) return Promise.resolve({ rows: [{ realtime_embedding_enabled: true }] });
      if (sql.includes('INSERT INTO classification_history')) return Promise.resolve({ rows: [{ id: 11 }] });
      return Promise.resolve({ rows: [] });
    });
    libraryProfileService.getProfileStats.mockResolvedValue({ total: 5 });
    embeddingService.generateAndStore.mockResolvedValue(undefined);

    const result = {
      library: { id: 1, name: 'Movies' },
      confidence: 90,
      method: 'ai_analysis',
      needs_clarification: false,
    };

    await classificationPersistenceService.logClassification(baseMetadata, result);
    expect(embeddingService.generateAndStore).toHaveBeenCalledWith(11, expect.objectContaining({ tmdb_id: 123 }));
  });
});

describe('persistRagLoopStageEvents', () => {
  test('does nothing when result has no events', async () => {
    await classificationPersistenceService.persistRagLoopStageEvents({
      classificationId: 1,
      metadata: {},
      result: {},
    });
    expect(ragLogger.logStageEvent).not.toHaveBeenCalled();
  });

  test('does nothing when events array is empty', async () => {
    await classificationPersistenceService.persistRagLoopStageEvents({
      classificationId: 1,
      metadata: {},
      result: { ragLoopLogContext: { events: [] } },
    });
    expect(ragLogger.logStageEvent).not.toHaveBeenCalled();
  });

  test('logs each event via ragLogger.logStageEvent', async () => {
    ragLogger.logStageEvent.mockResolvedValue({ logged: true });

    const result = {
      ragLoopLogContext: {
        mode: 'apply',
        strategy: 'hybrid',
        trigger: 'policy_prompt_select',
        correlationId: 'corr-1',
        traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
        spanId: '00f067aa0ba902b7',
        traceparent: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01',
        events: [
          { stage: 'gate', outcome: 'run', reason_code: 'policy_prompt_select' },
          { stage: 'retrieval_pass2', outcome: 'applied', reason_code: 'hybrid' },
        ],
      },
    };

    await classificationPersistenceService.persistRagLoopStageEvents({
      classificationId: 99,
      metadata: { tmdb_id: 1, media_type: 'movie', title: 'Test' },
      result,
    });

    expect(ragLogger.logStageEvent).toHaveBeenCalledTimes(2);
    const [firstCall] = ragLogger.logStageEvent.mock.calls;
    expect(firstCall[0]).toMatchObject({
      classification_id: 99,
      stage: 'gate',
      outcome: 'run',
      rollout_mode: 'apply',
      strategy: 'hybrid',
      trigger: 'policy_prompt_select',
      correlation_id: 'corr-1',
    });
    expect(firstCall[0]).not.toHaveProperty('metadata');
  });

  test('remaps strategy source stage to gate', async () => {
    ragLogger.logStageEvent.mockResolvedValue({ logged: false });

    const result = {
      ragLoopLogContext: {
        events: [
          { stage: 'strategy', outcome: 'strategy_selected', reason_code: 'hybrid' },
        ],
      },
    };

    await classificationPersistenceService.persistRagLoopStageEvents({
      classificationId: 5,
      metadata: {},
      result,
    });

    expect(ragLogger.logStageEvent).toHaveBeenCalledWith(
      expect.objectContaining({ stage: 'gate' }),
    );
  });

  test('emits rag metric when retrieval_pass2 applied event is logged', async () => {
    ragLogger.logStageEvent.mockResolvedValue({ logged: true });
    ragLogger.logOperation.mockResolvedValue(undefined);

    const result = {
      ragLoopLogContext: {
        events: [
          { stage: 'retrieval_pass2', outcome: 'applied', reason_code: 'hybrid' },
        ],
      },
    };

    await classificationPersistenceService.persistRagLoopStageEvents({
      classificationId: 7,
      metadata: {},
      result,
    });

    expect(ragLogger.logOperation).toHaveBeenCalledWith(
      'second_pass_retrieval_pass2',
      expect.any(Number),
      true,
      expect.any(Object),
    );
  });

  test('does not emit rag metric when logResult.logged is false', async () => {
    ragLogger.logStageEvent.mockResolvedValue({ logged: false });

    const result = {
      ragLoopLogContext: {
        events: [
          { stage: 'retrieval_pass2', outcome: 'applied', reason_code: 'hybrid' },
        ],
      },
    };

    await classificationPersistenceService.persistRagLoopStageEvents({
      classificationId: 8,
      metadata: {},
      result,
    });

    expect(ragLogger.logOperation).not.toHaveBeenCalled();
  });

  test('is fail-safe: swallows errors without throwing', async () => {
    ragLogger.logStageEvent.mockRejectedValue(new Error('db down'));

    const result = {
      ragLoopLogContext: {
        events: [{ stage: 'gate', outcome: 'run', reason_code: 'low_confidence' }],
      },
    };

    await expect(
      classificationPersistenceService.persistRagLoopStageEvents({
        classificationId: 9,
        metadata: {},
        result,
      }),
    ).resolves.not.toThrow();
  });

  test('names the caught failure with a fixed cause ID and no error text', async () => {
    ragErrorHandler.mapSecondPassError.mockImplementation(() => {
      throw new TypeError('reasonCode.trim is not a function token=fixture-secret');
    });

    await classificationPersistenceService.persistRagLoopStageEvents({
      classificationId: 10,
      metadata: {},
      result: { ragLoopLogContext: { events: [{ stage: 'gate', outcome: 'run', reason_code: 'low_confidence' }] } },
    });

    expect(ragLogger.logStageEvent).not.toHaveBeenCalled();
    expect(loggerModuleMock.logger.warn).toHaveBeenCalledTimes(1);
    expect(loggerModuleMock.logger.warn).toHaveBeenCalledWith('Failed to persist rag loop stage logs', {
      classificationId: 10,
      reasonCode: 'rag_stage_log_persist_failed',
      failureCauseId: 'internal_type_error',
    });
    expect(JSON.stringify(loggerModuleMock.logger.warn.mock.calls)).not.toContain('fixture-secret');
  });
});
