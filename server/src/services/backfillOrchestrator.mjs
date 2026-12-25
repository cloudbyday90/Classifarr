/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: licensed under GPL-3.0
 * See LICENSE file for details.
 */

import { idleBackfillService } from './idleBackfillService.mjs';
import { scheduledBackfillService } from './scheduledBackfillService.mjs';
import { manualBackfillService } from './manualBackfillService.mjs';
import { embeddingTextRebuildService } from './embeddingTextRebuildService.mjs';
import { classificationSearchTextRefreshService } from './classificationSearchTextRefreshService.mjs';
import { idleDetector } from '../utils/idleDetector.mjs';
import { createLogger } from '../utils/logger.mjs';

const logger = createLogger('BackfillOrchestrator');

/**
 * BackfillOrchestrator
 * Coordinates all backfill modes (real-time, idle, scheduled, manual) and the
 * background update of embeddings and keyword search text built from older rules
 */
class BackfillOrchestrator {
    constructor() {
        this.initialized = false;
        this.stopped = false;        // Set at shutdown: nothing may start after it
        this.idleListener = null;    // Store reference for cleanup
        this.activeListener = null;  // Store reference for cleanup
        this.recoveryTimer = null;
        this.idleBackfillService = idleBackfillService;
        this.scheduledBackfillService = scheduledBackfillService;
        this.manualBackfillService = manualBackfillService;
        this.embeddingTextRebuildService = embeddingTextRebuildService;
        this.searchTextRefreshService = classificationSearchTextRefreshService;
    }

    isDetectorEffectivelyIdle(detector = idleDetector) {
        if (typeof detector?.isIdle === 'function' && detector.isIdle()) {
            return true;
        }

        const state = typeof detector?.getState === 'function' ? detector.getState() : null;
        const timeSinceActivity = Number(state?.timeSinceActivity);
        const threshold = Number(state?.threshold);

        return Number.isFinite(timeSinceActivity)
            && Number.isFinite(threshold)
            && timeSinceActivity >= threshold;
    }

    async maybeStartIdleBackfill(reason = 'unspecified') {
        try {
            const manualStatus = await this.manualBackfillService.getStatus();
            if (['running', 'cancelling'].includes(manualStatus.status)) {
                logger.info('Idle backfill NOT started: manual backfill is active', {
                    reason,
                    manualStatus: manualStatus.status,
                });
                return false;
            }
            if (this.stopped) {
                return false;
            }

            logger.info('Attempting idle backfill reconciliation', { reason });
            await this.idleBackfillService.startIdleBackfill();
            return true;
        } catch (error) {
            logger.error('Idle backfill reconciliation failed', {
                reason,
                error: error.message,
            });
            return false;
        }
    }

    /**
     * Idle work in order: the short one-time refresh of keyword search text, then
     * titles without any embedding, then a bounded batch of titles whose
     * embedding was built from older text. A shutdown can arrive while a step is
     * still finishing, so each step starts only if that has not happened.
     */
    async runIdleWork(reason) {
        const steps = [
            () => this.searchTextRefreshService.run(),
            () => this.maybeStartIdleBackfill(reason),
            () => this.embeddingTextRebuildService.run(),
        ];
        for (const step of steps) {
            if (this.stopped) {
                return;
            }
            await step();
        }
    }

    startRecoveryWatchdog() {
        if (this.recoveryTimer) {
            clearInterval(this.recoveryTimer);
            this.recoveryTimer = null;
        }

        this.recoveryTimer = setInterval(() => {
            if (!this.isDetectorEffectivelyIdle()) {
                return;
            }

            void this.runIdleWork('idle_watchdog');
        }, 60_000);

        if (typeof this.recoveryTimer?.unref === 'function') {
            this.recoveryTimer.unref();
        }
    }

    /**
     * Initialize backfill orchestrator
     */
    async init() {
        if (this.initialized) {
            return;
        }

        logger.info('Initializing backfill orchestrator');
        this.stopped = false;

        // Set cross-references for status checking
        this.idleBackfillService.setManualBackfillService(this.manualBackfillService);

        // Remove old listeners if they exist
        if (this.idleListener) {
            idleDetector.removeListener('idle', this.idleListener);
        }
        if (this.activeListener) {
            idleDetector.removeListener('active', this.activeListener);
        }

        // Create and store new listeners
        this.idleListener = () => this.runIdleWork('idle');

        this.activeListener = () => {
            logger.info('System active, stopping idle backfill');
            this.idleBackfillService.stopIdleBackfill();
            this.embeddingTextRebuildService.stop();
            this.searchTextRefreshService.stop();
        };

        // Attach listeners
        idleDetector.on('idle', this.idleListener);
        idleDetector.on('active', this.activeListener);

        // Start idle detector
        idleDetector.start();

        // Initialize scheduled backfill
        await this.scheduledBackfillService.initScheduler();
        if (this.stopped) {
            this.scheduledBackfillService.stop();
            return;
        }

        this.initialized = true;
        this.startRecoveryWatchdog();

        if (this.isDetectorEffectivelyIdle()) {
            await this.maybeStartIdleBackfill('startup_reconcile');
        }

        logger.info('Backfill orchestrator initialized');
    }

    /**
     * Shutdown orchestrator. It does not wait for a title or page in progress:
     * stored data stays as it was until a replacement is complete, and the next
     * start continues with whatever remains.
     */
    shutdown() {
        logger.info('Shutting down backfill orchestrator');
        this.stopped = true;

        // Clean up listeners
        if (this.idleListener) {
            idleDetector.removeListener('idle', this.idleListener);
            this.idleListener = null;
        }
        if (this.activeListener) {
            idleDetector.removeListener('active', this.activeListener);
            this.activeListener = null;
        }
        if (this.recoveryTimer) {
            clearInterval(this.recoveryTimer);
            this.recoveryTimer = null;
        }

        idleDetector.stop();

        this.idleBackfillService.stopIdleBackfill();
        this.scheduledBackfillService.stop();
        this.embeddingTextRebuildService.stop();
        this.searchTextRefreshService.stop();

        this.initialized = false;
    }

    /**
     * Get overall status
     */
    getStatus() {
        return {
            idle: this.idleBackfillService.getStatus(),
            scheduled: this.scheduledBackfillService.getSchedule(),
            manual: this.manualBackfillService.getStatus(),
            idleDetector: idleDetector.getState()
        };
    }
}

export const backfillOrchestrator = new BackfillOrchestrator();
