import packageJson from '../../package.json' with { type: 'json' };
import {
	getPolicyDecisionCandidateScore,
	policyDecisionLeaderIdentifier,
	policyDecisionLibraryIdentifier,
} from '../utils/policyDecisionAuthority.mjs';

export const APP_VERSION = packageJson.version || 'unknown';

export function getCurrentAppVersion(appVersion = APP_VERSION) {
	return process.env.APP_VERSION || appVersion || 'unknown';
}

export function getCurrentImageTag() {
	return process.env.IMAGE_TAG || process.env.DOCKER_IMAGE_TAG || null;
}

export function buildAutoFallbackIncidentPayload({
	incidentId,
	triggeredAt,
	evaluation,
	previousMode,
	nextMode,
	currentVersion,
	imageTag,
	diagnostics,
	stateSnapshot,
}) {
	return {
		incident_id: incidentId,
		triggered_at: triggeredAt,
		from_mode: previousMode,
		to_mode: nextMode,
		app_version: currentVersion,
		image_tag: imageTag || null,
		node_version: process.version,
		thresholds: evaluation.thresholds,
		observed_metrics: {
			...evaluation.observedMetrics,
			consecutive_breach_reason_codes: evaluation.breachReasonCodes,
		},
		top_reason_codes: diagnostics.topReasonCodes,
		recent_correlation_ids: diagnostics.recentCorrelationIds,
		fallback_state: {
			auto_fallback_enabled: stateSnapshot.autoFallbackEnabled,
			auto_recover_enabled: stateSnapshot.autoRecoverEnabled,
			cooldown_until: stateSnapshot.cooldownUntil || null,
		},
		redaction_version: 1,
	};
}

export function buildFreshSecondPassBaseResult(baselineResult = {}) {
	return {
		...baselineResult,
		needs_clarification: false,
		clarification: null,
		policy_question: null,
		pending_reason: null,
	};
}

/**
 * The confidence of a second look in the library it names. The first look counts only when it named the same library:
 * how sure it was of one library says nothing about another.
 */
export function resolveSecondLookConfidence({ baselineResult = {}, library = null, confidence = 0 }) {
	const identifier = policyDecisionLibraryIdentifier(library);
	const isSameLibrary = identifier !== null && identifier === policyDecisionLibraryIdentifier(baselineResult?.library);
	return Math.max(isSameLibrary ? Number(baselineResult?.confidence || 0) : 0, Number(confidence) || 0);
}

/** What the policy evaluation says about one library: its confidence is only about the library it leads with. */
function readPolicyConfidence(policyResult, library) {
	return policyDecisionLibraryIdentifier(library) === policyDecisionLeaderIdentifier(policyResult)
		? policyResult?.confidence
		: getPolicyDecisionCandidateScore(policyResult, library);
}

export function buildPolicyRecheckCandidate({
	baselineResult = {},
	libraries = [],
	policyResult,
	ragContext,
	adoptionReason,
}) {
	const preferredLibraryId =
		policyResult?.library?.library_id ||
		policyResult?.ranked?.[0]?.library_id ||
		baselineResult?.library?.id ||
		null;
	const nextLibrary = libraries.find((library) => library.id === preferredLibraryId) || baselineResult.library || null;
	const nextAction = policyResult?.action || null;
	const shouldClarify = nextAction === 'prompt_confirm' || nextAction === 'prompt_select';
	const nextResult = buildFreshSecondPassBaseResult(baselineResult);

	return {
		...nextResult,
		library: nextLibrary,
		confidence: resolveSecondLookConfidence({
			baselineResult, library: nextLibrary, confidence: readPolicyConfidence(policyResult, nextLibrary),
		}),
		method: nextAction === 'auto_classify' ? 'policy_auto' : 'policy_recheck',
		reason: adoptionReason || `Policy re-check: ${nextAction || 'updated'}`,
		needs_clarification: shouldClarify,
		...(shouldClarify || nextAction === 'auto_classify' ? { candidate_bound_verification: null } : {}),
		...(shouldClarify || nextAction === 'auto_classify' ? { signalContext: null, ai_advisory: null } : {}),
		policyResult: policyResult || baselineResult.policyResult,
		ragContext: ragContext || baselineResult.ragContext,
	};
}

export function buildAiRerunCandidate({
	baselineResult = {},
	aiRerunMatch = {},
	libraries,
	signalContext,
	policyResult,
	ragContext,
}) {
	const nextResult = buildFreshSecondPassBaseResult(baselineResult);

	return {
		...nextResult,
		...aiRerunMatch,
		method: aiRerunMatch.verified_by_ai ? 'ai_verified' : 'ai_rerun',
		libraries: baselineResult.libraries || libraries,
		signalContext: baselineResult.signalContext || signalContext || null,
		policyResult: policyResult || baselineResult.policyResult || null,
		ragContext: ragContext || baselineResult.ragContext || null,
	};
}

export function buildAiRerunFailureEvent({
	aiFailure,
	error,
	stageError,
	fallbackAction,
}) {
	const isTransientAiAvailability = aiFailure?.isTransientAvailability === true;
	const errorMessage = error?.message || error?.name || String(error) || 'unknown_error';

	return {
		stage: 'ai_rerun',
		outcome: isTransientAiAvailability ? 'skipped' : 'error',
		reason: errorMessage,
		reasonCode: isTransientAiAvailability
			? aiFailure?.retryReason?.code || 'ai_temporarily_unavailable'
			: (error?.code || stageError?.reasonCode),
		fallbackAction,
		recoverable: stageError?.recoverable,
		sqlState: stageError?.sqlState,
		error,
	};
}
