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

import { classificationProgressStageService } from './classificationProgressStageService.mjs';
import { classificationEvidenceService } from './classificationEvidenceService.mjs';
import { classificationRoutingService } from './classificationRoutingService.mjs';
import {
	buildDeterministicOutcomeAiAbstentionResult,
	CLASSIFICATION_DETERMINISTIC_AI_MODE_REASON_IDS,
	resolveDeterministicOutcomeAiMode,
} from './classificationDeterministicAiMode.mjs';
import { createLogger } from '../utils/logger.mjs';

const defaultLogger = createLogger('classificationLegacySignalPathService');

/**
 * Answers a request that the policy engine left without a candidate. Nothing below the policy engine may
 * choose a destination, so the request goes straight to the operator: no signal collection, similar-title
 * search, weighting or AI request, because none of them could change that outcome.
 */
export class ClassificationLegacySignalPathService {
	constructor(deps = {}) {
		this.classificationProgressStageService = deps.classificationProgressStageService || classificationProgressStageService;
		this.classificationEvidenceService = deps.classificationEvidenceService || classificationEvidenceService;
		this.classificationRoutingService = deps.classificationRoutingService || classificationRoutingService;
		this.logger = deps.logger || defaultLogger;
	}

	async execute({ metadata, libraries, taskId, relatedEvidence, policyResult = null }) {
		const aiModeDecision = resolveDeterministicOutcomeAiMode({
			policyResult,
			libraries,
			policyResultRequired: true,
		});
		if (aiModeDecision.reasonCode === CLASSIFICATION_DETERMINISTIC_AI_MODE_REASON_IDS.POLICY_RESULT_MISSING) {
			this.logger.warn('Policy evaluation returned no result; requiring operator review', { title: metadata.title });
		}

		const result = buildDeterministicOutcomeAiAbstentionResult({
			policyResult,
			libraries,
			signalContext: {
				relatedEvidenceSummary: this.classificationEvidenceService.buildRelatedEvidenceSummary(relatedEvidence, libraries),
			},
			aiModeDecision,
		});

		if (taskId && !metadata.source_library_id) {
			const skipped = { reason: aiModeDecision.reasonCode };
			await this.classificationProgressStageService.updateStage(taskId, 'decision', {
				confidence: result.confidence,
				skippedStages: ['rag_analysis', 'signal_combine', 'ai_analysis'],
				skippedStageMetadata: { rag_analysis: skipped, signal_combine: skipped, ai_analysis: skipped },
			});
		}

		return this.classificationRoutingService.ensureDecisionQuestion({ metadata, result, policyResult, libraries });
	}
}

export const classificationLegacySignalPathService = new ClassificationLegacySignalPathService();
/** @internal */
export const execute = classificationLegacySignalPathService.execute.bind(classificationLegacySignalPathService);
