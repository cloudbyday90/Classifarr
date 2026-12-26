/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

import { normalizeMetadataList } from '../utils/metadataNormalization.mjs';
import { captureOrganizationMetadata } from '../utils/metadataOrganizations.mjs';
import { captureCatalogueMetadata } from '../utils/catalogueMetadata.mjs';
import { parsePayload } from '../utils/queueHelpers.mjs';
import { captureRequestQuality } from '../utils/requestQuality.mjs';
import { requireQueueTaskId } from './queueTaskId.mjs';
import {
    FAILED_TASK_ENDED_CODE_SQL,
    RESTORE_REVIVED_RETRY_SOURCES_CTE,
    retryEndCtes,
} from './classificationRetrySourceOutcomeSql.mjs';

// Ending or removing a task created from a History row settles that row in the same statement;
// reviving the task restores the handoff. Each statement keeps the original guards and its result rows.
const REVIVABLE_FAILED_TASK = `status = 'failed'
           AND error_message IS DISTINCT FROM 'task_retry_lineage_refused'
           AND NOT EXISTS (SELECT 1 FROM queue_identity_repair_receipts repair WHERE repair.task_id=task_queue.id)`;
export const RETRY_TASK_SQL = `WITH revived AS (
         UPDATE task_queue
         SET status = 'pending', attempts = 0, error_message = NULL, next_retry_at = NOW()
         WHERE id = $1 AND ${REVIVABLE_FAILED_TASK}
         RETURNING id, task_type, payload, source_classification_id
       ),
       ${RESTORE_REVIVED_RETRY_SOURCES_CTE}
       SELECT id, task_type, payload FROM revived`;
const RETRY_ALL_FAILED_TASKS_SQL = `WITH revived AS (
         UPDATE task_queue
         SET status = 'pending', attempts = 0, error_message = NULL, next_retry_at = NOW()
         WHERE ${REVIVABLE_FAILED_TASK}
         RETURNING id, task_type, payload, source_classification_id
       ),
       ${RESTORE_REVIVED_RETRY_SOURCES_CTE}
       SELECT id, task_type, payload FROM revived`;
// Taken before the revive statement starts: a daily check that holds the task and reopens its source
// commits first, so the revive statement's snapshot sees the reopened row and restores it.
const LOCK_REVIVABLE_TASK_SQL = `SELECT id FROM task_queue WHERE id = $1 AND ${REVIVABLE_FAILED_TASK} FOR NO KEY UPDATE`;
const LOCK_REVIVABLE_TASKS_SQL = `SELECT id FROM task_queue WHERE ${REVIVABLE_FAILED_TASK} ORDER BY id FOR NO KEY UPDATE`;
// Typed end paths: the task keeps existing, so a missing result is settled by the daily check.
const endedRetryTasks = (state, code) => `retry_task_ends AS (
         SELECT id AS task_id, task_type::text AS task_type, '${state}'::text AS task_state,
           '${state}'::text AS reopen_state, ${code} AS ended_code, created_at AS task_created_at,
           source_classification_id, routing_classification_id, NULL::jsonb AS task_result,
           'end'::text AS resolution_mode, 'task_end'::text AS resolved_by
         FROM ended WHERE source_classification_id IS NOT NULL
       )`;
// Removal paths: evidence is lost with the row, so settle every outcome now.
const removedRetryTasks = (state, reopenState, codeColumn, resultColumn) => `retry_task_ends AS (
         SELECT id AS task_id, task_type::text AS task_type, '${state}'::text AS task_state,
           ${reopenState} AS reopen_state, ${codeColumn} AS ended_code, created_at AS task_created_at,
           source_classification_id, routing_classification_id, ${resultColumn} AS task_result,
           'settle'::text AS resolution_mode, 'queue_removal'::text AS resolved_by
         FROM ended WHERE task_type = 'classification'
       )`;
const SETTLE_ENDED = retryEndCtes({ lookup: 'typed', skipLocked: false });
const SETTLE_REMOVED = retryEndCtes({ lookup: 'anchored', skipLocked: false });

export const DISMISS_FAILED_TASK_SQL = `WITH ended AS (
         DELETE FROM task_queue
         WHERE id = $1 AND status = 'failed'
         RETURNING id, task_type, payload, source_classification_id, routing_classification_id, created_at,
           ${FAILED_TASK_ENDED_CODE_SQL} AS ended_code
       ),
       ${removedRetryTasks('failed', "'dismissed'::text", 'ended_code', 'NULL::jsonb')},
       ${SETTLE_REMOVED}
       SELECT id, task_type, payload FROM ended`;
export const CLEAR_FAILED_TASKS_SQL = `WITH ended AS (
         DELETE FROM task_queue
         WHERE status = 'failed'
         RETURNING id, task_type, payload, source_classification_id, routing_classification_id, created_at,
           ${FAILED_TASK_ENDED_CODE_SQL} AS ended_code
       ),
       ${removedRetryTasks('failed', "'dismissed'::text", 'ended_code', 'NULL::jsonb')},
       ${SETTLE_REMOVED}
       SELECT task_type, payload FROM ended`;
// Counts only: a bulk clear never returns deleted rows to Node.
export const CLEAR_COMPLETED_TASKS_SQL = `WITH ended AS (
         DELETE FROM task_queue
         WHERE status = 'completed'
         RETURNING id, task_type, source_classification_id, routing_classification_id, created_at,
           payload -> 'result' AS task_result
       ),
       ${removedRetryTasks('completed', 'NULL::text', 'NULL::text', 'task_result')},
       ${SETTLE_REMOVED}
       SELECT (SELECT count(*) FROM ended) AS deleted_count`;
const CANCEL_TASK_SQL = `WITH ended AS (
         UPDATE task_queue
         SET status = 'cancelled', completed_at = NOW()
         WHERE id = $1 AND status = 'pending'
         RETURNING id, task_type, payload, source_classification_id, routing_classification_id, created_at
       ),
       ${endedRetryTasks('cancelled', "'task_cancelled'::text")},
       ${SETTLE_ENDED}
       SELECT id, task_type, payload FROM ended`;
const CANCEL_ALL_PENDING_TASKS_SQL = `WITH ended AS (
         UPDATE task_queue
         SET status = 'cancelled', completed_at = NOW()
         WHERE status = 'pending'
         RETURNING id, task_type, payload, source_classification_id, routing_classification_id, created_at
       ),
       ${endedRetryTasks('cancelled', "'task_cancelled'::text")},
       ${SETTLE_ENDED}
       SELECT id, task_type, payload FROM ended`;

export class QueueMutationService {
    constructor(deps = {}) {
        this.db = deps.db;
        this.logger = deps.logger;
        this.enqueueTask = deps.enqueueTask;
        this.enrichmentItemStateService = deps.enrichmentItemStateService;
    }

    async _withCatch(label, context, fn) {
        try {
            return await fn();
        } catch (error) {
            this.logger.error(`Failed to ${label}`, { error: error.message, ...context });
            throw error;
        }
    }

    // Lock the revivable tasks first, then revive in a fresh statement: its snapshot then sees any
    // source row a concurrent result check reopened and committed while this transaction waited.
    async _revive(lockSql, reviveSql, params) {
        const run = (target, sql) => (params === undefined ? target.query(sql) : target.query(sql, params));
        if (typeof this.db.withTransaction !== 'function') return run(this.db, reviveSql);
        return this.db.withTransaction(async client => {
            await run(client, lockSql);
            return run(client, reviveSql);
        });
    }

    async retryTask(rawTaskId) {
        const taskId = requireQueueTaskId(rawTaskId);
        return this._withCatch('retry task', { taskId }, async () => {
            const task = await this.getTaskById(taskId);
            if (!task) {
                return { success: false, code: 'not_found' };
            }

            if (task.status !== 'failed') {
                return { success: false, code: 'invalid_state', currentStatus: task.status };
            }

            const result = await this._revive(LOCK_REVIVABLE_TASK_SQL, RETRY_TASK_SQL, [taskId]);
            if (result.rowCount === 0) {
                return { success: false, code: 'invalid_state' };
            }
            this.logger.info('Task queued for retry', { taskId });

            const updatedTask = result.rows?.[0] || {};
            if (updatedTask.task_type === 'metadata_enrichment' && this.enrichmentItemStateService) {
                const parsedPayload = parsePayload(updatedTask.payload);
                const itemId = parsedPayload?.itemId || parsedPayload?.media_item_id || parsedPayload?.mediaItemId;
                if (itemId) {
                    await this.enrichmentItemStateService.syncItemState(itemId);
                }
            }

            return { success: true };
        });
    }

    async dismissFailedTask(rawTaskId) {
        const taskId = requireQueueTaskId(rawTaskId);
        return this._withCatch('dismiss task', { taskId }, async () => {
            const task = await this.getTaskById(taskId);
            if (!task) {
                return { success: false, code: 'not_found' };
            }

            if (task.status !== 'failed') {
                return { success: false, code: 'invalid_state', currentStatus: task.status };
            }

            const result = await this.db.query(
                DISMISS_FAILED_TASK_SQL,
                [taskId]
            );
            if (result.rowCount === 0) {
                return { success: false, code: 'invalid_state' };
            }
            this.logger.info('Failed task dismissed', { taskId, dismissed: true });

            const updatedTask = result.rows?.[0] || {};
            if (updatedTask.task_type === 'metadata_enrichment' && this.enrichmentItemStateService) {
                const parsedPayload = parsePayload(updatedTask.payload);
                const itemId = parsedPayload?.itemId || parsedPayload?.media_item_id || parsedPayload?.mediaItemId;
                if (itemId) {
                    await this.enrichmentItemStateService.syncItemState(itemId);
                }
            }

            return { success: true };
        });
    }

    async cancelTask(rawTaskId) {
        const taskId = requireQueueTaskId(rawTaskId);
        return this._withCatch('cancel task', { taskId }, async () => {
            const task = await this.getTaskById(taskId);
            if (!task) {
                return { success: false, code: 'not_found' };
            }

            if (task.status !== 'pending') {
                return { success: false, code: 'invalid_state', currentStatus: task.status };
            }

            const result = await this.db.query(
                CANCEL_TASK_SQL,
                [taskId]
            );
            if (result.rowCount === 0) {
                return { success: false, code: 'invalid_state' };
            }
            this.logger.info('Task cancelled', { taskId });

            const updatedTask = result.rows?.[0] || {};
            if (updatedTask.task_type === 'metadata_enrichment' && this.enrichmentItemStateService) {
                const parsedPayload = parsePayload(updatedTask.payload);
                const itemId = parsedPayload?.itemId || parsedPayload?.media_item_id || parsedPayload?.mediaItemId;
                if (itemId) {
                    await this.enrichmentItemStateService.syncItemState(itemId);
                }
            }

            return { success: true };
        });
    }

    async clearCompletedTasks() {
        try {
            const result = await this.db.query(CLEAR_COMPLETED_TASKS_SQL);
            const count = Number(result.rows?.[0]?.deleted_count ?? 0);
            this.logger.info('Cleared completed tasks', { count });
            return { success: true, count };
        } catch (error) {
            this.logger.error('Failed to clear completed tasks', { error: error.message });
            return {
                success: false,
                code: 'bulk_action_failed',
                action: 'clear_completed',
            };
        }
    }

    async clearFailedTasks() {
        try {
            const result = await this.db.query(
                CLEAR_FAILED_TASKS_SQL
            );
            this.logger.info('Cleared failed tasks', { count: result.rowCount });

            if (this.enrichmentItemStateService) {
                const itemIds = (result.rows || [])
                    .filter(row => row.task_type === 'metadata_enrichment')
                    .map(row => {
                        const payload = parsePayload(row.payload);
                        return payload?.itemId || payload?.media_item_id || payload?.mediaItemId;
                    });
                if (itemIds.length > 0) {
                    await this.enrichmentItemStateService.syncItemStates(itemIds);
                }
            }

            return { success: true, count: result.rowCount || 0 };
        } catch (error) {
            this.logger.error('Failed to clear failed tasks', { error: error.message });
            return {
                success: false,
                code: 'bulk_action_failed',
                action: 'clear_failed',
            };
        }
    }

    async retryAllFailedTasks() {
        try {
            const result = await this._revive(LOCK_REVIVABLE_TASKS_SQL, RETRY_ALL_FAILED_TASKS_SQL);
            this.logger.info('Retrying all failed tasks', { count: result.rowCount });

            if (this.enrichmentItemStateService) {
                const itemIds = (result.rows || [])
                    .filter(row => row.task_type === 'metadata_enrichment')
                    .map(row => {
                        const payload = parsePayload(row.payload);
                        return payload?.itemId || payload?.media_item_id || payload?.mediaItemId;
                    });
                if (itemIds.length > 0) {
                    await this.enrichmentItemStateService.syncItemStates(itemIds);
                }
            }

            return { success: true, count: result.rowCount || 0 };
        } catch (error) {
            this.logger.error('Failed to retry all tasks', { error: error.message });
            return {
                success: false,
                code: 'bulk_action_failed',
                action: 'retry_all_failed',
            };
        }
    }

    async cancelAllPendingTasks() {
        try {
            const result = await this.db.query(
                CANCEL_ALL_PENDING_TASKS_SQL
            );
            this.logger.info('Cancelled all pending tasks', { count: result.rowCount });

            if (this.enrichmentItemStateService) {
                const itemIds = (result.rows || [])
                    .filter(row => row.task_type === 'metadata_enrichment')
                    .map(row => {
                        const payload = parsePayload(row.payload);
                        return payload?.itemId || payload?.media_item_id || payload?.mediaItemId;
                    });
                if (itemIds.length > 0) {
                    await this.enrichmentItemStateService.syncItemStates(itemIds);
                }
            }

            return { success: true, count: result.rowCount || 0 };
        } catch (error) {
            this.logger.error('Failed to cancel all tasks', { error: error.message });
            return {
                success: false,
                code: 'bulk_action_failed',
                action: 'cancel_all_pending',
            };
        }
    }

    async reprocessCompleted() {
        try {
            const historyResult = await this.db.query(
                `SELECT ch.id, ch.tmdb_id, ch.media_type, ch.title, ch.year, ch.metadata
                 FROM classification_history ch
                 WHERE ch.status = 'completed'`
            );

            let count = 0;
            for (const item of historyResult.rows) {
                const metadata = parsePayload(item.metadata);

                await this.enqueueTask('classification', {
                    ...captureOrganizationMetadata(metadata),
                    ...captureCatalogueMetadata(metadata),
                    ...captureRequestQuality(metadata),
                    title: item.title,
                    overview: metadata.overview || '',
                    genres: normalizeMetadataList(metadata.genres),
                    keywords: normalizeMetadataList(metadata.keywords),
                    content_rating: metadata.certification,
                    original_language: metadata.original_language || null,
                    tmdb_id: item.tmdb_id,
                    media: { media_type: item.media_type || 'movie' }
                }, {
                    priority: 5,
                    source: 'reprocess'
                });
                count++;
            }

            this.logger.info('Queued completed items for reprocessing', { count });
            return { success: true, count };
        } catch (error) {
            this.logger.error('Failed to reprocess completed', { error: error.message });
            return {
                success: false,
                code: 'bulk_action_failed',
                action: 'reprocess_completed',
            };
        }
    }

    async getTaskById(taskId) {
        const result = await this.db.query(
            'SELECT id, status FROM task_queue WHERE id = $1',
            [taskId]
        );
        return result.rows[0] || null;
    }
}
