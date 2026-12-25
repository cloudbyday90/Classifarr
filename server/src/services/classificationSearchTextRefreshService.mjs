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

/** Names the text rule. A new number makes every installation check its rows again. */
export const SEARCH_TEXT_RUN_TYPE = 'search_text_v1';

const PAGE_SIZE = 200;
const PASS_TIME_LIMIT_MS = 45_000;
const RETRY_DELAY_MS = 10 * 60 * 1000;
const ERROR_TEXT_LIMIT = 300;
const LOCK_NOT_AVAILABLE = '55P03';

/**
 * Rebuilds the stored keyword search text of titles saved before the text held
 * only the title itself, a page of rows at a time while the app is idle.
 *
 * It uses no provider. New and changed rows are already correct, and both forms
 * of the text stay searchable, so the order and speed of the work do not matter.
 * One `backfill_runs` row records that every title was checked. After a restart
 * before that point, the rows are read again from the start, but only rows that
 * still hold older text are written.
 */
export function createClassificationSearchTextRefreshService({
    database = db,
    admission = backgroundResourceAdmission,
    detector = idleDetector,
    now = Date.now,
    logger = createLogger('SearchTextRefresh'),
} = {}) {
    let active = null;
    let stopRequested = false;
    let complete = false;
    let retryAt = 0;
    let lastId = 0;
    let checked = 0;

    async function readRun() {
        const result = await database.query(`
            SELECT id, processed, total, error, completed_at IS NOT NULL AS complete
            FROM backfill_runs
            WHERE type = $1
            ORDER BY completed_at IS NULL, id DESC
            LIMIT 1
        `, [SEARCH_TEXT_RUN_TYPE]);
        return result.rows[0] || null;
    }

    async function openRun() {
        const result = await database.query(`
            INSERT INTO backfill_runs (type, status, total)
            SELECT $1, 'running', COUNT(*) FROM classification_history
            RETURNING id
        `, [SEARCH_TEXT_RUN_TYPE]);
        return result.rows[0];
    }

    async function saveRun(runId, error = null) {
        await database.query(`
            UPDATE backfill_runs
            SET processed = $2, total = GREATEST(total, $2), error = $3
            WHERE id = $1
        `, [runId, checked, error]);
    }

    async function completeRun(runId) {
        await database.query(`
            UPDATE backfill_runs
            SET status = 'completed', completed_at = NOW(), processed = $2, total = $2, error = NULL
            WHERE id = $1
        `, [runId, checked]);
        complete = true;
    }

    /**
     * Compares first, so a repeated page writes nothing. An open feedback review
     * checks that its row did not change since it was opened; such a row waits
     * until the review is used or expires, which takes ten minutes at most.
     */
    function refreshPage() {
        return database.withTransaction(async (client) => {
            // Shorter than the server's deadlock check, so this work gives way first.
            await client.query("SET LOCAL lock_timeout = '500ms'");
            const result = await client.query(`
                WITH page AS MATERIALIZED (
                    SELECT id, search_text IS DISTINCT FROM public.classification_search_text(title, metadata) AS outdated
                    FROM classification_history
                    WHERE id > $1
                    ORDER BY id
                    LIMIT $2
                ), in_review AS MATERIALIZED (
                    SELECT page.id
                    FROM page
                    WHERE page.outdated AND EXISTS (
                        SELECT 1 FROM feedback_review_references review
                        WHERE review.classification_id = page.id AND review.expires_at > clock_timestamp())
                ), refreshed AS (
                    UPDATE classification_history history
                    SET search_text = public.classification_search_text(history.title, history.metadata)
                    FROM page
                    WHERE history.id = page.id AND page.outdated
                        AND NOT EXISTS (SELECT 1 FROM in_review WHERE in_review.id = page.id)
                    RETURNING history.id
                )
                SELECT (SELECT MAX(id) FROM page) AS last_id,
                    (SELECT COUNT(*)::integer FROM page) AS checked,
                    (SELECT COUNT(*)::integer FROM refreshed) AS refreshed,
                    (SELECT COUNT(*)::integer FROM in_review) AS in_review
            `, [lastId, PAGE_SIZE]);
            return result.rows[0];
        });
    }

    async function refreshPages(runId, lease) {
        const startedAt = now();
        const halted = () => stopRequested || lease?.signal?.aborted === true
            || !detector.isIdle() || now() - startedAt >= PASS_TIME_LIMIT_MS;
        let refreshed = 0;
        while (!halted()) {
            const page = await refreshPage();
            refreshed += page.refreshed;
            if (page.in_review > 0) break;
            if (page.checked > 0) {
                lastId = page.last_id;
                checked += page.checked;
            }
            if (page.checked < PAGE_SIZE) {
                await completeRun(runId);
                logger.info('Keyword search text is up to date', { checked, refreshed });
                return { status: 'completed', refreshed };
            }
        }
        await saveRun(runId);
        return { status: 'progressed', refreshed };
    }

    async function runPass() {
        stopRequested = false;
        if (complete) return { status: 'completed', refreshed: 0 };
        if (retryAt > now() || !detector.isIdle()) return { status: 'waiting' };

        const openedRun = await readRun();
        if (openedRun?.complete) {
            complete = true;
            return { status: 'completed', refreshed: 0 };
        }

        const permit = admission.tryAcquire('embedding');
        if (!permit.allowed) return { status: 'waiting' };
        let runId = openedRun?.id ?? null;
        try {
            let outcome = { status: 'waiting' };
            // Shares its lock with the update of similar-title vectors, the other half of the same change.
            await database.withSessionAdvisoryLock(db.DB_ADVISORY_LOCKS.EMBEDDING_TEXT_REBUILD, async (lease) => {
                runId ??= (await openRun()).id;
                outcome = await refreshPages(runId, lease);
            });
            return outcome;
        } catch (error) {
            // Another part of the app is using one of these rows. The next pass repeats the page.
            if (error?.code === LOCK_NOT_AVAILABLE) return { status: 'waiting' };
            retryAt = now() + RETRY_DELAY_MS;
            const message = String(error?.message || 'Unknown error').slice(0, ERROR_TEXT_LIMIT);
            if (runId !== null) {
                await saveRun(runId, message).catch((saveError) => {
                    logger.warn('Keyword search text status could not be saved', { error: saveError.message });
                });
            }
            throw error;
        } finally {
            permit.release();
        }
    }

    function run() {
        active ??= runPass()
            .catch((error) => {
                logger.error('Keyword search text update failed', { error: error.message });
                return { status: 'failed' };
            })
            .finally(() => { active = null; });
        return active;
    }

    /** Ends the current pass after the page in progress. The next idle period continues. */
    function stop() {
        stopRequested = true;
    }

    async function getStatus() {
        try {
            const openedRun = complete ? null : await readRun();
            if (complete || openedRun?.complete) return { status: 'complete', checked: 0, total: 0, lastError: null };
            return {
                status: active && openedRun ? 'running' : 'waiting',
                checked,
                total: openedRun?.total ?? 0,
                lastError: openedRun?.error ?? null,
            };
        } catch (error) {
            logger.error('Failed to read keyword search text status', { error: error.message });
            return { status: 'unknown', checked: 0, total: 0, lastError: null };
        }
    }

    return { run, stop, getStatus };
}

export const classificationSearchTextRefreshService = createClassificationSearchTextRefreshService();
