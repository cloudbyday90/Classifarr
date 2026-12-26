/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

import * as db from '../config/database.mjs';
import { buildClassificationDestinationDecision } from './classificationDestinationDecision.mjs';
import { getAutomaticRecoveryFailureCode } from './automaticClassificationRecoveryPolicy.mjs';
import { embeddingService } from './embeddingService.mjs';
import * as ragGraphExtractor from './ragGraphExtractor.mjs';
import { libraryProfileService } from './libraryProfileService.mjs';
import { createLogger } from '../utils/logger.mjs';
import * as policyQuestionContext from '../utils/policyQuestionContext.mjs';
import { getPolicyDecisionCandidate } from '../utils/policyDecisionAuthority.mjs';
import * as ragErrorHandler from '../utils/ragErrorHandler.mjs';
import { buildRagLoopSummary, isSavedAsWaiting } from './classificationPersistenceServiceShared.mjs';
import {
  buildDecisionTraceMetadata,
  createDecisionTraceContext,
} from './decisionTraceContext.mjs';
import { discordBotService } from './discordBot.mjs';
import { persistRagLoopStageEvents as _persistRagLoopStageEvents } from './classificationPersistenceRagEvents.mjs';
import {
  buildStaleRuntimeQuestionCleanup,
  requiresRuntimeQuestionCleanup,
} from './policyRuntimeQuestionNormalizer.mjs';
import {
  classificationPendingDecisionLifecycleService,
  resolvePendingDecisionIdentity,
} from './classificationPendingDecisionLifecycleService.mjs';
import { buildClassificationRouteSafetyProjection } from './classificationRouteSafetyGate.mjs';
import { isContentsPlacementMethod } from './contentsPlacementIds.mjs';
import { recommendUnconfirmedLibrary } from './heldPlacementRecommendation.mjs';
import { buildDeterministicOutcomeAiModeProjection } from './classificationDeterministicAiMode.mjs';
import { buildCandidateBoundVerificationProjection } from './classificationCandidateBoundVerificationContract.mjs';
import { buildPolicyCandidateAdjudicationProjection } from './policyCandidateAdjudicationContract.mjs';
import {
  buildCurrentLibraryCandidateRetrievalTelemetryProjection,
} from './currentLibraryCandidateRetrievalTelemetry.mjs';
import {
  buildPolicyCandidateContrastiveEvidenceProjection,
} from './policyCandidateContrastiveEvidence.mjs';
import {
  buildPolicyCandidateCorrectionSignalSnapshot,
} from './policyCandidateCorrectionSignalSnapshot.mjs';
import { buildClassificationQueueDecisionWitness } from './classificationQueueDecisionWitness.mjs';
import { buildClassificationCandidateCapture } from './classificationCandidateCapture.mjs';
import { projectInventoryRankingShadow, projectHeldInventoryRankingShadow } from './inventoryRankingShadow.mjs';
import { holdPolicyEvaluationCapture } from './policyEvaluationCapture.mjs';
import { holdCurrentPolicyReviewFrame, projectCurrentPolicyReviewFrame, rememberSavedCurrentPolicyReview,
  admitCurrentPolicyReviewForPersistence } from './currentPolicyReviewFrameLive.mjs';
import { insertCurrentPolicyReview } from './currentPolicyReviewInsertSql.mjs';
import { persistPolicyEvaluationCapture } from './policyEvaluationCaptureRepository.mjs';
import { buildClassificationIntakeComparison } from './classificationIntakeComparison.mjs';
import { ClassificationIntakeReceiptService } from './classificationIntakeReceiptService.mjs';
import {
  classificationQueueDecisionWitnessRepository,
} from './classificationQueueDecisionWitnessRepository.mjs';

const logger = createLogger('classificationPersistence');

function summarizeRankedCandidate(candidate) {
  if (!candidate) {
    return null;
  }

  return {
    library_id: candidate.library_id ?? null,
    library_name: candidate.library_name ?? null,
    policy_id: candidate.policy_id ?? null,
    policy_name: candidate.policy_name ?? null,
    score: candidate.score ?? null,
    candidate_diagnostics: candidate.candidate_diagnostics || candidate.candidateDiagnostics || null,
  };
}

function boundedString(value, maximumLength = 280) {
  if (typeof value !== 'string') return null;

  const normalized = value
    .replace(/[\r\n\t]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return normalized && normalized.length <= maximumLength ? normalized : null;
}

function positiveInteger(value) {
  const numericValue = Number(value);
  return Number.isInteger(numericValue) && numericValue > 0 ? numericValue : null;
}

function buildAiAdvisoryPersistenceProjection(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      value.version !== 'classification.ai_advisory.v1') {
    return null;
  }

  const deterministicCandidate = value.deterministic_candidate || {};
  const proposedDestination = value.proposed_destination || {};
  const statusId = boundedString(value.status_id, 80);
  const mode = boundedString(value.mode, 40);
  const sourceFormat = boundedString(value.source_format, 80);
  const message = boundedString(value.message);
  const deterministicLibraryId = positiveInteger(deterministicCandidate.library_id);
  const deterministicLibraryName = boundedString(deterministicCandidate.library_name, 160);
  const proposedLibraryId = positiveInteger(proposedDestination.library_id);
  const proposedLibraryName = boundedString(proposedDestination.library_name, 160);

  if (!statusId || !mode || !sourceFormat || !message ||
      !deterministicLibraryId || !deterministicLibraryName) {
    return null;
  }

  return {
    version: 'classification.ai_advisory.v1',
    status_id: statusId,
    message,
    mode,
    source_format: sourceFormat,
    deterministic_candidate: {
      library_id: deterministicLibraryId,
      library_name: deterministicLibraryName,
    },
    proposed_destination: proposedLibraryId && proposedLibraryName
      ? {
          library_id: proposedLibraryId,
          library_name: proposedLibraryName,
        }
      : null,
  };
}

export class ClassificationPersistenceService {
  constructor(deps = {}) {
    this.policyQuestionContext = deps.policyQuestionContext || policyQuestionContext;
    this.ragErrorHandler = deps.ragErrorHandler || ragErrorHandler;
    this.pendingDecisionLifecycleService = deps.pendingDecisionLifecycleService ||
      classificationPendingDecisionLifecycleService;
    this.queueDecisionWitnessRepository = deps.queueDecisionWitnessRepository ||
      classificationQueueDecisionWitnessRepository;
    this.intakeReceiptService = deps.intakeReceiptService ||
      new ClassificationIntakeReceiptService({ db, logger });
  }

  async getRagErrorHandler() {
    return this.ragErrorHandler;
  }

  async _createAwaitingDecisionNotification(classificationId, title, reason, mediaType) {
    try {
      // The lifecycle service can supersede this classification immediately
      // after it commits. Locking the row in the insert statement ensures a
      // notification is created only while the decision remains actionable;
      // a concurrent successor then observes and reads it before committing.
      await db.query(
        `WITH active_pending_decision AS (
           SELECT id
           FROM classification_history
           WHERE id = $5
             AND status IN ('awaiting_decision', 'pending_retry')
           FOR UPDATE
         )
         INSERT INTO app_notifications (type, title, message, data, created_at)
         SELECT $1, $2, $3, $4, NOW()
         FROM active_pending_decision`,
        [
          'warning',
          `${title} needs attention`,
          reason || 'Manual review required',
          JSON.stringify({
            notificationType: 'awaiting_decision',
            classificationId,
            mediaType,
            targetPath: '/',
            targetAnchor: 'needs-attention',
            dismissible: false,
          }),
          classificationId,
        ],
      );
      logger.debug('Created awaiting_decision notification', { classificationId, title });
    } catch (error) {
      logger.error('Failed to create awaiting_decision notification', {
        classificationId,
        title,
        error: error.message,
      });
    }
  }

  async _sendAwaitingDecisionDiscordNotification(classificationId, metadata, result, pendingReason, policyQuestion) {
    if (!discordBotService.isInitialized) {
      return;
    }

    try {
      await discordBotService.sendPendingDecisionNotification(metadata, {
        ...result,
        classification_id: classificationId,
        pending_reason: pendingReason,
        policy_question: policyQuestion,
      });
    } catch (error) {
      logger.warn('Failed to send Discord awaiting_decision notification', {
        classificationId,
        title: metadata?.title || null,
        error: error.message,
      });
    }
  }

  async isRealtimeEmbeddingEnabled() {
    try {
      const result = await db.query(
        'SELECT realtime_embedding_enabled FROM ai_provider_config WHERE id = 1',
      );
      return result.rows.length > 0 ? result.rows[0].realtime_embedding_enabled : true;
    } catch (_error) {
      return true;
    }
  }

  async normalizePolicyQuestion(value) {
    if (!value) {
      return null;
    }
    let parsed = null;

    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) {
        return null;
      }
      try {
        parsed = JSON.parse(trimmed);
      } catch (_error) {
        return null;
      }
    } else if (typeof value === 'object') {
      parsed = value;
    }

    if (!parsed || typeof parsed !== 'object') {
      return null;
    }

    if (this.policyQuestionContext.extractQuestionContext(parsed).hasInvalidReferences) {
      return JSON.stringify(buildStaleRuntimeQuestionCleanup(parsed));
    }

    if (requiresRuntimeQuestionCleanup(parsed)) {
      parsed = buildStaleRuntimeQuestionCleanup(parsed);
    }

    try {
      const {
        extractQuestionContext,
        getPolicyQuestionContextVersion,
        stampPolicyQuestionContext,
      } = this.policyQuestionContext;
      const context = extractQuestionContext(parsed);
      const contextVersion = await getPolicyQuestionContextVersion(db, context);
      parsed = stampPolicyQuestionContext(parsed, contextVersion, context);
    } catch (error) {
      logger.warn('Failed to stamp policy question context', {
        title: parsed?.question || null,
        error: error.message,
      });
    }

    return JSON.stringify(parsed);
  }

  buildRagLoopSummary(result = {}) {
    return buildRagLoopSummary(result);
  }

  async deriveClassificationPersistenceState(result) {
    let status;
    if (result.needs_retry) {
      status = 'pending_retry';
    } else {
      status = isSavedAsWaiting(result) ? 'awaiting_decision' : 'completed';
    }

    const isAwaitingDecision = status === 'awaiting_decision' || status === 'pending_retry';
    const libraryId = isAwaitingDecision ? null : (result.library?.id || result.library?.library_id || null);
    const libraryName = isAwaitingDecision ? null : (result.library?.name || result.library?.library_name || null);
    const pendingReason = status === 'completed'
      ? null
      : (result.pending_reason || (status === 'awaiting_decision' ? result.reason : null));
    const policyQuestion = status === 'awaiting_decision'
      ? await this.normalizePolicyQuestion(result.policy_question || result.clarification)
      : null;

    let profileSnapshot = null;
    if (libraryId && status === 'completed') {
      try {
        const profileStats = await libraryProfileService.getProfileStats(libraryId);
        profileSnapshot = JSON.stringify(profileStats);
      } catch (error) {
        logger.warn('Failed to get profile snapshot for classification', {
          libraryId,
          error: error.message,
        });
      }
    }

    return {
      status,
      libraryId,
      libraryName,
      pendingReason,
      policyQuestion,
      profileSnapshot,
    };
  }

  async logClassification(metadata, result, startTime = null, { queueTask = null, persistRetryLineage = null, onPersisted = null } = {}) {
    let heldCurrentReview = holdCurrentPolicyReviewFrame(result, metadata);
    const candidateCapture = buildClassificationCandidateCapture(result);
    const heldPolicyEvaluation = holdPolicyEvaluationCapture(result, metadata);
    const heldInventoryRankingShadow = projectInventoryRankingShadow(result, metadata);
    const rankedCandidates = Array.isArray(result.policyResult?.ranked)
      ? result.policyResult.ranked.slice(0, 5).map(summarizeRankedCandidate)
      : [];
    const collectionId = metadata.collectionId || null;
    const signalsJson = result.signals ? JSON.stringify(result.signals)
      : result.signalContext?.signals ? JSON.stringify(result.signalContext.signals) : null;

    const {
      status,
      libraryId,
      libraryName,
      pendingReason,
      policyQuestion,
      profileSnapshot,
    } = await this.deriveClassificationPersistenceState(result);
    projectCurrentPolicyReviewFrame(heldCurrentReview);
    heldCurrentReview = admitCurrentPolicyReviewForPersistence(heldCurrentReview, status);
    const inventoryRankingShadow = projectHeldInventoryRankingShadow(heldInventoryRankingShadow, metadata);
    const intakeComparison = heldInventoryRankingShadow && !inventoryRankingShadow
      ? Object.freeze({ statusId: 'not_captured', reasonId: 'identity_mismatch' })
      : buildClassificationIntakeComparison({ result, mediaType: metadata.media_type, capture: inventoryRankingShadow });
    const queueDecisionWitness = buildClassificationQueueDecisionWitness({
      queueTaskId: queueTask?.id,
      result,
      persistenceState: { status, libraryId, libraryName },
    });

    const ragContext = result.ragContext || result.signalContext?.ragContext || null;
    const ragTopMatch = ragContext?.similarItems?.[0] || null;
    const ragDetails = ragTopMatch ? {
      combined_similarity: ragTopMatch.similarity ?? null,
      text_similarity: ragTopMatch.textSimilarity ?? null,
      image_similarity: ragTopMatch.imageSimilarity ?? null,
      text_weight: ragTopMatch.textWeight ?? null,
      image_weight: ragTopMatch.imageWeight ?? null,
    } : null;
    const processingTimeMs = startTime ? Date.now() - startTime : null;
    const decisionTrace = createDecisionTraceContext({
      source: 'classification_persistence',
      trace_context: result.decisionTrace
        || result.decision_trace
        || result.ragLoopTrace?.trace_context
        || result.ragLoopLogContext
        || metadata.decision_trace
        || metadata.trace_context,
    });

    const classificationDetails = {
      candidate_capture: candidateCapture,
      destination_decision: buildClassificationDestinationDecision({ metadata, method: result.method, status, libraryId }),
      inventory_ranking_shadow: inventoryRankingShadow,
      inventory_ranking_shadow_status_id: intakeComparison.statusId,
      inventory_ranking_shadow_reason_id: intakeComparison.reasonId,
      // A placement by library contents can be into another library than the one that the policies lead with.
      policy_name: (isContentsPlacementMethod(result.method) ? getPolicyDecisionCandidate(result.policyResult, result.library)
        : result.policyResult?.library)?.policy_name || null,
      scores: result.policyResult?.scores || { preset: 0, profile: 0, pattern: 0, rag: 0, history: 0 },
      weights: result.policyResult?.weights || { preset: 0.35, profile: 0.25, pattern: 0.15, rag: 0.15, history: 0.10 },
      candidate_diagnostics: result.policyResult?.candidateDiagnostics
        || result.policyResult?.ranked?.[0]?.candidate_diagnostics
        || null,
      decision_diagnostics: result.policyResult?.decisionDiagnostics || null,
      ranked_candidates: rankedCandidates,
      rag_details: ragDetails,
      rag_evidence: result.ragLoopTrace?.retrieval_evidence || null,
      rag_loop_trace: result.ragLoopTrace || null,
      rag_loop_summary: this.buildRagLoopSummary(result),
      parse_diagnostics: result.parse_diagnostics || null,
      ai_advisory: buildAiAdvisoryPersistenceProjection(result.ai_advisory),
      deterministic_ai_mode: buildDeterministicOutcomeAiModeProjection(result.deterministic_ai_mode),
      candidate_bound_verification: buildCandidateBoundVerificationProjection(result.candidate_bound_verification),
      candidate_adjudication: buildPolicyCandidateAdjudicationProjection(result.candidate_adjudication),
      current_library_candidate_retrieval_telemetry:
        buildCurrentLibraryCandidateRetrievalTelemetryProjection(
          result.current_library_candidate_retrieval_telemetry,
        ),
      candidate_contrastive_evidence: buildPolicyCandidateContrastiveEvidenceProjection(
        result.candidate_contrastive_evidence,
      ),
      policy_candidate_correction_signal_snapshot:
        buildPolicyCandidateCorrectionSignalSnapshot({
          classification: {
            tmdb_id: metadata.tmdb_id,
            media_type: metadata.media_type,
          },
          rankedCandidates: result.policyResult?.ranked,
          sourceMetadata: {
            tvdb_id: metadata.tvdb_id,
            imdb_id: metadata.imdb_id,
            media_type: metadata.media_type,
          },
        }),
      route_safety: buildClassificationRouteSafetyProjection(result.route_safety),
      held_recommendation: recommendUnconfirmedLibrary(result, metadata),
      // Not there when no library is switched on for placement from contents.
      contents_decision: result.contents_decision,
      processing_time_ms: processingTimeMs,
    };
    classificationDetails.decision_trace = buildDecisionTraceMetadata({
      context: decisionTrace,
      result: {
        ...result,
        ragLoopSummary: classificationDetails.rag_loop_summary,
      },
      status,
      libraryId,
      libraryName,
      startedAt: startTime,
      processingTimeMs,
    });

    let enrichedMetadata = {
      ...metadata,
      classification_details: classificationDetails,
    };

    const graphRel = ragGraphExtractor.extract(enrichedMetadata);
    const pendingDecisionIdentity = await resolvePendingDecisionIdentity(db, {
      metadata: enrichedMetadata,
      tmdbId: enrichedMetadata.tmdb_id,
      mediaType: enrichedMetadata.media_type,
      title: enrichedMetadata.title,
      year: enrichedMetadata.year,
    });
    const lifecycleInput = {
      status,
      identity: pendingDecisionIdentity,
      insert: async (client, supersededClassificationIds) => {
        if (heldCurrentReview) classificationDetails.current_policy_review = projectCurrentPolicyReviewFrame(heldCurrentReview);
        const metadataForInsert = pendingDecisionIdentity
          ? {
              ...enrichedMetadata,
              pending_decision_identity: pendingDecisionIdentity,
              ...(supersededClassificationIds.length > 0
                ? {
                    pending_decision_lifecycle: {
                      version: pendingDecisionIdentity.version,
                      state: 'current',
                      supersedes_classification_ids: supersededClassificationIds,
                    },
                  }
                : {}),
            }
          : enrichedMetadata;
        const executor = client || db;
        // Interpret retry_after as an instant before assigning the legacy
        // timestamp column; otherwise PostgreSQL discards the client's offset
        // and a retry may be hours early/late when process timezones differ.
        const insertValues = [
            metadataForInsert.tmdb_id,
            metadataForInsert.media_type,
            metadataForInsert.title,
            metadataForInsert.year,
            libraryId,
            libraryName,
            result.confidence,
            result.method,
            result.reason,
            JSON.stringify(metadataForInsert),
            status,
            collectionId,
            signalsJson,
            pendingReason,
            policyQuestion,
            profileSnapshot,
            result.retry_after || null,
            result.retry_count || 0,
            result.max_retries || 3,
            graphRel.director_name,
            graphRel.primary_studio_name,
            graphRel.genre_names,
            graphRel.cast_ids,
            graphRel.cast_names,
            pendingDecisionIdentity?.key || null,
            getAutomaticRecoveryFailureCode(result),
            queueTask?.id || null,
          ];
        const insertResult = heldCurrentReview
          ? await insertCurrentPolicyReview(executor, insertValues)
          : await executor.query(
          `INSERT INTO classification_history
           (tmdb_id, media_type, title, year, library_id, library_name, confidence, method, reason, metadata, status, collection_id, signals_json, pending_reason, policy_question, profile_snapshot, retry_after, retry_count, max_retries, director_name, primary_studio_name, genre_names, cast_ids, cast_names, pending_identity_key, retry_failure_code, retry_recovery_attempts)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17::timestamptz, $18, $19, $20, $21, $22, $23, $24, $25, $26,
             COALESCE((SELECT classification_recovery_attempts FROM task_queue WHERE id = $27),
               CASE WHEN $27::bigint IS NULL THEN 0 ELSE 1 END))
           RETURNING id`, insertValues,
        );
        return insertResult.rows[0].id;
      },
    };
    const lifecycleResult = persistRetryLineage
      ? await persistRetryLineage(this.pendingDecisionLifecycleService, lifecycleInput, enrichedMetadata)
      : await this.pendingDecisionLifecycleService.persist(lifecycleInput);
    const classificationId = lifecycleResult.classificationId;
    enrichedMetadata = rememberSavedCurrentPolicyReview(result, enrichedMetadata, classificationId);
    onPersisted?.({ classificationId, status });

    // Diagnostic child evidence is outside the committed classification transaction.
    try {
      await persistPolicyEvaluationCapture(db, { classificationId, held: heldPolicyEvaluation, result, metadata });
    } catch {
      logger.warn('Policy evaluation evidence persistence failed; classification remains valid');
    }

    if (queueTask?.id) {
      await this.intakeReceiptService.recordClassification(queueTask.id, classificationId, intakeComparison,
        classificationDetails.destination_decision);
    }

    // A witness is diagnostic/evaluation evidence, never a prerequisite for a
    // user classification. Its failure must not roll back a valid decision.
    if (queueDecisionWitness) {
      try {
        const witnessResult = await this.queueDecisionWitnessRepository.persist({
          classificationId,
          witness: queueDecisionWitness,
        });
        if (!witnessResult.persisted && witnessResult.reason !== 'already_exists') {
          logger.warn('Queued decision witness was not persisted', {
            classificationId,
            queueTaskId: queueDecisionWitness.queueTaskId,
            reason: witnessResult.reason,
          });
        }
      } catch (error) {
        logger.warn('Queued decision witness persistence failed', {
          classificationId,
          queueTaskId: queueDecisionWitness.queueTaskId,
          error: error.message,
        });
      }
    }

    if (result.needs_clarification) {
      logger.info('Classification pending - awaiting clarification', {
        id: classificationId,
        title: enrichedMetadata.title,
        reason: pendingReason,
      });
    }

    if (status === 'awaiting_decision') {
      await this._createAwaitingDecisionNotification(
        classificationId,
        enrichedMetadata.title,
        pendingReason || result.reason,
        enrichedMetadata.media_type,
      );
      await this._sendAwaitingDecisionDiscordNotification(
        classificationId,
        enrichedMetadata,
        result,
        pendingReason || result.reason,
        policyQuestion,
      );
    }

    if (status === 'completed' && result.library) {
      const realtimeEnabled = await this.isRealtimeEmbeddingEnabled();

      if (realtimeEnabled) {
        try {
          await embeddingService.generateAndStore(classificationId, enrichedMetadata);
        } catch (embedError) {
          if (embedError.message === 'PROVIDER_OFFLINE') {
            logger.debug('[Embedding] Real-time generation deferred: provider unavailable', {
              id: classificationId,
              retryAt: embedError.cooldownUntil || null,
            });
          } else if (embeddingService.isProviderBusyError(embedError)) {
            logger.debug('[Embedding] Real-time generation deferred: provider busy', {
              id: classificationId,
              lockHolder: embedError.lockHolder || null,
              waitMs: embedError.waitMs || null,
              activeModel: embedError.activeModel || null,
            });
          } else {
            logger.error('[Embedding] Real-time generation failed, will retry in backfill', {
              id: classificationId,
              error: embedError.message,
            }, { error: embedError });
          }
        }
      } else {
        setImmediate(async () => {
          try {
            await embeddingService.generateAndStore(classificationId, enrichedMetadata);
          } catch (_embedError) {
            logger.debug('Embedding generation deferred', { id: classificationId });
          }
        });
      }
    }

    return classificationId;
  }

  async persistRagLoopStageEvents(params) {
    return _persistRagLoopStageEvents(params, this.ragErrorHandler);
  }

}

export const classificationPersistenceService = new ClassificationPersistenceService();
