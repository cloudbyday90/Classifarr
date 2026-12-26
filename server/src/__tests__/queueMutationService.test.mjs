/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: licensed under GPL-3.0
 * See LICENSE file for details.
 */

import { jest } from '@jest/globals';

import { QueueMutationService } from '../services/queueMutationService.mjs';

describe('QueueMutationService', () => {
    let db;
    let logger;
    let enqueueTask;
    let mutationService;

    beforeEach(() => {
        db = { query: jest.fn() };
        logger = {
            info: jest.fn(),
            warn: jest.fn(),
            error: jest.fn(),
            debug: jest.fn(),
        };
        enqueueTask = jest.fn().mockResolvedValue(1);
        mutationService = new QueueMutationService({
            db,
            logger,
            enqueueTask,
        });
    });

    it('retries a failed task', async () => {
        db.query
            .mockResolvedValueOnce({ rows: [{ id: 123, status: 'failed' }] })
            .mockResolvedValueOnce({ rowCount: 1 });

        const result = await mutationService.retryTask(123);

        expect(result).toEqual({ success: true });
        expect(db.query).toHaveBeenCalledWith(
            expect.stringMatching(/UPDATE task_queue.*SET status = 'pending'/s),
            [123]
        );
    });

    it('returns typed outcomes for dismissing failed tasks', async () => {
        db.query
            .mockResolvedValueOnce({ rows: [{ id: 456, status: 'failed' }] })
            .mockResolvedValueOnce({ rowCount: 1 })
            .mockResolvedValueOnce({ rows: [] })
            .mockResolvedValueOnce({ rows: [{ id: 790, status: 'pending' }] });

        await expect(mutationService.dismissFailedTask(456)).resolves.toEqual({ success: true });
        await expect(mutationService.dismissFailedTask(789)).resolves.toEqual({ success: false, code: 'not_found' });
        await expect(mutationService.dismissFailedTask(790)).resolves.toEqual({
            success: false,
            code: 'invalid_state',
            currentStatus: 'pending',
        });
    });

    it('returns typed outcomes for cancelling tasks', async () => {
        db.query
            .mockResolvedValueOnce({ rows: [{ id: 99, status: 'pending' }] })
            .mockResolvedValueOnce({ rowCount: 1 })
            .mockResolvedValueOnce({ rows: [{ id: 100, status: 'failed' }] });

        await expect(mutationService.cancelTask(99)).resolves.toEqual({ success: true });
        await expect(mutationService.cancelTask(100)).resolves.toEqual({
            success: false,
            code: 'invalid_state',
            currentStatus: 'failed',
        });
    });

    it('returns typed bulk outcomes for clear/retry/cancel operations', async () => {
        db.query
            .mockResolvedValueOnce({ rowCount: 2 })
            .mockResolvedValueOnce({ rowCount: 3 })
            .mockResolvedValueOnce({ rowCount: 4 });

        await expect(mutationService.clearFailedTasks()).resolves.toEqual({ success: true, count: 2 });
        await expect(mutationService.retryAllFailedTasks()).resolves.toEqual({ success: true, count: 3 });
        await expect(mutationService.cancelAllPendingTasks()).resolves.toEqual({ success: true, count: 4 });
    });

    it('returns typed bulk failures instead of flattening database errors to zero', async () => {
        db.query
            .mockRejectedValueOnce(new Error('delete failed'))
            .mockRejectedValueOnce(new Error('retry failed'))
            .mockRejectedValueOnce(new Error('cancel failed'))
            .mockRejectedValueOnce(new Error('completed failed'));

        await expect(mutationService.clearFailedTasks()).resolves.toEqual({
            success: false,
            code: 'bulk_action_failed',
            action: 'clear_failed',
        });
        await expect(mutationService.retryAllFailedTasks()).resolves.toEqual({
            success: false,
            code: 'bulk_action_failed',
            action: 'retry_all_failed',
        });
        await expect(mutationService.cancelAllPendingTasks()).resolves.toEqual({
            success: false,
            code: 'bulk_action_failed',
            action: 'cancel_all_pending',
        });
        await expect(mutationService.clearCompletedTasks()).resolves.toEqual({
            success: false,
            code: 'bulk_action_failed',
            action: 'clear_completed',
        });
    });

    describe('History source propagation in the same statement', () => {
        const run = {
            dismissFailedTask: [() => mutationService.dismissFailedTask(5), 'failed', 'retry_end_settled', "'dismissed'::text AS reopen_state"],
            clearFailedTasks: [() => mutationService.clearFailedTasks(), null, 'retry_end_settled', "'dismissed'::text AS reopen_state"],
            clearCompletedTasks: [() => mutationService.clearCompletedTasks(), null, 'retry_end_settled', "'completed'::text AS task_state"],
            cancelTask: [() => mutationService.cancelTask(5), 'pending', 'retry_end_settled', "'cancelled'::text AS reopen_state"],
            cancelAllPendingTasks: [() => mutationService.cancelAllPendingTasks(), null, 'retry_end_settled', "'cancelled'::text AS reopen_state"],
            retryTask: [() => mutationService.retryTask(5), 'failed', 'restored_retry_sources', 'source_classification_id'],
            retryAllFailedTasks: [() => mutationService.retryAllFailedTasks(), null, 'restored_retry_sources', 'source_classification_id'],
        };

        it.each(Object.keys(run))('%s composes the fixed History CTE', async name => {
            const [call, currentStatus, cte, marker] = run[name];
            if (currentStatus) db.query.mockResolvedValueOnce({ rows: [{ id: 5, status: currentStatus }] });
            db.query.mockResolvedValueOnce({ rowCount: 1, rows: [{ id: 5, task_type: 'classification', payload: {} }] });
            await call();
            const [sql, params] = db.query.mock.calls.at(-1);
            expect(sql).toContain(cte);
            expect(sql).toContain(marker);
            expect(sql).not.toContain('${');
            expect(params).toEqual(currentStatus ? [5] : undefined);
            if (cte === 'retry_end_settled') {
                expect(sql).toMatch(/WITH ended AS \(/);
                expect(sql).toContain("history.status = 'reclassified'");
                expect(sql).toContain('retry_end_reopened AS (');
            } else {
                expect(sql).toMatch(/WITH revived AS \(/);
                expect(sql).toContain("error_message IS DISTINCT FROM 'task_retry_lineage_refused'");
                expect(sql).toContain('queue_identity_repair_receipts');
            }
        });

        it('cancellations use a fixed code and deletions sanitize the stored failure code', async () => {
            db.query.mockResolvedValue({ rowCount: 0, rows: [] });
            await mutationService.cancelAllPendingTasks();
            await mutationService.clearFailedTasks();
            const [cancelSql, clearSql] = db.query.mock.calls.map(([sql]) => sql);
            expect(cancelSql).toContain("'task_cancelled'::text AS ended_code");
            expect(clearSql).toContain("CASE WHEN error_message ~ '^task_[a-z0-9_]{1,100}$' THEN error_message ELSE 'task_processing_failed' END AS ended_code");
            expect(clearSql).toMatch(/SELECT task_type, payload FROM ended\s*$/);
        });

        it('keeps the deleted/updated count as the statement result count', async () => {
            db.query.mockResolvedValueOnce({ rowCount: 0, rows: [] });
            await expect(mutationService.clearFailedTasks()).resolves.toEqual({ success: true, count: 0 });
            db.query.mockResolvedValueOnce({ rows: [{ id: 6, status: 'failed' }] }).mockResolvedValueOnce({ rowCount: 0, rows: [] });
            await expect(mutationService.retryTask(6)).resolves.toEqual({ success: false, code: 'invalid_state' });
        });

        it.each([
            ['retryTask', service => service.retryTask(5), [5], /^SELECT id FROM task_queue WHERE id = \$1 AND status = 'failed'/],
            ['retryAllFailedTasks', service => service.retryAllFailedTasks(), undefined, /^SELECT id FROM task_queue WHERE status = 'failed'/],
        ])('%s locks the tasks before the revive statement takes its snapshot', async (_name, call, params, lockPattern) => {
            const client = { query: jest.fn()
                .mockResolvedValueOnce({ rows: [{ id: 5 }] })
                .mockResolvedValueOnce({ rowCount: 1, rows: [{ id: 5, task_type: 'classification', payload: {} }] }) };
            const transactional = new QueueMutationService({ db: { query: db.query, withTransaction: jest.fn(fn => fn(client)) }, logger });
            db.query.mockResolvedValueOnce({ rows: [{ id: 5, status: 'failed' }] });
            await expect(call(transactional)).resolves.toMatchObject({ success: true });
            const [[lockSql, lockParams], [reviveSql, reviveParams]] = client.query.mock.calls;
            expect(lockSql).toMatch(lockPattern);
            expect(lockSql).toMatch(/FOR NO KEY UPDATE$/);
            expect(lockParams).toEqual(params);
            expect(reviveSql).toContain('restored_legacy_retry_sources AS (');
            expect(reviveParams).toEqual(params);
        });

        it('clear completed reports the deleted count, never the settle rows', async () => {
            db.query.mockResolvedValueOnce({ rowCount: 1, rows: [{ deleted_count: 3 }] });
            await expect(mutationService.clearCompletedTasks()).resolves.toEqual({ success: true, count: 3 });
            expect(logger.info).toHaveBeenCalledWith('Cleared completed tasks', { count: 3 });
            const [sql] = db.query.mock.calls.at(-1);
            expect(sql).toMatch(/SELECT \(SELECT count\(\*\) FROM ended\) AS deleted_count\s*$/);
            expect(sql).toContain("'queue_removal'::text AS resolved_by");
        });
    });

    it('requeues completed history entries for reprocessing', async () => {
        db.query.mockResolvedValueOnce({
            rows: [{
                id: 10,
                tmdb_id: 27205,
                media_type: 'movie',
                title: 'Inception',
                year: 2010,
                metadata: JSON.stringify({
                    overview: 'Dream thieves',
                    studio: 'Source Studio',
                    production_companies: [{ id: 7, name: 'Producer' }],
                    genres: [{ name: 'Sci-Fi' }],
                    keywords: [{ name: 'dream' }],
                    certification: 'PG-13',
                    original_language: 'en',
                    request: { quality: '4k' },
                }),
            }],
        });

        const result = await mutationService.reprocessCompleted();

        expect(result).toEqual({ success: true, count: 1 });
        expect(enqueueTask).toHaveBeenCalledWith(
            'classification',
            expect.objectContaining({
                title: 'Inception',
                overview: 'Dream thieves',
                studio: 'Source Studio',
                production_companies: [{ id: 7, name: 'Producer' }],
                genres: ['Sci-Fi'],
                keywords: ['dream'],
                content_rating: 'PG-13',
                request_quality: '4k',
                tmdb_id: 27205,
                media: { media_type: 'movie' },
            }),
            expect.objectContaining({
                priority: 5,
                source: 'reprocess',
            })
        );
    });

    it('returns a typed bulk failure when reprocess completed fails', async () => {
        db.query.mockRejectedValueOnce(new Error('history select failed'));

        await expect(mutationService.reprocessCompleted()).resolves.toEqual({
            success: false,
            code: 'bulk_action_failed',
            action: 'reprocess_completed',
        });
    });

    describe('enrichment state synchronization', () => {
        let enrichmentItemStateService;
        let syncMutationService;

        beforeEach(() => {
            enrichmentItemStateService = {
                syncItemState: jest.fn(),
                syncItemStates: jest.fn(),
            };
            syncMutationService = new QueueMutationService({
                db,
                logger,
                enqueueTask,
                enrichmentItemStateService,
            });
        });

        it('syncs item state on retryTask', async () => {
            db.query
                .mockResolvedValueOnce({ rows: [{ id: 123, status: 'failed' }] })
                .mockResolvedValueOnce({
                    rowCount: 1,
                    rows: [{ id: 123, task_type: 'metadata_enrichment', payload: JSON.stringify({ itemId: 456 }) }]
                });

            await syncMutationService.retryTask(123);
            expect(enrichmentItemStateService.syncItemState).toHaveBeenCalledWith(456);
        });

        it('syncs item state on dismissFailedTask', async () => {
            db.query
                .mockResolvedValueOnce({ rows: [{ id: 123, status: 'failed' }] })
                .mockResolvedValueOnce({
                    rowCount: 1,
                    rows: [{ id: 123, task_type: 'metadata_enrichment', payload: JSON.stringify({ itemId: 456 }) }]
                });

            await syncMutationService.dismissFailedTask(123);
            expect(enrichmentItemStateService.syncItemState).toHaveBeenCalledWith(456);
        });

        it('syncs item state on cancelTask', async () => {
            db.query
                .mockResolvedValueOnce({ rows: [{ id: 123, status: 'pending' }] })
                .mockResolvedValueOnce({
                    rowCount: 1,
                    rows: [{ id: 123, task_type: 'metadata_enrichment', payload: JSON.stringify({ itemId: 456 }) }]
                });

            await syncMutationService.cancelTask(123);
            expect(enrichmentItemStateService.syncItemState).toHaveBeenCalledWith(456);
        });

        it('syncs item states on clearFailedTasks', async () => {
            db.query.mockResolvedValueOnce({
                rowCount: 2,
                rows: [
                    { task_type: 'metadata_enrichment', payload: JSON.stringify({ itemId: 456 }) },
                    { task_type: 'classification', payload: '{}' }
                ]
            });

            await syncMutationService.clearFailedTasks();
            expect(enrichmentItemStateService.syncItemStates).toHaveBeenCalledWith([456]);
        });

        it('syncs item states on retryAllFailedTasks', async () => {
            db.query.mockResolvedValueOnce({
                rowCount: 2,
                rows: [
                    { task_type: 'metadata_enrichment', payload: JSON.stringify({ itemId: 456 }) },
                    { task_type: 'classification', payload: '{}' }
                ]
            });

            await syncMutationService.retryAllFailedTasks();
            expect(enrichmentItemStateService.syncItemStates).toHaveBeenCalledWith([456]);
        });

        it('syncs item states on cancelAllPendingTasks', async () => {
            db.query.mockResolvedValueOnce({
                rowCount: 2,
                rows: [
                    { task_type: 'metadata_enrichment', payload: JSON.stringify({ itemId: 456 }) },
                    { task_type: 'classification', payload: '{}' }
                ]
            });

            await syncMutationService.cancelAllPendingTasks();
            expect(enrichmentItemStateService.syncItemStates).toHaveBeenCalledWith([456]);
        });
    });
});
