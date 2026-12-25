/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: licensed under GPL-3.0
 * See LICENSE file for details.
 */

import { formatDaysConfig as defaultFormatDaysConfig, parseDaysConfig as defaultParseDaysConfig } from '../../utils/backfillHelpers.mjs';
import { ValidationError } from '../../utils/appError.mjs';
import {
    getRagBackfillConfigDefaults,
    validateRagBackfillConfigUpdate
} from './ragConfigDefaults.mjs';
import {
    buildRagErrorResponse,
    createRagRoute
} from './ragRouteResponseSupport.mjs';

export const parseManualBackfillStartOptions = (body = {}) => {
    const rawBatchSize = body.batchSize ?? body.limit;
    if (rawBatchSize === undefined || rawBatchSize === null || rawBatchSize === '') {
        return {};
    }

    const batchSize = Number(rawBatchSize);
    if (!Number.isInteger(batchSize) || batchSize <= 0) {
        throw new ValidationError('batchSize must be a positive integer');
    }

    return { batchSize };
};

const isIdleDetectorEffectivelyIdle = (state = {}) => {
    const timeSinceActivity = Number(state?.timeSinceActivity);
    const threshold = Number(state?.threshold);

    return state?.isIdle === true
        || (Number.isFinite(timeSinceActivity)
            && Number.isFinite(threshold)
            && timeSinceActivity >= threshold);
};

export function createRagBackfillHelpers({
    db,
    embeddingService,
    manualBackfillService,
    scheduledBackfillService,
    idleBackfillService,
    embeddingTextRebuildService,
    searchTextRefreshService,
    formatDaysConfig = defaultFormatDaysConfig,
    parseDaysConfig = defaultParseDaysConfig,
    presentEmbeddingAvailability,
    presentManualBackfillStatus,
    presentIdleBackfillStatus,
    presentScheduledBackfillStatus,
    presentTextRebuildStatus
}) {
    const resolveEmbeddingAvailability = async () => {
        const availability = await embeddingService.getProviderAvailabilityStatus({ refresh: true });
        return presentEmbeddingAvailability({
            ...availability,
            retryAt: availability.cooldownUntil
        });
    };

    const resolvePresentedBackfillStatuses = async () => {
        const embeddingAvailability = await resolveEmbeddingAvailability();
        const manual = presentManualBackfillStatus(await manualBackfillService.getStatus());
        const idle = presentIdleBackfillStatus(idleBackfillService.getStatus(), embeddingAvailability);
        const scheduled = presentScheduledBackfillStatus(scheduledBackfillService.getStatus(), embeddingAvailability);

        return {
            embeddingAvailability,
            manual,
            idle,
            scheduled
        };
    };

    const getBackfillConfigPayload = async () => {
        const result = await db.query(`
            SELECT
                realtime_embedding_enabled,
                idle_backfill_enabled,
                idle_threshold,
                idle_batch_size,
                scheduled_backfill_enabled,
                scheduled_backfill_time,
                scheduled_backfill_days,
                scheduled_backfill_batch_size,
                scheduled_backfill_max_duration
            FROM ai_provider_config
            WHERE id = 1
        `);

        if (result.rows.length === 0) {
            return getRagBackfillConfigDefaults();
        }

        return result.rows[0];
    };

    const getBackfillHistoryPayload = async () => {
        const history = await db.query(`
            SELECT * FROM backfill_runs
            ORDER BY created_at DESC
            LIMIT 20
        `);

        return { history: history.rows };
    };

    const getLatestBackfillRunPayload = async () => {
        const result = await db.query(`
            SELECT id, type, status, total, processed, error, created_at, completed_at
            FROM backfill_runs
            WHERE type <> 'text_rebuild' AND type NOT LIKE 'search_text%'
            ORDER BY created_at DESC, id DESC
            LIMIT 1
        `);

        return result.rows[0] || null;
    };

    const getIdleBackfillDiagnostics = async ({
        pending,
        manualStatus,
        idleStatus,
    }) => {
        const detector = await idleBackfillService.getIdleDetector();
        const detectorState = typeof detector?.getState === 'function'
            ? detector.getState()
            : {
                isIdle: false,
                lastActivity: null,
                timeSinceActivity: null,
                threshold: null,
            };
        const latestRun = await getLatestBackfillRunPayload();
        const idleDetectorIdle = isIdleDetectorEffectivelyIdle(detectorState);
        const startupRecoveryEligible = pending > 0
            && idleDetectorIdle
            && idleStatus?.enabled === true
            && idleStatus?.isRunning !== true
            && !['running', 'cancelling'].includes(manualStatus?.status);

        return {
            idleDetector: detectorState,
            latestRun,
            startupRecoveryEligible,
        };
    };

    const updateBackfillConfig = async ({
        realtimeEnabled,
        idleEnabled,
        idleThreshold,
        idleBatchSize,
        scheduledEnabled,
        scheduledTime,
        scheduledDays,
        scheduledBatchSize,
        scheduledMaxDuration
    }) => {
        validateRagBackfillConfigUpdate({
            idle_threshold: idleThreshold,
            idle_batch_size: idleBatchSize,
            scheduled_backfill_batch_size: scheduledBatchSize,
            scheduled_backfill_max_duration: scheduledMaxDuration
        });

        const normalizedScheduledDays = typeof scheduledDays === 'string'
            ? scheduledDays
            : formatDaysConfig(scheduledDays);

        await db.query(`
            UPDATE ai_provider_config SET
                realtime_embedding_enabled = $1,
                idle_backfill_enabled = $2,
                idle_threshold = $3,
                idle_batch_size = $4,
                scheduled_backfill_enabled = $5,
                scheduled_backfill_time = $6,
                scheduled_backfill_days = $7,
                scheduled_backfill_batch_size = $8,
                scheduled_backfill_max_duration = $9
            WHERE id = 1
        `, [
            realtimeEnabled,
            idleEnabled,
            idleThreshold,
            idleBatchSize,
            scheduledEnabled,
            scheduledTime,
            normalizedScheduledDays,
            scheduledBatchSize,
            scheduledMaxDuration
        ]);

        await idleBackfillService.loadConfig();
        scheduledBackfillService.updateSchedule({
            enabled: scheduledEnabled,
            time: scheduledTime,
            days: parseDaysConfig(normalizedScheduledDays),
            batchSize: scheduledBatchSize,
            maxDuration: scheduledMaxDuration
        });
    };

    const getTextRebuildStatusPayload = async () => ({
        ...presentTextRebuildStatus(await embeddingTextRebuildService.getStatus()),
        keywordSearch: await searchTextRefreshService.getStatus()
    });

    return {
        getBackfillConfigPayload,
        getBackfillHistoryPayload,
        getTextRebuildStatusPayload,
        getIdleBackfillDiagnostics,
        parseManualBackfillStartOptions,
        resolveEmbeddingAvailability,
        resolvePresentedBackfillStatuses,
        updateBackfillConfig
    };
}

export function registerRagBackfillRoutes({
    router,
    logger,
    embeddingService,
    manualBackfillService,
    embeddingTextRebuildService,
    presentManualBackfillStatus,
    helpers
}) {
    const {
        getBackfillConfigPayload,
        getBackfillHistoryPayload,
        getIdleBackfillDiagnostics,
        getTextRebuildStatusPayload,
        parseManualBackfillStartOptions,
        resolvePresentedBackfillStatuses,
        updateBackfillConfig
    } = helpers;

    const resolveManualBackfillStatusPayload = async () => {
        const { embeddingAvailability } = await resolvePresentedBackfillStatuses();
        return {
            success: true,
            status: presentManualBackfillStatus(await manualBackfillService.getStatus(), embeddingAvailability)
        };
    };

    router.post('/backfill/manual/start', createRagRoute(
        async (req) => {
            const options = parseManualBackfillStartOptions(req.body);
            await manualBackfillService.start(options);
            return resolveManualBackfillStatusPayload();
        },
        {
            logger,
            logMessage: 'Failed to start manual backfill',
            fallbackStatus: 400
        }
    ));

    router.post('/backfill/manual/pause', createRagRoute(
        async () => {
            manualBackfillService.pause();
            return resolveManualBackfillStatusPayload();
        },
        {
            logger,
            logMessage: 'Failed to pause manual backfill'
        }
    ));

    router.post('/backfill/manual/resume', createRagRoute(
        async () => {
            await manualBackfillService.resume();
            return resolveManualBackfillStatusPayload();
        },
        {
            logger,
            logMessage: 'Failed to resume manual backfill'
        }
    ));

    router.post('/backfill/manual/clear', createRagRoute(
        async () => {
            await manualBackfillService.clear();
            return resolveManualBackfillStatusPayload();
        },
        {
            logger,
            logMessage: 'Failed to clear manual backfill'
        }
    ));

    router.post('/backfill/text-update/pause', createRagRoute(
        async () => {
            await embeddingTextRebuildService.pause();
            return { success: true, status: await getTextRebuildStatusPayload() };
        },
        {
            logger,
            logMessage: 'Failed to pause similar-title data update'
        }
    ));

    router.post('/backfill/text-update/resume', createRagRoute(
        async () => {
            await embeddingTextRebuildService.resume();
            return { success: true, status: await getTextRebuildStatusPayload() };
        },
        {
            logger,
            logMessage: 'Failed to resume similar-title data update'
        }
    ));

    router.get('/backfill/status', createRagRoute(
        async () => {
            const pending = await manualBackfillService.getPendingCount();
            const pendingBreakdown = await embeddingService.getPendingBreakdown();
            const {
                manual: manualStatus,
                idle: idleStatus,
                scheduled: scheduledStatus,
                embeddingAvailability
            } = await resolvePresentedBackfillStatuses();
            const diagnostics = await getIdleBackfillDiagnostics({
                pending,
                manualStatus,
                idleStatus,
            });

            return {
                manual: manualStatus,
                idle: idleStatus,
                scheduled: scheduledStatus,
                textUpdate: await getTextRebuildStatusPayload(),
                embeddingAvailability,
                pending,
                pendingBreakdown,
                idleDetector: diagnostics.idleDetector,
                latestRun: diagnostics.latestRun,
                startupRecoveryEligible: diagnostics.startupRecoveryEligible,
            };
        },
        {
            logger,
            logMessage: 'Failed to get backfill status'
        }
    ));

    router.get('/backfill/config', createRagRoute(
        async () => getBackfillConfigPayload(),
        {
            logger,
            logMessage: 'Failed to get backfill config'
        }
    ));

    router.put('/backfill/config', createRagRoute(
        async (req) => {
            const payload = req.body || {};
            await updateBackfillConfig({
                realtimeEnabled: payload.realtime_embedding_enabled,
                idleEnabled: payload.idle_backfill_enabled,
                idleThreshold: payload.idle_threshold,
                idleBatchSize: payload.idle_batch_size,
                scheduledEnabled: payload.scheduled_backfill_enabled,
                scheduledTime: payload.scheduled_backfill_time,
                scheduledDays: payload.scheduled_backfill_days,
                scheduledBatchSize: payload.scheduled_backfill_batch_size,
                scheduledMaxDuration: payload.scheduled_backfill_max_duration
            });

            return { success: true, config: await getBackfillConfigPayload() };
        },
        {
            logger,
            logMessage: 'Failed to update backfill config',
            shouldLogError: (error) => !error?.status && !error?.statusCode && !error?.httpStatus,
            resolveErrorResponse: (error) => buildRagErrorResponse(error, {
                fallbackStatus: 500,
                includeDetails: true
            })
        }
    ));

    router.get('/backfill/history', createRagRoute(
        async () => getBackfillHistoryPayload(),
        {
            logger,
            logMessage: 'Failed to get backfill history'
        }
    ));
}
