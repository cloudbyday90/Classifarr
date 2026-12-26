/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * Tests for MediaSyncService
 */

import { jest } from '@jest/globals';
import { createMockModule, createNamedMockModule } from './helpers/mockFactory.mjs';
import { withSourcePageFixtures } from './helpers/sourcePageFixture.mjs';
import { resourceAdmissionFixture } from './helpers/resourceAdmissionFixture.mjs';

const mockDb = {
    query: jest.fn(),
    connect: jest.fn(async () => ({
        query: (...args) => mockDb.query(...args),
        release: jest.fn(),
    })),
    withTransaction: async fn => fn(mockDb),
};
jest.unstable_mockModule('../config/database.mjs', () => createNamedMockModule('pool', mockDb));
const actualScope = await import('../services/mediaSyncDatabaseScope.mjs');
// This suite isolates orchestration with an injected owner; scope enforcement has its own real-helper suite.
jest.unstable_mockModule('../services/mediaSyncDatabaseScope.mjs', () => ({
    ...actualScope, requireOwnedMediaSyncDatabase: () => mockDb,
}));
const owner = { claim: async () => ({}), attach: async () => {}, checkpoint: async () => {},
    finish: async () => {}, assertSource: async () => {} };
// This suite isolates ingestion orchestration; source admission has real-database coverage.
jest.unstable_mockModule('../services/sourceContentAdmission.mjs', () => ({
    createSourceContentAdmission: () => ({ check: async () => {},
        page: (service, method, ...args) => service[method](...args) }),
}));
jest.unstable_mockModule('../services/mediaSyncOwnership.mjs', () => ({
    createMediaSyncOwnership: () => (_id, callback) => callback(owner),
    MEDIA_SYNC_OWNER_LOCK: 0x4d53594e,
}));

const mockPlexService = withSourcePageFixtures({
    getLibraryItems: jest.fn(),
    getCollections: jest.fn()
});

const mockEmbyService = withSourcePageFixtures({
    getLibraryItems: jest.fn(),
    getCollections: jest.fn()
});

const mockJellyfinService = withSourcePageFixtures({
    getLibraryItems: jest.fn(),
    getCollections: jest.fn()
});

const mockGetMediaServerService = jest.fn((type) => {
    switch (String(type).toLowerCase()) {
        case 'plex':
            return mockPlexService;
        case 'emby':
            return mockEmbyService;
        case 'jellyfin':
            return mockJellyfinService;
        default:
            throw new Error(`Unknown media server type: ${type}`);
    }
});

const mockAnalyze = jest.fn();
const mockContentTypeAnalyzer = {
    forBatch: jest.fn(async () => mockAnalyze)
};
jest.unstable_mockModule('../services/contentTypeAnalyzer.mjs', () => createNamedMockModule('contentTypeAnalyzer', mockContentTypeAnalyzer));

const mockLogger = {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn()
};

const mockLoggerModule = {
    createLogger: jest.fn(() => mockLogger)
};
jest.unstable_mockModule('../utils/logger.mjs', () => createMockModule(mockLoggerModule));

const { MediaSyncService, mediaSyncService: service } = await import('../services/mediaSync.mjs');
const { getInventoryDescriptionRefreshRevision } = await import('../services/inventoryDescriptionRefreshSignal.mjs');
const { createMediaSyncIdentityRecovery } = await import('../services/mediaSyncIdentityRecovery.mjs');
const { sourceIdentityRecoveryEvidence } = await import('../services/sourceIdentityRecoveryEvidence.mjs');

describe('MediaSyncService', () => {
    beforeEach(() => {
        service.resourceAdmission = resourceAdmissionFixture();
        jest.clearAllMocks();
        mockDb.query.mockReset();
        mockPlexService.getLibraryItems.mockReset();
        mockPlexService.getCollections.mockReset();
        mockEmbyService.getLibraryItems.mockReset();
        mockEmbyService.getCollections.mockReset();
        mockJellyfinService.getLibraryItems.mockReset();
        mockJellyfinService.getCollections.mockReset();
        mockAnalyze.mockReset();
        mockLogger.info.mockClear();
        mockLogger.warn.mockClear();
        mockLogger.error.mockClear();
        mockLogger.debug.mockClear();
        mockGetMediaServerService.mockClear();
        service.sourceObservations = { start: jest.fn().mockResolvedValue({ generation: 1 }),
            capture: jest.fn().mockResolvedValue(true), finish: jest.fn().mockResolvedValue(true) };

        service.mediaServerServices = {
            getMediaServerService: mockGetMediaServerService
        };
    });

    it('does not acquire ownership or mutate inventory while waiting for memory, and retries normally', async () => {
        let available = 0;
        const withOwnership = jest.fn().mockResolvedValue({ deferred: true, reason: 'ingestion_owned' });
        const instance = new MediaSyncService({ withOwnership,
            resourceAdmission: resourceAdmissionFixture(() => ({ available, constrained: 2e9, total: 16e9 })) });
        expect(await instance.syncLibrary(10)).toEqual({ success: false, deferred: true, reason: 'resource_memory_pressure' });
        expect(withOwnership).not.toHaveBeenCalled(); expect(mockDb.query).not.toHaveBeenCalled();
        available = 1e9;
        for (let i = 0; i < 4; i += 1) expect(await instance.syncLibrary(10)).toMatchObject({ reason: 'ingestion_owned' });
        expect(withOwnership).toHaveBeenCalledTimes(4);
    });

    it('retains ingestion capacity until ownership settles, including failures', async () => {
        let finish;
        const withOwnership = jest.fn().mockImplementation(() => new Promise(resolve => { finish = resolve; }));
        const instance = new MediaSyncService({ withOwnership, resourceAdmission: resourceAdmissionFixture() });
        const pending = instance.syncLibrary(10);
        const other = instance.resourceAdmission.tryAcquire('ingestion');
        expect(other.allowed).toBe(true);
        expect(await instance.syncLibrary(11)).toMatchObject({ deferred: true, reason: 'ingestion_capacity' });
        expect(withOwnership).toHaveBeenCalledTimes(1);
        finish({ success: true }); await pending; other.release();
        withOwnership.mockRejectedValue(new Error('ownership failed'));
        for (let i = 0; i < 4; i += 1) await expect(instance.syncLibrary(10)).rejects.toThrow('ownership failed');
    });

    describe('default media server service wiring', () => {
        it('uses the exported getMediaServerService function by default', async () => {
            const defaultService = new MediaSyncService();

            expect(typeof defaultService.mediaServerServices.getMediaServerService).toBe('function');
            await expect(defaultService.getMediaServerService('plex')).resolves.toBeDefined();
        });
    });

    describe('getMediaServerService', () => {
        it('should return plex service for plex type', async () => {
            const result = await service.getMediaServerService('plex');
            expect(result).toBe(mockPlexService);
        });

        it('should return emby service for emby type', async () => {
            const result = await service.getMediaServerService('emby');
            expect(result).toBe(mockEmbyService);
        });

        it('should return jellyfin service for jellyfin type', async () => {
            const result = await service.getMediaServerService('jellyfin');
            expect(result).toBe(mockJellyfinService);
        });

        it('should throw error for unknown type', async () => {
            await expect(service.getMediaServerService('unknown')).rejects.toThrow(
                'Unknown media server type: unknown'
            );
        });

        it('should handle case-insensitive type', async () => {
            const result = await service.getMediaServerService('PLEX');
            expect(result).toBe(mockPlexService);
        });
    });

    describe('findExistingMedia', () => {
        it('should return existing media item', async () => {
            const mockItem = {
                id: 1,
                tmdb_id: 12345,
                title: 'Test Movie',
                library_id: 1,
                library_name: 'Movies'
            };
            mockDb.query.mockResolvedValue({ rows: [mockItem] });

            const result = await service.findExistingMedia(12345, 'movie');

            expect(result).toEqual({ ...mockItem, libraries: [{ library_id: 1, library_name: 'Movies' }] });
            expect(mockDb.query).toHaveBeenCalledWith(
                expect.stringContaining('FROM media_server_items msi'),
                [12345, 'movie', 30]
            );
        });

        it('should return null when no media found', async () => {
            mockDb.query.mockResolvedValue({ rows: [] });

            const result = await service.findExistingMedia(99999, 'movie');

            expect(result).toBeNull();
        });

        it('should handle database errors gracefully', async () => {
            mockDb.query.mockRejectedValue(new Error('DB error'));

            const result = await service.findExistingMedia(12345, 'movie');

            expect(result).toBeNull();
            expect(mockLogger.error).toHaveBeenCalledWith(
                'Error finding existing media',
                expect.objectContaining({ tmdbId: 12345 })
            );
        });
    });

    describe('getLibraryContext', () => {
        it('should return library context for existing media', async () => {
            const mockItem = {
                id: 1,
                tmdb_id: 12345,
                title: 'Test Movie',
                year: 2020,
                library_id: 1,
                library_name: 'Movies',
                added_at: '2024-01-01',
                collections: ['Collection 1'],
                tags: ['tag1']
            };
            mockDb.query.mockResolvedValue({ rows: [mockItem] });

            const result = await service.getLibraryContext(12345, { media_type: 'movie' });

            expect(result).toEqual({
                exists: true,
                library_id: 1,
                library_name: 'Movies',
                title: 'Test Movie',
                year: 2020,
                added_at: '2024-01-01',
                collections: ['Collection 1'],
                tags: ['tag1']
            });
        });

        it('should return null when media not found', async () => {
            mockDb.query.mockResolvedValue({ rows: [] });

            const result = await service.getLibraryContext(99999, { media_type: 'movie' });

            expect(result).toBeNull();
        });
    });

    describe('getSyncStatus', () => {
        it('should return sync status for specific library', async () => {
            const mockStatus = [
                { id: 1, library_id: 1, status: 'completed', library_name: 'Movies' }
            ];
            mockDb.query.mockResolvedValue({ rows: mockStatus });

            const result = await service.getSyncStatus(1);

            expect(result).toEqual(mockStatus);
            expect(mockDb.query).toHaveBeenCalledWith(
                expect.stringContaining('WHERE ss.library_id = $1'),
                [1]
            );
        });

        it('should return all sync statuses when no libraryId', async () => {
            const mockStatus = [
                { id: 1, library_id: 1, status: 'completed' },
                { id: 2, library_id: 2, status: 'running' }
            ];
            mockDb.query.mockResolvedValue({ rows: mockStatus });

            const result = await service.getSyncStatus();

            expect(result).toEqual(mockStatus);
            expect(mockDb.query).toHaveBeenCalledWith(
                expect.stringContaining('ORDER BY ss.created_at DESC'),
                []
            );
        });

        it('should return empty array on error', async () => {
            mockDb.query.mockRejectedValue(new Error('DB error'));

            const result = await service.getSyncStatus(1);

            expect(result).toEqual([]);
            expect(mockLogger.error).toHaveBeenCalled();
        });
    });

    describe('getLibraryItems', () => {
        it('should return items and total count', async () => {
            mockDb.query
                .mockResolvedValueOnce({ rows: [{ id: 1 }] })
                .mockResolvedValueOnce({ rows: [{ id: 1, title: 'Movie 1' }, { id: 2, title: 'Movie 2' }] })
                .mockResolvedValueOnce({ rows: [{ count: '2' }] });

            const result = await service.getLibraryItems(1, { limit: 50, offset: 0 });

            expect(result.items).toHaveLength(2);
            expect(result.total).toBe(2);
        });

        it('should throw LibraryNotFoundError for missing library', async () => {
            mockDb.query.mockResolvedValueOnce({ rows: [] });

            await expect(service.getLibraryItems(999)).rejects.toThrow('Library not found: 999');
        });

        it('should use default limit and offset', async () => {
            mockDb.query
                .mockResolvedValueOnce({ rows: [{ id: 1 }] })
                .mockResolvedValueOnce({ rows: [] })
                .mockResolvedValueOnce({ rows: [{ count: '0' }] });

            await service.getLibraryItems(1);

            const itemsQuery = mockDb.query.mock.calls.find(
                call => call[0].includes('FROM media_server_items')
            );
            expect(itemsQuery[1]).toEqual([1, 50, 0]);
        });
    });

    describe('syncLibrary', () => {
        it.each(['page', 'collections', 'pruning', 'none'])('defers fresh attempts until source traversal succeeds: %s failure', async failure => {
            const context = { libraryId: 1, mediaServerId: 1, generation: 1 };
            const sourceQuery = jest.fn(async sql => sql.includes('SELECT recovery_attempted_at')
                ? { rows: [{ recovery_attempted_at: null }], rowCount: 1 } : { rows: [], rowCount: 1 });
            const sourceObservations = { start: jest.fn().mockResolvedValue(context), capture: jest.fn(), finish: jest.fn(),
                withCurrentCapture: async (_context, fn) => fn({ query: sourceQuery }) };
            const provider = jest.fn().mockRejectedValue(new Error('synthetic outage'));
            const source = withSourcePageFixtures({ getLibraryItems: jest.fn(), getCollections: jest.fn().mockResolvedValue([]), getLibraryItemIdentityEvidence: jest.fn() }, 9);
            const items = Array.from({ length: 9 }, (_, index) => {
                const item = { external_id: String(index), title: 'Fixture', year: 2001, media_type: 'movie',
                    provider_identity_invalid: true, provider_identity_issue: 'conflicting_provider_ids' };
                item.source_identity_evidence = sourceIdentityRecoveryEvidence(item, 'library-1', { tmdb_id: [11, 22], imdb_id: ['tt123'], tvdb_id: [] });
                return item;
            });
            source.getLibraryItems.mockImplementation(async (_url, _key, _id, { offset, limit }) => {
                expect(provider).not.toHaveBeenCalled();
                if (failure === 'page' && offset === 4) throw new Error('synthetic scan failure');
                return items.slice(offset, offset + limit);
            });
            if (failure === 'collections') source.getCollections.mockRejectedValue(new Error('synthetic scan failure'));
            const report = jest.fn();
            const instance = new MediaSyncService({ resourceAdmission: resourceAdmissionFixture(), sourceObservations,
                createIdentityRecovery: () => createMediaSyncIdentityRecovery({ tmdbService: { findIdentityByExternalId: provider } }),
                skipReporter: { report }, mediaServerServices: { getMediaServerService: () => source } });
            jest.spyOn(instance, 'upsertMediaItem').mockImplementation(async (_server, _library, _item, options) => {
                options.onSkippedItem({ reason: 'invalid_source_identity', identityIssue: 'conflicting_provider_ids' });
            });
            jest.spyOn(instance, 'pruneMissingMediaItems').mockImplementation(async () => {
                // Recovery network calls finish before the atomic finalization transaction.
                expect(provider).toHaveBeenCalledTimes(8);
                if (failure === 'pruning') throw new Error('synthetic scan failure');
                return 0;
            });
            jest.spyOn(instance, 'pruneMissingCollections').mockResolvedValue(0);
            jest.spyOn(instance, 'reconcileAwaitingDecisions').mockResolvedValue(undefined);
            mockDb.query.mockImplementation(async sql => sql.includes('FROM libraries l')
                ? { rows: [{ id: 1, type: 'plex', media_type: 'movie', media_server_id: 1, external_id: 'library-1', url: 'http://synthetic.invalid', api_key: 'synthetic' }] }
                : { rows: [{ id: 100 }], rowCount: 1 });
            if (failure !== 'none') {
                if (failure === 'collections') {
                    await expect(instance.syncLibrary(1, { batchSize: 3 })).resolves.toMatchObject({ deferred: true, reason: 'source_preflight_unavailable' });
                    expect(sourceObservations.start).not.toHaveBeenCalled();
                } else await expect(instance.syncLibrary(1, { batchSize: 3 })).rejects.toThrow('synthetic scan failure');
                if (failure !== 'pruning') {
                    expect(provider).not.toHaveBeenCalled();
                    expect(sourceQuery.mock.calls.filter(([sql]) => sql.includes('SET recovery_retry_after'))).toHaveLength(0);
                }
                if (failure !== 'collections') expect(sourceObservations.finish).toHaveBeenCalledWith(context, { failed: true });
                expect(report).not.toHaveBeenCalled();
            } else {
                expect(await instance.syncLibrary(1, { batchSize: 3 })).toMatchObject({ success: true, processedItems: 9, totalItems: 9 });
                expect(provider).toHaveBeenCalledTimes(8);
                expect(instance.upsertMediaItem).toHaveBeenCalledTimes(9);
                // The category settings are read once per run, whatever the number of titles.
                expect(mockContentTypeAnalyzer.forBatch.mock.calls).toEqual([[{ force: true }]]);
                expect(report).toHaveBeenCalledWith(expect.any(Object), expect.objectContaining({ skippedItemCount: 9 }));
                expect(sourceObservations.finish).toHaveBeenCalledWith(context);
                expect(instance.pruneMissingMediaItems).toHaveBeenCalledWith(1, items.map(item => item.external_id));
            }
        });

        it('ignores a music library before starting capture, recovery, or source requests', async () => {
            mockDb.query.mockResolvedValueOnce({ rows: [{ id: 1, media_type: 'music' }] });
            expect(await service.syncLibrary(1)).toEqual({ success: true, skipped: true, reason: 'unsupported_media_type' });
            expect(mockDb.query).toHaveBeenCalledTimes(1);
            expect(service.sourceObservations.start).not.toHaveBeenCalled();
            expect(mockGetMediaServerService).not.toHaveBeenCalled();
            expect(mockLogger.warn).not.toHaveBeenCalled();
        });

        it('continues past an ignored full page without capturing, recovering, or warning about audio', async () => {
            const sourceObservations = { start: jest.fn().mockResolvedValue({ generation: 1 }),
                capture: jest.fn(), finish: jest.fn() };
            const recover = jest.fn().mockResolvedValue(null);
            const report = jest.fn();
            const instance = new MediaSyncService({ resourceAdmission: resourceAdmissionFixture(), sourceObservations, createIdentityRecovery: () => ({ recover }),
                skipReporter: { report }, mediaServerServices: { getMediaServerService: mockGetMediaServerService } });
            const upsert = jest.spyOn(instance, 'upsertMediaItem').mockResolvedValue(undefined);
            const prune = jest.spyOn(instance, 'pruneMissingMediaItems').mockResolvedValue(0);
            jest.spyOn(instance, 'pruneMissingCollections').mockResolvedValue(0);
            jest.spyOn(instance, 'reconcileAwaitingDecisions').mockResolvedValue(undefined);
            mockDb.query.mockImplementation(async sql => sql.includes('FROM libraries l')
                ? { rows: [{ id: 1, type: 'plex', media_type: 'movie', media_server_id: 1, external_id: 'library-1', url: 'http://synthetic.invalid', api_key: 'synthetic' }] }
                : { rows: [{ id: 100 }], rowCount: 1 });
            const movie = { external_id: 'film', title: 'Music documentary', media_type: 'movie', total: 3 };
            mockPlexService.getLibraryItems
                .mockResolvedValueOnce([{ external_id: 'audio-1', media_type: null, total: 3 }, { external_id: 'audio-2', media_type: 'music', total: 3 }])
                .mockResolvedValueOnce([movie]);
            mockPlexService.getCollections.mockResolvedValue([]);

            expect(await instance.syncLibrary(1, { batchSize: 2 })).toMatchObject({
                success: true, totalItems: 3, processedItems: 3, ignoredItems: 2,
            });
            expect(mockPlexService.getLibraryItems.mock.calls.map(call => call[3].offset)).toEqual([0, 2]);
            expect(sourceObservations.capture).toHaveBeenCalledTimes(1);
            expect(sourceObservations.capture).toHaveBeenCalledWith({ generation: 1 }, [movie]);
            expect(recover).toHaveBeenCalledTimes(1);
            expect(upsert).toHaveBeenCalledTimes(1);
            expect(upsert).toHaveBeenCalledWith(1, 1, movie, expect.any(Object));
            expect(prune).toHaveBeenCalledWith(1, ['film']);
            expect(report).toHaveBeenCalledWith(expect.any(Object), null);
            expect(mockLogger.warn).not.toHaveBeenCalled();
        });

        it.each([true, false, 'failure'])('applies proven recovery before normal upsert, or safely retains the conflict: %s', async applied => {
            const context = { libraryId: 1, mediaServerId: 1, generation: 1 };
            const item = { external_id: 'fixture', provider_identity_invalid: true,
                provider_identity_issue: 'conflicting_provider_ids', media_type: 'movie', title: 'Fixture' };
            const proof = { item: { ...item, provider_identity_invalid: false, tmdb_id: 22 },
                attemptId: '11111111-1111-4111-8111-111111111111' };
            const outcomeQuery = jest.fn().mockResolvedValue({ rowCount: 1 });
            const sourceObservations = { start: jest.fn().mockResolvedValue(context),
                capture: jest.fn(), finish: jest.fn(), withCurrentCapture: async (_context, fn) => fn({ query: outcomeQuery }) };
            const recover = jest.fn().mockResolvedValue(proof);
            const persistIdentityRecovery = applied === 'failure' ? jest.fn().mockRejectedValue(new Error('fixture'))
                : jest.fn().mockResolvedValue(applied);
            const report = jest.fn();
            const instance = new MediaSyncService({ resourceAdmission: resourceAdmissionFixture(), sourceObservations, createIdentityRecovery: () => ({ recover }),
                persistIdentityRecovery, skipReporter: { report }, mediaServerServices: { getMediaServerService: mockGetMediaServerService } });
            jest.spyOn(instance, 'upsertMediaItem').mockImplementation(async (_s, _l, _item, options) => {
                options.onSkippedItem({ reason: 'invalid_source_identity', identityIssue: 'conflicting_provider_ids' });
            });
            jest.spyOn(instance, 'reconcileAwaitingDecisions').mockResolvedValue(undefined);
            mockDb.query.mockImplementation(async sql => sql.includes('FROM libraries l')
                ? { rows: [{ id: 1, type: 'plex', media_type: 'movie', media_server_id: 1, external_id: 'library-1', url: 'http://synthetic.invalid', api_key: 'synthetic' }] }
                : { rows: [{ id: 100 }], rowCount: 1 });
            mockPlexService.getLibraryItems.mockResolvedValue([item]);
            mockPlexService.getCollections.mockResolvedValue([]);
            expect(await instance.syncLibrary(1, { incremental: true })).toMatchObject({ success: true, processedItems: 1 });
            expect(persistIdentityRecovery).toHaveBeenCalledWith(sourceObservations, context, proof, { analyze: mockAnalyze });
            expect(sourceObservations.capture.mock.invocationCallOrder[0]).toBeLessThan(recover.mock.invocationCallOrder[0]);
            expect(instance.upsertMediaItem).toHaveBeenCalledTimes(applied === true ? 0 : 1);
            expect(outcomeQuery).toHaveBeenCalledTimes(applied === true ? 0 : 1);
            if (applied !== true) expect(outcomeQuery.mock.calls[0][1].slice(-2)).toEqual(['persistence_failed', proof.attemptId]);
            expect(report.mock.calls[0][1]).toEqual(applied === true ? null : {
                skippedItemCount: 1, reasonCounts: { invalid_source_identity: 1 }, identityIssueCounts: { conflicting_provider_ids: 1 } });
        });

        it('should throw LibraryNotFoundError for missing library', async () => {
            mockDb.query.mockResolvedValue({ rows: [] });

            await expect(service.syncLibrary(999)).rejects.toThrow('Library not found: 999');
            expect(mockLogger.warn).toHaveBeenCalledWith(
                'Library not found during sync',
                { libraryId: 999 }
            );
        });

        it('should sync library with Plex', async () => {
            const mockLibrary = {
                id: 1,
                name: 'Movies',
                type: 'plex',
                media_type: 'movie',
                url: 'http://plex:32400',
                api_key: 'test-token',
                media_server_id: 1,
                external_id: '1'
            };

            const mockItems = [
                { external_id: '1', title: 'Movie 1', tmdb_id: 123, media_type: 'movie' },
                { external_id: '2', title: 'Movie 2', tmdb_id: 456, media_type: 'movie' }
            ];

            mockDb.query.mockImplementation((sql) => {
                if (sql.includes('FROM libraries l')) {
                    return Promise.resolve({ rows: [mockLibrary] });
                }
                if (sql.includes('INSERT INTO media_server_sync_status')) {
                    return Promise.resolve({ rows: [{ id: 100 }] });
                }
                if (sql === 'SELECT id FROM libraries WHERE id = $1') {
                    return Promise.resolve({ rows: [{ id: 1 }] });
                }
                if (sql.includes('INSERT INTO media_server_items')) {
                    return Promise.resolve({ rows: [] });
                }
                if (sql.includes('SET items_total = $1, items_processed = $2')) {
                    return Promise.resolve({ rowCount: 1 });
                }
                if (sql.includes('DELETE FROM media_server_items')) {
                    return Promise.resolve({ rowCount: 1 });
                }
                if (sql.includes('DELETE FROM media_server_collections')) {
                    return Promise.resolve({ rowCount: 2 });
                }
                if (sql.includes('UPDATE classification_history ch')) {
                    return Promise.resolve({ rows: [] });
                }
                if (sql.includes("SET status = $1, completed_at = NOW(), items_total = $2, items_processed = $3")) {
                    return Promise.resolve({ rowCount: 1 });
                }
                throw new Error(`Unexpected query: ${sql}`);
            });

            mockPlexService.getLibraryItems.mockResolvedValue(mockItems);
            mockPlexService.getCollections.mockResolvedValue([]);
            mockAnalyze.mockResolvedValue({ analyzed: false });

            const descriptionRevision = getInventoryDescriptionRefreshRevision();
            const result = await service.syncLibrary(1);
            expect(getInventoryDescriptionRefreshRevision()).toBe(descriptionRevision + 1);

            expect(mockPlexService.getLibraryItems).toHaveBeenCalled();
            expect(result.success).toBe(true);
            expect(result.prunedItems).toBe(1);
            expect(result.prunedCollections).toBe(2);
            expect(service.sourceObservations.start).toHaveBeenCalledWith(1, 1, { incremental: false });
            expect(service.sourceObservations.capture).toHaveBeenCalledWith({ generation: 1 }, mockItems);
            expect(service.sourceObservations.finish).toHaveBeenCalledWith({ generation: 1 });
        });

        it('emits one bounded post-capture summary for skipped source identities', async () => {
            const mockLibrary = {
                id: 1, name: 'Movies', type: 'plex', url: 'http://plex:32400', api_key: 'test-token',
                media_server_id: 1, external_id: '1', media_type: 'movie'
            };
            mockDb.query.mockImplementation((sql) => {
                if (sql.includes('FROM libraries l')) return Promise.resolve({ rows: [mockLibrary] });
                if (sql.includes('INSERT INTO media_server_sync_status')) return Promise.resolve({ rows: [{ id: 100 }] });
                if (sql.includes('SET items_total = $1, items_processed = $2')) return Promise.resolve({ rowCount: 1 });
                if (sql.includes('DELETE FROM media_server_items')) return Promise.resolve({ rowCount: 0 });
                if (sql.includes('DELETE FROM media_server_collections')) return Promise.resolve({ rowCount: 0 });
                if (sql.includes('UPDATE classification_history ch')) return Promise.resolve({ rows: [] });
                if (sql.includes('SET status = $1, completed_at = NOW(), items_total = $2, items_processed = $3')) return Promise.resolve({ rowCount: 1 });
                throw new Error(`Unexpected query: ${sql}`);
            });
            mockPlexService.getLibraryItems.mockResolvedValue([{ external_id: '1', title: 'Movie 1', tmdb_id: 123, media_type: 'movie' }]);
            mockPlexService.getCollections.mockResolvedValue([]);
            const upsertSpy = jest.spyOn(service, 'upsertMediaItem').mockImplementation(async (_serverId, _libraryId, _item, options) => {
                options.onSkippedItem({
                    reason: 'invalid_source_identity',
                    identityIssue: 'conflicting_provider_ids',
                    sourceFingerprint: 'not-forwarded',
                });
            });

            await service.syncLibrary(1);

            expect(mockLogger.warn).toHaveBeenCalledWith('Library sync skipped source items', expect.objectContaining({
                libraryId: 1,
                skippedItemCount: 1,
                reasonCounts: { invalid_source_identity: 1 },
                identityIssueCounts: { conflicting_provider_ids: 1 },
            }), expect.any(Object));
            upsertSpy.mockRestore();
        });

        it('should mark sync as failed on error', async () => {
            const mockLibrary = {
                id: 1,
                name: 'Movies',
                type: 'plex',
                url: 'http://plex:32400',
                api_key: 'test-token',
                media_server_id: 1,
                external_id: '1',
                media_type: 'movie'
            };

            mockDb.query
                .mockResolvedValueOnce({ rows: [mockLibrary] })
                .mockResolvedValueOnce({ rows: [{ id: 100 }] });

            mockPlexService.getLibraryItems.mockRejectedValue(new Error('Plex API error'));

            const descriptionRevision = getInventoryDescriptionRefreshRevision();
            await expect(service.syncLibrary(1)).resolves.toMatchObject({ deferred: true, reason: 'source_preflight_unavailable' });
            expect(getInventoryDescriptionRefreshRevision()).toBe(descriptionRevision);

            const failCall = mockDb.query.mock.calls.find(
                call => call[0].includes("SET status = $1, error_message = $2")
            );
            expect(failCall[1]).toEqual(['failed', expect.stringContaining('Source preflight unavailable (media:unavailable)'), 100]);
            expect(failCall[1][1]).not.toContain('Plex API error');
            expect(service.sourceObservations.capture).not.toHaveBeenCalled();
            expect(service.sourceObservations.start).not.toHaveBeenCalled();
            expect(service.sourceObservations.finish).not.toHaveBeenCalled();
        });

        it('should sync with Jellyfin', async () => {
            const mockLibrary = {
                id: 1,
                name: 'Movies',
                type: 'jellyfin',
                media_type: 'movie',
                url: 'http://jellyfin:8096',
                api_key: 'test-key',
                media_server_id: 1,
                external_id: 'library-1'
            };

            mockDb.query.mockImplementation((sql) => {
                if (sql.includes('FROM libraries l')) {
                    return Promise.resolve({ rows: [mockLibrary] });
                }
                if (sql.includes('INSERT INTO media_server_sync_status')) {
                    return Promise.resolve({ rows: [{ id: 100 }] });
                }
                if (sql.includes('DELETE FROM media_server_items')) {
                    return Promise.resolve({ rowCount: 0 });
                }
                if (sql.includes('DELETE FROM media_server_collections')) {
                    return Promise.resolve({ rowCount: 0 });
                }
                if (sql.includes('UPDATE classification_history ch')) {
                    return Promise.resolve({ rows: [] });
                }
                if (sql.includes("SET status = $1, completed_at = NOW(), items_total = $2, items_processed = $3")) {
                    return Promise.resolve({ rowCount: 1 });
                }
                throw new Error(`Unexpected query: ${sql}`);
            });

            mockJellyfinService.getLibraryItems.mockResolvedValue([]);
            mockJellyfinService.getCollections.mockResolvedValue([]);

            const result = await service.syncLibrary(1);

            expect(mockJellyfinService.getLibraryItems).toHaveBeenCalled();
            expect(result.success).toBe(true);
        });

        it('should sync with Emby', async () => {
            const mockLibrary = {
                id: 1,
                name: 'Movies',
                type: 'emby',
                media_type: 'movie',
                url: 'http://emby:8096',
                api_key: 'test-key',
                media_server_id: 1,
                external_id: 'library-1'
            };

            mockDb.query.mockImplementation((sql) => {
                if (sql.includes('FROM libraries l')) {
                    return Promise.resolve({ rows: [mockLibrary] });
                }
                if (sql.includes('INSERT INTO media_server_sync_status')) {
                    return Promise.resolve({ rows: [{ id: 100 }] });
                }
                if (sql.includes('DELETE FROM media_server_items')) {
                    return Promise.resolve({ rowCount: 0 });
                }
                if (sql.includes('DELETE FROM media_server_collections')) {
                    return Promise.resolve({ rowCount: 0 });
                }
                if (sql.includes('UPDATE classification_history ch')) {
                    return Promise.resolve({ rows: [] });
                }
                if (sql.includes("SET status = $1, completed_at = NOW(), items_total = $2, items_processed = $3")) {
                    return Promise.resolve({ rowCount: 1 });
                }
                throw new Error(`Unexpected query: ${sql}`);
            });

            mockEmbyService.getLibraryItems.mockResolvedValue([]);
            mockEmbyService.getCollections.mockResolvedValue([]);

            const result = await service.syncLibrary(1);

            expect(mockEmbyService.getLibraryItems).toHaveBeenCalled();
            expect(result.success).toBe(true);
        });

        it('should not prune unseen rows during incremental sync', async () => {
            const mockLibrary = {
                id: 1,
                name: 'Movies',
                type: 'plex',
                url: 'http://plex:32400',
                api_key: 'test-token',
                media_server_id: 1,
                external_id: '1',
                media_type: 'movie'
            };

            mockDb.query.mockImplementation((sql) => {
                if (sql.includes('FROM libraries l')) {
                    return Promise.resolve({ rows: [mockLibrary] });
                }
                if (sql.includes('INSERT INTO media_server_sync_status')) {
                    return Promise.resolve({ rows: [{ id: 100 }] });
                }
                if (sql === 'SELECT id FROM libraries WHERE id = $1') {
                    return Promise.resolve({ rows: [{ id: 1 }] });
                }
                if (sql.includes('INSERT INTO media_server_items')) {
                    return Promise.resolve({ rows: [] });
                }
                if (sql.includes('SET items_total = $1, items_processed = $2')) {
                    return Promise.resolve({ rowCount: 1 });
                }
                if (sql.includes('UPDATE classification_history ch')) {
                    return Promise.resolve({ rows: [] });
                }
                if (sql.includes("SET status = $1, completed_at = NOW(), items_total = $2, items_processed = $3")) {
                    return Promise.resolve({ rowCount: 1 });
                }
                throw new Error(`Unexpected query: ${sql}`);
            });

            mockPlexService.getLibraryItems.mockResolvedValue([{ external_id: '1', title: 'Movie 1', tmdb_id: 123, media_type: 'movie' }]);
            mockPlexService.getCollections.mockResolvedValue([]);
            mockAnalyze.mockResolvedValue({ analyzed: false });

            const pruneItemsSpy = jest.spyOn(service, 'pruneMissingMediaItems');
            const pruneCollectionsSpy = jest.spyOn(service, 'pruneMissingCollections');

            const result = await service.syncLibrary(1, { incremental: true, batchSize: 50 });

            expect(result.success).toBe(true);
            expect(pruneItemsSpy).not.toHaveBeenCalled();
            expect(pruneCollectionsSpy).not.toHaveBeenCalled();
        });
    });

    describe('upsertMediaItem', () => {
        it('logs bounded identity diagnostics without analyzing or storing a conflicted item', async () => {
            mockDb.query.mockResolvedValueOnce({ rows: [{ id: 10 }] });
            await service.upsertMediaItem(1, 10, {
                external_id: 'private-source', title: 'Private title', media_type: 'movie',
                provider_identity_invalid: true, provider_identity_issue: 'conflicting_provider_ids',
                provider_identity_field: 'tvdb_id'
            }, { analyze: mockAnalyze });
            expect(mockLogger.warn).toHaveBeenCalledWith('Skipping media item', {
                reason: 'invalid_source_identity', identityIssue: 'conflicting_provider_ids',
                providerFields: ['tvdb_id'], mediaServerId: 1, libraryId: 10,
                sourceFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/)
            });
            expect(mockDb.query).toHaveBeenCalledTimes(1);
            expect(mockAnalyze).not.toHaveBeenCalled();
        });
        it('should skip if library no longer exists', async () => {
            mockDb.query.mockResolvedValue({ rows: [] });

            await service.upsertMediaItem(1, 999, { external_id: 'item-1' }, { analyze: mockAnalyze });

            expect(mockLogger.warn).toHaveBeenCalledWith(
                expect.stringContaining('library 999 no longer exists'),
                expect.any(Object)
            );
        });

        it('should normalize object-shaped genres, tags, and collections before analysis and upsert', async () => {
            mockDb.query
                .mockResolvedValueOnce({ rows: [{ id: 1 }] }) // library exists
                .mockResolvedValueOnce({ rows: [] }) // current source
                .mockResolvedValueOnce({ rows: [], rowCount: 1 }); // upsert

            mockAnalyze.mockResolvedValue({
                analyzed: false
            });

            const item = {
                external_id: 'item-2',
                title: 'Test Movie',
                media_type: 'movie',
                genres: [{ id: 1, name: 'Action' }, { id: 2, name: 'Comedy' }],
                tags: [{ id: 3, name: 'hero' }],
                collections: [{ id: 4, name: 'Saga' }],
                metadata: { summary: 'Overview' }
            };

            await service.upsertMediaItem(1, 10, item, { analyze: mockAnalyze });

            expect(mockAnalyze).toHaveBeenCalledWith(expect.objectContaining({
                title: 'Test Movie', overview: 'Overview', genres: ['Action', 'Comedy'], media_type: 'movie'
            }));

            const upsertCall = mockDb.query.mock.calls.find(([sql]) => sql.includes('INSERT INTO media_server_items'));
            expect(upsertCall[1][10]).toEqual(['Action', 'Comedy']);
            expect(upsertCall[1][11]).toEqual(['hero']);
            expect(upsertCall[1][12]).toEqual(['Saga']);
        });

        it('should use conditional CASE statements for content_rating and original_rating in the upsert query', async () => {
            mockDb.query
                .mockResolvedValueOnce({ rows: [{ id: 1 }] }) // library exists
                .mockResolvedValueOnce({ rows: [] }) // current source
                .mockResolvedValueOnce({ rows: [], rowCount: 1 }); // upsert

            mockAnalyze.mockResolvedValue({
                analyzed: false
            });

            const item = {
                external_id: 'item-3',
                title: 'Another Movie',
                media_type: 'movie',
                content_rating: 'PG-13',
                metadata: {}
            };

            await service.upsertMediaItem(1, 10, item, { analyze: mockAnalyze });

            const upsertCall = mockDb.query.mock.calls.find(([sql]) => sql.includes('INSERT INTO media_server_items'));
            const sqlQuery = upsertCall[0];
            expect(sqlQuery).toContain('content_rating = CASE');
            expect(sqlQuery).toContain('original_rating = CASE');
            expect(sqlQuery).toContain('UPPER(TRIM(media_server_items.original_rating)) IS DISTINCT FROM UPPER(TRIM(EXCLUDED.content_rating))');
        });
    });

    describe('full-sync pruning helpers', () => {
        it('scheduled discovery ignores music before inserting libraries', async () => {
            const film = { external_id: 'film-library', name: 'Music documentaries', media_type: 'movie' };
            const getLibraryCatalog = jest.fn().mockResolvedValue([
                { external_id: 'audio-library', name: 'Audio', media_type: null }, film,
            ]);
            const source = { id: 1, type: 'plex', url: 'http://source', api_key: 'token' };
            mockDb.query.mockImplementation(async sql => {
                if (sql.includes('pg_try_advisory_lock')) return { rows: [{ acquired: true }] };
                if (sql.includes('FROM media_server')) return { rows: [source] };
                if (sql.includes('FROM libraries')) return { rows: [] };
                if (sql.includes('INSERT INTO libraries(')) return { rows: [{ ...film, id: 2, is_active: true }] };
                return { rows: [] };
            });
            const instance = new MediaSyncService({ resourceAdmission: resourceAdmissionFixture(), mediaServerServices: {
                getMediaServerService: () => ({ getLibraryCatalog }),
            } });
            expect(await instance.syncLibrariesFromMediaServer()).toEqual([{ ...film, id: 2, is_active: true }]);
            const insert = mockDb.query.mock.calls.filter(([sql]) => sql.includes('INSERT INTO libraries('));
            expect(insert).toHaveLength(1);
            expect(insert[0][1]).toEqual([1, 'film-library', 'Music documentaries', 'movie', 'radarr']);
            expect(mockLogger.warn).not.toHaveBeenCalled();
        });

        it('pruneMissingMediaItems deletes all cached rows when the remote library is empty', async () => {
            mockDb.query.mockResolvedValue({ rowCount: 4 });

            const result = await service.pruneMissingMediaItems(7, []);

            expect(result).toBe(4);
            expect(mockDb.query).toHaveBeenCalledWith(
                expect.stringContaining('DELETE FROM media_server_items'),
                [7]
            );
        });

        it('pruneMissingCollections preserves seen external ids during full sync', async () => {
            mockDb.query.mockResolvedValue({ rowCount: 2 });

            const result = await service.pruneMissingCollections(9, ['collection-a', 'collection-b']);

            expect(result).toBe(2);
            expect(mockDb.query).toHaveBeenCalledWith(
                expect.stringContaining('DELETE FROM media_server_collections'),
                [9, ['collection-a', 'collection-b']]
            );
        });
    });
});
