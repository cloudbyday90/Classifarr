import { ServiceUnavailableError } from '../utils/appError.mjs';
import { classificationProviderAdmissionService } from './classificationProviderAdmissionService.mjs';
import * as db from '../config/database.mjs';
import { ollamaService } from './ollama.mjs';
import {
  candidateBoundVerificationResponseSchema,
  classificationResponseSchema,
} from './aiResponseSchema.mjs';
import { buildCandidateAdjudicationResponseSchema } from './candidateAdjudicationResponseContract.mjs';
import { aiRouterService as aiRouter } from './aiRouter.mjs';
import { providerLock } from './providerLock.mjs';
import { aiPromptBuilder } from './aiPromptBuilder.mjs';
import { buildClassificationBasePrompt } from './classificationBasePrompt.mjs';
import { buildClassificationClassifyInstructions } from './classificationClassifyInstructions.mjs';
import { buildPolicyCandidatePurposePrompt } from './policyCandidatePurposeProvider.mjs';
import { holdOllamaGenerationConfiguration, readOllamaGenerationConfiguration } from './ollamaGenerationConfigurationSnapshot.mjs';
import { aiResponseParser } from './aiResponseParser.mjs';
import { buildAiResponseDiagnosticArtifact } from './aiResponseDiagnosticsService.mjs';
import { isReasoningModel } from './aiResponseNormalizer.mjs';
import {
  AI_PROVIDER_AUTHORITY_MODE_IDS,
  buildAiProviderAuthorityProfile,
} from './aiProviderAuthority.mjs';
import {
  buildCandidateBoundVerificationContract,
  resolveCandidateBoundVerificationAdmission,
} from './classificationCandidateBoundVerificationContract.mjs';
import {
  projectPolicyCandidateAdjudicationEvidenceForProvider,
} from './policyCandidateAdjudicationEvidence.mjs';
import {
  createCandidateBoundVerificationAdmissionResult,
} from './aiResponseParserResults.mjs';
import {
  attachAiProviderAuthorityToClassificationResult,
} from './classificationAiAuthorityAttachment.mjs';
import {
  normalizeAiProviderOutput,
  sanitizeAiProviderOutputForDiagnostics,
} from './aiProviderOutputNormalization.mjs';
import { aiProviderCapabilityMetricsService } from './aiProviderCapabilityMetricsService.mjs';
import {
  ollamaVerificationCapabilityRuntimeInvalidationService,
} from './ollamaVerificationCapabilityRuntimeInvalidationService.mjs';
import { libraryProfileService } from './libraryProfileService.mjs';
import { createPolicyVerificationAdviceSession } from './policyVerificationAdvice.mjs';
import { createRagRecheckAdviceSession } from './ragRecheckVerificationAdvice.mjs';
import { enterNonadoptedRagVerification } from './nonadoptedRagVerification.mjs';
import { isNonadoptedRagVerificationRefusal } from './nonadoptedRagVerificationRefusal.mjs';
import { enterAdoptedRagVerification } from './adoptedRagVerification.mjs';
import { isAdoptedRagVerificationRefusal } from './adoptedRagVerificationRefusal.mjs';
import { enrichWithWebSearch } from './classificationMetadataService.mjs';
import { formatNormalizedWebSearchForAI } from './webSearchResultNormalizer.mjs';
import { readContentCategorySettings } from './contentCategorySettings.mjs';
import {
  buildParseDiagnostics,
  isAiTransientAvailabilityError,
  sleep,
} from './classificationUtilsService.mjs';
import { createLogger } from '../utils/logger.mjs';
import {
  normalizeAiResponseLine as _normalizeAiResponseLine,
  buildAiRepairPrompt as _buildAiRepairPrompt,
  attemptAiResponseRepair as _attemptAiResponseRepair
} from './classificationAiRepair.mjs';
import {
  getParseFailureReason as _getParseFailureReason,
  isRepairEligibleParseResult as _isRepairEligibleParseResult,
  getValidationError as _getValidationError
} from './classificationAiParseHelpers.mjs';
import {
  buildClassificationAiRepairProvenance,
  resolveClassificationAiRepairAuthority,
} from './classificationAiRepairAuthority.mjs';

const logger = createLogger('classificationAiService');

// Reasoning ("thinking") models emit internal chain-of-thought before/while
// answering, so they need larger stall budgets than the ollama generation
// defaults: more time to first token (while thinking) and a higher absolute
// cap (they generate far more tokens). These override the defaults in
// ollamaGeneration.mjs only for reasoning models.
const REASONING_INITIAL_TIMEOUT_MS = 240000; // first-token budget (default 120s)
const REASONING_HEARTBEAT_TIMEOUT_MS = 90000; // between-token gap (default 60s)
const REASONING_HARD_TIMEOUT_MS = 600000; // absolute cap (default 300s)

export function normalizeAiResponseLine(value) {
  return _normalizeAiResponseLine(value);
}

export function buildAiRepairPrompt({ response, libraries, signalContext, mode, validationErrors }) {
  return _buildAiRepairPrompt({ response, libraries, signalContext, mode, validationErrors });
}

export async function attemptAiResponseRepair({
  response,
  libraries,
  signalContext,
  mode,
  model,
  temperature,
  validationErrors,
  normalize = true,
}) {
  return _attemptAiResponseRepair({
    response,
    libraries,
    signalContext,
    mode,
    model,
    temperature,
    validationErrors,
    generateFn: (...args) => ollamaService.generate(...args),
    normalize,
  });
}

function resolveProviderAuthority(provider, model, requestedMode) {
  return provider?.authority || buildAiProviderAuthorityProfile({
    providerId: provider?.type,
    model,
    requestedMode,
  });
}

async function attachAiProviderAuthority({
  result,
  authority,
  diagnostics = null,
  generationError = null,
  thinkingTraceDetected = false,
  recordCapabilityMetric = true,
}) {
  const authorityBoundResult = attachAiProviderAuthorityToClassificationResult({
    result,
    authority,
  });

  if (recordCapabilityMetric) {
    await recordAiProviderCapabilityObservation({
      authority,
      parseResult: authorityBoundResult,
      diagnostics,
      generationError,
      thinkingTraceDetected,
    });
  }

  return authorityBoundResult;
}

async function recordAiProviderCapabilityObservation({
  authority,
  parseResult = null,
  diagnostics = null,
  generationError = null,
  thinkingTraceDetected = false,
}) {
  await aiProviderCapabilityMetricsService.record({
    authority,
    parseResult,
    diagnostics,
    generationError,
    thinkingTraceDetected,
  });
}

/** Off unless an operator switched it on, also when the setting cannot be read. */
async function mayTellAiContentCategories(metadata) {
  if (!metadata.contentAnalysis?.detections?.length) return false;
  try {
    return (await readContentCategorySettings(db)).in_ai_prompts;
  } catch (error) {
    logger.warn('Content category setting unavailable; categories left out of the AI prompt', { error: error.message });
    return false;
  }
}

async function aiClassifyImpl(metadata, libraries, signalContext = null, options = {}) {
  // Every caller must select a deterministic mode. The default remains the
  // generic proposal path for backwards-compatible direct callers; signal
  // context alone must never escalate a request into verification.
  const mode = options.mode || 'classify';
  const adviceArgs = { metadata, libraries, signalContext };
  const freshVerification = mode === 'verify' && Object.hasOwn(options, 'nonadoptedRagVerification')
    ? enterNonadoptedRagVerification(options.nonadoptedRagVerification, adviceArgs, options.verificationCandidate)
    : mode === 'verify' && Object.hasOwn(options, 'adoptedRagVerification')
      ? enterAdoptedRagVerification(options.adoptedRagVerification, adviceArgs, options.verificationCandidate) : null;
  const verificationAdvice = freshVerification?.advice || (mode !== 'verify' ? null
    : Object.hasOwn(options, 'ragRecheckVerificationAdvice') ? createRagRecheckAdviceSession(options.ragRecheckVerificationAdvice, adviceArgs)
    : Object.hasOwn(options, 'policyVerificationAdvice') ? createPolicyVerificationAdviceSession(options.policyVerificationAdvice, adviceArgs) : null);
  const adjudicationSchema = mode === 'adjudicate' ? buildCandidateAdjudicationResponseSchema(libraries?.length ?? 0) : null;
  const verificationContract = mode === 'verify'
    ? buildCandidateBoundVerificationContract({
        libraries,
        signalContext,
        verificationCandidate: options.verificationCandidate,
      })
    : null;

  const configResult = await db.query('SELECT * FROM ai_provider_config WHERE id = 1');
  freshVerification?.assertCurrent();
  const providerRow = configResult.rows[0] || null;
  const config = providerRow
    ? { model: providerRow.ollama_model || 'llama3.2', temperature: providerRow.temperature || 0.30 }
    : { model: 'llama3.2', temperature: 0.30 };
  const aiResponseRepairEnabled = providerRow?.ai_response_repair_enabled !== false;
  const disallowPartialStreamResponse = providerRow?.classification_disallow_partial_stream_response !== false;
  const requestedAuthorityMode = mode === 'verify'
    ? AI_PROVIDER_AUTHORITY_MODE_IDS.VERIFICATION
    : AI_PROVIDER_AUTHORITY_MODE_IDS.PROPOSAL;
  const provider = await aiRouter.getProvider('classification', {
    authorityMode: requestedAuthorityMode,
    ...(providerRow ? { configuration: providerRow } : {}),
  });
  freshVerification?.assertCurrent();

  if (!provider) {
    throw new ServiceUnavailableError('AI is not available - no provider configured or budget exhausted');
  }

  const generationModel = provider.config?.model || config.model;
  const providerAuthority = resolveProviderAuthority(
    provider,
    generationModel,
    requestedAuthorityMode,
  );
  const reasoningModel = isReasoningModel(generationModel);
  const verificationAdmission = mode === 'verify'
    ? resolveCandidateBoundVerificationAdmission({
        contract: verificationContract,
        authority: providerAuthority,
      })
    : null;

  // Admission happens before profile reads, web search, prompt construction,
  // locks, and provider generation. An unsupported provider must never see a
  // verification request that it cannot satisfy contractually.
  if (mode === 'verify' && verificationAdmission?.admitted !== true) {
    return attachAiProviderAuthority({
      result: createCandidateBoundVerificationAdmissionResult({
        libraries,
        signalContext,
        metadata,
      }, verificationAdmission),
      authority: providerAuthority,
      recordCapabilityMetric: false,
    });
  }

  const providerTicket = await classificationProviderAdmissionService.admit(providerRow, provider);
  freshVerification?.assertCurrent();
  const webSearchResults = mode === 'classify'
    ? await enrichWithWebSearch(metadata)
    : null;
  const promptContext = {
    metadata,
    includeContentCategories: await mayTellAiContentCategories(metadata),
    libraries,
    signalContext,
    policySignals: options.policySignals || signalContext,
    // Similar-item names are supplied only by the bounded adjudication
    // evidence projection, where remote providers receive aggregates only.
    ragContext: mode === 'classify' ? (options.ragContext || null) : null,
    verificationContract,
    candidatePurposePrompt: mode === 'adjudicate' ? buildPolicyCandidatePurposePrompt(options.candidatePurpose, {
      metadata, libraries, providerType: provider.type, providerHost: provider.config?.host,
    }) : null,
    candidateAdjudicationEvidence: mode === 'adjudicate'
      ? projectPolicyCandidateAdjudicationEvidenceForProvider(
           options.candidateAdjudicationEvidence,
           {
             providerType: provider.type,
             providerHost: provider.config?.host,
           },
         )
      : null,
  };

  if (verificationAdvice) {
    try {
      await verificationAdvice.readProfile(id => libraryProfileService.getProfileStats(id));
    } catch (error) {
      logger.warn('Failed to load library profile for AI prompt', { error: error.message });
    }
  } else if (mode !== 'adjudicate' && signalContext?.suggestedLibrary) {
    try {
      const profileStats = await libraryProfileService.getProfileStats(signalContext.suggestedLibrary.id);
      if (profileStats.totalItems > 0) {
        promptContext.libraryProfile = profileStats;
      }
    } catch (error) {
      logger.warn('Failed to load library profile for AI prompt', {
        libraryId: signalContext.suggestedLibrary.id,
        error: error.message
      });
    }
  }

  freshVerification?.assertCurrent(); // Outside the optional-profile catch: local refusal must not be swallowed.

  // Local term disclosure waits for the exact configuration used by generation,
  // which can differ from the selected provider row or a stale display label.
  const deferPurposePrompt = mode === 'adjudicate' && provider.type === 'ollama' && promptContext.candidatePurposePrompt !== null;
  let prompt = deferPurposePrompt || verificationAdvice ? null : await buildClassificationBasePrompt(promptContext, { mode, promptBuilder: aiPromptBuilder });

  if (webSearchResults) {
    prompt += `\n\n--- ADDITIONAL WEB RESEARCH ---`;

    if (webSearchResults.imdb) {
      prompt += `\n${formatNormalizedWebSearchForAI(webSearchResults.imdb)}`;
    }

    if (webSearchResults.advisory) {
      prompt += `\n\nContent Advisory: ${formatNormalizedWebSearchForAI(webSearchResults.advisory)}`;
    }

    if (webSearchResults.anime) {
      prompt += `\n\nAnime Database: ${formatNormalizedWebSearchForAI(webSearchResults.anime)}`;
    }
  }

  if (mode === 'classify') {
    prompt += buildClassificationClassifyInstructions();
  }

  await providerLock.acquireLock('classification', 'high');

  const heartbeatIntervalMs = providerLock.config.heartbeatInterval;
  let heartbeatTimer = null;
  let response;
  let thinkingTraceDetected = false;
  let verificationPromptFailed = false;

  try {
    freshVerification?.assertCurrent(); // Inside lock cleanup coverage.
    heartbeatTimer = setInterval(() => {
      providerLock.heartbeat('classification');
    }, heartbeatIntervalMs);

    const itemTitle = metadata.title || 'Unknown';
    ollamaService.setGenerationStatus(true, generationModel, itemTitle);

    try {
      const maxTransientStreamAttempts = 2;
      let streamAttempt = 0;
      let lastStreamError = null;
      const assertFreshAttempt = () => {
        try { freshVerification?.assertCurrent(); }
        catch (error) {
          // A real earlier attempt remains a real provider observation, even when no retry can proceed.
          if (lastStreamError && (isNonadoptedRagVerificationRefusal(error) || isAdoptedRagVerificationRefusal(error))) throw lastStreamError;
          throw error;
        }
      };

      while (streamAttempt < maxTransientStreamAttempts) {
        streamAttempt += 1;
        assertFreshAttempt();
        // Assembly failures are not provider transport failures and cannot authorize a retry.
        if (verificationAdvice) {
          try {
            prompt = await verificationAdvice.buildPrompt(promptContext,
              context => buildClassificationBasePrompt(context, { mode, promptBuilder: aiPromptBuilder }));
          } catch (error) { verificationPromptFailed = true; throw error; }
        }
        assertFreshAttempt();
        try {
          if (provider.type === 'ollama') {
            let generationConfiguration;
            if (deferPurposePrompt) {
              generationConfiguration = await holdOllamaGenerationConfiguration(() => ollamaService.getConfig());
              const actual = readOllamaGenerationConfiguration(generationConfiguration);
              const candidatePurposePrompt = buildPolicyCandidatePurposePrompt(options.candidatePurpose, {
                metadata, libraries, providerType: provider.type, providerHost: provider.config?.host, transportHost: actual.baseUrl,
              });
              prompt = await buildClassificationBasePrompt({ ...promptContext, candidatePurposePrompt }, { mode, promptBuilder: aiPromptBuilder });
            }
            let lastLogTime = Date.now();
            response = await ollamaService.generateWithProgress(
              prompt,
              generationModel,
              parseFloat(config.temperature),
              (tokenCount, isComplete) => {
                ollamaService.updateTokenCount(tokenCount);

                const now = Date.now();
                if (isComplete || now - lastLogTime > 2000) {
                  logger.debug('Ollama generation progress', {
                    tokens: tokenCount,
                    complete: isComplete,
                    model: generationModel
                  });
                  lastLogTime = now;
                }
              },
              null,
              {
                ...(generationConfiguration ? { generationConfiguration } : {}),
                allowPartialOnAbort: !disallowPartialStreamResponse,
              allowPartialOnStall: !disallowPartialStreamResponse,
              requireDoneSignal: disallowPartialStreamResponse,
              format: reasoningModel ? undefined : (mode === 'verify'
                ? candidateBoundVerificationResponseSchema
                : (mode === 'adjudicate'
                  ? adjudicationSchema
                  : classificationResponseSchema)),
                expectedModelDigest: mode === 'verify'
                  ? provider.config?.verificationModelDigest || undefined
                  : undefined,
                ...(reasoningModel
                  ? {
                      initialTimeout: REASONING_INITIAL_TIMEOUT_MS,
                      heartbeatTimeout: REASONING_HEARTBEAT_TIMEOUT_MS,
                      hardTimeout: REASONING_HARD_TIMEOUT_MS,
                    }
                  : {})
              }
            );
          } else {
            response = await aiRouter.classify(prompt, {
              taskType: 'classification',
              provider,
              authorityMode: requestedAuthorityMode,
              requestType: mode === 'verify'
                ? 'classification_verify'
                : (mode === 'adjudicate' ? 'classification_adjudication' : 'classification'),
              itemTitle,
              requireAuthorityMode: mode === 'verify',
              format: reasoningModel ? undefined : (mode === 'verify'
                ? candidateBoundVerificationResponseSchema
                : (mode === 'adjudicate'
                  ? adjudicationSchema
                  : classificationResponseSchema))
            });
          }
          lastStreamError = null;
          break;
        } catch (streamError) {
          lastStreamError = streamError;
          // A shared outage is not an item-specific stream repair opportunity.
          if (await classificationProviderAdmissionService.failed(providerTicket, streamError)) throw streamError;
          const isTransientStreamError = isAiTransientAvailabilityError(streamError);
          if (!isTransientStreamError || streamAttempt >= maxTransientStreamAttempts) {
            throw streamError;
          }

          logger.warn('Transient AI stream failure - retrying classification generation', {
            title: metadata?.title,
            model: generationModel,
            attempt: streamAttempt,
            maxAttempts: maxTransientStreamAttempts,
            code: streamError.code,
            error: streamError.message
          });

          await sleep(Math.min(1000, 500 * streamAttempt));
        }
      }

      if (!response && lastStreamError) {
        throw lastStreamError;
      }
      if (typeof response === 'string' && response.trim()) {
        await classificationProviderAdmissionService.succeeded(providerTicket);
      }
    } catch (generationError) {
      if (verificationPromptFailed || isNonadoptedRagVerificationRefusal(generationError) || isAdoptedRagVerificationRefusal(generationError)) throw generationError;
      const capabilityRevoked = await ollamaVerificationCapabilityRuntimeInvalidationService.invalidateFromGenerationError({
        provider,
        authority: providerAuthority,
        generationError,
      });
      if (capabilityRevoked) {
        aiRouter.clearCache?.();
      }
      await attachAiProviderAuthority({
        authority: providerAuthority,
        generationError,
      });
      throw generationError;
    } finally {
      ollamaService.setGenerationStatus(false);
    }
  } finally {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    providerLock.releaseLock('classification');
  }

  const rawProviderResponse = response;
  const normalizedProviderOutput = normalizeAiProviderOutput(rawProviderResponse);
  response = mode === 'adjudicate' ? rawProviderResponse : normalizedProviderOutput.normalizedOutput;
  const sourceThinkingTraceDetected = normalizedProviderOutput.thinkingTraceDetected;
  thinkingTraceDetected = sourceThinkingTraceDetected;
  const safeProviderDiagnosticOutput = sanitizeAiProviderOutputForDiagnostics(rawProviderResponse);

  const parseContext = {
    libraries,
    signalContext,
    metadata,
    verificationContract,
  };

  const suppressParseWarnings = aiResponseRepairEnabled;
  const firstParseResult = aiResponseParser.parse(response, parseContext, {
    mode,
    logInvalid: !suppressParseWarnings,
    logMalformed: !suppressParseWarnings
  });
  const firstFailureReason = _getParseFailureReason(firstParseResult);
  const responseArtifact = firstFailureReason && mode !== 'adjudicate'
    ? buildAiResponseDiagnosticArtifact(safeProviderDiagnosticOutput)
    : null;
  // Strict verification and adjudication cannot be rewritten by another model. A
  // malformed bound response is an abstention, not a repaired confirmation.
  const shouldAttemptRepair = mode === 'classify'
    && aiResponseRepairEnabled
    && _isRepairEligibleParseResult(firstParseResult, mode);

  if (firstParseResult.format !== 'fallback' && !shouldAttemptRepair) {
    firstParseResult.parse_diagnostics = buildParseDiagnostics({
      mode,
      attemptCount: 1,
      failureReason: firstFailureReason,
      repairAttempted: false,
      repairSucceeded: false,
      responseArtifact,
    });
    return attachAiProviderAuthority({
      result: firstParseResult,
      authority: providerAuthority,
      diagnostics: firstParseResult.parse_diagnostics,
      thinkingTraceDetected,
    });
  }

  let finalParseResult = firstParseResult;
  let repairResponseArtifact = null;
  let repairAuthority = null;
  let repairProvenance = null;
  let repairParseResult = null;
  let repairGenerationError = null;
  let repairThinkingTraceDetected = false;
  let repairSucceeded = false;

  if (shouldAttemptRepair) {
    const repairModel = config.model || 'llama3.2';
    repairAuthority = resolveClassificationAiRepairAuthority({
      sourceAuthority: providerAuthority,
      repairModel,
    });
    repairProvenance = buildClassificationAiRepairProvenance({
      sourceAuthority: providerAuthority,
      repairAuthority,
    });

    try {
      const validationErrors = _getValidationError(firstParseResult);
      const repairedResponse = await attemptAiResponseRepair({
        response,
        libraries,
        signalContext,
        mode,
        model: repairModel,
        temperature: config.temperature,
        validationErrors,
        normalize: false,
      });

      if (repairedResponse) {
        const normalizedRepairOutput = normalizeAiProviderOutput(repairedResponse);
        const repairedResponseForParsing = normalizedRepairOutput.normalizedOutput;
        repairThinkingTraceDetected = normalizedRepairOutput.thinkingTraceDetected;
        thinkingTraceDetected ||= repairThinkingTraceDetected;
        repairResponseArtifact = mode === 'adjudicate' ? null : buildAiResponseDiagnosticArtifact(repairedResponseForParsing);
        const repairedParse = aiResponseParser.parse(repairedResponseForParsing, parseContext, {
          mode,
          logInvalid: false,
          logMalformed: false
        });
        repairParseResult = repairedParse;
        const repairedStillNeedsRepair = _isRepairEligibleParseResult(repairedParse, mode);

        if (repairedParse.format !== 'fallback' && !repairedStillNeedsRepair) {
          finalParseResult = repairedParse;
          repairSucceeded = true;
        } else {
          finalParseResult = repairedParse;
        }
      }
    } catch (repairError) {
      repairGenerationError = repairError;
      logger.warn('AI response repair attempt failed', {
        title: metadata?.title,
        mode,
        error: repairError.message
      });
    }
  }

  finalParseResult.parse_diagnostics = buildParseDiagnostics({
    mode,
    attemptCount: shouldAttemptRepair ? 2 : 1,
    failureReason: _getParseFailureReason(finalParseResult) || firstFailureReason,
    repaired: repairSucceeded,
    repairAttempted: shouldAttemptRepair,
    repairSucceeded,
    responseArtifact,
    repairResponseArtifact,
    repairProvenance,
  });

  if (shouldAttemptRepair) {
    const sourceDiagnostics = buildParseDiagnostics({
      mode,
      attemptCount: 1,
      failureReason: firstFailureReason,
      repairAttempted: true,
      repairSucceeded,
      repairProvenance,
    });
    const repairDiagnostics = buildParseDiagnostics({
      mode,
      attemptCount: 1,
      failureReason: repairSucceeded ? null : _getParseFailureReason(repairParseResult),
      repairProvenance,
    });

    await recordAiProviderCapabilityObservation({
      authority: providerAuthority,
      parseResult: firstParseResult,
      diagnostics: sourceDiagnostics,
      thinkingTraceDetected: sourceThinkingTraceDetected,
    });
    await recordAiProviderCapabilityObservation({
      authority: repairAuthority,
      parseResult: repairParseResult,
      diagnostics: repairDiagnostics,
      generationError: repairGenerationError,
      thinkingTraceDetected: repairThinkingTraceDetected,
    });
  }

  if (!repairSucceeded) {
    logger.warn('AI response malformed after parse/repair attempts', {
      title: metadata?.title,
      mode,
      parseFailureReason: finalParseResult.parse_diagnostics.failure_reason,
      ...(mode === 'adjudicate' ? {} : { response: String(response || '').substring(0, 200) })
    });
  }

  return attachAiProviderAuthority({
    result: finalParseResult,
    authority: repairSucceeded ? repairAuthority : providerAuthority,
    diagnostics: finalParseResult.parse_diagnostics,
    thinkingTraceDetected,
    recordCapabilityMetric: !shouldAttemptRepair,
  });
}

export async function aiClassify(...args) {
  return aiClassifyImpl(...args);
}

export const classificationAiService = {
  normalizeAiResponseLine,
  buildAiRepairPrompt,
  attemptAiResponseRepair,
  aiClassify: aiClassifyImpl,
};
