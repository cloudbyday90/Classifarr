/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

import { randomUUID } from 'node:crypto';
import * as defaultDb from '../config/database.mjs';
import { createStaleClassificationHandoffRepository } from './staleClassificationHandoffRepository.mjs';
import { classificationRetryService } from './classificationRetryService.mjs';
import { STALE_DECISION_RERUN_TASK_SOURCE } from './classificationRetryEligibility.mjs';
import { recordStaleDecisionRerunProgress } from './staleDecisionRerunProgress.mjs';
import { createLogger } from '../utils/logger.mjs';

/** Route recorded on the outcome link of every stale re-run hand-off (also written by a repair migration). */
export const STALE_RERUN_ROUTE = 'scheduler:stale-awaiting-cleanup';
const STALE_RERUN_FOLLOWUP_SOURCE = 'stale_decision_rerun_followup';

export class ClassificationMaintenanceService {
    constructor(deps = {}) {
        this.db = deps.db || defaultDb;
        this.logger = deps.logger || createLogger('ClassificationMaintenanceService');
        this.handoffRepository = deps.handoffRepository || createStaleClassificationHandoffRepository(this.db);
        this.retryService = deps.retryService || classificationRetryService;
        this.recordProgress = deps.recordProgress || (summary => recordStaleDecisionRerunProgress(this.db, summary));
    }

    /**
     * Re-run each stale awaiting-decision item once through the shared retry transaction.
     * Each row commits or rolls back on its own; a busy or refused row waits for the next run.
     * Every run saves its fixed outcome and counts for the Command Center.
     */
    async cleanupStaleAwaitingDecisions() {
        const summary = { outcomeId: 'failed', selected: 0, queued: 0, skipped: 0, failed: 0 };
        try {
            const candidates = await this.handoffRepository.findCandidates();
            summary.selected = candidates.length;
            if (candidates.length === 0) {
                summary.outcomeId = 'no_candidates';
                return;
            }
            const correlationId = `stale-rerun-${randomUUID()}`;
            for (const classificationId of candidates) {
                const result = await this.retryService.retrySingle({
                    classificationId,
                    actor: 'scheduler',
                    correlationId,
                    taskSource: STALE_DECISION_RERUN_TASK_SOURCE,
                    metadataEnrichmentSource: STALE_RERUN_FOLLOWUP_SOURCE,
                    route: STALE_RERUN_ROUTE,
                    retryEligibilityCheck: ({ client, classification }) =>
                        this.handoffRepository.checkEligible(client, classification),
                    retryReceiptRecorder: ({ client, classificationId: id, retryTaskId }) =>
                        this.handoffRepository.recordReceipt(client, { classificationId: id, retryTaskId }),
                });
                if (result.queued) summary.queued += 1;
                else if (result.skipped) summary.skipped += 1;
                else summary.failed += 1;
            }
            const { queued, skipped, failed, selected } = summary;
            summary.outcomeId = failed === 0 ? 'completed' : failed === selected ? 'failed' : 'partial_failure';
            this.logger.info('Stale awaiting_decision cleanup: tasks admitted', {
                count: queued, skipped, failed, correlationId,
            });
        } catch {
            this.logger.error('Stale awaiting_decision cleanup failed', {
                code: 'stale_classification_handoff_failed',
                recovery: 'No partial handoff is committed. Check database availability and retry on the next scheduled run.'
            });
        } finally {
            try {
                await this.recordProgress(summary);
            } catch {
                this.logger.warn('Automatic re-run result could not be saved', {
                    reasonId: 'stale_decision_rerun_progress_write_failed',
                });
            }
        }
    }
}

export const classificationMaintenanceService = new ClassificationMaintenanceService();
