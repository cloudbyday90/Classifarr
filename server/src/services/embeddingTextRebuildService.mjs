/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: licensed under GPL-3.0
 * See LICENSE file for details.
 */

import * as db from '../config/database.mjs';
import { idleDetector } from '../utils/idleDetector.mjs';
import { createLogger } from '../utils/logger.mjs';
import { backgroundResourceAdmission } from './backgroundResourceAdmission.mjs';
import { checkBudget } from './cloudLLMUsage.mjs';
import { embeddingAvailabilityService } from './embeddingAvailabilityService.mjs';
import { embeddingMigrationService } from './embeddingMigrationService.mjs';
import { embeddingService } from './embeddingService.mjs';
import { idleBackfillService } from './idleBackfillService.mjs';
import { isTextBackfillConfigured, loadIdleBackfillConfig } from './idleBackfillConfig.mjs';
import { manualBackfillService } from './manualBackfillService.mjs';
import { scheduledBackfillService } from './scheduledBackfillService.mjs';

const PASS_TITLE_LIMIT = 200;
const PASS_TIME_LIMIT_MS = 45_000;
const CONSECUTIVE_FAILURE_LIMIT = 3;
const TITLE_RETRY_DELAY_MS = 6 * 60 * 60 * 1000;
const ERROR_TEXT_LIMIT = 300;
const PROVIDER_WIDE_STATUSES = new Set([401, 402, 403, 404, 408, 429]);
// Only a pass can discover these, so the status repeats the last one it met.
const PASS_ONLY_REASONS = new Set(['background_work_active', 'low_memory', 'provider_busy', 'unexpected_error']);

/** Work that fills in titles without any vector, or was started by hand, goes first. */
function defaultIsOtherBackfillActive() {
    return idleBackfillService.isRunning === true
        || scheduledBackfillService.isRunning === true
        || embeddingMigrationService.isRunning === true
        || ['running', 'cancelling'].includes(manualBackfillService.state?.status);
}

/** Anything that is not the installation's own Ollama may charge for requests. */
function usesRemoteProvider(config) {
    const mode = String(config?.embedding_provider_mode || 'same').toLowerCase();
    if (mode === 'cloud') return true;
    return mode === 'same' && String(config?.primary_provider || '').toLowerCase() !== 'ollama';
}

/**
 * Replaces vectors that were built from older text, a bounded batch at a time.
 *
 * Progress is the stored text version of each row, so a restart continues where
 * it stopped. A row keeps its old vector, and stays searchable, until the new
 * one is ready. One open `backfill_runs` row remembers an operator's pause and
 * the last error. The backfill orchestrator starts each pass when the app is
 * idle, after titles that have no vector at all.
 */
export function createEmbeddingTextRebuildService({
    database = db,
    embedding = embeddingService,
    availability = embeddingAvailabilityService,
    admission = backgroundResourceAdmission,
    detector = idleDetector,
    loadConfig = loadIdleBackfillConfig,
    readBudget = checkBudget,
    isOtherBackfillActive = defaultIsOtherBackfillActive,
    now = Date.now,
    logger = createLogger('EmbeddingTextRebuild'),
} = {}) {
    const skippedTitles = new Map(); // classification ID -> time of the next attempt
    let active = null;
    let processing = false;
    let stopRequested = false;
    let pauseRequested = false;
    let failureCount = 0;
    let retryAt = null;
    let lastWait = null;

    const wait = (reason) => {
        lastWait = reason;
        return { status: 'waiting', reason };
    };

    async function readOpenRun() {
        const result = await database.query(`
            SELECT id, status, error
            FROM backfill_runs
            WHERE type = 'text_rebuild' AND completed_at IS NULL
            ORDER BY id DESC
            LIMIT 1
        `);
        return result.rows[0] || null;
    }

    async function openRun(total) {
        const result = await database.query(`
            INSERT INTO backfill_runs (type, status, total)
            VALUES ('text_rebuild', 'running', $1)
            RETURNING id, status, error
        `, [total]);
        return result.rows[0];
    }

    async function setRunStatus(runId, status) {
        await database.query('UPDATE backfill_runs SET status = $2 WHERE id = $1', [runId, status]);
    }

    async function savePass(runId, processed, error) {
        await database.query(`
            UPDATE backfill_runs
            SET processed = COALESCE(processed, 0) + $2::integer,
                error = CASE WHEN $3::text IS NOT NULL THEN $3::text
                             WHEN $2::integer > 0 THEN NULL
                             ELSE error END
            WHERE id = $1
        `, [runId, processed, error]);
    }

    async function completeRun(runId) {
        await database.query(`
            UPDATE backfill_runs
            SET status = 'completed', completed_at = NOW(), error = NULL
            WHERE id = $1 AND completed_at IS NULL
        `, [runId]);
    }

    function readOffReason(config) {
        if (!config) return 'configuration_unavailable';
        if (config.rag_enabled !== true) return 'similar_titles_off';
        if (!isTextBackfillConfigured(config)) return 'no_provider';
        return null;
    }

    /** The rules every pass must satisfy. The status shows the same answer. */
    async function readWaitReason(config) {
        if (config.idle_backfill_enabled !== true) return 'idle_backfill_off';
        if (retryAt !== null && retryAt > now()) return 'retry_scheduled';
        if (isOtherBackfillActive()) return 'other_backfill_active';
        if (!detector.isIdle()) return 'app_busy';
        const provider = await embedding.getProviderAvailabilityStatus({ refresh: true });
        if (provider.status === 'cooldown' || provider.status === 'probing') return 'provider_unavailable';
        if (usesRemoteProvider(config) && (await readBudget({ db: database, logger })).shouldPause) return 'budget_reached';
        return null;
    }

    function isProviderWideFailure(error) {
        const status = Number(error?.response?.status ?? error?.status);
        return embedding.isProviderConnectionError(error)
            || error?.isConfigurationError === true
            || PROVIDER_WIDE_STATUSES.has(status)
            || status >= 500;
    }

    async function processTitles(run, lease) {
        const startedAt = now();
        const halted = () => stopRequested || pauseRequested || lease?.signal?.aborted === true
            || !detector.isIdle() || isOtherBackfillActive() || now() - startedAt >= PASS_TIME_LIMIT_MS;
        for (const [id, nextAttempt] of skippedTitles) {
            if (nextAttempt <= now()) skippedTitles.delete(id);
        }

        let processed = 0;
        let consecutiveFailures = 0;
        let lastError = null;
        const ids = await embedding.getOutdatedEmbeddingIds({
            limit: PASS_TITLE_LIMIT,
            excludedIds: [...skippedTitles.keys()],
        });

        for (const id of ids) {
            if (halted()) break;
            try {
                const source = await embedding.getEmbeddingSource(id);
                if (!source) continue;
                const result = await embedding.rebuildTextEmbedding(id, source);
                if (result === null) break;
                if (result.stored) processed++;
                consecutiveFailures = 0;
                failureCount = 0;
            } catch (error) {
                if (embedding.isProviderBusyError(error)) {
                    wait('provider_busy');
                    break;
                }
                if (error?.code === 'EMBEDDING_PROVIDER_OFFLINE') {
                    wait('provider_unavailable');
                    break;
                }
                lastError = String(error?.message || 'Unknown error').slice(0, ERROR_TEXT_LIMIT);
                consecutiveFailures++;
                const providerWide = isProviderWideFailure(error);
                if (!providerWide) skippedTitles.set(id, now() + TITLE_RETRY_DELAY_MS);
                if (providerWide || consecutiveFailures >= CONSECUTIVE_FAILURE_LIMIT) {
                    failureCount++;
                    retryAt = now() + availability.getOfflineCooldownMs(failureCount);
                    break;
                }
            }
        }

        await savePass(run.id, processed, lastError);
        const { remaining } = await embedding.getTextRebuildCounts();
        if (remaining === 0) await completeRun(run.id);
        if (processed > 0 || lastError) {
            logger.info('Similar-title data update pass finished', { processed, remaining, lastError });
        }
        return { status: remaining === 0 ? 'completed' : 'progressed', processed, remaining };
    }

    async function runPass() {
        stopRequested = false;
        lastWait = null;
        const config = await loadConfig({ db: database });
        const offReason = readOffReason(config);
        if (offReason) return wait(offReason);

        const { remaining } = await embedding.getTextRebuildCounts();
        const openedRun = await readOpenRun();
        if (remaining === 0) {
            if (openedRun) await completeRun(openedRun.id);
            return { status: 'completed', processed: 0, remaining: 0 };
        }
        if (pauseRequested || openedRun?.status === 'paused') return wait('paused');
        const waitReason = await readWaitReason(config);
        if (waitReason) return wait(waitReason);

        const permit = admission.tryAcquire('embedding');
        if (!permit.allowed) return wait(permit.reason === 'busy' ? 'background_work_active' : 'low_memory');
        try {
            let outcome = null;
            const acquired = await database.withSessionAdvisoryLock(
                db.DB_ADVISORY_LOCKS.EMBEDDING_TEXT_REBUILD,
                async (lease) => {
                    processing = true;
                    outcome = await processTitles(openedRun ?? await openRun(remaining), lease);
                },
            );
            return acquired ? outcome : wait('other_backfill_active');
        } finally {
            processing = false;
            permit.release();
        }
    }

    function run() {
        active ??= runPass()
            .catch((error) => {
                logger.error('Similar-title data update failed', { error: error.message });
                return wait('unexpected_error');
            })
            .finally(() => { active = null; });
        return active;
    }

    /** Ends the current pass after the title in progress. The next idle period continues. */
    function stop() {
        stopRequested = true;
    }

    async function pause() {
        const { remaining } = await embedding.getTextRebuildCounts();
        if (remaining === 0) return;
        pauseRequested = true;
        try {
            const openedRun = await readOpenRun() ?? await openRun(remaining);
            await setRunStatus(openedRun.id, 'paused');
        } catch (error) {
            pauseRequested = false;
            throw error;
        }
        logger.info('Similar-title data update paused', { remaining });
    }

    /** Also clears any retry delay, so it doubles as "retry now". */
    async function resume() {
        const openedRun = await readOpenRun();
        if (openedRun) await setRunStatus(openedRun.id, 'running');
        pauseRequested = false;
        failureCount = 0;
        retryAt = null;
        skippedTitles.clear();
        logger.info('Similar-title data update resumed');
        void run();
    }

    async function getStatus() {
        try {
            const config = await loadConfig({ db: database });
            const counts = await embedding.getTextRebuildCounts();
            const openedRun = counts.remaining > 0 ? await readOpenRun() : null;
            const status = {
                ...counts,
                skipped: Math.min(skippedTitles.size, counts.remaining),
                lastError: openedRun?.error ?? null,
                retryAt: null,
                reason: null,
                usesRemoteProvider: config ? usesRemoteProvider(config) : false,
            };
            const offReason = readOffReason(config);
            if (offReason) return { ...status, status: 'off', reason: offReason };
            if (counts.remaining === 0) return { ...status, status: 'complete' };
            if (pauseRequested || openedRun?.status === 'paused') return { ...status, status: 'paused' };
            if (processing) return { ...status, status: 'running' };

            const reason = await readWaitReason(config)
                ?? (skippedTitles.size >= counts.remaining ? 'titles_skipped' : null)
                ?? (PASS_ONLY_REASONS.has(lastWait) ? lastWait : 'next_pass');
            if (reason === 'retry_scheduled') status.retryAt = new Date(retryAt).toISOString();
            if (reason === 'titles_skipped') status.retryAt = new Date(Math.min(...skippedTitles.values())).toISOString();
            return { ...status, status: 'waiting', reason };
        } catch (error) {
            logger.error('Failed to read similar-title data update status', { error: error.message });
            return {
                total: 0, remaining: 0, done: 0, skipped: 0, lastError: null, retryAt: null,
                usesRemoteProvider: false, status: 'unknown', reason: null,
            };
        }
    }

    return { run, stop, pause, resume, getStatus };
}

export const embeddingTextRebuildService = createEmbeddingTextRebuildService();
