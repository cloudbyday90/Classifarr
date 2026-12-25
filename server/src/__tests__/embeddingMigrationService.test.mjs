/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: licensed under GPL-3.0
 * See LICENSE file for details.
 */

import { jest } from '@jest/globals';
import { createNamedMockModule, createLoggerModuleMock} from './helpers/mockFactory.mjs';

const mockDatabase = { query: jest.fn() };
jest.unstable_mockModule('../config/database.mjs', () => createNamedMockModule('pool', mockDatabase));

const mockEmbeddingService = {
    generateAndStore: jest.fn(),
    isProviderBusyError: jest.fn().mockReturnValue(false),
    getProviderAvailabilityStatus: jest.fn().mockReturnValue({
        status: 'available',
        cooldownUntil: null
    })
};
jest.unstable_mockModule('../services/embeddingService.mjs', () => createNamedMockModule('embeddingService', mockEmbeddingService));

const mockEmbeddingRouter = {
    getConfig: jest.fn().mockResolvedValue({ rag_enabled: true })
};
jest.unstable_mockModule('../services/embeddingRouter.mjs', () => createNamedMockModule('embeddingRouter', mockEmbeddingRouter));

jest.unstable_mockModule('../utils/logger.mjs', () => createLoggerModuleMock().module);

const db = mockDatabase;
const embeddingService = mockEmbeddingService;
const { embeddingMigrationService } = await import('../services/embeddingMigrationService.mjs');

describe('EmbeddingMigrationService', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        embeddingMigrationService.isRunning = false;
        embeddingMigrationService.progress = {
            total: 0,
            completed: 0,
            failed: 0,
            startedAt: null,
            estimatedCompletion: null
        };
        embeddingService.isProviderBusyError.mockReturnValue(false);
        embeddingService.getProviderAvailabilityStatus.mockReturnValue({
            status: 'available',
            cooldownUntil: null
        });
    });

    it('does not count progress when an item returns no stored embedding', async () => {
        db.query.mockResolvedValueOnce({
            rows: [{
                classification_id: 42,
                title: 'No Store',
                media_type: 'movie',
                library_name: 'Movies',
                metadata: {}
            }]
        });
        embeddingService.generateAndStore.mockResolvedValueOnce(null);

        const result = await embeddingMigrationService.processBatch(10);

        expect(result).toEqual({ deferredReason: null });
        expect(embeddingMigrationService.progress.completed).toBe(0);
        expect(embeddingMigrationService.progress.failed).toBe(0);
    });

    it('yields the migration when the embedding provider is busy', async () => {
        db.query.mockResolvedValueOnce({
            rows: [{
                classification_id: 43,
                title: 'Busy',
                media_type: 'movie',
                library_name: 'Movies',
                metadata: {}
            }]
        });
        embeddingService.generateAndStore.mockRejectedValueOnce(Object.assign(new Error('PROVIDER_BUSY'), {
            code: 'EMBEDDING_PROVIDER_BUSY',
            lockHolder: 'classification',
            waitMs: 1200,
            activeModel: 'gemma3:12b'
        }));
        embeddingService.isProviderBusyError.mockReturnValue(true);
        embeddingMigrationService.isRunning = true;

        const result = await embeddingMigrationService.processBatch(10);

        expect(result).toEqual({ deferredReason: 'provider_busy' });
        expect(embeddingMigrationService.isRunning).toBe(false);
        expect(embeddingMigrationService.progress.completed).toBe(0);
        expect(embeddingMigrationService.progress.failed).toBe(0);
    });

    it('stops the background loop after a deferred batch', async () => {
        db.query.mockResolvedValueOnce({
            rows: [{ total: '3' }]
        });
        jest.spyOn(embeddingMigrationService, 'processBatch')
            .mockResolvedValueOnce({ deferredReason: 'provider_busy' });

        await embeddingMigrationService.startBackgroundMigration();

        expect(embeddingMigrationService.processBatch).toHaveBeenCalledTimes(1);
        expect(embeddingMigrationService.progress.total).toBe(3);
        expect(embeddingMigrationService.isRunning).toBe(false);
    });

    it('stops the background loop when a batch handles nothing instead of selecting the same rows forever', async () => {
        db.query.mockResolvedValueOnce({ rows: [{ total: '3' }] });
        const processBatch = jest.spyOn(embeddingMigrationService, 'processBatch')
            .mockResolvedValue({ deferredReason: null });

        await embeddingMigrationService.startBackgroundMigration();

        expect(processBatch).toHaveBeenCalledTimes(1);
        expect(embeddingMigrationService.isRunning).toBe(false);
        processBatch.mockRestore();
    });

    it.each([[true, 1], [false, 0]])('continues an interrupted re-embedding after a restart when search is %s', async (enabled, starts) => {
        mockEmbeddingRouter.getConfig.mockResolvedValueOnce({ rag_enabled: enabled });
        const start = jest.spyOn(embeddingMigrationService, 'startBackgroundMigration').mockResolvedValue();

        await embeddingMigrationService.checkAndStartMigration();

        expect(start).toHaveBeenCalledTimes(starts);
        start.mockRestore();
    });

    it('writes a durable rag audit log when stale re-embedding is queued', async () => {
        db.query
            .mockResolvedValueOnce({ rowCount: 7 })
            .mockResolvedValueOnce({ rowCount: 1 });

        const count = await embeddingMigrationService.markAllForReembedding();

        expect(count).toBe(7);
        expect(db.query).toHaveBeenNthCalledWith(
            1,
            expect.stringContaining('UPDATE classification_embeddings'),
        );
        expect(db.query).toHaveBeenNthCalledWith(
            2,
            'INSERT INTO rag_logs (level, type, message) VALUES ($1, $2, $3)',
            [
                'info',
                'migration',
                'Marked 7 classification_embeddings row(s) stale for background re-embedding.',
            ]
        );
    });
});
