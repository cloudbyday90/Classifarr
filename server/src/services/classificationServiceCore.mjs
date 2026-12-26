/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: licensed under GPL-3.0
 * See LICENSE file for details.
 */

import { NotFoundError, ValidationError } from '../utils/appError.mjs';
import { savedCurrentPolicyReviewMetadata } from './currentPolicyReviewFrameLive.mjs';
import { ClassificationMetadataFailure, classificationMetadataFailureLogFields } from './classificationMetadataFailure.mjs';
import { mergeCatalogueMetadata } from '../utils/catalogueMetadata.mjs';
import { mergeOrganizationMetadata } from '../utils/metadataOrganizations.mjs';
import {
  SELECTED_LIBRARY_PENDING_REASONS,
  holdInvalidSelectedClassificationLibrary,
  holdSelectedClassificationLibraryForReview,
  readSelectedClassificationLibraryId,
} from './classificationSelectedLibrary.mjs';
import { hasCurrentNativeQuestionHandoffBinding, hasNativeQuestionHandoffBinding } from './nativeQuestionHandoffBinding.mjs';
import {
  buildClassificationDestinationSummary,
  buildClassificationRoutingSummary,
} from './classificationResultOutcomeSummary.mjs';
import {
  isAiAuthorityRoutingBlocked,
  isCurrentDeterministicPolicyAuto,
} from './classificationRoutingServiceShared.mjs';
import { isAuthoritativePolicyMatch } from './classificationRouteSafetyGate.mjs';
import {
  getPolicyDecisionCandidate,
  isPolicyDecisionReviewRequired,
} from '../utils/policyDecisionAuthority.mjs';
import { isPlacementPaused } from './automaticPlacementPause.mjs';
import { reachesAutomaticThreshold, readAutomaticThreshold } from './automaticPlacementThreshold.mjs';
import { isSavedAsWaiting } from './classificationPersistenceServiceShared.mjs';
import { CONTENTS_PLACEMENT_REASONS, isContentsPlacementMethod } from './contentsPlacementIds.mjs';
import { listUnreadableLimits, readContentsPlacementReceipt } from './contentsPlacementReceipt.mjs';
import { QUESTION_HOLD_IDS } from './placementQuestionReason.mjs';
import { isProviderRecoveryRoutingBlocked } from './classificationProviderRecovery.mjs';
import { hasRememberedPlacementReceipt, isAlreadyPlacedMethod, isRememberedPlacementMethod } from './rememberedPlacementReceipt.mjs';
import { restorePlacementReview } from './classificationPlacementReviewRecovery.mjs';
import { QueuedRoutingReplayGuard } from './queuedRoutingReplayGuard.mjs';
import { buildQueuedRetryLineagePersistence } from './queuedRetryLineageService.mjs';
import { requireRequestIdentity } from './requestIdentityNormalization.mjs';
import {
  validatePolicyRuntimeQuestionReduction,
} from './policyRuntimeQuestionReduction.mjs';
import {
  buildPolicyRuntimeQueueQuestionReductionAudit,
} from './policyRuntimeQueueQuestionReduction.mjs';
import {
  ClassificationRoutingMetadataPersistenceService,
} from './classificationRoutingMetadataPersistence.mjs';

function buildQueueTaskContext(task = {}) {
  const source = task && typeof task === 'object' && !Array.isArray(task) ? task : {};

  return {
    id: source.id,
    task_type: source.task_type ?? source.taskType,
    attempts: source.attempts,
  };
}

/** The operator has already decided on a remembered title. Every other automatic placement can still be held. */
const HOLDABLE_PLACEMENTS = new Set(['policy_auto', 'policy_threshold_met', ...Object.values(CONTENTS_PLACEMENT_REASONS)]);

/**
 * Placements that rest on a score of the policy engine, which must reach the automatic threshold of the library. The
 * share of a placement from contents was compared with it already, together with what the library was tested at.
 */
const SCORED_PLACEMENTS = new Set(['policy_auto', 'policy_threshold_met']);

/**
 * The policy engine's own scores under another name than `policy_auto`. Only these can be placed because they reach a
 * threshold. A result of any other method is asked, whatever its confidence and whether or not something marks it as
 * advice: its confidence can come from a model, from similar titles or from another library.
 */
export const POLICY_THRESHOLD_METHODS = Object.freeze(['signal_calculation']);

/** Saved as the routing value when no accepted reason to place a title was found. */
const THRESHOLD_NOT_MET = 'threshold_not_met';

/** Saved as the routing value when a title was saved as waiting, because its confidence is below the general limit. */
const LOW_CONFIDENCE = 'low_confidence';

/** Saved as the routing value when a title is less certain than its policy or Settings asks for. */
const BELOW_AUTOMATIC_THRESHOLD = 'below_automatic_threshold';

/** Saved as the routing value when a result says that it was placed by library contents, without a proof of it. */
const CONTENTS_PLACEMENT_UNVERIFIED = 'contents_placement_unverified';

/** What a held title waits for, in words. */
const HOLD_PENDING_REASONS = Object.freeze({
  [QUESTION_HOLD_IDS.HARD_LIMIT_UNREADABLE]: 'A library was left out because one of its limits could not be checked for this title.',
  [QUESTION_HOLD_IDS.LIBRARY_PAUSED]: 'Automatic placement into the suggested library is paused.',
  [QUESTION_HOLD_IDS.PLACEMENT_PAUSE_UNKNOWN]: 'Classifarr could not check whether automatic placement into the suggested library is paused.',
  [THRESHOLD_NOT_MET]: 'Classifarr has a suggestion for this title, but not a score that lets it place the title without asking.',
  [LOW_CONFIDENCE]: 'Classifarr is not sure enough about this title to place it without asking.',
  [BELOW_AUTOMATIC_THRESHOLD]: 'The confidence for this title is below the threshold for automatic placement.',
  [QUESTION_HOLD_IDS.AUTOMATIC_THRESHOLD_UNKNOWN]: 'Classifarr could not read the threshold for automatic placement.',
  [CONTENTS_PLACEMENT_UNVERIFIED]: 'The comparison with the library contents could not be verified.',
});

/** Without the step that lets library contents take part, what current scoring decided stands. */
const keepCurrentScoring = async ({ result }) => ({ result, contents: null, isPlaced: false });

/** The active libraries that were read for a title, by its metadata, so that nothing reads them twice. */
const activeLibraries = new WeakMap();

export function normalizeClassificationServiceConfig(config = {}) {
  const {
    infrastructure = {},
    workflowServices = {},
    domainServices = {},
    utilities = {},
    runtimeServices = {},
    ...flatConfig
  } = config;

  return {
    ...flatConfig,
    ...infrastructure,
    ...workflowServices,
    ...domainServices,
    ...utilities,
    ...runtimeServices,
  };
}

export class ClassificationService {
  constructor({
    db,
    tmdbService,
    discordBot,
    contentTypeAnalyzer,
    clarificationService,
    classificationProgressStageService,
    classificationRetryService,
    classificationEvidenceService,
    classificationMetadataService,
    classificationUtilsService,
    classificationRoutingService,
    libraryRulesService,
    libraryLabelsService,
    classificationLearnedCorrectionsService,
    classificationAiService,
    classificationPersistenceService,
    classificationRagLoopService,
    classificationAuthoritativeSignalService,
    createLogger,
    idleDetector,
    classificationPolicyPathService,
    classificationLegacySignalPathService,
    policyNativeClassificationQuestionHandoffService,
    policyRuntimeQuestionPersistenceAdmissionService,
    classificationRoutingMetadataPersistenceService,
    queuedRoutingReplayGuard,
    readContentsRequestRecorder = () => null,
    combinePlacement = keepCurrentScoring,
  }) {
    this.db = db;
    this.queuedRoutingReplayGuard = queuedRoutingReplayGuard || new QueuedRoutingReplayGuard({ db });
    this.tmdbService = tmdbService;
    this.discordBot = discordBot;
    this.contentTypeAnalyzer = contentTypeAnalyzer;
    this.clarificationService = clarificationService;
    this.classificationProgressStageService = classificationProgressStageService;
    this.readContentsRequestRecorder = readContentsRequestRecorder;
    this.combinePlacement = combinePlacement;
    this.classificationRetryService = classificationRetryService;
    this.classificationEvidenceService = classificationEvidenceService;
    this.classificationMetadataService = classificationMetadataService;
    this.classificationUtilsService = classificationUtilsService;
    this.classificationRoutingService = classificationRoutingService;
    this.libraryRulesService = libraryRulesService;
    this.libraryLabelsService = libraryLabelsService;
    this.classificationLearnedCorrectionsService = classificationLearnedCorrectionsService;
    this.classificationAiService = classificationAiService;
    this.classificationPersistenceService = classificationPersistenceService;
    this.classificationRagLoopService = classificationRagLoopService;
    this.classificationAuthoritativeSignalService = classificationAuthoritativeSignalService;
    this.logger = createLogger('classification');

    this.idleDetector = idleDetector;
    this.classificationPolicyPathService = classificationPolicyPathService;
    this.classificationLegacySignalPathService = classificationLegacySignalPathService;
    this.policyNativeClassificationQuestionHandoffService = policyNativeClassificationQuestionHandoffService;
    this.policyRuntimeQuestionPersistenceAdmissionService =
      policyRuntimeQuestionPersistenceAdmissionService;
    this.classificationRoutingMetadataPersistenceService =
      classificationRoutingMetadataPersistenceService ||
      new ClassificationRoutingMetadataPersistenceService({ db });
  }

  async _withCatch(label, fn, taskId = null) {
    try {
      return await fn();
    } catch (error) {
      if (error instanceof ClassificationMetadataFailure) {
        this.logger.error(label, { error: error.message, ...classificationMetadataFailureLogFields(error, taskId) }, { error });
      } else this.logger.error(label, { error: error.message });
      throw error;
    }
  }

  /**
   * What would place the title, if anything. `shouldRoute` means here that nothing in the result itself stops it:
   * decideAutoRoute still looks for a hold, and that is where the score is compared with the threshold.
   */
  buildAutoRouteDecision({ result = {}, metadata, requireAllConfirmations = false } = {}) {
    if (isAlreadyPlacedMethod(result.method) && !result.needs_retry && !result.needs_clarification) {
      return { shouldRoute: false, reason: 'already_in_library' };
    }

    if (!result.library) {
      return { shouldRoute: false, reason: 'no_library' };
    }

    if (result.needs_retry || result.needs_clarification) {
      return { shouldRoute: false, reason: 'not_final' };
    }

    if (requireAllConfirmations) {
      return { shouldRoute: false, reason: 'confirmation_required' };
    }

    if (isProviderRecoveryRoutingBlocked(result)) {
      return { shouldRoute: false, reason: 'provider_recovery_required' };
    }

    if (isAiAuthorityRoutingBlocked(result)) {
      return { shouldRoute: false, reason: 'ai_authority_advisory' };
    }

    // The policies may still ask about such a title. What its library holds answered that question.
    if (isContentsPlacementMethod(result.method)) {
      const receipt = metadata ? readContentsPlacementReceipt(result, { metadata }) : null;
      return receipt ? { shouldRoute: true, reason: receipt.reason } : { shouldRoute: false, reason: CONTENTS_PLACEMENT_UNVERIFIED };
    }

    if (isPolicyDecisionReviewRequired(result.policyResult)) {
      return { shouldRoute: false, reason: 'policy_review_required' };
    }

    if (isRememberedPlacementMethod(result.method)) {
      return metadata && hasRememberedPlacementReceipt(result, { metadata })
        ? { shouldRoute: true, reason: 'remembered_placement' }
        : { shouldRoute: false, reason: 'remembered_placement_unverified' };
    }

    if (isCurrentDeterministicPolicyAuto(result)) {
      return { shouldRoute: true, reason: 'policy_auto' };
    }

    if (result.method === 'policy_auto') {
      return { shouldRoute: false, reason: 'invalid_policy_auto_provenance' };
    }

    if (POLICY_THRESHOLD_METHODS.includes(result.method) && getPolicyDecisionCandidate(result.policyResult, result.library)) {
      return { shouldRoute: true, reason: 'policy_threshold_met' };
    }

    return { shouldRoute: false, reason: THRESHOLD_NOT_MET };
  }

  /** Why a title that could be sent now is put to the operator instead, or null. */
  async findPlacementHold(result, metadata) {
    if (listUnreadableLimits(result, metadata).length > 0) return QUESTION_HOLD_IDS.HARD_LIMIT_UNREADABLE;
    const libraryId = readSelectedClassificationLibraryId(result.library);
    try {
      return await isPlacementPaused(this.db, libraryId) ? QUESTION_HOLD_IDS.LIBRARY_PAUSED : null;
    } catch (error) {
      this.logger.warn('Automatic placement held: the pause of its library could not be read', { libraryId, error: error.message });
      return QUESTION_HOLD_IDS.PLACEMENT_PAUSE_UNKNOWN;
    }
  }

  /** Why the score of a title is not enough to place it, or null. The thresholds are read now, so a change counts at once. */
  async findThresholdHold(result) {
    // The operator assigned that media-server library to this one, so there is no score to compare.
    if (isAuthoritativePolicyMatch(result)) return null;
    // The queue refuses to send what was saved as waiting, and would try the title again and again.
    if (isSavedAsWaiting(result)) return LOW_CONFIDENCE;
    if (result.is_below_automatic_threshold) return BELOW_AUTOMATIC_THRESHOLD;
    const libraryId = readSelectedClassificationLibraryId(result.library);
    try {
      const threshold = await readAutomaticThreshold(this.db, libraryId);
      if (reachesAutomaticThreshold({ result, threshold })) return null;
      this.logger.debug('Automatic placement held: below the threshold', { libraryId, confidence: result.confidence, threshold });
      return BELOW_AUTOMATIC_THRESHOLD;
    } catch (error) {
      this.logger.warn('Automatic placement held: a threshold could not be read', { libraryId, error: error.message });
      return QUESTION_HOLD_IDS.AUTOMATIC_THRESHOLD_UNKNOWN;
    }
  }

  /** Whether the title is placed without asking. The same for a title from the queue and for one classified directly. */
  async decideAutoRoute({ metadata, result, requireAllConfirmations }) {
    const decision = this.buildAutoRouteDecision({ result, metadata, requireAllConfirmations });
    if (!decision.shouldRoute || !HOLDABLE_PLACEMENTS.has(decision.reason)) return decision;
    const hold = await this.findPlacementHold(result, metadata) ??
      (SCORED_PLACEMENTS.has(decision.reason) ? await this.findThresholdHold(result) : null);
    return hold ? { shouldRoute: false, reason: hold } : decision;
  }

  async routeClassificationResult(classificationId, metadata, result, requireAllConfirmations, beforeRoute, handoff = null) {
    const decision = await this.decideAutoRoute({ metadata, result, requireAllConfirmations });

    if (!decision.shouldRoute) {
      await restorePlacementReview({ classificationId, metadata, result, reason: decision.reason,
        heldFor: HOLD_PENDING_REASONS[decision.reason] ?? null }, {
        db: this.db, ensureDecisionQuestion: options => this.ensureDecisionQuestion(options),
        notifyWaiting: (...notice) => this.classificationPersistenceService?._createAwaitingDecisionNotification?.(...notice),
      });
      this.logger.debug('Auto-route skipped for classification result', {
        title: metadata?.title || null,
        libraryId: result?.library?.id || result?.library?.library_id || null,
        libraryName: result?.library?.name || result?.library?.library_name || null,
        method: result?.method || null,
        confidence: result?.confidence ?? null,
        reason: decision.reason,
      });
      if (classificationId) {
        await this.classificationRoutingMetadataPersistenceService.persist({
          classificationId,
          routing: decision.reason,
        });
      }
      return decision;
    }

    // Commit the queue's write barrier before provider work. Never expire it with a claim.
    await beforeRoute?.(classificationId);
    if (handoff && !hasCurrentNativeQuestionHandoffBinding(handoff, result)) {
      return { shouldRoute: false, reason: 'no_library' };
    }
    const library = result.library;
    const libraryId = library.id || library.library_id || null;
    const libraryName = library.name || library.library_name || null;
    const routeResult = await this.routeToArr(metadata, library);
    this.logger.debug('Auto-route evaluated for classification result', {
      title: metadata?.title || null,
      libraryId,
      libraryName,
      method: result.method || null,
      confidence: result.confidence ?? null,
      reason: decision.reason,
      attempted: routeResult?.attempted ?? null,
      routed: routeResult?.routed ?? null,
      routingReason: routeResult?.reason || null,
      routingError: routeResult?.error || null,
    });

    if (routeResult?.routed === true) {
      if (classificationId) {
        await this.classificationRoutingMetadataPersistenceService.persistSent({
          classificationId,
          library: { id: libraryId, name: libraryName },
        });
      }
    } else {
      if (classificationId) {
        await this.classificationRoutingMetadataPersistenceService.persist({
          classificationId,
          routing: routeResult?.reason || 'unexpected_error',
          routingError: routeResult?.error || null,
        });
      }
    }

    return {
      ...decision,
      routeResult: routeResult || null,
    };
  }

  /** Lets what the libraries hold take part, before anything is saved. The result is the same without a library that is switched on. */
  async combineWithContents(result, { metadata, mediaType, isQueued, signal }) {
    const libraries = activeLibraries.get(metadata) ?? result?.libraries ?? [];
    return this.combinePlacement({ result, metadata, mediaType, libraries, isQueued, signal, route: this.buildAutoRouteDecision({ result, metadata }),
      ensureDecisionQuestion: options => this.ensureDecisionQuestion(options) });
  }

  async buildRuntimeQuestionHandoff(result, queueTask = null) {
    if (typeof this.policyNativeClassificationQuestionHandoffService?.build !== 'function') {
      return null;
    }

    try {
      const handoffInput = {
        classificationResult: result,
      };
      if (queueTask !== null) handoffInput.queueTask = queueTask;

      const handoff = await this.policyNativeClassificationQuestionHandoffService.build(handoffInput);
      if (hasNativeQuestionHandoffBinding(handoff)) return handoff;

      const plan = handoff?.plan;
      const validation = plan
        ? validatePolicyRuntimeQuestionReduction(plan)
        : null;

      if (plan && validation?.ok !== true) {
        this.logger.warn('Native classification question handoff returned an invalid plan', {
          libraryId: result?.library?.id ?? result?.library?.library_id ?? null,
          issueCount: validation?.issueCount ?? null,
        });
        return null;
      }

      return plan ? handoff : null;
    } catch (error) {
      this.logger.warn('Native classification question handoff failed', {
        error: error.message,
        libraryId: result?.library?.id ?? result?.library?.library_id ?? null,
      });
      return null;
    }
  }

  async buildRuntimeQuestionReductionPlan(result, queueTask = null) {
    const handoff = await this.buildRuntimeQuestionHandoff(result, queueTask);
    return hasCurrentNativeQuestionHandoffBinding(handoff, result) ? handoff.plan : null;
  }

  admitRuntimeQuestionPersistence(result, handoff) {
    if (typeof this.policyRuntimeQuestionPersistenceAdmissionService?.admit !== 'function') {
      return null;
    }

    try {
      const admission = this.policyRuntimeQuestionPersistenceAdmissionService.admit({
        classificationResult: result,
        handoff,
      });

      if (admission?.audit?.ok !== true) {
        this.logger.warn('Native runtime question persistence admission returned an invalid result', {
          statusId: admission?.statusId || null,
        });
        return null;
      }

      if (admission.ok === true && admission.classificationPatch) {
        Object.assign(result, admission.classificationPatch);
      }

      return admission;
    } catch (error) {
      this.logger.warn('Native runtime question persistence admission failed', {
        error: error.message,
        libraryId: result?.library?.id ?? result?.library?.library_id ?? null,
      });
      return null;
    }
  }

  async classifyQueueTask(task, payload = {}, { checkMediaType = false } = {}) {
    const claim = Object.freeze({ id: task?.id, claim_token: task?.claim_token });
    const replay = await this.queuedRoutingReplayGuard.read(claim);
    if (replay?.recovered) {
      if (replay.routingOutcome.routeResult.reason === 'automatic_routing_unconfirmed') this.logger.warn('Queued routing outcome is unconfirmed; write replay withheld', {
        taskId: task.id, classificationId: replay.classification_id, reasonCode: 'automatic_routing_unconfirmed',
      });
      return replay;
    }
    const persistRetryLineage = replay?.retryLineageProof
      ? buildQueuedRetryLineagePersistence(this.queuedRoutingReplayGuard, claim, replay.retryLineageProof, payload)
      : null;
    if (checkMediaType && !requireRequestIdentity(payload).mediaType) {
      return { success: true, skipped: true, reason: 'unsupported_media_type' };
    }
    return this.classify(payload, {
      queueTask: buildQueueTaskContext(task),
      beforeAutomaticRoute: classificationId => this.queuedRoutingReplayGuard.admit(claim, classificationId),
      ...(persistRetryLineage ? { persistRetryLineage } : {}),
    });
  }

  async classify(overseerrPayload, runtimeContext = {}) {
    const startTime = Date.now();
    return this._withCatch('Classification error', async () => {
      this.idleDetector.recordActivity();

      const { media_type, tmdbId, title, year, existingMetadata, taskId, requestQuality } = this.parseOverseerrPayload(overseerrPayload);
      if (media_type !== 'movie' && media_type !== 'tv') {
        throw new ValidationError('Only movies and TV shows are supported; an explicit media type is required');
      }
      const queueTask = runtimeContext?.queueTask ?? null;

      this.logger.info(`Starting classification for ${media_type}: ${title} (TMDB: ${tmdbId || 'searching...'})`);

      if (taskId && !existingMetadata.source_library_id) {
        await this.classificationProgressStageService.updateStage(taskId, 'metadata_fetch', { title });
      }

      let metadata;

      if (existingMetadata.overview && existingMetadata.genres && existingMetadata.genres.length > 0) {
        this.logger.info(`Using existing metadata for ${title}`);
        metadata = {
          tmdb_id: tmdbId || null,
          tvdb_id: existingMetadata.tvdb_id || null,
          media_type,
          title,
          year,
          overview: existingMetadata.overview,
          genres: existingMetadata.genres,
          keywords: existingMetadata.keywords || [],
          certification: existingMetadata.content_rating,
          original_language: existingMetadata.original_language || null,
          itemId: existingMetadata.itemId,
          source_library_id: existingMetadata.source_library_id,
          source_library_name: existingMetadata.source_library_name,
        };
      } else if (tmdbId) {
        metadata = await this.enrichWithTMDB(tmdbId, media_type);
        metadata.itemId = existingMetadata.itemId;
        metadata.tvdb_id = existingMetadata.tvdb_id;
        metadata.source_library_id = existingMetadata.source_library_id;
        metadata.source_library_name = existingMetadata.source_library_name;
      } else if (title && title !== 'Unknown') {
        this.logger.info(`No TMDB ID found, searching TMDB for: ${title} (${year || 'any year'})`);

        const searchResults = await this.tmdbService.search(title, media_type);

        if (searchResults && searchResults.length > 0) {
          let bestMatch = searchResults[0];
          if (year) {
            const yearMatch = searchResults.find((result) => result.year === String(year));
            if (yearMatch) {
              bestMatch = yearMatch;
            }
          }

          this.logger.info(`Found TMDB match: ${bestMatch.title} (${bestMatch.year}) - ID: ${bestMatch.id}`);

          metadata = await this.enrichWithTMDB(bestMatch.id, media_type);
          metadata.itemId = existingMetadata.itemId;
          metadata.tvdb_id = existingMetadata.tvdb_id;
          metadata.source_library_id = existingMetadata.source_library_id;
          metadata.source_library_name = existingMetadata.source_library_name;
        } else {
          this.logger.warn(`No TMDB match found for: ${title}. Using basic metadata.`);
          metadata = {
            tmdb_id: null,
            tvdb_id: existingMetadata.tvdb_id || null,
            media_type,
            title,
            year,
            overview: existingMetadata.overview || '',
            genres: existingMetadata.genres || [],
            keywords: existingMetadata.keywords || [],
            certification: existingMetadata.content_rating || 'NR',
            original_language: existingMetadata.original_language || null,
            itemId: existingMetadata.itemId,
            source_library_id: existingMetadata.source_library_id,
            source_library_name: existingMetadata.source_library_name,
          };
        }
      } else {
        throw new ValidationError('No TMDB ID or title provided for classification');
      }

      if (metadata) {
        Object.assign(metadata, mergeOrganizationMetadata(existingMetadata, metadata));
        Object.assign(metadata, mergeCatalogueMetadata(existingMetadata, metadata));
        metadata.request = { quality: requestQuality ?? 'unknown' };
        metadata.requested_seasons = existingMetadata.requested_seasons;
        metadata.include_specials = existingMetadata.include_specials;
        metadata.retry_count = existingMetadata.retry_count;
        metadata.max_retries = existingMetadata.max_retries;
        metadata.retry_lineage = existingMetadata.retry_lineage || null;
      }

      const decisionResult = await this.runDecisionTree(metadata, media_type, taskId);
      let result = holdInvalidSelectedClassificationLibrary(decisionResult), contents = null, isPlacedFromContents = false;
      // A chosen library that is not valid stays a question, whatever the libraries hold.
      if (result === decisionResult) {
        ({ result, contents, isPlaced: isPlacedFromContents } = await this.combineWithContents(result, { metadata, mediaType: media_type,
          isQueued: queueTask !== null, signal: runtimeContext?.signal }));
      }
      // The handoff asks when the policies leave a title open, which the contents have answered for a title placed by them.
      let runtimeQuestionHandoff = isPlacedFromContents ? null : await this.buildRuntimeQuestionHandoff(result, queueTask);
      const recheckNativeHandoff = () => {
        if (runtimeQuestionHandoff && !hasCurrentNativeQuestionHandoffBinding(runtimeQuestionHandoff, result)) {
          result = holdSelectedClassificationLibraryForReview(result, SELECTED_LIBRARY_PENDING_REASONS.NOT_VERIFIED);
          runtimeQuestionHandoff = null;
        }
      };
      recheckNativeHandoff();
      const runtimeQuestionPersistenceAdmission = this.admitRuntimeQuestionPersistence(result, runtimeQuestionHandoff);
      const contentsRecorder = this.readContentsRequestRecorder();
      const persistenceContext = {
        ...(queueTask ? { queueTask } : {}),
        ...(queueTask && runtimeContext.persistRetryLineage ? { persistRetryLineage: runtimeContext.persistRetryLineage } : {}),
        // Notes the saved decision for a comparison in the background. It returns at once and never throws.
        ...(contentsRecorder ? { onPersisted: saved => contentsRecorder.record({ ...saved, metadata, result, contents }) } : {}),
      };
      runtimeContext?.signal?.throwIfAborted();
      const classificationId = Object.keys(persistenceContext).length > 0
        ? await this.logClassification(metadata, result, startTime, persistenceContext)
        : await this.logClassification(metadata, result, startTime);
      await this.persistRagLoopStageEvents({ classificationId, metadata, result });

      const requireAllConfirmations = await this.clarificationService.isRequireAllConfirmationsEnabled();

      recheckNativeHandoff();
      const routingOutcome = await this.routeClassificationResult(
        classificationId,
        metadata,
        result,
        requireAllConfirmations,
        runtimeContext.beforeAutomaticRoute,
        runtimeQuestionHandoff,
      );
      recheckNativeHandoff();

      if (this.discordBot.isInitialized) {
        try {
          if (taskId && !metadata.source_library_id) {
            await this.classificationProgressStageService.updateStage(taskId, 'notification');
          }

          this.logger.info('[Discord] Notification attempt', {
            classification_id: classificationId,
            title: metadata.title,
            confidence: result.confidence,
            needs_clarification: result.needs_clarification,
            status: result.needs_clarification ? 'awaiting_decision' : 'completed',
            has_libraries: !!result.libraries,
          });

          await this.discordBot.sendConfidenceBasedNotification(savedCurrentPolicyReviewMetadata(result, metadata), {
            ...result,
            classification_id: classificationId,
            library_name: result.library?.name,
            placed_automatically: routingOutcome.routeResult?.routed === true && HOLDABLE_PLACEMENTS.has(routingOutcome.reason),
          });
        } catch (discordError) {
          this.logger.error('[Discord] Notification failed', {
            error: discordError.message,
            stack: discordError.stack,
            classification_id: classificationId,
            title: metadata.title,
            confidence: result.confidence,
          });
        }
      }

      this.logger.info('Classification completed', {
        title: metadata.title,
        tmdbId: metadata.tmdb_id,
        mediaType: media_type,
        library: result.library?.name,
        confidence: result.confidence,
        method: result.method,
        hasSourceLibrary: !!metadata.source_library_id,
        contentType: metadata.contentAnalysis?.bestMatch?.type || null,
      });

      if (taskId && !metadata.source_library_id) {
        await this.classificationProgressStageService.completeTracking(taskId, {
          library: result.library?.name,
          confidence: result.confidence,
          method: result.method,
        });
      }

      recheckNativeHandoff();
      const runtimeQuestionReductionPlan = queueTask === null
        ? runtimeQuestionHandoff?.plan || null
        : null;
      const runtimeQueueQuestionReduction = queueTask !== null &&
        buildPolicyRuntimeQueueQuestionReductionAudit(
          runtimeQuestionHandoff?.queueQuestionReduction
        ).ok === true
        ? runtimeQuestionHandoff.queueQuestionReduction
        : null;
      return {
        success: true,
        classification_id: classificationId,
        library: result.library?.name,
        destination: buildClassificationDestinationSummary(result),
        routingOutcome: buildClassificationRoutingSummary({ routingOutcome }),
        runtimeQuestionReductionPlan,
        runtimeQueueQuestionReduction,
        runtimeQuestionPersistence: runtimeQuestionPersistenceAdmission
          ? {
            statusId: runtimeQuestionPersistenceAdmission.statusId,
            reasonId: runtimeQuestionPersistenceAdmission.reasonId,
          }
          : null,
        confidence: result.confidence,
        method: result.method,
        reason: result.reason,
        retry_reason_code: result.retry_reason_code || null,
        bestMatch: metadata.contentAnalysis?.bestMatch,
        contentCategories: metadata.contentAnalysis?.detections?.map(({ type, strength }) => ({ type, strength })),
      };
    }, runtimeContext?.queueTask?.id ?? overseerrPayload?.taskId);
  }

  parseOverseerrPayload(payload) {
    return this.classificationMetadataService.parseOverseerrPayload(payload);
  }

  async enrichWithTMDB(tmdbId, mediaType) {
    return this.classificationMetadataService.enrichWithTMDB(tmdbId, mediaType);
  }

  async getTavilyConfig() {
    return this.classificationMetadataService.getTavilyConfig();
  }

  async isRealtimeEmbeddingEnabled() {
    return this.classificationPersistenceService.isRealtimeEmbeddingEnabled();
  }

  async getRagLoopConfig() {
    return this.classificationRagLoopService.getRagLoopConfig();
  }

  getCurrentAppVersion() {
    return this.classificationRagLoopService.getCurrentAppVersion();
  }

  getCurrentImageTag() {
    return this.classificationRagLoopService.getCurrentImageTag();
  }

  async getRecentFallbackDiagnostics(limit = 20) {
    return this.classificationRagLoopService.getRecentFallbackDiagnostics(limit);
  }

  buildAutoFallbackIncidentPayload(params) {
    return this.classificationRagLoopService.buildAutoFallbackIncidentPayload(params);
  }

  async persistAutoFallbackBreachCount(params) {
    return this.classificationRagLoopService.persistAutoFallbackBreachCount(params);
  }

  async maybeApplyRolloutAutomation(params) {
    return this.classificationRagLoopService.maybeApplyRolloutAutomation(params);
  }

  resolveRagLoopTimeout(config = {}) {
    return this.classificationUtilsService.resolveRagLoopTimeout(config);
  }

  async withTimeout(operationOrPromise, timeoutMs, timeoutMessage = 'operation_timeout') {
    return this.classificationUtilsService.withTimeout(operationOrPromise, timeoutMs, timeoutMessage);
  }

  async sleep(ms) {
    return this.classificationUtilsService.sleep(ms);
  }

  async withRetryableDbConflict(operation, options = {}) {
    return this.classificationUtilsService.withRetryableDbConflict(operation, options);
  }

  isAiTransientAvailabilityError(error) {
    return this.classificationUtilsService.isAiTransientAvailabilityError(error);
  }

  normalizeAiResponseLine(value) {
    return this.classificationAiService.normalizeAiResponseLine(value);
  }

  buildAiRepairPrompt({ response, libraries, signalContext, mode }) {
    return this.classificationAiService.buildAiRepairPrompt({ response, libraries, signalContext, mode });
  }

  async attemptAiResponseRepair({ response, libraries, signalContext, mode, model, temperature }) {
    return this.classificationAiService.attemptAiResponseRepair({ response, libraries, signalContext, mode, model, temperature });
  }

  buildParseDiagnostics(params) {
    return this.classificationUtilsService.buildParseDiagnostics(params);
  }

  buildPendingRetryResult(params) {
    return this.classificationUtilsService.buildPendingRetryResult(params);
  }

  resolveRetryReason(error) {
    return this.classificationUtilsService.resolveRetryReason(error);
  }

  mergeMetadataForRecheck(originalMetadata, enrichedMetadata) {
    return this.classificationMetadataService.mergeMetadataForRecheck(originalMetadata, enrichedMetadata);
  }

  buildFreshSecondPassBaseResult(baselineResult = {}) {
    return this.classificationRagLoopService.buildFreshSecondPassBaseResult(baselineResult);
  }

  buildPolicyRecheckCandidate(params) {
    return this.classificationRagLoopService.buildPolicyRecheckCandidate(params);
  }

  buildAiRerunCandidate(params) {
    return this.classificationRagLoopService.buildAiRerunCandidate(params);
  }

  async evaluateRagLoopSecondPass(params) {
    return this.classificationRagLoopService.evaluateRagLoopSecondPass(params);
  }

  async enrichWithWebSearch(metadata) {
    return this.classificationMetadataService.enrichWithWebSearch(metadata);
  }

  detectEventTypesFromMetadata(metadata) {
    return this.classificationMetadataService.detectEventTypesFromMetadata(metadata);
  }

  async checkLibraryRules(metadata, libraries) {
    return this.libraryRulesService.checkLibraryRules(metadata, libraries);
  }

  mightBeAnime(metadata) {
    return this.classificationMetadataService.mightBeAnime(metadata);
  }

  async runDecisionTree(metadata, mediaType, taskId = null) {
    const librariesResult = await this.db.query(
      'SELECT * FROM libraries WHERE media_type = $1 AND is_active = true ORDER BY priority DESC, id',
      [mediaType],
    );

    const libraries = librariesResult.rows;

    if (libraries.length === 0) {
      throw new NotFoundError(`No active libraries found for media type: ${mediaType}`);
    }
    activeLibraries.set(metadata, libraries);

    const authoritativeSignalEvaluation = await this.classificationAuthoritativeSignalService.evaluate({
      metadata,
      mediaType,
      libraries,
    });
    const authoritativeResult = authoritativeSignalEvaluation.result;
    if (authoritativeResult) {
      // Asks first when the operator wants every placement confirmed; otherwise adds no question.
      return isRememberedPlacementMethod(authoritativeResult.method)
        ? this.ensureDecisionQuestion({ metadata, result: authoritativeResult, libraries })
        : authoritativeResult;
    }

    const relatedEvidence = authoritativeSignalEvaluation.relatedEvidence;
    const policyPath = await this.classificationPolicyPathService.execute({ metadata, libraries, taskId, relatedEvidence });
    if (policyPath.handled) {
      return policyPath.result;
    }

    return this.classificationLegacySignalPathService.execute({
      metadata,
      libraries,
      taskId,
      relatedEvidence,
      policyResult: policyPath.policyResult || null,
    });
  }

  metadataMatchesLabel(metadata, label) {
    return this.libraryLabelsService.metadataMatchesLabel(metadata, label);
  }

  evaluateCustomRule(metadata, ruleJson) {
    return this.libraryLabelsService.evaluateCustomRule(metadata, ruleJson);
  }

  evaluateSingleCondition(metadata, condition) {
    return this.libraryLabelsService.evaluateSingleCondition(metadata, condition);
  }

  async aiClassify(metadata, libraries, signalContext = null, options = {}) {
    return this.classificationAiService.aiClassify(metadata, libraries, signalContext, options);
  }

  async logClassification(metadata, result, startTime = null, context = undefined) {
    if (context === undefined) {
      return this.classificationPersistenceService.logClassification(metadata, result, startTime);
    }
    return this.classificationPersistenceService.logClassification(metadata, result, startTime, context);
  }

  async persistRagLoopStageEvents(params) {
    return this.classificationPersistenceService.persistRagLoopStageEvents(params);
  }

  async deriveClassificationPersistenceState(result) {
    return this.classificationPersistenceService.deriveClassificationPersistenceState(result);
  }

  async routeToArr(metadata, library, options) {
    if (options) return this.classificationRoutingService.routeToArr(metadata, library, options);
    return this.classificationRoutingService.routeToArr(metadata, library);
  }

  normalizeSettings(settings) {
    return this.classificationRoutingService.normalizeSettings(settings);
  }

  normalizeQualityProfileId(value) {
    return this.classificationRoutingService.normalizeQualityProfileId(value);
  }

  async ensureDecisionQuestion({ metadata, result, policyResult = null, libraries = [], ragContext = null }) {
    return this.classificationRoutingService.ensureDecisionQuestion({ metadata, result, policyResult, libraries, ragContext });
  }

  async normalizePolicyQuestion(value) {
    return this.classificationPersistenceService.normalizePolicyQuestion(value);
  }

  async resolveRoutingConfig(library) {
    return this.classificationRoutingService.resolveRoutingConfig(library);
  }

  isSettingsEmpty(settings) {
    return this.classificationRoutingService.isSettingsEmpty(settings);
  }

  async resolveDefaultQualityProfile(arrType, baseUrl, apiKey) {
    return this.classificationRoutingService.resolveDefaultQualityProfile(arrType, baseUrl, apiKey);
  }

  async resolveDefaultRootFolder(arrType, baseUrl, apiKey) {
    return this.classificationRoutingService.resolveDefaultRootFolder(arrType, baseUrl, apiKey);
  }

  async retryClassification(classificationId) {
    try {
      const result = await this.classificationRetryService.retryClassifications({
        classificationIds: [classificationId],
        actor: 'scheduler',
        correlationId: `scheduler-retry-${classificationId}`,
        taskSource: 'retry_queue',
        metadataEnrichmentSource: 'retry_queue_followup',
        route: 'scheduler:retry-queue',
      });

      return result.results?.[0] || null;
    } catch (error) {
      this.logger.error('Failed to retry classification', {
        classificationId,
        error: error.message,
        stack: error.stack,
      });
    }
  }

  suggestSeriesType(metadata, appliedLabels = []) {
    return this.classificationRoutingService.suggestSeriesType(metadata, appliedLabels);
  }
}

export function createClassificationService(config) {
  return new ClassificationService(normalizeClassificationServiceConfig(config));
}
