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

import * as db from '../config/database.mjs';
import { publishCurrentPolicyReviewFrame } from './currentPolicyReviewFrameLive.mjs';
import { ragRetriever } from './ragRetriever.mjs';
import { ragLoopMetricsCollector } from './ragLoopMetricsCollector.mjs';
import { aiClassify } from './classificationAiService.mjs';
import {
  createDecisionTraceContext,
  serializeDecisionTraceContext,
} from './decisionTraceContext.mjs';
import { createDecisionTraceSpanCollector } from './decisionTraceSpanCollector.mjs';
import {
  enrichWithTMDB,
  mergeMetadataForRecheck,
} from './classificationMetadataService.mjs';
import {
  resolveRagLoopTimeout,
  sleep,
  withTimeout,
} from './classificationUtilsService.mjs';
import { ragLogger } from '../utils/ragLogger.mjs';
import {
  getRecentFallbackDiagnostics,
  maybeApplyRolloutAutomation,
  persistAutoFallbackBreachCount,
} from './classificationRagLoopRollout.mjs';
import { ragLoopHelpers } from '../utils/ragLoopHelpers.mjs';
import * as ragErrorHandler from '../utils/ragErrorHandler.mjs';
import { createLogger } from '../utils/logger.mjs';
import { getRagLoopConfig as _getRagLoopConfig } from './classificationRagLoopConfig.mjs';
import {
  APP_VERSION,
  buildAiRerunCandidate as buildAiRerunCandidateHelper,
  buildAiRerunFailureEvent as buildAiRerunFailureEventHelper,
  buildAutoFallbackIncidentPayload as buildAutoFallbackIncidentPayloadHelper,
  buildFreshSecondPassBaseResult as buildFreshSecondPassBaseResultHelper,
  buildPolicyRecheckCandidate as buildPolicyRecheckCandidateHelper,
  getCurrentAppVersion as resolveCurrentAppVersion,
  getCurrentImageTag as resolveCurrentImageTag,
  resolveSecondLookConfidence,
} from './classificationRagLoopServiceShared.mjs';
import {
  runEnrichmentStage,
  runPass2RetrievalStage,
  runPolicyRecheckStage,
  runAiRerunStage,
} from './classificationRagLoopStages.mjs';

const {
  RAG_LOOP_FALLBACK_ACTIONS,
  RAG_LOOP_REASON_CODES,
  applyOrShadowDecision,
  buildRagLoopTrace,
  comparePassResults,
  getRecheckEligibility,
  getMetadataCompleteness,
  isLearningEligible,
  resolvePolicyContextOrFallback,
  resolveConflictDecision,
  selectRetryStrategy,
  shouldTriggerSecondPass,
  summarizePassDiagnostics,
} = ragLoopHelpers;

const logger = createLogger('classificationRagLoop');

class ClassificationRagLoopService {
  constructor(deps = {}) {
    this.ragErrorHandler = deps.ragErrorHandler || ragErrorHandler;
  }

  async getRagErrorHandler() {
    return this.ragErrorHandler;
  }

  async getRagLoopConfig() {
    return _getRagLoopConfig();
  }

  getCurrentAppVersion() {
    return resolveCurrentAppVersion(APP_VERSION);
  }

  getCurrentImageTag() {
    return resolveCurrentImageTag();
  }

  async getRecentFallbackDiagnostics(limit = 20) {
    return getRecentFallbackDiagnostics({ db, limit });
  }

  buildAutoFallbackIncidentPayload(params) {
    return buildAutoFallbackIncidentPayloadHelper(params);
  }

  async persistAutoFallbackBreachCount({ nextBreachCount, breachDetected }) {
    return persistAutoFallbackBreachCount({ db, nextBreachCount, breachDetected });
  }

  async maybeApplyRolloutAutomation({ config, decision, correlationId, sampleRecorded = false }) {
    return maybeApplyRolloutAutomation({ db, config, decision, correlationId, sampleRecorded, getCurrentAppVersion: () => this.getCurrentAppVersion(), getCurrentImageTag: () => this.getCurrentImageTag(), ragLoopMetricsCollector, ragLogger });
  }

  buildFreshSecondPassBaseResult(baselineResult = {}) {
    return buildFreshSecondPassBaseResultHelper(baselineResult);
  }

  buildPolicyRecheckCandidate(params) {
    return buildPolicyRecheckCandidateHelper(params);
  }

  buildAiRerunCandidate(params) {
    return buildAiRerunCandidateHelper(params);
  }

  buildAiRerunFailureEvent(params) {
    return buildAiRerunFailureEventHelper(params);
  }

  async enrichWithTMDB(tmdbId, mediaType) {
    return enrichWithTMDB(tmdbId, mediaType);
  }

  async aiClassify(metadata, libraries, signalContext = null, options = {}) {
    return aiClassify(metadata, libraries, signalContext, options);
  }

  mergeMetadataForRecheck(originalMetadata, enrichedMetadata) {
    return mergeMetadataForRecheck(originalMetadata, enrichedMetadata);
  }

  async evaluateRagLoopSecondPass({ metadata, libraries, baselineResult, policyResult = null, signalContext = null, ragContext = null }) {
    const { mapSecondPassError } = await this.getRagErrorHandler();
    const config = await this.getRagLoopConfig();
    const rolloutMode = config.rag_loop_rollout_mode || 'shadow';
    const decisionTraceContext = createDecisionTraceContext({
      source: 'classification_rag_loop',
      trace_context: metadata?.decision_trace || metadata?.trace_context || baselineResult?.decisionTrace || baselineResult?.decision_trace,
    });
    const serializedTraceContext = serializeDecisionTraceContext(decisionTraceContext);
    const spanCollector = createDecisionTraceSpanCollector(serializedTraceContext);
    const correlationId = serializedTraceContext.correlation_id;
    const traceConfig = { maxEvents: config.rag_loop_trace_max_events, maxBytes: config.rag_loop_trace_max_bytes };
    const policyContext = resolvePolicyContextOrFallback({ policyResult });
    const trigger = shouldTriggerSecondPass({ config, policyResult, aiResult: baselineResult, signalContext });

    if (!config.rag_retrieval_loop_enabled) {
      return baselineResult;
    }

    const loopStart = Date.now();
    const loopTimeoutMs = resolveRagLoopTimeout(config);
    const events = [];
    let pass1Diagnostics = {};
    let pass2Diagnostics = {};
    const topN = Math.max(1, Number(config.rag_conflict_top_n || 5));
    const candidateLimit = Math.max(1, Number(config.rag_loop_candidate_limit || 25));
    const expansionOptions = {
      identifierCaps: config.policy_recheck_identifier_caps,
      aliasEnabled: config.rag_alias_expansion_enabled,
      aliasMaxTerms: config.rag_alias_max_terms,
      aliasMinTokenLength: config.rag_alias_min_token_length,
    };
    const addEvent = ({ stage, outcome, reason, reasonCode, fallbackAction = null, recoverable = true, sqlState = null, error = null, durationMs = null }) => {
      const spanId = spanCollector.getActiveSpanId(stage);
      events.push({
        stage,
        outcome,
        // Provider and database exceptions can carry credentials, endpoint
        // details, or source payload fragments. Event traces are persisted, so
        // error paths retain only their application-owned reason identifier.
        reason: error ? (reasonCode || null) : (reason || reasonCode || null),
        reason_code: reasonCode || null,
        fallback_action: fallbackAction,
        recoverable,
        sql_state: sqlState,
        span_id: spanId,
        duration_ms: Number.isFinite(Number(durationMs)) ? Math.max(0, Math.round(Number(durationMs))) : null,
      });
    };
    const classifyStageError = async (stage, error, fallbackReasonCode) => {
      const mapped = mapSecondPassError({ stage, fallbackReasonCode, error });
      return {
        reasonCode: mapped.reasonCode || fallbackReasonCode,
        sqlState: mapped.sqlState,
        recoverable: mapped.recoverable,
      };
    };
    const remainingBudget = () => Math.max(0, loopTimeoutMs - (Date.now() - loopStart));
    const canRetryStage = ({ stageError, attempt, maxAttempts }) => Boolean(stageError && stageError.recoverable !== false && attempt < maxAttempts && remainingBudget() > 0);
    const retrievalRetryBaseDelayMs = Math.max(10, Number(config.rag_loop_retry_backoff_ms || 75));
    const finishStageFromEvents = (stage, startIndex, fallback = {}) => {
      const stageEvents = events.slice(startIndex).filter((event) => event.stage === stage);
      const terminalEvent = [...stageEvents].reverse().find((event) => event.outcome !== 'retry') || stageEvents.at(-1) || {};
      return spanCollector.finishStage(stage, {
        outcome: terminalEvent.outcome || fallback.outcome || 'completed',
        reasonCode: terminalEvent.reason_code || terminalEvent.reason || fallback.reasonCode || null,
        attributes: fallback.attributes || {},
      });
    };
    const withRagLoopLogContext = (finalResult, strategy = null) => ({
      ...finalResult,
      decisionTrace: serializedTraceContext,
      ragLoopLogContext: {
        correlationId,
        traceId: serializedTraceContext.trace_id,
        spanId: serializedTraceContext.root_span_id,
        traceparent: serializedTraceContext.traceparent,
        mode: rolloutMode,
        strategy: strategy || null,
        trigger: trigger.trigger || null,
        events: events.map((event) => ({ ...event })),
        spans: spanCollector.toJSON().spans,
      },
    });
    let hadError = false;
    const buildTraceSafely = ({ ran, strategy = null, comparison = null, resolution = null, learning = null, timing = {}, retrievalEvidence = null } = {}) => {
      if (!config.rag_loop_trace_enabled) {
        return null;
      }
      try {
        const spanSnapshot = spanCollector.toJSON();
        const trace = buildRagLoopTrace({ mode: rolloutMode, ran, trigger: trigger.trigger, strategy, events, pass1Diagnostics, pass2Diagnostics, comparison, resolution, learning, timing, retrievalEvidence, traceConfig });
        return trace ? {
          ...trace,
          trace_context: serializedTraceContext,
          stage_spans: spanSnapshot.spans,
          timing_ms: {
            ...trace.timing_ms,
            total: trace.timing_ms?.total ?? spanSnapshot.total_duration_ms,
            span_collection: {
              schema_version: spanSnapshot.schema_version,
              total_duration_ms: spanSnapshot.total_duration_ms,
              truncated: spanSnapshot.truncated,
            },
            stages: spanSnapshot.spans.map((span) => ({
              name: span.name,
              span_id: span.span_id,
              duration_ms: span.duration_ms,
              outcome: span.outcome,
              reason_code: span.reason_code,
            })),
          },
        } : null;
      } catch (error) {
        hadError = true;
        addEvent({ stage: 'trace', outcome: 'error', reasonCode: 'trace_build_failed', fallbackAction: RAG_LOOP_FALLBACK_ACTIONS.TRACE_OMITTED, error });
        logger.warn('Failed to build rag loop trace', { correlationId, stage: 'trace', reason_code: 'trace_build_failed', fallback_action: RAG_LOOP_FALLBACK_ACTIONS.TRACE_OMITTED });
        return null;
      }
    };
    spanCollector.startStage('gate', {
      rollout_mode: rolloutMode,
      trigger: trigger.trigger || trigger.reason || null,
    });

    if (!trigger.run) {
      const noRunReasonCode = trigger.reason === 'feature_disabled'
        ? RAG_LOOP_REASON_CODES.FEATURE_DISABLED
        : (trigger.reason === RAG_LOOP_REASON_CODES.MAX_PASSES_REACHED
          ? RAG_LOOP_REASON_CODES.MAX_PASSES_REACHED
          : (trigger.reason === RAG_LOOP_REASON_CODES.POLICY_PROMPT_RISK_CLEAR
            ? RAG_LOOP_REASON_CODES.POLICY_PROMPT_RISK_CLEAR
            : (policyContext.hasPolicyContext ? RAG_LOOP_REASON_CODES.GATE_NOT_MET : RAG_LOOP_REASON_CODES.POLICY_CONTEXT_MISSING)));
      addEvent({ stage: 'gate', outcome: 'skipped', reason: trigger.reason, reasonCode: noRunReasonCode, fallbackAction: RAG_LOOP_FALLBACK_ACTIONS.GATE_SKIPPED });
      finishStageFromEvents('gate', 0, { outcome: 'skipped', reasonCode: noRunReasonCode });
      const trace = buildTraceSafely({ ran: false });
      const decision = applyOrShadowDecision({ baselineResult, resolvedResult: baselineResult, comparison: { adopt: false, reason: trigger.reason }, rolloutMode, trace: config.rag_loop_trace_enabled ? trace : null });
      await this.maybeApplyRolloutAutomation({ config, decision, correlationId, sampleRecorded: false });
      return withRagLoopLogContext(decision.finalResult);
    }

    let aiCallsUsed = 1;
    const recheckEligibility = getRecheckEligibility({ trigger: trigger.trigger, policyContext, policyResult, identifierCaps: config.policy_recheck_identifier_caps }, metadata, config);
    if (trigger.trigger === 'policy_prompt_select' && !recheckEligibility.eligible) {
      addEvent({ stage: 'gate', outcome: 'skipped', reason: recheckEligibility.reasonCode, reasonCode: recheckEligibility.reasonCode, fallbackAction: recheckEligibility.fallbackAction || RAG_LOOP_FALLBACK_ACTIONS.POLICY_RECHECK_SKIPPED });
      finishStageFromEvents('gate', 0, { outcome: 'skipped', reasonCode: recheckEligibility.reasonCode });
      const trace = buildTraceSafely({ ran: true });
      const decision = applyOrShadowDecision({ baselineResult, resolvedResult: baselineResult, comparison: { adopt: false, reason: recheckEligibility.reasonCode }, rolloutMode, trace });
      ragLoopMetricsCollector.recordEvaluation({ rolloutMode: decision.mode, wouldUpgrade: decision.wouldAdopt, adopted: decision.adopted, hadError, latencyDeltaMs: (Date.now() - loopStart) - Number(baselineResult?.signalContext?.processingTimeMs || 0) });
      await this.maybeApplyRolloutAutomation({ config, decision, correlationId, sampleRecorded: true });
      return withRagLoopLogContext(decision.finalResult);
    }

    let pass1Candidates = [];
    const pass1MaxAttempts = Math.max(1, Number(config.rag_loop_pass1_max_attempts || 2));
    for (let attempt = 1; attempt <= pass1MaxAttempts; attempt += 1) {
      try {
        pass1Candidates = await withTimeout((signal) => ragRetriever.semanticSearchCandidates(metadata, candidateLimit, { pass: 'pass1', throwOnError: true, signal }), Math.max(1, remainingBudget()), 'rag_pass1_candidate_timeout');
        break;
      } catch (error) {
        const stageError = await classifyStageError('gate', error, 'rag_pass1_candidate_failed');
        if (canRetryStage({ stageError, attempt, maxAttempts: pass1MaxAttempts })) {
          addEvent({ stage: 'gate', outcome: 'retry', reason: `retry_${attempt}_of_${pass1MaxAttempts}`, reasonCode: stageError.reasonCode, recoverable: stageError.recoverable, sqlState: stageError.sqlState });
          const delayMs = Math.min(500, retrievalRetryBaseDelayMs * Math.pow(2, attempt - 1));
          await sleep(Math.min(delayMs, remainingBudget()));
          continue;
        }
        hadError = true;
        addEvent({ stage: 'gate', outcome: 'error', reasonCode: stageError.reasonCode, recoverable: stageError.recoverable, sqlState: stageError.sqlState, error });
        pass1Candidates = [];
        break;
      }
    }

    const pass1Conflict = config.rag_loop_conflict_detection_enabled ? ragLoopHelpers.detectRagConflict(pass1Candidates, config) : { isConflict: false, reason: 'conflict_detection_disabled' };
    const pass1Matches = Array.isArray(ragContext?.similarItems) && ragContext.similarItems.length > 0 ? ragContext.similarItems : pass1Candidates.slice(0, topN);
    pass1Diagnostics = summarizePassDiagnostics(pass1Matches, pass1Conflict, topN);
    const metadataCompleteness = getMetadataCompleteness(metadata, config);
    const strategySelection = selectRetryStrategy(pass1Diagnostics, metadataCompleteness, config);
    addEvent({ stage: 'gate', outcome: 'run', reason: trigger.trigger, reasonCode: trigger.trigger || RAG_LOOP_REASON_CODES.GATE_NOT_MET });
    addEvent({ stage: 'gate', outcome: 'strategy_selected', reason: strategySelection.reason, reasonCode: strategySelection.reason });
    finishStageFromEvents('gate', 0, {
      outcome: 'run',
      reasonCode: strategySelection.reason,
      attributes: {
        pass1_match_count: pass1Diagnostics.matchCount,
        pass1_top_similarity: pass1Diagnostics.topSimilarity,
      },
    });

    const sharedCtx = {
      config, addEvent, classifyStageError, remainingBudget, canRetryStage, retrievalRetryBaseDelayMs, trigger, topN, candidateLimit, expansionOptions, strategySelection, metadata, metadataCompleteness, pass1Diagnostics,
    };

    const enrichmentEventStart = events.length;
    spanCollector.startStage('enrichment', { enabled: config.policy_recheck_metadata_enrichment_enabled === true });
    const enrichResult = await runEnrichmentStage({
      ...sharedCtx,
      workingMetadata: { ...metadata },
      mergeMetadataForRecheck: (orig, enriched) => this.mergeMetadataForRecheck(orig, enriched),
      enrichWithTMDB: (tmdbId, mediaType) => this.enrichWithTMDB(tmdbId, mediaType),
    });
    finishStageFromEvents('enrichment', enrichmentEventStart, {
      outcome: 'completed',
      attributes: { attempts: enrichResult.enrichmentAttempts },
    });
    if (enrichResult.hadError) hadError = true;

    const expandedMetadata = ragLoopHelpers.expandRetrievalMetadata(enrichResult.workingMetadata, { pass: 'pass2', ...expansionOptions });

    const pass2EventStart = events.length;
    spanCollector.startStage('retrieval_pass2', { strategy: strategySelection.strategy });
    const pass2Result = await runPass2RetrievalStage({
      ...sharedCtx,
      expandedMetadata,
      pass1Candidates,
      ragContext,
    });
    finishStageFromEvents('retrieval_pass2', pass2EventStart, {
      outcome: 'completed',
      attributes: {
        match_count: pass2Result.pass2Diagnostics?.matchCount,
        top_similarity: pass2Result.pass2Diagnostics?.topSimilarity,
      },
    });
    if (pass2Result.hadError) hadError = true;
    pass2Diagnostics = pass2Result.pass2Diagnostics;

    const policyEventStart = events.length;
    spanCollector.startStage('policy_recheck', { trigger: trigger.trigger || null });
    const policyResult2 = await runPolicyRecheckStage({
      ...sharedCtx,
      pass2Diagnostics,
      expandedMetadata,
      pass2EvidenceMatches: pass2Result.pass2EvidenceMatches,
      policyResult,
      baselineResult,
      libraries,
      pass2RagContext: pass2Result.pass2RagContext,
      buildPolicyRecheckCandidate: (params) => this.buildPolicyRecheckCandidate(params),
    });
    finishStageFromEvents('policy_recheck', policyEventStart, {
      outcome: policyResult2.policyGate?.reason === 'policy_not_run'
        ? 'skipped'
        : (policyResult2.policyGate?.shouldAdopt ? 'accepted' : 'evaluated'),
      reasonCode: policyResult2.policyGate?.reason,
      attributes: {
        action_upgraded: policyResult2.policyGate?.actionUpgraded === true,
        measurable_improvement: policyResult2.policyGate?.measurableImprovement === true,
      },
    });
    if (policyResult2.hadError) hadError = true;

    const aiEventStart = events.length;
    spanCollector.startStage('ai_rerun', { trigger: trigger.trigger || null });
    const aiResult = await runAiRerunStage({
      ...sharedCtx,
      pass2Diagnostics,
      expandedMetadata,
      libraries,
      signalContext,
      pass2RagContext: pass2Result.pass2RagContext,
      baselineResult,
      policyResult: policyResult2.policyAfter,
      policyAfter: policyResult2.policyAfter,
      policyRecheckStage: policyResult2,
      aiCallsUsed,
      buildAiRerunCandidate: (params) => this.buildAiRerunCandidate(params),
      buildAiRerunFailureEvent: (params) => this.buildAiRerunFailureEvent(params),
      aiClassify: (md, libs, sig, opts) => this.aiClassify(md, libs, sig, opts),
      existingCandidate: policyResult2.pass2Candidate,
    });
    finishStageFromEvents('ai_rerun', aiEventStart, {
      outcome: aiResult.pass2Candidate ? 'applied' : 'skipped',
      attributes: {
        ai_calls_used: aiResult.aiCallsUsed,
      },
    });
    if (aiResult.hadError) hadError = true;
    aiCallsUsed = aiResult.aiCallsUsed;
    let pass2Candidate = aiResult.pass2Candidate;

    const isPolicyPromptTrigger = trigger.trigger === 'policy_prompt_select' || trigger.trigger === 'policy_prompt_confirm';
    if (
      !isPolicyPromptTrigger &&
      !pass2Candidate &&
      pass2Result.pass2Matches &&
      pass2Result.pass2Matches.length > 0 &&
      pass2Result.pass2RagContext?.suggestion
    ) {
      const ragSuggestion = pass2Result.pass2RagContext.suggestion;
      const ragLibrary = libraries.find((library) => library.name === ragSuggestion || library.id === ragSuggestion);
      if (ragLibrary) {
        const ragCandidateEventStart = events.length;
        spanCollector.startStage('rag_candidate', { source: 'pass2_retrieval' });
        const ragConfidence = resolveSecondLookConfidence({ baselineResult, library: ragLibrary, confidence: Math.min(75, Number(pass2Diagnostics.topSimilarity || 0) * 100) });
        pass2Candidate = { ...baselineResult, library: ragLibrary, confidence: ragConfidence, method: 'rag_improved', reason: 'Pass2 RAG retrieval found stronger matches', ragContext: pass2Result.pass2RagContext, policyResult: policyResult2.policyAfter || policyResult };
        addEvent({ stage: 'rag_candidate', outcome: 'applied', reason: 'rag_candidate_built', reasonCode: 'rag_candidate_built' });
        finishStageFromEvents('rag_candidate', ragCandidateEventStart, {
          outcome: 'applied',
          reasonCode: 'rag_candidate_built',
        });
      }
    }

    const comparison = comparePassResults({ baselineResult, pass2Result: pass2Candidate, policyGate: policyResult2.policyGate, pass1Diagnostics, pass2Diagnostics, pass2Conflict: pass2Result.pass2Conflict, config });
    const resolution = resolveConflictDecision({ baselineResult, pass2Result: pass2Candidate, comparison, policyBefore: policyResult, policyAfter: policyResult2.policyAfter, pass2Conflict: pass2Result.pass2Conflict });
    const learning = isLearningEligible({ config, rolloutMode, secondPassApplied: comparison.adopt, userValidated: false, machineOnly: true });
    const trace = buildTraceSafely({
      ran: true,
      strategy: strategySelection.strategy,
      comparison,
      resolution,
      learning,
      timing: { total: Date.now() - loopStart },
      retrievalEvidence: {
        pass1: pass1Matches,
        pass2: pass2Result.pass2EvidenceMatches,
      },
    });
    const decision = applyOrShadowDecision({ baselineResult, resolvedResult: resolution.resolvedResult, comparison, rolloutMode, trace });
    ragLoopMetricsCollector.recordEvaluation({ rolloutMode: decision.mode, wouldUpgrade: decision.wouldAdopt, adopted: decision.adopted, hadError, latencyDeltaMs: (Date.now() - loopStart) - Number(baselineResult?.signalContext?.processingTimeMs || 0) });
    await this.maybeApplyRolloutAutomation({ config, decision, correlationId, sampleRecorded: true });
    const finalResult = withRagLoopLogContext(decision.finalResult, strategySelection.strategy);
    if (decision.adopted === true && resolution.resolvedResult === pass2Candidate) {
      publishCurrentPolicyReviewFrame(pass2Candidate, finalResult);
    }
    return finalResult;
  }
}

export const classificationRagLoopService = new ClassificationRagLoopService();
