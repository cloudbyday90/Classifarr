/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: licensed under GPL-3.0
 * See LICENSE file for details.
 */
function getManualPresentation(status, rawStatus) {
    switch (status) {
    case 'running':
        return {
            statusLabel: 'Running',
            headline: 'Manual backfill running',
            detail: `${rawStatus.processed || 0} of ${rawStatus.total || 0} items processed.`,
            tone: 'info'
        };
    case 'paused':
        return {
            statusLabel: 'Paused',
            headline: 'Manual backfill paused',
            detail: rawStatus.error || 'Manual backfill is paused.',
            tone: 'warning'
        };
    case 'cancelling':
        return {
            statusLabel: 'Cancelling',
            headline: 'Manual backfill stopping',
            detail: 'The current run is shutting down.',
            tone: 'warning'
        };
    case 'completed':
        return {
            statusLabel: 'Completed',
            headline: 'Manual backfill completed',
            detail: `${rawStatus.processed || 0} items processed.`,
            tone: 'success'
        };
    case 'failed':
        return {
            statusLabel: 'Failed',
            headline: 'Manual backfill failed',
            detail: rawStatus.error || 'Manual backfill failed.',
            tone: 'danger'
        };
    default:
        return {
            statusLabel: 'Idle',
            headline: 'Manual backfill idle',
            detail: 'No manual backfill is running.',
            tone: 'neutral'
        };
    }
}
function getIdlePresentation(status, rawStatus, availability) {
    if (status === 'running') {
        return {
            statusLabel: 'Running',
            headline: 'Idle backfill running',
            detail: 'Processing queued embeddings during an idle window.',
            tone: 'info'
        };
    }
    if (status === 'cooldown') {
        return {
            statusLabel: 'Waiting',
            headline: 'Idle backfill waiting on provider recovery',
            detail: availability?.presentation?.detail || 'Idle backfill is paused until the embedding provider recovers.',
            tone: 'warning'
        };
    }
    if (rawStatus.enabled) {
        return {
            statusLabel: 'Enabled',
            headline: 'Idle backfill enabled',
            detail: 'Idle backfill will run when the system is quiet.',
            tone: 'success'
        };
    }
    return {
        statusLabel: 'Disabled',
        headline: 'Idle backfill disabled',
        detail: 'Idle backfill is turned off.',
        tone: 'neutral'
    };
}
function getScheduledPresentation(status, rawStatus, availability) {
    if (status === 'running') {
        return {
            statusLabel: 'Running',
            headline: 'Scheduled backfill running',
            detail: 'The scheduled backfill window is active now.',
            tone: 'info'
        };
    }
    if (status === 'cooldown') {
        return {
            statusLabel: 'Waiting',
            headline: 'Scheduled backfill waiting on provider recovery',
            detail: availability?.presentation?.detail || 'Scheduled backfill is paused until the embedding provider recovers.',
            tone: 'warning'
        };
    }
    if (rawStatus.enabled) {
        return {
            statusLabel: 'Enabled',
            headline: 'Scheduled backfill enabled',
            detail: `Next runs follow the configured schedule at ${rawStatus.time || '02:00'}.`,
            tone: 'success'
        };
    }
    return {
        statusLabel: 'Disabled',
        headline: 'Scheduled backfill disabled',
        detail: 'Scheduled backfill is turned off.',
        tone: 'neutral'
    };
}
export function presentManualBackfillStatus(rawStatus = {}) {
    const status = rawStatus.status || 'idle';
    return {
        ...rawStatus,
        mode: 'manual',
        isRunning: status === 'running',
        isPaused: status === 'paused',
        isTerminal: ['completed', 'failed'].includes(status),
        controls: {
            canStart: !['running', 'paused', 'cancelling'].includes(status),
            canPause: status === 'running',
            canResume: status === 'paused',
            canClear: status !== 'running'
        },
        presentation: getManualPresentation(status, rawStatus)
    };
}
export function presentIdleBackfillStatus(rawStatus = {}, availability = null) {
    const providerWaiting = rawStatus.status === 'cooldown' || availability?.status === 'cooldown' || availability?.status === 'probing' || availability?.status === 'probe_due';
    const status = rawStatus.isRunning
        ? 'running'
        : providerWaiting && rawStatus.enabled
            ? 'cooldown'
            : (rawStatus.status || (rawStatus.enabled ? 'enabled' : 'disabled'));
    return {
        ...rawStatus,
        mode: 'idle',
        status,
        isRunning: status === 'running',
        isPaused: status === 'cooldown',
        isTerminal: false,
        controls: {
            canRun: rawStatus.enabled === true && status !== 'cooldown'
        },
        presentation: getIdlePresentation(status, rawStatus, availability)
    };
}
export function presentScheduledBackfillStatus(rawStatus = {}, availability = null) {
    const providerWaiting = availability?.status === 'cooldown' || availability?.status === 'probing' || availability?.status === 'probe_due';
    const status = rawStatus.isRunning
        ? 'running'
        : providerWaiting && rawStatus.enabled
            ? 'cooldown'
            : (rawStatus.status || (rawStatus.enabled ? 'enabled' : 'disabled'));
    return {
        ...rawStatus,
        mode: 'scheduled',
        status,
        isRunning: status === 'running',
        isPaused: status === 'cooldown',
        isTerminal: false,
        controls: {
            canRun: rawStatus.enabled === true && status !== 'cooldown'
        },
        presentation: getScheduledPresentation(status, rawStatus, availability)
    };
}

const TEXT_REBUILD_WAIT_DETAILS = {
    app_busy: 'Titles are being classified. Updating continues when the app is quiet.',
    background_work_active: 'A library sync or queued work is running. Updating continues afterwards.',
    budget_reached: 'The monthly AI budget is used up, so requests to your remote provider are on hold.',
    idle_backfill_off: 'Idle Backfill is turned off. Turn it on to update these titles in the background.',
    low_memory: 'The app is short of memory. Updating continues when more is free.',
    next_pass: 'The next batch starts within a minute.',
    other_backfill_active: 'Another embedding job is running and goes first.',
    provider_busy: 'The embedding provider is busy with other work. Updating continues shortly.',
    provider_unavailable: 'The embedding provider is unavailable. Updating continues when it recovers.',
    retry_scheduled: 'The last requests failed. The app tries again automatically.',
    titles_skipped: 'The remaining titles failed and are tried again later. They keep their current data.',
    unexpected_error: 'The last batch stopped unexpectedly. The app tries again within a minute.'
};
const TEXT_REBUILD_OFF_DETAILS = {
    configuration_unavailable: 'The embedding settings could not be read.',
    no_provider: 'No embedding provider is set up, so there is nothing to update.',
    similar_titles_off: 'Similar-title search is turned off, so nothing is updated.'
};
function getTextRebuildPresentation(rawStatus) {
    const { status, reason, done = 0, total = 0, remaining = 0 } = rawStatus;
    const progress = `${done} of ${total} titles use the current format; ${remaining} remain.`;
    switch (status) {
    case 'running':
        return { statusLabel: 'Updating', headline: 'Updating similar-title data', detail: progress, tone: 'info' };
    case 'paused':
        return {
            statusLabel: 'Paused',
            headline: 'Similar-title data update paused',
            detail: 'Titles that are not updated yet keep working with their current data.',
            tone: 'warning'
        };
    case 'waiting': {
        const needsAttention = ['budget_reached', 'idle_backfill_off', 'provider_unavailable', 'retry_scheduled',
            'titles_skipped', 'unexpected_error'].includes(reason);
        return {
            statusLabel: 'Waiting',
            headline: 'Similar-title data update waiting',
            detail: TEXT_REBUILD_WAIT_DETAILS[reason] || TEXT_REBUILD_WAIT_DETAILS.next_pass,
            tone: needsAttention ? 'warning' : 'neutral'
        };
    }
    case 'complete':
        return {
            statusLabel: 'Up to date',
            headline: 'Similar-title data is up to date',
            detail: total > 0 ? `All ${total} titles use the current format.` : 'No titles have embeddings yet.',
            tone: 'success'
        };
    case 'off':
        return {
            statusLabel: 'Off',
            headline: 'Similar-title data is not being updated',
            detail: TEXT_REBUILD_OFF_DETAILS[reason] || TEXT_REBUILD_OFF_DETAILS.configuration_unavailable,
            tone: 'neutral'
        };
    default:
        return {
            statusLabel: 'Unknown',
            headline: 'Similar-title data status is unavailable',
            detail: 'The status could not be read. It is checked again automatically.',
            tone: 'neutral'
        };
    }
}
export function presentTextRebuildStatus(rawStatus = {}) {
    const status = rawStatus.status || 'unknown';
    const total = Number(rawStatus.total) || 0;
    const done = Number(rawStatus.done) || 0;
    return {
        ...rawStatus,
        mode: 'text_update',
        status,
        // Never round up to 100 while titles remain.
        progress: total > 0 ? Math.floor((done / total) * 100) : 0,
        controls: {
            canPause: ['running', 'waiting'].includes(status),
            canResume: status === 'paused',
            canRetryNow: status === 'waiting' && ['retry_scheduled', 'titles_skipped'].includes(rawStatus.reason)
        },
        presentation: getTextRebuildPresentation({ ...rawStatus, status })
    };
}
