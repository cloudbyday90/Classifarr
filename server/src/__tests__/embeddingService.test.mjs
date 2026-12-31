/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 */

import { jest } from '@jest/globals';
import { createMockModule, createNamedMockModule } from './helpers/mockFactory.mjs';

const mockEmbeddingAvailabilityService = {
    getStatus: jest.fn(),
    getStatusFresh: jest.fn(),
    resetAvailability: jest.fn(),
    markUnavailable: jest.fn(),
    runRecoveryProbe: jest.fn()
};

const mockEmbeddingRouter = {
    isEnabled: jest.fn(),
    embed: jest.fn(),
    testConnection: jest.fn(),
    getConfig: jest.fn()
};

const mockImageEmbeddingProvider = {
    getConfig: jest.fn(),
    isConfigured: jest.fn(),
    getEffectiveModel: jest.fn(),
    getEffectiveSize: jest.fn(),
    embedImageFromUrl: jest.fn()
};

const mockDb = { query: jest.fn(), withTransaction: jest.fn() };
const mockLoggerModule = {
    createLogger: () => ({
        info: jest.fn(),
        error: jest.fn(),
        warn: jest.fn(),
        debug: jest.fn()
    })
};

jest.unstable_mockModule('../services/embeddingAvailabilityService.mjs', () => createNamedMockModule('embeddingAvailabilityService', mockEmbeddingAvailabilityService));

jest.unstable_mockModule('../services/embeddingRouter.mjs', () => createNamedMockModule('embeddingRouter', mockEmbeddingRouter));

jest.unstable_mockModule('../services/imageEmbeddingProvider.mjs', () => createNamedMockModule('imageEmbeddingProvider', mockImageEmbeddingProvider));

jest.unstable_mockModule('../config/database.mjs', () => createNamedMockModule('pool', mockDb));

jest.unstable_mockModule('../utils/logger.mjs', () => createMockModule(mockLoggerModule));

const { embeddingService } = await import('../services/embeddingService.mjs');
const { EMBEDDING_TEXT_FORMAT_VERSION } = await import('../services/embeddingServiceFormatters.mjs');
const embeddingAvailabilityService = mockEmbeddingAvailabilityService;
const embeddingRouter = mockEmbeddingRouter;
const imageEmbeddingProvider = mockImageEmbeddingProvider;
const db = mockDb;
describe('EmbeddingService', () => {
    beforeEach(() => {
        jest.restoreAllMocks();
        // clearAllMocks is also good for mock fns, but restore handles spies
        jest.clearAllMocks();
        const availableStatus = {
            status: 'available',
            isOffline: false,
            cooldownUntil: null,
            lastError: null,
            failureCount: 0
        };
        embeddingAvailabilityService.getStatus.mockReturnValue(availableStatus);
        embeddingAvailabilityService.getStatusFresh.mockResolvedValue(availableStatus);
        embeddingAvailabilityService.resetAvailability.mockResolvedValue(availableStatus);
        embeddingAvailabilityService.markUnavailable.mockResolvedValue({
            ...availableStatus,
            status: 'cooldown',
            isOffline: true,
            cooldownUntil: new Date(Date.now() + 60000).toISOString()
        });
        embeddingAvailabilityService.runRecoveryProbe.mockResolvedValue(true);
        embeddingService.resetProviderAvailability();
        embeddingRouter.isEnabled.mockResolvedValue(true);
        imageEmbeddingProvider.getConfig.mockResolvedValue(null);
        imageEmbeddingProvider.isConfigured.mockReturnValue(false);
        db.withTransaction.mockImplementation(async (fn) => fn({ query: db.query }));
    });

    describe('generateAndStore', () => {
        it('should generate embedding via router', async () => {
            embeddingRouter.isEnabled.mockResolvedValue(true);
            embeddingRouter.embed.mockResolvedValue({
                embedding: [0.1, 0.2, 0.3],
                dims: 3,
                provider: 'ollama',
                cost: 0
            });
            // Mock storeEmbedding to return result immediately
            jest.spyOn(embeddingService, 'storeEmbedding').mockResolvedValue({ id: 1 });

            const result = await embeddingService.generateAndStore(1, {
                title: 'Test Title',
                overview: 'Test Overview'
            });

            expect(embeddingRouter.embed).toHaveBeenCalledWith(expect.stringContaining('Test Title'));
            expect(result).toEqual({ id: 1 });
        });

        it('should no-op when RAG is disabled', async () => {
            embeddingRouter.isEnabled.mockResolvedValue(false);

            const storeSpy = jest.spyOn(embeddingService, 'storeEmbedding');

            const result = await embeddingService.generateAndStore(1, {
                title: 'Test Title',
                overview: 'Test Overview'
            });

            expect(result).toBeNull();
            expect(embeddingRouter.embed).not.toHaveBeenCalled();
            expect(storeSpy).not.toHaveBeenCalled();
        });

        it('should surface provider cooldown without queueing retries', async () => {
            embeddingRouter.isEnabled.mockResolvedValue(true);
            const openCircuitError = new Error('Circuit breaker is OPEN - embedding provider cooldown active');
            openCircuitError.code = 'EMBEDDING_CIRCUIT_OPEN';
            embeddingRouter.embed.mockRejectedValue(openCircuitError);

            await expect(embeddingService.generateAndStore(1, {
                title: 'Test Title',
                overview: 'Test Overview'
            })).rejects.toThrow('PROVIDER_OFFLINE');
        });

        it('should short-circuit while provider cooldown is active', async () => {
            embeddingRouter.isEnabled.mockResolvedValue(true);
            embeddingAvailabilityService.getStatusFresh.mockResolvedValue({
                status: 'cooldown',
                isOffline: true,
                cooldownUntil: new Date(Date.now() + 60000).toISOString(),
                lastError: 'connect ETIMEDOUT',
                failureCount: 2
            });
            embeddingAvailabilityService.getStatus.mockReturnValue({
                status: 'cooldown',
                isOffline: true,
                cooldownUntil: new Date(Date.now() + 60000).toISOString(),
                lastError: 'connect ETIMEDOUT',
                failureCount: 2
            });

            await expect(embeddingService.generateAndStore(1, {
                title: 'Test Title',
                overview: 'Test Overview'
            })).rejects.toThrow('PROVIDER_OFFLINE');

            expect(embeddingRouter.embed).not.toHaveBeenCalled();
        });

        it('should rethrow provider lock timeouts as provider busy errors', async () => {
            embeddingRouter.isEnabled.mockResolvedValue(true);
            embeddingRouter.embed.mockRejectedValue(Object.assign(
                new Error('[ProviderLock] Timeout waiting for lock (requestor: embedding)'),
                {
                    code: 'PROVIDER_LOCK_TIMEOUT',
                    lockHolder: 'classification',
                    waitMs: 1700,
                    activeModel: 'gemma3:12b',
                    preemptRequested: true
                }
            ));

            await expect(embeddingService.generateAndStore(1, {
                title: 'Test Title',
                overview: 'Test Overview'
            })).rejects.toMatchObject({
                message: 'PROVIDER_BUSY',
                code: 'EMBEDDING_PROVIDER_BUSY',
                lockHolder: 'classification',
                waitMs: 1700,
                activeModel: 'gemma3:12b',
                preemptRequested: true
            });
        });

        it('should handle errors gracefully', async () => {
            // It catches errors and returns null
            const result = await embeddingService.generateAndStore(1, null);
            expect(result).toBeNull();
        });

        it('should detect structured provider busy errors', () => {
            expect(embeddingService.isProviderBusyError({
                code: 'PROVIDER_LOCK_TIMEOUT',
                message: '[ProviderLock] Timeout waiting for lock (requestor: embedding)'
            })).toBe(true);
        });
    });

    describe('resolvePosterUrl', () => {
        it('should return full TMDb URL for poster_path', () => {
            const url = embeddingService.resolvePosterUrl({ poster_path: '/abc.jpg' });
            expect(url).toBe('https://image.tmdb.org/t/p/w500/abc.jpg');
        });

        it('should return posterPath URL directly when already full URL', () => {
            const url = embeddingService.resolvePosterUrl({ posterPath: 'https://example.com/poster.jpg' });
            expect(url).toBe('https://example.com/poster.jpg');
        });

        it('leaves out artwork that a Plex server only gives out with its access key', () => {
            const saved = 'https://example.com/plex/library/metadata/12/thumb/34';
            expect(embeddingService.resolvePosterUrl({ posterPath: saved })).toBeNull();
            expect(embeddingService.resolvePosterUrl({ poster_path: '/abc.jpg', posterPath: saved })).toBe('https://image.tmdb.org/t/p/w500/abc.jpg');
            const emby = 'http://media.example:8096/Items/a/Images/Primary';
            expect(embeddingService.resolvePosterUrl({ posterPath: emby })).toBe(emby);
        });

        it('should return null when no poster path', () => {
            const url = embeddingService.resolvePosterUrl({ title: 'No Poster' });
            expect(url).toBeNull();
        });
    });

    describe('resolvePosterUrlForClassification', () => {
        it('should fallback to media server poster cache when metadata is missing', async () => {
            db.query.mockResolvedValueOnce({
                rows: [{ poster_path: 'https://example.com/poster.jpg' }]
            });

            const url = await embeddingService.resolvePosterUrlForClassification(42, {});

            expect(url).toBe('https://example.com/poster.jpg');
            expect(db.query).toHaveBeenCalledWith(
                expect.stringContaining('FROM classification_history'),
                [42, 30]
            );
        });
    });

    describe('shouldReuseImageEmbedding', () => {
        it('should return true when hash/model/size match', () => {
            const existing = {
                image_embedding_hash: 'hash',
                image_model: 'model',
                image_embedding_size: 512,
                has_image: true
            };

            const result = embeddingService.shouldReuseImageEmbedding(existing, 'hash', 'model', 512);
            expect(result).toBe(true);
        });

        it('should return false when missing or mismatch', () => {
            const existing = {
                image_embedding_hash: 'hash',
                image_model: 'model',
                image_embedding_size: 512,
                has_image: true
            };

            expect(embeddingService.shouldReuseImageEmbedding(null, 'hash', 'model', 512)).toBe(false);
            expect(embeddingService.shouldReuseImageEmbedding(existing, 'other', 'model', 512)).toBe(false);
            expect(embeddingService.shouldReuseImageEmbedding(existing, 'hash', 'other', 512)).toBe(false);
            expect(embeddingService.shouldReuseImageEmbedding(existing, 'hash', 'model', 256)).toBe(false);
        });
    });

    describe('shouldIncludeImageEmbeddings', () => {
        it('should return false when no config', async () => {
            imageEmbeddingProvider.getConfig.mockResolvedValue(null);
            const result = await embeddingService.shouldIncludeImageEmbeddings();
            expect(result).toBe(false);
        });

        it('should return false when mode is disabled', async () => {
            imageEmbeddingProvider.getConfig.mockResolvedValue({
                rag_image_weight: 0.4,
                image_embedding_provider_mode: 'disabled'
            });
            imageEmbeddingProvider.isConfigured.mockReturnValue(false);
            const result = await embeddingService.shouldIncludeImageEmbeddings();
            expect(result).toBe(false);
        });

        it('should return false when weight is zero', async () => {
            imageEmbeddingProvider.getConfig.mockResolvedValue({ rag_image_weight: 0 });
            imageEmbeddingProvider.isConfigured.mockReturnValue(true);
            const result = await embeddingService.shouldIncludeImageEmbeddings();
            expect(result).toBe(false);
        });

        it('should return true when weight > 0 and configured', async () => {
            imageEmbeddingProvider.getConfig.mockResolvedValue({ rag_image_weight: 0.3 });
            imageEmbeddingProvider.isConfigured.mockReturnValue(true);
            const result = await embeddingService.shouldIncludeImageEmbeddings();
            expect(result).toBe(true);
        });
    });

    describe('storeEmbedding', () => {
        it('should insert embedding into database', async () => {
            const vector = [0.1, 0.2, 0.3];
            db.query.mockResolvedValue({ rowCount: 1, rows: [{ id: 100 }] });

            const _result = await embeddingService.storeEmbedding(123, {
                embedding: vector,
                dims: 3,
                provider: 'ollama',
                model: 'v1'
            });

            expect(db.query).toHaveBeenCalledWith(
                expect.stringContaining('INSERT INTO classification_embeddings'),
                [123, '[0.1,0.2,0.3]', 3, 'ollama', 'v1', EMBEDDING_TEXT_FORMAT_VERSION]
            );
            expect(db.query.mock.calls.at(-1)[0]).toContain('text_format_version = $6');
        });
    });

    describe('rebuildTextEmbedding', () => {
        const metadata = { title: 'Lantern Row', media_type: 'tv', library_name: 'Invented Shelf' };
        const vector = { embedding: [0.1, 0.2, 0.3], dims: 3, provider: 'ollama', model: 'v1' };

        beforeEach(() => {
            embeddingRouter.isEnabled.mockResolvedValue(true);
            embeddingRouter.embed.mockReset();
            db.query.mockReset();
        });

        it('replaces only an outdated row, from text without a library name and without the fallback model', async () => {
            embeddingRouter.embed.mockResolvedValue(vector);
            db.query.mockResolvedValue({ rows: [{ id: 9 }] });

            await expect(embeddingService.rebuildTextEmbedding(5, metadata)).resolves.toEqual({ stored: true });

            expect(embeddingRouter.embed).toHaveBeenCalledWith(
                'Title: Lantern Row | Type: TV Series', { allowFallback: false });
            const [sql, params] = db.query.mock.calls.at(-1);
            expect(sql).toMatch(/^\s*UPDATE classification_embeddings/);
            expect(sql).toContain('text_format_version IS DISTINCT FROM $6');
            expect(sql).not.toContain('image_');
            expect(params).toEqual([5, '[0.1,0.2,0.3]', 3, 'ollama', 'v1', EMBEDDING_TEXT_FORMAT_VERSION]);
        });

        it('reports a row that was replaced or removed meanwhile without writing it back', async () => {
            embeddingRouter.embed.mockResolvedValue(vector);
            db.query.mockResolvedValue({ rows: [] });
            await expect(embeddingService.rebuildTextEmbedding(5, metadata)).resolves.toEqual({ stored: false });
        });

        it('keeps the stored vector and the provider state when the request fails', async () => {
            const failure = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
            embeddingRouter.embed.mockRejectedValue(failure);
            const markOffline = jest.spyOn(embeddingService, 'markProviderOffline');

            await expect(embeddingService.rebuildTextEmbedding(5, metadata)).rejects.toBe(failure);

            expect(markOffline).not.toHaveBeenCalled();
            expect(db.query).not.toHaveBeenCalled();
            markOffline.mockRestore();
        });

        it('does nothing when similar-title search is off', async () => {
            embeddingRouter.isEnabled.mockResolvedValue(false);
            await expect(embeddingService.rebuildTextEmbedding(5, metadata)).resolves.toBeNull();
            expect(embeddingRouter.embed).not.toHaveBeenCalled();
        });
    });

    describe('formatForEmbedding', () => {
        it('should format metadata with all fields', () => {
            const metadata = {
                title: 'Test Movie',
                year: 2024,
                media_type: 'movie',
                genres: ['Action', 'Drama'],
                keywords: ['hero', 'adventure'],
                overview: 'A great movie about heroes.',
                library_name: 'Movies'
            };

            const result = embeddingService.formatForEmbedding(metadata);

            expect(result).toContain('Test Movie');
            expect(result).toContain('2024');
            expect(result).toContain('movie');
            expect(result).toContain('Action');
            expect(result).toContain('hero');
        });

        it('should normalize object-shaped genres and keywords', () => {
            const metadata = {
                title: 'Object Metadata Movie',
                media_type: 'movie',
                genres: [{ name: 'Action' }, { name: 'Drama' }],
                keywords: [{ name: 'hero' }, { name: 'adventure' }],
                overview: 'A great movie about heroes.'
            };

            const result = embeddingService.formatForEmbedding(metadata);

            expect(result).toContain('Genres: Action, Drama');
            expect(result).toContain('Keywords: hero, adventure');
        });

        it('should handle missing fields gracefully', () => {
            const metadata = { title: 'Minimal' };

            const result = embeddingService.formatForEmbedding(metadata);

            expect(result).toContain('Minimal');
            expect(result.length).toBeGreaterThan(0);
        });
    });

    describe('markStale', () => {
        it('should mark all embeddings as stale', async () => {
            db.query.mockResolvedValue({ rowCount: 10 });

            const count = await embeddingService.markStale();

            expect(count).toBe(10);
            expect(db.query).toHaveBeenCalledWith(
                expect.stringContaining('UPDATE classification_embeddings SET is_stale = true'),
                []
            );
        });

        it('should mark specific provider embeddings as stale', async () => {
            db.query.mockResolvedValue({ rowCount: 5 });

            const count = await embeddingService.markStale('ollama', 'nomic-embed-text');

            expect(count).toBe(5);
            expect(db.query).toHaveBeenCalledWith(
                expect.stringContaining('WHERE provider = $1'),
                ['ollama', 'nomic-embed-text']
            );
        });
    });

    describe('getStats', () => {
        it('should return embedding statistics with field aliases', async () => {
            db.query
                .mockResolvedValueOnce({
                    rows: [{ total: '100', stale: '5', providers: '2', avg_dims: '768.5' }]
                })
                .mockResolvedValueOnce({
                    rows: [{ count: '42' }]  // actual pending embeddings (items without embeddings)
                });

            const stats = await embeddingService.getStats();

            expect(stats).toEqual({
                total: 100,
                totalEmbeddings: 100,  // Alias field
                stale: 5,
                providers: 2,
                avgDims: 769,
                pendingRetries: 0,
                pendingCount: 42  // Now counts actual items without embeddings, not retry queue
            });
        });
    });

    describe('getImageStats', () => {
        it('should return image embedding stats', async () => {
            db.query.mockResolvedValueOnce({
                rows: [{ total: '12', pending: '7' }]
            });

            const stats = await embeddingService.getImageStats();

            expect(stats).toEqual({ total: 12, pending: 7 });
        });
    });

    describe('getPendingCount', () => {
        it('should query pending without image when includeImage is false', async () => {
            db.query.mockResolvedValueOnce({ rows: [{ count: '5' }] });

            const count = await embeddingService.getPendingCount({ includeImage: false });

            expect(count).toBe(5);
            expect(db.query.mock.calls[0][0]).not.toContain('image_embedding IS NULL');
        });

        it('should include image pending when includeImage is true', async () => {
            db.query.mockResolvedValueOnce({ rows: [{ count: '9' }] });

            const count = await embeddingService.getPendingCount({ includeImage: true });

            expect(count).toBe(9);
            expect(db.query.mock.calls[0][0]).toContain('image_embedding IS NULL');
        });
    });

    describe('getPendingEmbeddings', () => {
        it('should map needsText/needsImage flags', async () => {
            db.query.mockResolvedValueOnce({
                rows: [
                    {
                        id: 1,
                        title: 'Movie',
                        media_type: 'movie',
                        library_name: 'Movies',
                        metadata: '{"poster_path":"/abc.jpg"}',
                        needs_text: true,
                        needs_image: false
                    },
                    {
                        id: 2,
                        title: 'Show',
                        media_type: 'tv',
                        library_name: 'TV',
                        metadata: { poster_path: '/def.jpg' },
                        needs_text: false,
                        needs_image: true
                    }
                ]
            });

            const rows = await embeddingService.getPendingEmbeddings({ limit: 2, includeImage: true });

            expect(rows).toHaveLength(2);
            expect(rows[0].needsText).toBe(true);
            expect(rows[0].needsImage).toBe(false);
            expect(rows[1].needsText).toBe(false);
            expect(rows[1].needsImage).toBe(true);
        });
    });

    describe('getPendingBreakdown', () => {
        it('should return pending text/image totals', async () => {
            db.query.mockResolvedValueOnce({
                rows: [{ pending_text: '4', pending_image: '6' }]
            });

            const breakdown = await embeddingService.getPendingBreakdown();

            expect(breakdown).toEqual({ text: 4, image: 6, total: 10 });
        });
    });

    describe('hasMinimumEmbeddings', () => {
        it('should return true when above threshold', async () => {
            embeddingRouter.getConfig.mockResolvedValue({ rag_min_history_count: 50 });
            db.query.mockResolvedValue({ rows: [{ count: '100' }] });

            const result = await embeddingService.hasMinimumEmbeddings();

            expect(result).toBe(true);
        });

        it('should return false when below threshold', async () => {
            embeddingRouter.getConfig.mockResolvedValue({ rag_min_history_count: 50 });
            db.query.mockResolvedValue({ rows: [{ count: '25' }] });

            const result = await embeddingService.hasMinimumEmbeddings();

            expect(result).toBe(false);
        });
    });

    describe('storage preserves existing vectors on dimension mismatch', () => {
        it('returns the existing image failure envelope without schema repair or queue writes', async () => {
            db.query.mockRejectedValue(new Error('expected 2000 dimensions, not 2'));
            await expect(embeddingService.storeImageEmbedding(101,
                { embedding: [0.1, 0.2], dims: 2, provider: 'local', model: 'fixture' })).resolves.toBeNull();
            expect(db.query).toHaveBeenCalledTimes(1);
            expect(db.withTransaction).not.toHaveBeenCalled();
            expect(db.query.mock.calls[0][0]).toMatch(/UPDATE classification_embeddings/);
        });
        it('propagates the text failure without truncation or a retry', async () => {
            const error = new Error('expected 768 dimensions, not 1536');
            db.query.mockRejectedValue(error);
            await expect(embeddingService.storeEmbedding(200, {
                embedding: new Array(1536).fill(0.1), dims: 1536, provider: 'openai', model: 'fixture'
            })).rejects.toBe(error);
            expect(db.query).toHaveBeenCalledTimes(1);
            expect(db.withTransaction).not.toHaveBeenCalled();
        });
        it.each([null, { embedding: [], dims: 0 }, { embedding: [1, 2], dims: '2' },
            { embedding: [1, Infinity], dims: 2 }, { embedding: [1, 2], dims: 768 }])
        ('rejects invalid text and image results before SQL: %j', async result => {
            await expect(embeddingService.storeEmbedding(1, result)).rejects.toMatchObject({ code: 'INVALID_EMBEDDING' });
            await expect(embeddingService.storeImageEmbedding(1, result)).resolves.toBeNull();
            expect(db.query).not.toHaveBeenCalled();
            expect(db.withTransaction).not.toHaveBeenCalled();
        });
    });
});
