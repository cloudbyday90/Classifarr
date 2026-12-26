import { createLogger } from '../utils/logger.mjs';
import { ragRetriever } from './ragRetriever.mjs';
import { policyDecisionBuilder } from './policyDecisionBuilder.mjs';
import { policyExclusionService } from './policyExclusionService.mjs';
import { policyCandidateRanker } from './policyCandidateRanker.mjs';
import { projectPolicyCandidateDecision } from './policyCandidateDecisionProjection.mjs';
import { buildCandidateDiagnostics } from './policyCandidateDiagnostics.mjs';
import { policyInventoryEvidenceService } from './policyInventoryEvidenceService.mjs';
import { getInventoryRankingShadow, getInventoryRankingShadowReason } from './inventoryRankingShadow.mjs';
import {
    applySpecializedDestinationIdentityEvidence,
} from './policySpecializedDestinationIdentityEvidence.mjs';
import { evaluatePolicyConstraints } from './policyConstraintSemantics.mjs';
import { evaluateNativePolicyIntent } from './policyNativeIntentRuntimeEvaluator.mjs';
import { readNativeIntentContribution } from './policyNativeIntentContribution.mjs';
import { isNativePolicyRuntimeAuthority } from './policyEngineRuntimeAuthority.mjs';
import {
    HELD_OUT_SEMANTIC_STUDY_POLICY_EVALUATION_STAGE_IDS,
    recordHeldOutSemanticStudyPolicyEvaluationStage,
} from './heldOutSemanticStudyPolicyEvaluationStage.mjs';

import { FORMULA_CONFIDENCE_CAP, DEFAULT_RAG_WEIGHT, normalizeCombinationMode, isPositiveContribution } from './policyEngineUtils.mjs';
import { calculateAgreementMultiplier, scoreRelatedEvidence } from './policyEngineSourceScoring.mjs';

const logger = createLogger('PolicyEngine');

/** A question offers this many libraries. */
const QUESTION_LIBRARIES = 3;

/** For each evaluation, how to score it again when only the similar titles changed. Its other sources are not read again. */
const similarTitleRescorers = new WeakMap();

/** From the scores of the libraries to their order. Records nothing, because one decision can need two passes. */
async function rankEvaluations(rawEvaluations, { policies, item, applyInventoryEvidence, rankResults }) {
    const itemLanguage = (item.original_language || '').toLowerCase();
    const { constraintConflicts, constraintConflictPolicyIds } =
        typeof policyExclusionService.detectPolicyConstraintConflicts === 'function'
            ? policyExclusionService.detectPolicyConstraintConflicts(policies, rawEvaluations, item)
            : { constraintConflicts: [], constraintConflictPolicyIds: new Set() };
    const languageConflicts = constraintConflicts.filter(conflict => conflict.signal_type === 'language');
    const { languageConflicts: legacyLanguageConflicts, languageConflictPolicyIds } =
        policyExclusionService.detectLanguageConflicts(policies, rawEvaluations, itemLanguage);
    const pass = {
        rawEvaluations,
        constraintConflicts,
        languageConflicts: languageConflicts.length > 0 ? languageConflicts : legacyLanguageConflicts,
        conflictPolicyIds: new Set([...constraintConflictPolicyIds, ...languageConflictPolicyIds]),
        inventoryEvaluations: null,
        ranked: [],
    };

    const evaluations = policyExclusionService.filterValidEvaluations(rawEvaluations, pass.conflictPolicyIds);
    if (evaluations.length === 0) return pass;

    const identityCalibratedEvaluations = applySpecializedDestinationIdentityEvidence({ evaluations, policies, item });
    const inventoryEvaluations = await applyInventoryEvidence({
        evaluations: identityCalibratedEvaluations, policies, item,
    });
    return { ...pass, inventoryEvaluations, ranked: await rankResults(inventoryEvaluations) };
}

function findPlacement(ranked) {
    const { action, top } = projectPolicyCandidateDecision({ ranked });
    return action === 'auto_classify' ? top : null;
}

/** A ranking no longer than a question, with both libraries in it. */
function rankForQuestion(ranked, libraryIds) {
    const others = ranked.filter(({ library_id: id }) => !libraryIds.includes(id));
    const dropped = new Set(others.slice(QUESTION_LIBRARIES - libraryIds.length));
    return ranked.filter(candidate => !dropped.has(candidate));
}

/**
 * Automatic placements that nobody reviewed count for less among the similar titles. That may turn a placement into a
 * question, never a question into a placement: when one library scores less, another one can be left alone at the top.
 * So a placement stands only if the full scores place the title in the same library. Otherwise their answer is used,
 * and two different placements become a question between both libraries.
 */
async function confirmPlacement(pass, ragCache, rank) {
    if (!ragCache.matches.some(match => match?.unreviewedAutomaticPlacement === true)) return pass;
    const placement = findPlacement(pass.ranked);
    if (!placement) return pass;

    const fullCache = {
        ...ragCache,
        matches: ragCache.matches.map(({ unreviewedAutomaticPlacement: _lowered, ...match }) => match),
    };
    const fullEvaluations = [];
    for (const evaluation of pass.rawEvaluations) {
        const rescore = similarTitleRescorers.get(evaluation);
        fullEvaluations.push(rescore ? await rescore(fullCache) : evaluation);
    }
    const full = await rank(fullEvaluations);
    const fullPlacement = findPlacement(full.ranked);
    if (!fullPlacement) return full;
    if (fullPlacement.library_id === placement.library_id) return pass;
    return { ...full, disputed: true, ranked: rankForQuestion(full.ranked, [fullPlacement.library_id, placement.library_id]) };
}

export async function evaluateItem(item, options, deps) {
    const {
        checkAuthoritativeSignals, getActivePolicies, evaluatePolicy,
        determineAction = (ranked) => policyCandidateRanker.determineAction(ranked),
        rankResults = (evaluations) => policyCandidateRanker.rankResults(evaluations),
        applyInventoryEvidence = (input) => policyInventoryEvidenceService.apply(input),
        capturePolicyEvaluation = null,
        captureCandidatePurpose = null,
        captureRecoveryReference = null,
    } = deps;
    const finishCapture = (result, conflicts, reason) => {
        const captured = capturePolicyEvaluation?.finish(result, conflicts, reason) ?? result;
        const retained = captureCandidatePurpose?.finish(captured) ?? captured;
        return captureRecoveryReference?.finish(retained) ?? retained;
    };

    try {
        logger.info('Evaluating item against policies', { title: item.title });

        const authoritativeMatch = await checkAuthoritativeSignals(item);
        if (authoritativeMatch) {
            recordHeldOutSemanticStudyPolicyEvaluationStage(
                options, HELD_OUT_SEMANTIC_STUDY_POLICY_EVALUATION_STAGE_IDS.AUTHORITATIVE_SIGNAL,
            );
            logger.info('Authoritative signal matched', {
                title: item.title,
                library: authoritativeMatch.library_name,
                confidence: authoritativeMatch.confidence
            });
            return finishCapture(policyDecisionBuilder.normalizeResult({
                action: 'auto_classify',
                library: authoritativeMatch,
                confidence: authoritativeMatch.confidence,
                method: authoritativeMatch.method,
                ranked: [authoritativeMatch]
            }), undefined, 'authoritative_bypass');
        }

        const policies = await getActivePolicies();
        if (policies.length === 0) {
            recordHeldOutSemanticStudyPolicyEvaluationStage(
                options, HELD_OUT_SEMANTIC_STUDY_POLICY_EVALUATION_STAGE_IDS.NO_ACTIVE_POLICIES,
            );
            logger.warn('No active policies found');
            return finishCapture(policyDecisionBuilder.normalizeResult({
                action: 'manual',
                confidence: 0,
                ranked: []
            }), undefined, 'no_active_policies');
        }

        const itemMediaType = item.media_type?.toLowerCase();
        const { candidatePolicies, skipped: skippedPolicies } =
            policyExclusionService.applyMediaTypeFilter(policies, itemMediaType);
        capturePolicyEvaluation?.start(policies, candidatePolicies, skippedPolicies);
        captureCandidatePurpose?.start(policies, candidatePolicies);
        captureRecoveryReference?.start(policies, candidatePolicies);

        if (!itemMediaType) {
            logger.warn('Item missing media_type, evaluating against all policies', {
                title: item.title,
                totalPolicies: policies.length
            });
        } else {
            logger.info('Filtered policies by media_type', {
                title: item.title,
                mediaType: itemMediaType,
                totalPolicies: policies.length,
                candidatePolicies: candidatePolicies.length,
                skippedPolicies
            });
        }

        if (candidatePolicies.length === 0) {
            recordHeldOutSemanticStudyPolicyEvaluationStage(
                options, HELD_OUT_SEMANTIC_STUDY_POLICY_EVALUATION_STAGE_IDS.NO_COMPATIBLE_MEDIA_TYPE_POLICIES,
            );
            logger.warn('No policies match item media_type', {
                title: item.title,
                mediaType: itemMediaType
            });
            return finishCapture(policyDecisionBuilder.normalizeResult({
                action: 'manual',
                confidence: 0,
                ranked: []
            }), undefined, 'no_compatible_policies');
        }

        const normalizeRagCache = (cache) => {
            if (!cache || !Array.isArray(cache.matches)) {
                return { matches: [], timestamp: Date.now() };
            }
            return {
                matches: cache.matches,
                timestamp: cache.timestamp || Date.now()
            };
        };

        let ragCache = options.ragCache ? normalizeRagCache(options.ragCache) : null;
        const relatedEvidence = Array.isArray(options.relatedEvidence) ? options.relatedEvidence : [];
        const anyPolicyUsesRAG = candidatePolicies.some((policy) => {
            if (!policy.trust_rag || (policy.rag_weight ?? DEFAULT_RAG_WEIGHT) <= 0) {
                return false;
            }

            return !isNativePolicyRuntimeAuthority(policy) ||
                evaluateNativePolicyIntent(policy, item).eligible;
        });
        if (!ragCache) {
            ragCache = { matches: [], timestamp: Date.now() };
            if (anyPolicyUsesRAG) {
                try {
                    const ragMatches = await ragRetriever.semanticSearch(item, 5);
                    ragCache = { matches: ragMatches, timestamp: Date.now() };
                } catch (error) {
                    logger.debug('Failed to pre-fetch RAG matches', { error: error.message });
                }
            }
        }

        const evaluations = [];
        for (const policy of candidatePolicies) {
            evaluations.push(await evaluatePolicy(policy, item, ragCache, relatedEvidence));
        }

        const rank = scored => rankEvaluations(scored, { policies: candidatePolicies, item, applyInventoryEvidence, rankResults });
        const pass = await confirmPlacement(await rank(evaluations), ragCache, rank);
        const { rawEvaluations, constraintConflicts, languageConflicts, conflictPolicyIds, inventoryEvaluations, ranked } = pass;

        rawEvaluations.forEach((evaluation, index) => {
            capturePolicyEvaluation?.record(evaluation);
            captureCandidatePurpose?.record(evaluation);
            captureRecoveryReference?.record(candidatePolicies[index], evaluation);
        });

        if (!inventoryEvaluations) {
            recordHeldOutSemanticStudyPolicyEvaluationStage(
                options, HELD_OUT_SEMANTIC_STUDY_POLICY_EVALUATION_STAGE_IDS.NO_QUALIFYING_POLICY_EVALUATIONS,
            );
            logger.info('No policies matched', { title: item.title });
            return finishCapture(policyDecisionBuilder.normalizeResult({
                action: 'manual',
                confidence: 0,
                ranked: [],
                languageConflicts,
                constraintConflicts,
            }), conflictPolicyIds);
        }

        const result = pass.disputed
            ? policyDecisionBuilder.buildPolicyDecision({ action: 'prompt_select', ranked })
            : determineAction(ranked);

        recordHeldOutSemanticStudyPolicyEvaluationStage(
            options, HELD_OUT_SEMANTIC_STUDY_POLICY_EVALUATION_STAGE_IDS.RANKED_POLICY_DECISION,
        );

        logger.info('Policy evaluation complete', {
            title: item.title,
            action: result.action,
            topLibrary: result.library?.library_name,
            topScore: result.confidence,
            languageConflictCount: languageConflicts.length,
            constraintConflictCount: constraintConflicts.length,
        });

        return finishCapture(policyDecisionBuilder.normalizeResult({
            ...result,
            inventoryRankingShadow: getInventoryRankingShadow(inventoryEvaluations),
            inventoryRankingShadowReasonId: getInventoryRankingShadowReason(inventoryEvaluations),
            languageConflicts,
            constraintConflicts,
            ragCache: anyPolicyUsesRAG ? ragCache : { matches: [], timestamp: Date.now() }
        }), conflictPolicyIds);

    } catch (error) {
        logger.error('Failed to evaluate item', {
            error: error.message,
            title: item?.title
        });
        throw error;
    }
}

export async function evaluatePolicy(policy, item, ragCache, relatedEvidence, deps) {
    const { scorePresets, scoreProfile, scoreProfileWithDiagnostics, scorePatterns, scoreRAG, scoreRAGWithDiagnostics, scoreHistory } = deps;

    try {
        const scores = {
            preset: 0,
            intent: 0,
            pattern: 0,
            rag: 0,
            history: 0,
            profile: 0
        };
        let profileDiagnostics = null;
        const constraintDiagnostics = evaluatePolicyConstraints(policy, item);
        const nativeIntentEvaluation = isNativePolicyRuntimeAuthority(policy)
            ? evaluateNativePolicyIntent(policy, item)
            : null;

        if (nativeIntentEvaluation) {
            scores.intent = readNativeIntentContribution(nativeIntentEvaluation, policy, item).score;
        } else if (policy.presets && policy.presets.length > 0) {
            scores.preset = await scorePresets(policy.presets, item, policy.combination_mode);
        }

        const canUseSupportingEvidence = !nativeIntentEvaluation || nativeIntentEvaluation.eligible;

        if (canUseSupportingEvidence && typeof scoreProfileWithDiagnostics === 'function') {
            const profileResult = await scoreProfileWithDiagnostics(policy.library_id, item);
            scores.profile = profileResult.score;
            profileDiagnostics = profileResult.diagnostics || null;
        } else if (canUseSupportingEvidence) {
            scores.profile = await scoreProfile(policy.library_id, item);
        }

        if (canUseSupportingEvidence && policy.trust_patterns) {
            if (relatedEvidence.length > 0) {
                scores.pattern = await scoreRelatedEvidence(policy.library_id, relatedEvidence);
                logger.debug('Pattern scored via related evidence', {
                    library_id: policy.library_id,
                    evidenceCount: relatedEvidence.length,
                    patternScore: scores.pattern,
                });
            } else {
                scores.pattern = await scorePatterns(policy.library_id, item);
                logger.debug('Pattern scored via legacy patterns (no related evidence)', {
                    library_id: policy.library_id,
                    patternScore: scores.pattern,
                });
            }
        }

        const scoreSimilarTitles = async (cache) => {
            if (!canUseSupportingEvidence || !policy.trust_rag) return { score: 0 };
            return typeof scoreRAGWithDiagnostics === 'function'
                ? scoreRAGWithDiagnostics(policy.library_id, item, cache, { profileDiagnostics })
                : { score: await scoreRAG(policy.library_id, item, cache) };
        };
        const similarTitles = await scoreSimilarTitles(ragCache);

        if (canUseSupportingEvidence && policy.trust_history) {
            scores.history = await scoreHistory(policy.library_id, item);
        }

        const combine = ({ score, diagnostics }) => combinePolicySources(policy, item, { ...scores, rag: score }, {
            profileDiagnostics, ragDiagnostics: diagnostics || null, constraintDiagnostics, nativeIntentEvaluation,
        });
        const evaluation = combine(similarTitles);
        similarTitleRescorers.set(evaluation, async cache => combine(await scoreSimilarTitles(cache)));
        return evaluation;

    } catch (error) {
        logger.error('Failed to evaluate policy', {
            error: error.message,
            policy: policy.name
        });
        return {
            policy_id: policy.id,
            policy_name: policy.name,
            library_id: policy.library_id,
            library_name: policy.library_name,
            score: 0,
            scores: { preset: 0, intent: 0, profile: 0, pattern: 0, rag: 0, history: 0 },
            weights: { preset: 0, intent: 0, profile: 0, pattern: 0, rag: 0, history: 0 },
            breakdown: []
        };
    }
}

/** One score for a library from the scores of its sources. `scores` belongs to the returned evaluation. */
function combinePolicySources(policy, item, scores, { profileDiagnostics, ragDiagnostics, constraintDiagnostics, nativeIntentEvaluation }) {
    // Revalidate after asynchronous supporting reads; changed proof cannot contribute.
    if (nativeIntentEvaluation) scores.intent = readNativeIntentContribution(nativeIntentEvaluation, policy, item).score;

    const weights = {
        preset: nativeIntentEvaluation ? 0 : (policy.preset_weight ?? 0.35),
        intent: nativeIntentEvaluation ? (policy.preset_weight ?? 0.35) : 0,
        profile: policy.profile_weight ?? 0.25,
        pattern: policy.pattern_weight ?? 0.15,
        rag: policy.rag_weight ?? 0.15,
        history: policy.history_weight ?? 0.10
    };

    const effectiveWeights = {
        preset: isPositiveContribution(scores.preset) ? weights.preset : 0,
        intent: isPositiveContribution(scores.intent) ? weights.intent : 0,
        profile: isPositiveContribution(scores.profile) ? weights.profile : 0,
        pattern: policy.trust_patterns && isPositiveContribution(scores.pattern) ? weights.pattern : 0,
        rag: policy.trust_rag && isPositiveContribution(scores.rag) ? weights.rag : 0,
        history: policy.trust_history && isPositiveContribution(scores.history) ? weights.history : 0
    };

    const breakdown = [
        ...(nativeIntentEvaluation
            ? [{
                type: 'native_intent',
                score: scores.intent,
                weight: weights.intent,
                activeWeight: effectiveWeights.intent,
                statusId: nativeIntentEvaluation.statusId,
              }]
            : [{ type: 'preset', score: scores.preset, weight: weights.preset, activeWeight: effectiveWeights.preset }]),
        { type: 'profile', score: scores.profile, weight: weights.profile, activeWeight: effectiveWeights.profile },
        { type: 'pattern', score: scores.pattern, weight: weights.pattern, activeWeight: effectiveWeights.pattern },
        { type: 'rag', score: scores.rag, weight: weights.rag, activeWeight: effectiveWeights.rag },
        { type: 'history', score: scores.history, weight: weights.history, activeWeight: effectiveWeights.history }
    ];

    const weightedScore =
        (scores.preset * effectiveWeights.preset) +
        (scores.intent * effectiveWeights.intent) +
        (scores.profile * effectiveWeights.profile) +
        (scores.pattern * effectiveWeights.pattern) +
        (scores.rag * effectiveWeights.rag) +
        (scores.history * effectiveWeights.history);

    const totalWeight =
        effectiveWeights.preset +
        effectiveWeights.intent +
        effectiveWeights.profile +
        effectiveWeights.pattern +
        effectiveWeights.rag +
        effectiveWeights.history;
    const finalScore = totalWeight > 0 ? (weightedScore / totalWeight) : 0;

    // Collected support with a disabled weight is still useful diagnostics,
    // but it is not a native scoring contribution or an agreement vote.
    const contributingScores = nativeIntentEvaluation
        ? Object.fromEntries(Object.entries(scores).map(([source, score]) =>
            [source, effectiveWeights[source] > 0 ? score : 0]))
        : scores;
    const agreement = calculateAgreementMultiplier(contributingScores, policy);
    const boostedScore = Math.min(finalScore * agreement.multiplier, FORMULA_CONFIDENCE_CAP);
    const candidateDiagnostics = buildCandidateDiagnostics(policy, contributingScores, agreement, {
        profileDiagnostics,
        ragDiagnostics,
        constraintDiagnostics,
        nativeIntentDiagnostics: nativeIntentEvaluation,
        item,
    });

    return {
        policy_id: policy.id,
        policy_name: policy.name,
        library_id: policy.library_id,
        library_name: policy.library_name,
        score: Math.round(boostedScore * 100) / 100,
        scores,
        weights,
        breakdown,
        agreement,
        candidate_diagnostics: candidateDiagnostics,
        native_intent_runtime: nativeIntentEvaluation,
        policy_intent_read_trace: policy.policy_intent_read_trace || null,
        combination_mode: normalizeCombinationMode(policy.combination_mode),
        auto_classify_threshold: policy.auto_classify_threshold,
        prompt_threshold: policy.prompt_threshold
    };
}
