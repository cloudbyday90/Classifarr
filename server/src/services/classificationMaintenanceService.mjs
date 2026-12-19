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
import { createLogger } from '../utils/logger.mjs';

const STALE_RERUN_ROUTE = 'scheduler:stale-awaiting-cleanup';
const STALE_RERUN_FOLLOWUP_SOURCE = 'stale_decision_rerun_followup';

export class ClassificationMaintenanceService {
    constructor(deps = {}) {
        this.db = deps.db || defaultDb;
        this.logger = deps.logger || createLogger('ClassificationMaintenanceService');
        this.handoffRepository = deps.handoffRepository || createStaleClassificationHandoffRepository(this.db);
        this.retryService = deps.retryService || classificationRetryService;
    }

    /**
     * Re-run each stale awaiting-decision item once through the shared retry transaction.
     * Each row commits or rolls back on its own; a busy or refused row waits for the next run.
     */
    async cleanupStaleAwaitingDecisions() {
        try {
            const candidates = await this.handoffRepository.findCandidates();
            if (candidates.length === 0) return;
            const correlationId = `stale-rerun-${randomUUID()}`;
            let queued = 0;
            let skipped = 0;
            let failed = 0;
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
                if (result.queued) queued += 1;
                else if (result.skipped) skipped += 1;
                else failed += 1;
            }
            this.logger.info('Stale awaiting_decision cleanup: tasks admitted', {
                count: queued, skipped, failed, correlationId,
            });
        } catch {
            this.logger.error('Stale awaiting_decision cleanup failed', {
                code: 'stale_classification_handoff_failed',
                recovery: 'No partial handoff is committed. Check database availability and retry on the next scheduled run.'
            });
        }
    }
}

export const classificationMaintenanceService = new ClassificationMaintenanceService();
