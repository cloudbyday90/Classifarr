/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: licensed under GPL-3.0
 * See LICENSE file for details.
 */

import { jest } from '@jest/globals';
import { parseOverseerrPayload } from '../services/classificationMetadataServiceShared.mjs';
import { ClassificationMetadataFailure } from '../services/classificationMetadataFailure.mjs';
import { projectLiveInventoryQueryMetadata } from '../services/liveInventoryLearnedProfile.mjs';
import { buildRetryPayload } from '../utils/classificationRetryPayloads.mjs';
import { currentPolicyReviewFixture } from './fixtures/currentPolicyReviewFixture.mjs';
import { rememberSavedCurrentPolicyReview } from '../services/currentPolicyReviewFrameLive.mjs';
import { issueContentsPlacementReceipt } from '../services/contentsPlacementReceipt.mjs';
import { createContentsEvaluationCollector } from '../services/libraryContentsCandidates.mjs';
import { bindNativeQuestionHandoff } from '../services/nativeQuestionHandoffBinding.mjs';
import {
  createClassificationService,
} from '../services/classificationServiceCore.mjs';
import {
  buildPolicyAutomationDecisionFromEvidenceProjection,
} from '../services/policyAutomationDecisionContract.mjs';
import {
  buildPolicyRuntimeQuestionReductionFromAutomationDecision,
  validatePolicyRuntimeQuestionReduction,
} from '../services/policyRuntimeQuestionReduction.mjs';
import {
  buildPolicyRuntimeEvidenceProjection,
} from '../services/policyRuntimeEvidenceProjection.mjs';
import {
  buildPolicyRuntimeQueueQuestionReductionProducer,
} from '../services/policyRuntimeQueueQuestionReductionProducer.mjs';

function buildValidRuntimeQuestionReductionPlan() {
  const automationDecision = buildPolicyAutomationDecisionFromEvidenceProjection({
    evidenceProjection: buildPolicyRuntimeEvidenceProjection({
      libraryProfile: {
        identityCandidates: [{
          label: 'Animated Movies',
          count: 12,
          confidence: 0.92,
          trusted: true,
        }],
      },
      operatorIntent: {
        routingTargets: ['Radarr Animated Movies'],
      },
      routingOutcomes: [{ label: 'Radarr route mapped', routed: true }],
      profileFreshness: {
        stale: false,
        updatedAt: '2026-07-25T12:00:00.000Z',
      },
    }),
    routing: {
      mapped: true,
      targetName: 'Radarr Animated Movies',
    },
  });
  const plan = buildPolicyRuntimeQuestionReductionFromAutomationDecision({
    automationDecision,
  });

  expect(validatePolicyRuntimeQuestionReduction(plan).ok).toBe(true);
  return plan;
}

function buildValidQueueQuestionReduction() {
  const result = buildPolicyRuntimeQueueQuestionReductionProducer({
    task: {
      id: 'queue-task-42',
      task_type: 'classification',
      attempts: 1,
    },
    runtimeEvidenceInput: {
      libraryProfile: {
        identityCandidates: [{ label: 'Animated Movies', count: 12, trusted: true }],
      },
      operatorIntent: {
        belongsHere: [{ key: 'purpose:genres:1', label: 'genres declared purpose' }],
      },
      profileFreshness: {
        key: 'library_profile',
        label: 'Library profile',
        stale: false,
        updatedAt: '2026-07-25T12:00:00.000Z',
      },
    },
    routing: {
      mapped: true,
      configured: true,
      targetId: 'radarr:4',
      arrConfigId: '4',
    },
    classification: { completed: true, status: 'completed' },
    policyEvaluation: {
      hardLimitsSatisfied: true,
      avoidRulesSatisfied: true,
      highRiskConflicts: [],
    },
  });

  expect(result.audit.ok).toBe(true);
  return result.queueQuestionReduction;
}

function boundHandoffBuilder(value) {
  return jest.fn(async ({ classificationResult }) => bindNativeQuestionHandoff({ ...value }, classificationResult, 6));
}

const isThresholdRead = sql => sql.includes('policy_auto_classify_threshold');
const thresholds = (policy, settings) => ({ rows: [{ library_id: 6, auto_classify_threshold: policy, prompt_threshold: 0, setting_value: settings }] });

function createService({ handoff, admission } = {}) {
  const logger = {
    debug: jest.fn(),
    error: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
  };
  const service = createClassificationService({
    queuedRoutingReplayGuard: { read: jest.fn().mockResolvedValue(null), admit: jest.fn().mockResolvedValue() },
    db: { query: jest.fn(async sql => (isThresholdRead(sql) ? thresholds(85, '85') : { rows: [] })) },
    tmdbService: {},
    discordBot: { isInitialized: false },
    contentTypeAnalyzer: {},
    clarificationService: {
      isRequireAllConfirmationsEnabled: jest.fn().mockResolvedValue(false),
    },
    classificationProgressStageService: {},
    classificationRetryService: {},
    classificationEvidenceService: {},
    classificationMetadataService: {
      parseOverseerrPayload: jest.fn().mockReturnValue({
        media_type: 'movie',
        tmdbId: 10674,
        title: 'Mulan',
        year: 1998,
        existingMetadata: {
          overview: 'A guarded test fixture.',
          genres: ['Animation'],
        },
        taskId: null,
      }),
    },
    classificationUtilsService: {},
    classificationRoutingService: {
      routeToArr: jest.fn().mockResolvedValue({
        attempted: true,
        routed: true,
        reason: 'routed',
      }),
    },
    libraryRulesService: {},
    libraryLabelsService: {},
    classificationLearnedCorrectionsService: {},
    classificationAiService: {},
    classificationPersistenceService: {
      logClassification: jest.fn().mockResolvedValue(94),
      persistRagLoopStageEvents: jest.fn().mockResolvedValue(),
    },
    classificationRagLoopService: {},
    classificationAuthoritativeSignalService: {},
    createLogger: jest.fn().mockReturnValue(logger),
    idleDetector: { recordActivity: jest.fn() },
    classificationPolicyPathService: {},
    classificationLegacySignalPathService: {},
    policyNativeClassificationQuestionHandoffService: handoff || {
      build: jest.fn().mockResolvedValue({ plan: null }),
    },
    policyRuntimeQuestionPersistenceAdmissionService: admission,
  });

  service.runDecisionTree = jest.fn().mockResolvedValue({
    library: { id: 6, name: 'Animated Movies' },
    confidence: 95,
    method: 'policy_auto',
    reason: 'Server-owned policy result',
    policyResult: {
      action: 'auto_classify',
      library: { library_id: 6, library_name: 'Animated Movies' },
    },
  });

  return service;
}

describe('supported classification content', () => {
  test('the core confidence-notification handoff receives the acknowledged saved frame without changing the request metadata', async () => {
    const service = createService(); let value, originalMetadata;
    service.discordBot.isInitialized = true;
    service.discordBot.sendConfidenceBasedNotification = jest.fn();
    service.runDecisionTree = jest.fn(async metadata => {
      originalMetadata = metadata; value = await currentPolicyReviewFixture({ item: metadata });
      return value.published;
    });
    service.classificationPersistenceService.logClassification.mockImplementation(async (metadata, result) => {
      rememberSavedCurrentPolicyReview(result, { ...metadata, classification_details: { current_policy_review: value.frame } }, 94);
      return 94;
    });
    await service.classify({ media: { tmdbId: 10674 } });
    expect(originalMetadata.classification_details).toBeUndefined();
    expect(service.discordBot.sendConfidenceBasedNotification).toHaveBeenCalledWith(expect.objectContaining({ classification_details: {
      current_policy_review: expect.objectContaining({ classification_id: '94', status: 'recorded' }),
    } }), expect.objectContaining({ classification_id: 94 }));
  });

  test('a saved decision is noted for a later comparison, only while something is there to note it', async () => {
    const service = createService();
    const { logClassification } = service.classificationPersistenceService;
    await service.classify({ media: { tmdbId: 10674 } });
    expect(logClassification.mock.calls[0]).toHaveLength(3);

    const record = jest.fn();
    service.readContentsRequestRecorder = () => ({ record });
    await service.classify({ media: { tmdbId: 10674 } });
    const [metadata, result, , { onPersisted, ...context }] = logClassification.mock.calls[1];
    expect(context).toEqual({});
    onPersisted({ classificationId: 94, status: 'routed' });
    expect(record).toHaveBeenCalledWith({ classificationId: 94, status: 'routed', metadata, result, contents: null });
  });

  test('queue replay returns saved uncertainty without classification, routing or notification', async () => {
    const service = createService();
    const saved = { recovered: true, classification_id: 94, routingOutcome: { routeResult: { routed: false } } };
    service.queuedRoutingReplayGuard.read.mockResolvedValue(saved);
    expect(await service.classifyQueueTask({ id: 42, claim_token: 'claim' })).toBe(saved);
    expect(service.runDecisionTree).not.toHaveBeenCalled();
    expect(service.classificationRoutingService.routeToArr).not.toHaveBeenCalled();
    expect(service.queuedRoutingReplayGuard.admit).not.toHaveBeenCalled();
  });

  test('queue routing requires committed admission and captures the received claim', async () => {
    const service = createService();
    const task = { id: 42, claim_token: 'original', task_type: 'classification' };
    service.queuedRoutingReplayGuard.read.mockImplementation(async () => { task.claim_token = 'replaced'; return null; });
    service.queuedRoutingReplayGuard.admit.mockRejectedValue(new Error('lost_claim'));
    await expect(service.classifyQueueTask(task)).rejects.toThrow('lost_claim');
    expect(service.queuedRoutingReplayGuard.admit).toHaveBeenCalledWith({ id: 42, claim_token: 'original' }, 94);
    expect(service.classificationRoutingService.routeToArr).not.toHaveBeenCalled();
  });

  test('a non-routing queue decision waits for review without consuming routing admission', async () => {
    const service = createService();
    service.clarificationService.isRequireAllConfirmationsEnabled.mockResolvedValue(true);
    service.classificationRoutingService.ensureDecisionQuestion = jest.fn(async ({ result }) => {
      Object.assign(result, { needs_clarification: true, pending_reason: 'Confirm first', policy_question: { question: 'Send it here?' } });
      return result;
    });
    await service.classifyQueueTask({ id: 42, claim_token: 'claim' });
    expect(service.queuedRoutingReplayGuard.admit).not.toHaveBeenCalled();
    expect(service.classificationRoutingService.routeToArr).not.toHaveBeenCalled();
    expect(service.db.query).toHaveBeenCalledWith(expect.stringContaining("status = 'awaiting_decision'"),
      ['Confirm first', JSON.stringify({ question: 'Send it here?' }), 94, 'policy_auto', null]);
  });

  test.each(['music', 'artist', 'album', 'track', undefined])(
    'rejects %s before enrichment, policy evaluation, persistence, or routing', async mediaType => {
      const service = createService();
      service.classificationMetadataService.parseOverseerrPayload = parseOverseerrPayload;
      const enrich = jest.spyOn(service, 'enrichWithTMDB');
      await expect(service.classify({ media: { media_type: mediaType, tmdbId: 7 }, title: 'Movie soundtrack' }))
        .rejects.toThrow('Only movies and TV shows are supported');
      expect(enrich).not.toHaveBeenCalled();
      expect(service.runDecisionTree).not.toHaveBeenCalled();
      expect(service.classificationPersistenceService.logClassification).not.toHaveBeenCalled();
      expect(service.classificationRoutingService.routeToArr).not.toHaveBeenCalled();
    });
});

describe('an automatic placement that is held', () => {
  const task = { id: 42, claim_token: 'claim' };
  const pauseOf = corrected => ({ rows: [{ corrected, placements: 20, resumed_at: null }] });
  const isPauseRead = sql => sql.includes('automatic_placement_resumed_at');

  function createHeldService({ readPause = async () => pauseOf(0), policy = 85, settings = '85', readThresholds = async () => thresholds(policy, settings),
    excluded = [], method = 'policy_auto', confidence = 95, score = confidence } = {}) {
    const service = createService();
    service.db.query.mockImplementation(async (sql) => {
      if (isPauseRead(sql)) return readPause();
      return isThresholdRead(sql) ? readThresholds() : { rows: [], rowCount: 0 };
    });
    service.classificationRoutingService.ensureDecisionQuestion = jest.fn(async ({ result }) => Object.assign(result,
      { pending_reason: 'Missing evidence', policy_question: { question: 'Send it here?' } }));
    service.discordBot = { isInitialized: true, sendConfidenceBasedNotification: jest.fn() };
    const policyResult = { action: 'auto_classify', library: { library_id: 6 }, ranked: [{ library_id: 6, score }] };
    const collector = createContentsEvaluationCollector({ media_type: 'movie' });
    collector.record({ id: 1, library_id: 6 }, { candidate_diagnostics: { policy_constraints: { failed: false, unknown_count: 0 } } });
    for (const libraryId of excluded) {
      collector.record({ id: libraryId, library_id: libraryId }, { native_intent_runtime: { statusId: 'native_intent_runtime_hard_limit_unknown' },
        candidate_diagnostics: { policy_constraints: { failed: false, unknown_count: 1 } } });
    }
    service.runDecisionTree = jest.fn(async () => ({ library: { id: 6, name: 'Animated Movies' }, confidence, method, policyResult: collector.attachTo(policyResult) }));
    return service;
  }
  const notified = service => service.discordBot.sendConfidenceBasedNotification.mock.calls[0][1];

  test.each([
    ['library_paused', 'its library is paused', { readPause: async () => pauseOf(3) }],
    ['library_paused', 'its library is paused and only the threshold was met', { readPause: async () => pauseOf(3), method: 'signal_calculation' }],
    ['hard_limit_unreadable', 'another library was left out for a limit nobody could check', { excluded: [9], readPause: async () => pauseOf(3) }],
    ['placement_pause_unknown', 'the pause cannot be read', { readPause: async () => { throw new Error('invented outage'); } }],
  ])('waits as %s when %s, before the queue admits it and before anything is sent', async (reason, _name, options) => {
    const service = createHeldService(options);
    const { routingOutcome, confidence } = await service.classifyQueueTask(task);
    expect(routingOutcome).toMatchObject({ shouldRoute: false, reason, routeResult: { attempted: false, routed: false } });
    expect(confidence).toBe(95);
    expect(service.queuedRoutingReplayGuard.admit).not.toHaveBeenCalled();
    expect(service.classificationRoutingService.routeToArr).not.toHaveBeenCalled();
    expect(service.db.query).toHaveBeenCalledWith(expect.stringContaining("status = 'awaiting_decision'"),
      [expect.not.stringContaining('Missing evidence'), JSON.stringify({ question: 'Send it here?' }), 94, options.method ?? 'policy_auto', expect.stringContaining(reason)]);
    expect(service.db.query).toHaveBeenLastCalledWith(expect.stringContaining('UPDATE classification_history'), [reason, null, null, '94']);
    expect(notified(service)).toMatchObject({ needs_clarification: true, placed_automatically: false });
  });

  test('waits when the pause is not read in time', async () => {
    jest.useFakeTimers();
    try {
      const service = createHeldService({ readPause: () => new Promise(() => {}) });
      const classified = service.classify({ media: { tmdbId: 10674 } });
      await jest.advanceTimersByTimeAsync(5000);
      expect((await classified).routingOutcome).toMatchObject({ shouldRoute: false, reason: 'placement_pause_unknown' });
      expect(service.classificationRoutingService.routeToArr).not.toHaveBeenCalled();
    } finally { jest.useRealTimers(); }
  });

  test('says that its library is paused, also when its confidence is too low', async () => {
    const service = createHeldService({ readPause: async () => pauseOf(3), confidence: 65 });
    expect((await service.classifyQueueTask(task)).routingOutcome.reason).toBe('library_paused');
  });

  describe.each([
    ['from the queue', service => service.classifyQueueTask(task), 1],
    ['outside the queue', service => service.classify({ media: { tmdbId: 10674 } }), 0],
  ])('%s', (_path, classify, admissions) => {
    const expectSent = async (options, isSent, reason) => {
      const service = createHeldService(options);
      const { routingOutcome } = await classify(service);
      expect(routingOutcome).toMatchObject({ shouldRoute: isSent, reason });
      expect(service.queuedRoutingReplayGuard.admit).toHaveBeenCalledTimes(isSent ? admissions : 0);
      expect(service.classificationRoutingService.routeToArr).toHaveBeenCalledTimes(isSent ? 1 : 0);
      expect(notified(service)).toMatchObject({ placed_automatically: isSent });
      return service;
    };

    test.each([
      ['both thresholds are met', { confidence: 85 }, true, 'policy_auto'],
      ['both thresholds are met without the policy naming it', { confidence: 85, method: 'signal_calculation' }, true, 'policy_threshold_met'],
      ['a fraction is missing', { confidence: 84.9 }, false, 'below_automatic_threshold'],
      ['only the policy is satisfied', { confidence: 90, policy: 80, settings: '95' }, false, 'below_automatic_threshold'],
      ['only the policy is satisfied and does not name it', { confidence: 90, policy: 80, settings: '95', method: 'signal_calculation' }, false, 'below_automatic_threshold'],
      ['only Settings is satisfied, whatever called it automatic', { confidence: 88, policy: 90 }, false, 'below_automatic_threshold'],
      ['its confidence comes from another library', { confidence: 92, score: 86, settings: '90' }, false, 'below_automatic_threshold'],
      ['its policy has no score, but leads with the library', { confidence: 100, score: NaN }, true, 'policy_auto'],
      ['its confidence is below what every placement needs', { confidence: 69.9, policy: 50, settings: '1' }, false, 'low_confidence'],
      ['its confidence is what every placement needs', { confidence: 70, policy: 50, settings: '1' }, true, 'policy_auto'],
      ['its library is paused as well', { confidence: 50, readPause: async () => pauseOf(3) }, false, 'library_paused'],
      ['a method that is not the policy engine names it', { confidence: 100, method: 'similar_titles' }, false, 'threshold_not_met'],
    ])('when %s', async (_name, options, isSent, reason) => { await expectSent(options, isSent, reason); });

    test.each([
      ['do not exist', async () => ({ rows: [] })], ['cannot be read', async () => { throw new Error('invented outage'); }],
      ['are not an answer', async () => undefined], ['lack the one in Settings', async () => thresholds(85, null)],
      ['lack the one of the policy', async () => thresholds(null, '85')],
    ])('waits when the thresholds %s', async (_name, readThresholds) => {
      const service = await expectSent({ confidence: 100, readThresholds }, false, 'automatic_threshold_unknown');
      expect(service.db.query).toHaveBeenCalledWith(expect.stringContaining("status = 'awaiting_decision'"),
        ['Classifarr could not read the threshold for automatic placement.', JSON.stringify({ question: 'Send it here?' }), 94, 'policy_auto',
          expect.stringContaining('automatic_threshold_unknown')]);
    });

    test('reads the thresholds again for each title', async () => {
      const answers = ['95', '85'];
      const service = createHeldService({ confidence: 90, readThresholds: async () => thresholds(85, answers.shift()) });
      expect((await classify(service)).routingOutcome.reason).toBe('below_automatic_threshold');
      expect((await classify(service)).routingOutcome.reason).toBe('policy_auto');
    });

    test('goes to the library that the operator chose for it before', async () => {
      const service = createHeldService({ confidence: 86, settings: '95' });
      service.buildAutoRouteDecision = jest.fn().mockReturnValue({ shouldRoute: true, reason: 'remembered_placement' });
      await classify(service);
      expect(service.classificationRoutingService.routeToArr).toHaveBeenCalledTimes(1);
      expect(service.db.query.mock.calls.filter(([sql]) => isThresholdRead(sql))).toEqual([]);
    });
  });

  test('is sent otherwise, and only then told to be placed automatically', async () => {
    const service = createHeldService({ readPause: async () => pauseOf(2) });
    await service.classifyQueueTask(task);
    expect(service.queuedRoutingReplayGuard.admit).toHaveBeenCalledTimes(1);
    expect(service.classificationRoutingService.routeToArr).toHaveBeenCalledTimes(1);
    expect(service.db.query.mock.calls.filter(([sql]) => isPauseRead(sql))).toHaveLength(1);
    expect(notified(service)).toMatchObject({ classification_id: 94, placed_automatically: true });

    const refused = createHeldService();
    refused.classificationRoutingService.routeToArr.mockResolvedValue({ attempted: true, routed: false, reason: 'arr_add_failed' });
    await refused.classify({ media: { tmdbId: 10674 } });
    expect(notified(refused)).toMatchObject({ placed_automatically: false });
  });

  test('is never looked for when the operator already decided on the title', async () => {
    const service = createHeldService({ readPause: async () => pauseOf(3), excluded: [9] });
    service.buildAutoRouteDecision = jest.fn().mockReturnValue({ shouldRoute: true, reason: 'remembered_placement' });
    await service.classify({ media: { tmdbId: 10674 } });
    expect(service.classificationRoutingService.routeToArr).toHaveBeenCalledTimes(1);
    expect(service.db.query.mock.calls.filter(([sql]) => isPauseRead(sql))).toEqual([]);
    expect(notified(service)).toMatchObject({ placed_automatically: false });
  });
});

describe('a decision that what the libraries hold takes part in', () => {
  const decision = Object.freeze({ status: 'strong', libraryId: 9 });

  function createCombinedService({ placed = true, ...options } = {}) {
    const service = createService(options);
    service.combinePlacement = jest.fn(async ({ result, metadata }) => ({ contents: decision, isPlaced: placed,
      result: placed ? issueContentsPlacementReceipt({ library: { id: 9, name: 'Invented Shelf' }, method: 'library_contents', confidence: 96.4,
        policyResult: result.policyResult, needs_clarification: false }, metadata) : result }));
    return service;
  }

  test('is saved and sent as decided, and the policies no longer ask about it', async () => {
    const handoff = { build: boundHandoffBuilder({ plan: buildValidRuntimeQuestionReductionPlan() }) };
    const service = createCombinedService({ handoff }), record = jest.fn();
    service.readContentsRequestRecorder = () => ({ record });
    const answer = await service.classify({ media: { tmdbId: 10674 } });

    expect(answer).toMatchObject({ method: 'library_contents', confidence: 96.4, destination: { libraryId: 9 }, runtimeQuestionReductionPlan: null,
      routingOutcome: { shouldRoute: true, reason: 'contents_strong_match', routeResult: { routed: true } } });
    expect(handoff.build).not.toHaveBeenCalled();
    const [metadata, saved, , { onPersisted }] = service.classificationPersistenceService.logClassification.mock.calls[0];
    expect(saved).toMatchObject({ library: { id: 9 }, method: 'library_contents' });
    onPersisted({ classificationId: 94, status: 'completed' });
    expect(record).toHaveBeenCalledWith({ classificationId: 94, status: 'completed', metadata, result: saved, contents: decision });
    expect(service.classificationRoutingService.routeToArr).toHaveBeenCalledWith(metadata, { id: 9, name: 'Invented Shelf' });
  });

  test('gets what would place the title, whether somebody waits for the answer, and the way to stop', async () => {
    const service = createCombinedService({ placed: false }), { signal } = new AbortController();
    await service.classify({ media: { tmdbId: 10674 } }, { signal });
    await service.classifyQueueTask({ id: 42, claim_token: 'claim', task_type: 'classification' }, { media: { tmdbId: 10674 } });
    const [direct, queued] = service.combinePlacement.mock.calls.map(([request]) => request);
    expect(direct).toMatchObject({ mediaType: 'movie', isQueued: false, route: { shouldRoute: true, reason: 'policy_auto' } });
    expect(direct.signal).toBe(signal);
    expect(queued).toMatchObject({ mediaType: 'movie', isQueued: true });
  });

  test.each([
    ['while the contents were compared', service => { service.combinePlacement = jest.fn(async () => { throw new DOMException('stopped', 'AbortError'); }); }],
    ['right after the decision', (service, controller) => {
      const combine = service.combinePlacement;
      service.combinePlacement = async request => { const combined = await combine(request); controller.abort(); return combined; };
    }],
  ])('saves, sends and announces nothing for a title that was cancelled %s', async (_when, cancel) => {
    const service = createCombinedService(), controller = new AbortController();
    service.discordBot = { isInitialized: true, sendConfidenceBasedNotification: jest.fn() };
    cancel(service, controller);
    await expect(service.classify({ media: { tmdbId: 10674 } }, { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(service.classificationPersistenceService.logClassification).not.toHaveBeenCalled();
    expect(service.classificationRoutingService.routeToArr).not.toHaveBeenCalled();
    expect(service.discordBot.sendConfidenceBasedNotification).not.toHaveBeenCalled();
  });

  test('is left out when the chosen library is not a valid one: that stays a question', async () => {
    const service = createCombinedService();
    service.runDecisionTree.mockResolvedValue({ library: { id: 'not-a-library', name: 'Invented Shelf' }, confidence: 95, method: 'policy_auto' });
    const { routingOutcome } = await service.classify({ media: { tmdbId: 10674 } });
    expect(service.combinePlacement).not.toHaveBeenCalled();
    expect(routingOutcome.shouldRoute).toBe(false);
    expect(service.classificationRoutingService.routeToArr).not.toHaveBeenCalled();
  });
});

describe('organization metadata arrival and retry parity', () => {
  test('conflicting IDs stop before provider reads, title search or routing', async () => {
    const service = createService();
    service.classificationMetadataService.parseOverseerrPayload = parseOverseerrPayload;
    service.tmdbService.search = jest.fn();
    service.classificationMetadataService.enrichWithTMDB = jest.fn();
    await expect(service.classify({ title: 'Do not search', media_type: 'movie', tmdb_id: 42, media: { tmdbId: 99 } }))
      .rejects.toMatchObject({ code: 'request_identity_conflict' });
    expect(service.classificationMetadataService.enrichWithTMDB).not.toHaveBeenCalled();
    expect(service.tmdbService.search).not.toHaveBeenCalled();
    expect(service.runDecisionTree).not.toHaveBeenCalled();
  });

  test('classification report keeps the actual lookup context and safe boundary stack', async () => {
    const service = createService();
    service.classificationProgressStageService.updateStage = jest.fn();
    const error = new ClassificationMetadataFailure({ response: { status: 404, data: 'private' } }, true,
      { tmdbId: 42, mediaType: 'movie', token: 'private' });
    service.classificationMetadataService.parseOverseerrPayload = parseOverseerrPayload;
    service.classificationMetadataService.enrichWithTMDB = jest.fn().mockRejectedValue(error);
    await expect(service.classifyQueueTask({ id: '9007199254740993', claim_token: 'private' }, {
      media_type: 'movie', tmdb_id: 42, taskId: '9007199254740992',
    })).rejects.toBe(error);
    expect(service.logger.error).toHaveBeenCalledWith('Classification error', expect.objectContaining({
      error: 'Classification metadata lookup failed', taskId: '9007199254740993', tmdbId: 42,
      mediaType: 'movie', provider: 'tmdb', stage: 'metadata_fetch', operation: 'details',
      reasonCode: 'task_metadata_not_found', metadataFailure: error.observation,
      failureReference: expect.stringMatching(/^[a-f0-9-]{36}$/),
    }), { error });
    expect(JSON.stringify(service.logger.error.mock.calls)).not.toContain('private');
    expect(error.stack).toContain('ClassificationMetadataFailure');
    expect(error.stack).not.toContain('persistToDb');
  });

  test.each(['movie', 'tv'].flatMap(type => ['existing', 'id', 'search', 'basic'].map(path => [type, path])))
  ('preserves %s organizations through %s and retry without routing', async (mediaType, path) => {
    const service = createService();
    service.classificationMetadataService.parseOverseerrPayload = parseOverseerrPayload;
    const companies = [{ id: 1, name: 'Studio One' }, { id: 2, name: 'Studio Two' }];
    const source = { studio: 'Studio One', production_companies: companies };
    const payload = { title: 'Synthetic arrival', media_type: mediaType, ...source,
      ...(path === 'existing' ? { overview: 'Synthetic description', genres: ['Drama'] } : {}),
      ...(['existing', 'id'].includes(path) ? { tmdb_id: 900 } : {}) };
    service.tmdbService.search = jest.fn().mockResolvedValue(path === 'search' ? [{ id: 900 }] : []);
    service.classificationMetadataService.enrichWithTMDB = jest.fn().mockResolvedValue({
      tmdb_id: 900, media_type: mediaType, overview: 'Synthetic description', genres: ['Drama'], production_companies: companies,
    });
    const seen = [];
    service.runDecisionTree = jest.fn(async metadata => { seen.push(metadata); throw new Error('stop_before_side_effects'); });
    await expect(service.classify(payload)).rejects.toThrow('stop_before_side_effects');
    expect(seen[0]).toEqual(expect.objectContaining(source));
    expect(projectLiveInventoryQueryMetadata(seen[0]).studio).toBe('studio one');
    const retry = buildRetryPayload({ tmdb_id: seen[0].tmdb_id, media_type: mediaType }, seen[0]);
    await expect(service.classify(retry)).rejects.toThrow('stop_before_side_effects');
    expect(seen[1]).toEqual(expect.objectContaining(source));
    expect(projectLiveInventoryQueryMetadata(seen[1])).toEqual(projectLiveInventoryQueryMetadata(seen[0]));
    expect(service.classificationRoutingService.routeToArr).not.toHaveBeenCalled();
    expect(service.classificationPersistenceService.logClassification).not.toHaveBeenCalled();
  });

  const SAVED_QUALITIES = [['4k', '4k'], ['standard', 'standard'], ['unknown', 'unknown'], [undefined, 'unknown']];
  test.each(['existing', 'id', 'search', 'basic'].flatMap(path => SAVED_QUALITIES.map(qualities => [path, ...qualities])))
  ('through %s, a request parsed as %s is saved as %s with the title', async (path, requestQuality, quality) => {
    const service = createService();
    service.classificationMetadataService.parseOverseerrPayload.mockReturnValue({ media_type: 'movie', title: 'Synthetic arrival',
      tmdbId: ['existing', 'id'].includes(path) ? 900 : null, taskId: null, requestQuality,
      existingMetadata: path === 'existing' ? { overview: 'Synthetic description', genres: ['Drama'] } : {} });
    service.tmdbService.search = jest.fn().mockResolvedValue(path === 'search' ? [{ id: 900 }] : []);
    service.classificationMetadataService.enrichWithTMDB = jest.fn().mockResolvedValue({ tmdb_id: 900, media_type: 'movie' });
    await service.classify({});
    expect(service.classificationPersistenceService.logClassification.mock.calls[0][0].request).toEqual({ quality });
  });
});

describe('classificationServiceCore native question-reduction handoff', () => {
  test.each([true, false])('does not invent English in the metadata path (existing=%s)', async existing => {
    const service = createService();
    if (!existing) {
      service.classificationMetadataService.parseOverseerrPayload.mockReturnValue({
        media_type: 'movie', tmdbId: null, title: 'Fixture', year: 2001, existingMetadata: {}, taskId: null,
      });
      service.tmdbService.search = jest.fn().mockResolvedValue([]);
    }
    await service.classify({});
    expect(service.runDecisionTree).toHaveBeenCalledWith(expect.objectContaining({ original_language: null }), 'movie', null);
  });

  test('returns a validated runtime plan without changing the routing decision path', async () => {
    const runtimeQuestionReductionPlan = buildValidRuntimeQuestionReductionPlan();
    const handoff = {
      build: boundHandoffBuilder({ plan: runtimeQuestionReductionPlan }),
    };
    const service = createService({ handoff });

    const result = await service.classify({ media: { tmdbId: 10674 } });

    expect(handoff.build).toHaveBeenCalledWith({
      classificationResult: expect.objectContaining({
        library: { id: 6, name: 'Animated Movies' },
        method: 'policy_auto',
      }),
    });
    expect(service.classificationRoutingService.routeToArr).toHaveBeenCalledTimes(1);
    expect(result).toEqual(expect.objectContaining({
      classification_id: 94,
      destination: {
        libraryId: 6,
        libraryName: 'Animated Movies',
      },
      runtimeQuestionReductionPlan,
      routingOutcome: expect.objectContaining({
        routeResult: expect.objectContaining({
          routed: true,
        }),
      }),
    }));
  });

  test('keeps a successful classification operational when the supplemental handoff fails', async () => {
    const handoff = {
      build: jest.fn().mockRejectedValue(new Error('handoff unavailable')),
    };
    const service = createService({ handoff });

    const result = await service.classify({ media: { tmdbId: 10674 } });

    expect(result.success).toBe(true);
    expect(result.runtimeQuestionReductionPlan).toBeNull();
    expect(service.classificationRoutingService.routeToArr).toHaveBeenCalledTimes(1);
  });

  test('suppresses an invalid supplemental plan without changing classification or routing', async () => {
    const handoff = {
      build: jest.fn().mockResolvedValue({
        plan: { version: 'policy.runtime_question_reduction.v1' },
      }),
    };
    const service = createService({ handoff });

    const result = await service.classify({ media: { tmdbId: 10674 } });

    expect(result.success).toBe(true);
    expect(result.runtimeQuestionReductionPlan).toBeNull();
    expect(service.classificationRoutingService.routeToArr).toHaveBeenCalledTimes(1);
  });

  test('emits queue-bound proof and suppresses the direct terminal proof for queue classification', async () => {
    const runtimeQuestionReductionPlan = buildValidRuntimeQuestionReductionPlan();
    const runtimeQueueQuestionReduction = buildValidQueueQuestionReduction();
    const handoff = {
      build: boundHandoffBuilder({
        plan: runtimeQuestionReductionPlan,
        queueQuestionReduction: runtimeQueueQuestionReduction,
      }),
    };
    const service = createService({ handoff });
    const task = { id: 'queue-task-42', task_type: 'classification', attempts: 1 };

    const result = await service.classifyQueueTask(task, { media: { tmdbId: 10674 } });

    expect(handoff.build).toHaveBeenCalledWith({
      classificationResult: expect.objectContaining({
        library: { id: 6, name: 'Animated Movies' },
      }),
      queueTask: task,
    });
    expect(result.runtimeQuestionReductionPlan).toBeNull();
    expect(result.runtimeQueueQuestionReduction).toEqual(runtimeQueueQuestionReduction);
    expect(JSON.stringify(result)).not.toContain('queue-task-42');
  });

  test('persists an admitted native question through the existing pending path and skips routing', async () => {
    const runtimeQuestionReductionPlan = buildValidRuntimeQuestionReductionPlan();
    const persistedQuestion = {
      version: 'policy.runtime_question_persistence.v1',
      question: 'Should this item be resolved here?',
      options: [{ label: 'Resolve current item', library_id: 6 }],
      runtimeQuestion: runtimeQuestionReductionPlan.question,
      runtimeQuestionReductionPlan,
    };
    const admission = {
      admit: jest.fn().mockReturnValue({
        ok: true,
        statusId: 'admitted',
        reasonId: 'hard_limit_review_required',
        classificationPatch: {
          needs_clarification: true,
          clarification: persistedQuestion,
          policy_question: persistedQuestion,
          pending_reason: 'Classifarr needs an operator decision.',
        },
        audit: { ok: true },
      }),
    };
    const handoff = {
      build: boundHandoffBuilder({ plan: runtimeQuestionReductionPlan }),
    };
    const service = createService({ handoff, admission });

    const result = await service.classify({ media: { tmdbId: 10674 } });

    expect(admission.admit).toHaveBeenCalledWith({
      classificationResult: expect.objectContaining({
        library: { id: 6, name: 'Animated Movies' },
      }),
      handoff: expect.objectContaining({ plan: runtimeQuestionReductionPlan }),
    });
    expect(service.classificationPersistenceService.logClassification).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({
        needs_clarification: true,
        policy_question: persistedQuestion,
      }),
      expect.any(Number),
    );
    expect(service.classificationRoutingService.routeToArr).not.toHaveBeenCalled();
    expect(result).toEqual(expect.objectContaining({
      runtimeQuestionPersistence: {
        statusId: 'admitted',
        reasonId: 'hard_limit_review_required',
      },
      routingOutcome: expect.objectContaining({
        reason: 'not_final',
      }),
    }));
  });

  test.each(['changed-selection', 'copied-handoff', 'erased-plan', 'changed-audit', 'changed-version', 'new-side-effect'])(
    'holds a direct classification with a %s', async kind => {
    const plan = buildValidRuntimeQuestionReductionPlan();
    const service = createService({ handoff: { build: async ({ classificationResult }) => {
      const handoff = bindNativeQuestionHandoff({
        plan, version: 1, audit: { ok: true }, sideEffects: { routingExecuted: false },
      }, classificationResult, 6);
      if (kind === 'copied-handoff') return { ...handoff };
      if (kind === 'changed-selection') classificationResult.library = { id: 7, name: 'Other library' };
      if (kind === 'erased-plan') handoff.plan = null;
      if (kind === 'changed-audit') handoff.audit.ok = false;
      if (kind === 'changed-version') handoff.version = 2;
      if (kind === 'new-side-effect') handoff.sideEffects.routingExecuted = true;
      return handoff;
    } } });
    const priorQuestion = { question: 'Existing review question' };
    const decision = await service.runDecisionTree();
    decision.policy_question = priorQuestion;
    const beforeAutomaticRoute = jest.fn();

    const result = await service.classify({ media: { tmdbId: 10674 } }, { beforeAutomaticRoute });

    expect(result).toMatchObject({ destination: { libraryId: null, libraryName: null }, runtimeQuestionReductionPlan: null,
      runtimeQueueQuestionReduction: null, routingOutcome: { shouldRoute: false } });
    const saved = service.classificationPersistenceService.logClassification.mock.calls[0][1];
    expect(saved).toMatchObject({ library: null, needs_clarification: true });
    expect(saved.policy_question).toBe(priorQuestion);
    expect(beforeAutomaticRoute).not.toHaveBeenCalled();
    expect(service.classificationRoutingService.routeToArr).not.toHaveBeenCalled();
  });

  test.each(['history', 'route-barrier', 'provider', 'notification'])(
    'withholds changed proof after the %s await and preserves the actual route outcome', async stage => {
      const plan = buildValidRuntimeQuestionReductionPlan();
      const handoff = { build: boundHandoffBuilder({ plan }) };
      const service = createService({ handoff });
      const decision = await service.runDecisionTree();
      const changeSelection = () => { decision.library = { id: 7, name: 'Other library' }; };
      const beforeAutomaticRoute = jest.fn();
      if (stage === 'history') {
        service.classificationPersistenceService.logClassification.mockImplementation(async () => {
          changeSelection();
          return 94;
        });
      }
      if (stage === 'route-barrier') beforeAutomaticRoute.mockImplementation(async () => changeSelection());
      if (stage === 'provider') {
        service.classificationRoutingService.routeToArr.mockImplementation(async () => {
          decision.library = null;
          return { routed: true };
        });
      }
      if (stage === 'notification') {
        service.discordBot.isInitialized = true;
        service.discordBot.sendConfidenceBasedNotification = jest.fn(async () => changeSelection());
      }

      const result = await service.classify({ media: { tmdbId: 10674 } }, { beforeAutomaticRoute });

      const providerEntered = stage === 'provider' || stage === 'notification';
      expect(result).toMatchObject({
        destination: { libraryId: null, libraryName: null },
        runtimeQuestionReductionPlan: null,
        runtimeQueueQuestionReduction: null,
        routingOutcome: { shouldRoute: providerEntered },
      });
      expect(beforeAutomaticRoute).toHaveBeenCalledTimes(stage === 'history' ? 0 : 1);
      expect(service.classificationRoutingService.routeToArr).toHaveBeenCalledTimes(providerEntered ? 1 : 0);
      if (providerEntered) {
        expect(service.db.query).toHaveBeenCalledWith(expect.any(String), expect.arrayContaining(['routed']));
        expect(result.routingOutcome.routeResult.routed).toBe(true);
      }
    },
  );

  test.each([false, true])('holds a malformed selection and preserves existing review or retry state (retry=%s)', async (needs_retry) => {
    const service = createService();
    const policy_question = { question: 'Existing operator question' };
    const decision = {
      library: { id: ' 6 ', name: 'Animated Movies' },
      policyResult: { action: 'auto_classify', library: { library_id: 6 } },
      confidence: 95, method: 'policy_auto', policy_question, needs_retry,
    };
    service.runDecisionTree.mockResolvedValue(decision);
    const beforeAutomaticRoute = jest.fn();

    const result = await service.classify({ media: { tmdbId: 10674 } }, { beforeAutomaticRoute });

    const saved = service.classificationPersistenceService.logClassification.mock.calls[0][1];
    expect(saved).toMatchObject({ library: null, needs_clarification: true, needs_retry });
    expect(saved.policy_question).toBe(policy_question);
    expect(decision.library.id).toBe(' 6 ');
    expect(result).toMatchObject({ destination: { libraryId: null, libraryName: null }, routingOutcome: { shouldRoute: false } });
    expect(beforeAutomaticRoute).not.toHaveBeenCalled();
    expect(service.classificationRoutingService.routeToArr).not.toHaveBeenCalled();
  });
});
