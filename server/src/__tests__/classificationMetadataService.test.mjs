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
import { createNamedMockModule, createLoggerModuleMock, createServiceStubs } from './helpers/mockFactory.mjs';
import { classificationMetadataFailureLogFields } from '../services/classificationMetadataFailure.mjs';
import { hasFailedRatingLookup } from '../utils/ratingLookupFailures.mjs';

const mockDatabase = { query: jest.fn() };
jest.unstable_mockModule('../config/database.mjs', () => createNamedMockModule('pool', mockDatabase));

const mockTmdbService = createServiceStubs(['getMovieDetails', 'getCertification', 'getTVDetails']);
jest.unstable_mockModule('../services/tmdb.mjs', () => createNamedMockModule('tmdbService', mockTmdbService));

const mockWebSearchEnrichmentService = createServiceStubs(['hasAvailableProvider', 'search']);
jest.unstable_mockModule(
    '../services/webSearchEnrichmentService.mjs',
    () => createNamedMockModule('webSearchEnrichmentService', mockWebSearchEnrichmentService)
);

jest.unstable_mockModule('../utils/logger.mjs', () => createLoggerModuleMock().module);

const db = mockDatabase;
const tmdbService = mockTmdbService;
const webSearchEnrichmentService = mockWebSearchEnrichmentService;
const {
    detectEventTypesFromMetadata,
    enrichWithTMDB,
    enrichWithWebSearch,
    getTavilyConfig,
    mergeMetadataForRecheck,
    mightBeAnime,
    parseOverseerrPayload,
} = await import('../services/classificationMetadataService.mjs');
const classificationMetadataService = {
    detectEventTypesFromMetadata,
    enrichWithTMDB,
    enrichWithWebSearch,
    getTavilyConfig,
    mergeMetadataForRecheck,
    mightBeAnime,
    parseOverseerrPayload,
};

// ---------------------------------------------------------------------------
// Shared TMDB response fixture
// ---------------------------------------------------------------------------
const MOVIE_DETAILS_FIXTURE = {
    title: 'The Dark Knight',
    original_title: 'The Dark Knight',
    release_date: '2008-07-18',
    overview: 'When the menace known as the Joker emerges from his mysterious past...',
    genres: [{ name: 'Action' }, { name: 'Crime' }],
    keywords: { keywords: [{ name: 'superhero' }, { name: 'gotham city' }] },
    vote_average: 9.0,
    popularity: 120.5,
    original_language: 'en',
    poster_path: '/qJ2tW6WMUDux911r6m7haRef0WH.jpg',
    backdrop_path: '/hqkIcbrOHL86UncnHIsHVcVmzue.jpg',
    belongs_to_collection: { id: 263, name: 'The Dark Knight Collection' },
    production_companies: [{ id: 1, name: 'Warner Bros.' }],
    credits: {
        cast: [
            { name: 'Christian Bale' }, { name: 'Heath Ledger' }, { name: 'Aaron Eckhart' }
        ],
        crew: [
            { job: 'Director', name: 'Christopher Nolan' },
            { job: 'Producer', name: 'Emma Thomas' }
        ]
    }
};

const TV_DETAILS_FIXTURE = {
    name: 'Breaking Bad',
    original_name: 'Breaking Bad',
    first_air_date: '2008-01-20',
    overview: 'A chemistry teacher diagnosed with cancer turns to manufacturing meth.',
    genres: [{ name: 'Drama' }, { name: 'Crime' }],
    keywords: { results: [{ name: 'drug dealer' }, { name: 'cancer' }] },
    vote_average: 9.5,
    popularity: 200.1,
    original_language: 'en',
    poster_path: '/ggFHVNu6YYI5L9pCfOacjizRGt.jpg',
    backdrop_path: null,
    belongs_to_collection: null,
    production_companies: [{ id: 2, name: 'AMC' }],
    created_by: [{ name: 'Vince Gilligan' }],
    credits: {
        cast: [{ name: 'Bryan Cranston' }, { name: 'Aaron Paul' }]
    }
};

// ---------------------------------------------------------------------------
// parseOverseerrPayload
// ---------------------------------------------------------------------------
describe('parseOverseerrPayload', () => {
    describe('Overseerr webhook format', () => {
        test('extracts tmdbId, media_type and title from nested media object', () => {
            const payload = {
                media: { tmdbId: 12345, media_type: 'movie', title: 'The Dark Knight' },
                request: { seasons: [1, 2] }
            };
            const result = classificationMetadataService.parseOverseerrPayload(payload);

            expect(result.tmdbId).toBe(12345);
            expect(result.media_type).toBe('movie');
            expect(result.title).toBe('The Dark Knight');
            expect(result.existingMetadata.requested_seasons).toEqual([1, 2]);
        });

        test('extracts tvdbId from media.tvdbId', () => {
            const payload = {
                media: { tmdbId: 99, media_type: 'tv', tvdbId: 77777 }
            };
            const result = classificationMetadataService.parseOverseerrPayload(payload);
            expect(result.existingMetadata.tvdb_id).toBe(77777);
        });

        test('extracts year from media.year', () => {
            const payload = {
                media: { tmdbId: 1, media_type: 'movie', year: 2008 }
            };
            const result = classificationMetadataService.parseOverseerrPayload(payload);
            expect(result.year).toBe(2008);
        });
    });

    describe('Plex gap analysis format', () => {
        test('extracts tmdb_id and itemId at root level', () => {
            const payload = {
                tmdb_id: 54321,
                title: 'Breaking Bad',
                media_type: 'tv',
                itemId: 'plex-item-abc',
                source_library_id: 7,
                source_library_name: 'TV Shows'
            };
            const result = classificationMetadataService.parseOverseerrPayload(payload);

            expect(result.tmdbId).toBe(54321);
            expect(result.media_type).toBe('tv');
            expect(result.title).toBe('Breaking Bad');
            expect(result.existingMetadata.itemId).toBe('plex-item-abc');
            expect(result.existingMetadata.source_library_id).toBe(7);
            expect(result.existingMetadata.source_library_name).toBe('TV Shows');
        });

        test('carries full existing metadata fields', () => {
            const payload = {
                tmdb_id: 1,
                media_type: 'movie',
                title: 'Test',
                overview: 'An overview',
                genres: ['Action'],
                keywords: ['hero'],
                content_rating: 'PG-13',
                original_language: 'en',
                retry_count: 2,
                max_retries: 3,
                retry_lineage: 'abc-123'
            };
            const { existingMetadata } = classificationMetadataService.parseOverseerrPayload(payload);

            expect(existingMetadata.overview).toBe('An overview');
            expect(existingMetadata.genres).toEqual(['Action']);
            expect(existingMetadata.keywords).toEqual(['hero']);
            expect(existingMetadata.content_rating).toBe('PG-13');
            expect(existingMetadata.original_language).toBe('en');
            expect(existingMetadata.retry_count).toBe(2);
            expect(existingMetadata.max_retries).toBe(3);
            expect(existingMetadata.retry_lineage).toBe('abc-123');
        });
    });

    describe('Legacy / manual format', () => {
        test('falls back to payload.title when no media object', () => {
            const payload = { title: 'Inception', media_type: 'movie' };
            const result = classificationMetadataService.parseOverseerrPayload(payload);
            expect(result.title).toBe('Inception');
        });

        test('falls back to "Unknown" when no title fields present', () => {
            const result = classificationMetadataService.parseOverseerrPayload({});
            expect(result.title).toBe('Unknown');
        });

        test('requires an explicit supported media_type instead of defaulting to movie', () => {
            const payload = { subject: 'New TV Request', extra: [{ name: 'TMDB', value: '99' }] };
            expect(classificationMetadataService.parseOverseerrPayload(payload).media_type).toBeNull();
        });

        test('uses extra field value as tmdbId fallback when named with tmdb', () => {
            const payload = { extra: [{ name: 'TMDB ID', value: '777' }], media_type: 'movie' };
            const result = classificationMetadataService.parseOverseerrPayload(payload);
            expect(result.tmdbId).toBe(777);
        });

        test('ignores extra fields not named with tmdb', () => {
            const payload = { extra: [{ name: 'Media ID', value: '441705' }], media_type: 'movie' };
            const result = classificationMetadataService.parseOverseerrPayload(payload);
            expect(result.tmdbId).toBeNull();
        });
    });

    describe('requested_seasons handling', () => {
        test('preserves array value directly', () => {
            const payload = { requested_seasons: [1, 2, 3], media_type: 'tv' };
            const result = classificationMetadataService.parseOverseerrPayload(payload);
            expect(result.existingMetadata.requested_seasons).toEqual([1, 2, 3]);
        });

        test('parses JSON-string value', () => {
            const payload = { requested_seasons: '[1,2]', media_type: 'tv' };
            const result = classificationMetadataService.parseOverseerrPayload(payload);
            expect(result.existingMetadata.requested_seasons).toEqual([1, 2]);
        });

        test('nullifies malformed JSON string', () => {
            const payload = { requested_seasons: 'not-json', media_type: 'tv' };
            const result = classificationMetadataService.parseOverseerrPayload(payload);
            expect(result.existingMetadata.requested_seasons).toBeNull();
        });

        test('nullifies non-array value', () => {
            const payload = { requested_seasons: 'Season 1', media_type: 'tv' };
            const result = classificationMetadataService.parseOverseerrPayload(payload);
            expect(result.existingMetadata.requested_seasons).toBeNull();
        });
    });

    describe('taskId extraction', () => {
        test('extracts taskId when present', () => {
            const payload = { taskId: 'task-abc-123', media_type: 'movie' };
            const result = classificationMetadataService.parseOverseerrPayload(payload);
            expect(result.taskId).toBe('task-abc-123');
        });

        test('returns undefined taskId when absent', () => {
            const result = classificationMetadataService.parseOverseerrPayload({ media_type: 'movie' });
            expect(result.taskId).toBeUndefined();
        });
    });

    test('include_specials defaults to false when not present', () => {
        const result = classificationMetadataService.parseOverseerrPayload({ media_type: 'tv' });
        expect(result.existingMetadata.include_specials).toBe(false);
    });

    test('include_specials is true when explicitly set', () => {
        const result = classificationMetadataService.parseOverseerrPayload({ media_type: 'tv', include_specials: true });
        expect(result.existingMetadata.include_specials).toBe(true);
    });
});

// ---------------------------------------------------------------------------
// enrichWithTMDB
// ---------------------------------------------------------------------------
describe('enrichWithTMDB', () => {
    test.each(['movie', 'tv'])('preserves a typed %s details 404 without private upstream data', async mediaType => {
        const failure = Object.assign(new Error('secret URL'), { response: { status: 404, data: 'private' } });
        tmdbService[mediaType === 'movie' ? 'getMovieDetails' : 'getTVDetails'].mockRejectedValueOnce(failure);
        await expect(classificationMetadataService.enrichWithTMDB(1, mediaType)).rejects.toMatchObject({
            message: 'Classification metadata lookup failed', reasonCode: 'task_metadata_not_found',
            observation: { httpStatus: 404, category: 'not_found' },
        });
        tmdbService[mediaType === 'movie' ? 'getMovieDetails' : 'getTVDetails'].mockRejectedValueOnce(failure);
        const wrapped = await classificationMetadataService.enrichWithTMDB(42, mediaType).catch(error => error);
        expect(classificationMetadataFailureLogFields(wrapped)).toMatchObject({
            tmdbId: 42, mediaType, operation: 'details', provider: 'tmdb', failureReference: expect.any(String),
        });
    });
    test('certification 404 does not mislabel an existing movie as missing', async () => {
        tmdbService.getMovieDetails.mockResolvedValueOnce(MOVIE_DETAILS_FIXTURE);
        tmdbService.getCertification.mockRejectedValueOnce({ response: { status: 404 } });
        await expect(classificationMetadataService.enrichWithTMDB(1, 'movie')).rejects.toMatchObject({
            reasonCode: 'task_metadata_fetch_failed',
        });
    });
    beforeEach(() => {
        jest.clearAllMocks();
    });

    describe('movie path', () => {
        test('returns shaped metadata with Director from credits.crew', async () => {
            tmdbService.getMovieDetails.mockResolvedValue(MOVIE_DETAILS_FIXTURE);
            tmdbService.getCertification.mockResolvedValue({ certification: 'PG-13', country: 'US' });

            const result = await classificationMetadataService.enrichWithTMDB(12345, 'movie');

            expect(result.tmdb_id).toBe(12345);
            expect(result.media_type).toBe('movie');
            expect(result.title).toBe('The Dark Knight');
            expect(result.original_title).toBe('The Dark Knight');
            expect(result.year).toBe('2008');
            expect(result.genres).toEqual(['Action', 'Crime']);
            expect(result.keywords).toEqual(['superhero', 'gotham city']);
            expect(result.certification).toBe('PG-13');
            expect(result.rating).toBe(9.0);
            expect(result.cast).toHaveLength(3);
            expect(result.director_name).toBe('Christopher Nolan');
            expect(result.belongs_to_collection).toEqual({ id: 263, name: 'The Dark Knight Collection' });
            expect(result.production_companies).toEqual([{ id: 1, name: 'Warner Bros.' }]);
        });

        test('carries the genre IDs and the country of the rating', async () => {
            tmdbService.getMovieDetails.mockResolvedValue({ ...MOVIE_DETAILS_FIXTURE, genres: [{ id: 28, name: 'Action' }, { id: 80, name: 'Crime' }] });
            tmdbService.getCertification.mockResolvedValue({ certification: '16', country: 'DE' });
            expect(await classificationMetadataService.enrichWithTMDB(1, 'movie')).toMatchObject({
                genres: ['Action', 'Crime'], genre_ids: [28, 80], certification: '16', certification_country: 'DE',
            });
        });

        test('names no country when TMDB has no rating', async () => {
            tmdbService.getMovieDetails.mockResolvedValue(MOVIE_DETAILS_FIXTURE);
            tmdbService.getCertification.mockResolvedValue({ certification: 'NR', country: null });
            const result = await classificationMetadataService.enrichWithTMDB(1, 'movie');
            expect(result.certification).toBe('NR');
            expect(result).not.toHaveProperty('certification_country');
            expect(hasFailedRatingLookup(result)).toBe(false);
        });

        test('a failed rating lookup leaves the same metadata and can still be told apart', async () => {
            tmdbService.getMovieDetails.mockResolvedValue(MOVIE_DETAILS_FIXTURE);
            tmdbService.getCertification.mockResolvedValueOnce({ certification: 'NR', country: null });
            const unrated = await classificationMetadataService.enrichWithTMDB(1, 'movie');
            tmdbService.getCertification.mockResolvedValueOnce({ certification: 'NR', country: null, failed: true });
            const failed = await classificationMetadataService.enrichWithTMDB(1, 'movie');
            expect(failed).toStrictEqual(unrated);
            expect(JSON.stringify(failed)).toBe(JSON.stringify(unrated));
            expect(hasFailedRatingLookup(failed)).toBe(true);
        });
        test('returns null director_name when no Director credit present', async () => {
            const fixture = {
                ...MOVIE_DETAILS_FIXTURE,
                credits: {
                    cast: [],
                    crew: [{ job: 'Producer', name: 'Emma Thomas' }]
                }
            };
            tmdbService.getMovieDetails.mockResolvedValue(fixture);
            tmdbService.getCertification.mockResolvedValue({ certification: 'R', country: 'US' });

            const result = await classificationMetadataService.enrichWithTMDB(1, 'movie');
            expect(result.director_name).toBeNull();
        });

        test('handles keywords in .results format', async () => {
            const fixture = {
                ...MOVIE_DETAILS_FIXTURE,
                keywords: { results: [{ name: 'heist' }, { name: 'thriller' }] }
            };
            tmdbService.getMovieDetails.mockResolvedValue(fixture);
            tmdbService.getCertification.mockResolvedValue({ certification: 'R', country: 'US' });

            const result = await classificationMetadataService.enrichWithTMDB(1, 'movie');
            expect(result.keywords).toEqual(['heist', 'thriller']);
        });

        test('defaults to empty array when no keywords object', async () => {
            const fixture = { ...MOVIE_DETAILS_FIXTURE, keywords: null };
            tmdbService.getMovieDetails.mockResolvedValue(fixture);
            tmdbService.getCertification.mockResolvedValue({ certification: 'NR', country: null });

            const result = await classificationMetadataService.enrichWithTMDB(1, 'movie');
            expect(result.keywords).toEqual([]);
        });

        test('truncates cast to 10 entries', async () => {
            const fixture = {
                ...MOVIE_DETAILS_FIXTURE,
                credits: {
                    cast: Array.from({ length: 20 }, (_, i) => ({ name: `Actor ${i}` })),
                    crew: []
                }
            };
            tmdbService.getMovieDetails.mockResolvedValue(fixture);
            tmdbService.getCertification.mockResolvedValue({ certification: 'PG', country: 'US' });

            const result = await classificationMetadataService.enrichWithTMDB(1, 'movie');
            expect(result.cast).toHaveLength(10);
        });

        test('sets belongs_to_collection to null when absent', async () => {
            const fixture = { ...MOVIE_DETAILS_FIXTURE, belongs_to_collection: undefined };
            tmdbService.getMovieDetails.mockResolvedValue(fixture);
            tmdbService.getCertification.mockResolvedValue({ certification: 'PG', country: 'US' });

            const result = await classificationMetadataService.enrichWithTMDB(1, 'movie');
            expect(result.belongs_to_collection).toBeNull();
        });
    });

    describe('TV path', () => {
        test('returns shaped metadata using name/first_air_date and created_by showrunner', async () => {
            tmdbService.getTVDetails.mockResolvedValue(TV_DETAILS_FIXTURE);
            tmdbService.getCertification.mockResolvedValue({ certification: 'TV-MA', country: 'US' });

            const result = await classificationMetadataService.enrichWithTMDB(99, 'tv');

            expect(result.title).toBe('Breaking Bad');
            expect(result.original_title).toBe('Breaking Bad');
            expect(result.year).toBe('2008');
            expect(result.director_name).toBe('Vince Gilligan');
            expect(result.keywords).toEqual(['drug dealer', 'cancer']);
            expect(result.certification).toBe('TV-MA');
        });

        test('returns null director_name when created_by is empty', async () => {
            const fixture = { ...TV_DETAILS_FIXTURE, created_by: [] };
            tmdbService.getTVDetails.mockResolvedValue(fixture);
            tmdbService.getCertification.mockResolvedValue({ certification: 'TV-14', country: 'US' });

            const result = await classificationMetadataService.enrichWithTMDB(99, 'tv');
            expect(result.director_name).toBeNull();
        });

        test('returns null director_name when created_by is absent', async () => {
            const fixture = { ...TV_DETAILS_FIXTURE };
            delete fixture.created_by;
            tmdbService.getTVDetails.mockResolvedValue(fixture);
            tmdbService.getCertification.mockResolvedValue({ certification: 'TV-14', country: 'US' });

            const result = await classificationMetadataService.enrichWithTMDB(99, 'tv');
            expect(result.director_name).toBeNull();
        });
    });

    describe('error handling', () => {
        test('wraps TMDB service error with descriptive message', async () => {
            tmdbService.getMovieDetails.mockRejectedValue(new Error('TMDB API 503'));

            await expect(
                classificationMetadataService.enrichWithTMDB(1, 'movie')
            ).rejects.toThrow('Classification metadata lookup failed');
        });
    });
});

// ---------------------------------------------------------------------------
// mightBeAnime
// ---------------------------------------------------------------------------
describe('mightBeAnime', () => {
    test('returns true for anime keyword', () => {
        expect(classificationMetadataService.mightBeAnime({
            keywords: ['anime'], genres: []
        })).toBe(true);
    });

    test('needs animation beside a Japanese original language', () => {
        const japanese = { keywords: [], original_language: 'ja' };
        expect(classificationMetadataService.mightBeAnime({ ...japanese, genres: ['Animation'] })).toBe(true);
        expect(classificationMetadataService.mightBeAnime({ ...japanese, genre_ids: [16] })).toBe(true);
        expect(classificationMetadataService.mightBeAnime({ ...japanese, genres: ['Drama'] })).toBe(false);
    });

    test('accepts supporting evidence', () => {
        expect(classificationMetadataService.mightBeAnime({
            genre_ids: [16], overview: 'Adapted from the manga of the same name.'
        })).toBe(true);
    });

    test('returns true for anime genre', () => {
        expect(classificationMetadataService.mightBeAnime({
            keywords: [], genres: ['Anime']
        })).toBe(true);
    });

    test.each(['shounen', 'shoujo', 'seinen', 'josei', 'isekai'])(
        'returns true for sub-genre keyword "%s" of an animated title only',
        (keyword) => {
            expect(classificationMetadataService.mightBeAnime({ keywords: [keyword], genres: ['Animation'] })).toBe(true);
            expect(classificationMetadataService.mightBeAnime({ keywords: [keyword], genres: ['Drama'] })).toBe(false);
        }
    );

    test('returns false for non-anime metadata', () => {
        expect(classificationMetadataService.mightBeAnime({
            keywords: ['superhero', 'action'],
            genres: ['Action', 'Adventure'],
            original_language: 'en'
        })).toBe(false);
    });

    test('handles missing keywords/genres gracefully', () => {
        expect(classificationMetadataService.mightBeAnime({})).toBe(false);
        expect(classificationMetadataService.mightBeAnime({ keywords: null, genres: null })).toBe(false);
    });
});

// ---------------------------------------------------------------------------
// detectEventTypesFromMetadata
// ---------------------------------------------------------------------------
describe('detectEventTypesFromMetadata', () => {
    test.each([
        ['holiday', { title: 'A Christmas Story', keywords: [], genres: [] }],
        ['holiday', { title: 'Normal Movie', keywords: ['xmas'], genres: [] }],
        ['holiday', { title: 'Normal Movie', keywords: [], genres: [], overview: 'A Halloween night' }],
        ['sports', { title: 'Super Bowl LVII', keywords: [], genres: [] }],
        ['sports', { title: 'Normal', keywords: ['nfl'], genres: [] }],
        ['ppv', { title: 'UFC 300', keywords: [], genres: [] }],
        ['ppv', { title: 'Normal', keywords: ['boxing'], genres: [] }],
        ['concert', { title: 'Granite Choir: Live in Concert', keywords: [], genres: ['Music'] }],
        ['concert', { title: 'Normal', keywords: ['concert film'], genres: [] }],
        ['standup', { title: 'Comedy Special', keywords: [], genres: [] }],
        ['standup', { title: 'Normal', keywords: ['stand-up'], genres: [] }],
        ['awards', { title: 'The Oscars 2025', keywords: [], genres: [] }],
        ['awards', { title: 'Normal', keywords: ['emmys'], genres: [] }],
    ])('detects "%s" event type', (expectedType, metadata) => {
        const result = classificationMetadataService.detectEventTypesFromMetadata(metadata);
        expect(result).toContain(expectedType);
    });

    test.each([
        ['a tour that is no concert', { title: 'The Long Detour', overview: 'A tour of the coast.', genres: ['Drama'] }],
        ['a term inside another word', { title: 'Knockouts', overview: 'She improvises with her Emmysson cousins at Easterly.', keywords: ['mmap'] }, ['ppv']],
    ])('does not read %s as an event', (_case, metadata, expected = []) => {
        expect(classificationMetadataService.detectEventTypesFromMetadata(metadata)).toEqual(expected);
    });

    test('returns empty array for non-event metadata', () => {
        const result = classificationMetadataService.detectEventTypesFromMetadata({
            title: 'The Dark Knight',
            overview: 'A superhero crime thriller.',
            keywords: ['superhero'],
            genres: ['Action']
        });
        expect(result).toEqual([]);
    });

    test('can match multiple event types simultaneously', () => {
        const result = classificationMetadataService.detectEventTypesFromMetadata({
            title: 'Christmas Comedy Special',
            keywords: ['comedian'],
            genres: [],
            overview: ''
        });
        expect(result).toContain('holiday');
        expect(result).toContain('standup');
    });

    test('handles missing keywords/genres/overview gracefully', () => {
        const result = classificationMetadataService.detectEventTypesFromMetadata({ title: 'Test' });
        expect(Array.isArray(result)).toBe(true);
    });
});

// ---------------------------------------------------------------------------
// enrichWithWebSearch
// ---------------------------------------------------------------------------
describe('enrichWithWebSearch', () => {
    const baseMetadata = {
        title: 'The Dark Knight',
        year: '2008',
        media_type: 'movie',
        keywords: ['superhero'],
        genres: ['Action'],
        original_language: 'en'
    };

    beforeEach(() => {
        db.query.mockReset();
        webSearchEnrichmentService.hasAvailableProvider.mockReset().mockResolvedValue(false);
        webSearchEnrichmentService.search.mockReset();
        db.query.mockResolvedValue({ rows: [] });
    });

    test('returns null when no router-backed provider is available', async () => {
        const result = await classificationMetadataService.enrichWithWebSearch(baseMetadata);
        expect(result).toBeNull();
    });

    test('returns router-normalized IMDb and advisory evidence for non-anime metadata', async () => {
        webSearchEnrichmentService.hasAvailableProvider.mockResolvedValue(true);
        webSearchEnrichmentService.search
            .mockResolvedValueOnce({
                response: {
                    provider: 'brave',
                    answer: 'IMDb evidence',
                    results: [{ url: 'https://www.imdb.com/title/tt0468569/', snippet: '9.0/10', title: 'The Dark Knight' }],
                },
            })
            .mockResolvedValueOnce({
                response: {
                    provider: 'brave',
                    answer: 'Mild violence',
                    results: [{ url: 'https://www.imdb.com/title/tt0468569/parentalguide', snippet: 'Parents guide', title: 'Parents guide' }],
                },
            });

        const result = await classificationMetadataService.enrichWithWebSearch(baseMetadata);

        expect(result).toEqual(expect.objectContaining({
            imdb: expect.objectContaining({ provider: 'brave', answer: 'IMDb evidence' }),
            advisory: expect.objectContaining({ provider: 'brave', answer: 'Mild violence' }),
        }));
        expect(webSearchEnrichmentService.search).toHaveBeenCalledTimes(2);
        expect(webSearchEnrichmentService.search).toHaveBeenNthCalledWith(
            1,
            expect.objectContaining({ purpose: 'metadata_enrichment' }),
            expect.any(Object)
        );
    });

    test('includes anime field when metadata signals anime', async () => {
        webSearchEnrichmentService.hasAvailableProvider.mockResolvedValue(true);
        const animeMetadata = { ...baseMetadata, original_language: 'ja', keywords: ['anime'], genres: [] };
        webSearchEnrichmentService.search
            .mockResolvedValueOnce({ response: { provider: 'serper', results: [] } })
            .mockResolvedValueOnce({ response: { provider: 'serper', results: [] } })
            .mockResolvedValueOnce({
                response: {
                    provider: 'serper',
                    answer: 'MyAnimeList evidence',
                    results: [{ url: 'https://myanimelist.net/anime/20', snippet: 'Anime record', title: 'Anime record' }],
                },
            });

        const result = await classificationMetadataService.enrichWithWebSearch(animeMetadata);

        expect(result).toEqual(expect.objectContaining({
            imdb: expect.objectContaining({ provider: 'serper' }),
            advisory: expect.objectContaining({ provider: 'serper' }),
            anime: expect.objectContaining({ answer: 'MyAnimeList evidence' }),
        }));
        expect(webSearchEnrichmentService.search).toHaveBeenLastCalledWith(
            expect.objectContaining({ purpose: 'anime' }),
            expect.any(Object)
        );
    });

    test('returns null when all routed searches fail', async () => {
        webSearchEnrichmentService.hasAvailableProvider.mockResolvedValue(true);
        webSearchEnrichmentService.search.mockRejectedValue(new Error('provider unavailable'));

        const result = await classificationMetadataService.enrichWithWebSearch(baseMetadata);
        expect(result).toBeNull();
    });

    test('uses bounded provider-neutral requests rather than Tavily options', async () => {
        webSearchEnrichmentService.hasAvailableProvider.mockResolvedValue(true);
        webSearchEnrichmentService.search.mockResolvedValue({ response: { provider: 'tavily', results: [] } });

        await classificationMetadataService.enrichWithWebSearch(baseMetadata);

        expect(webSearchEnrichmentService.search).toHaveBeenNthCalledWith(
            1,
            expect.objectContaining({
                purpose: 'metadata_enrichment',
                options: expect.objectContaining({ maxResults: 3, domains: ['imdb.com'] }),
            }),
            expect.any(Object)
        );
    });
});

// ---------------------------------------------------------------------------
// getTavilyConfig
// ---------------------------------------------------------------------------
describe('getTavilyConfig', () => {
    beforeEach(() => {
        db.query.mockReset();
        db.query.mockResolvedValue({ rows: [] });
    });

    test('returns the first active config row', async () => {
        const row = { id: 1, is_active: true, api_key: 'key123' };
        db.query.mockResolvedValue({ rows: [row] });

        const result = await classificationMetadataService.getTavilyConfig();
        expect(result).toEqual(row);
        expect(db.query).toHaveBeenCalledWith(
            'SELECT * FROM tavily_config WHERE is_active = true ORDER BY id DESC LIMIT 1'
        );
    });

    test('returns null when no active config exists', async () => {
        // default beforeEach already returns empty rows
        const result = await classificationMetadataService.getTavilyConfig();
        expect(result).toBeNull();
    });
});

// ---------------------------------------------------------------------------
// mergeMetadataForRecheck — focused edge cases
// (core behavior is already covered in classification.test.js)
// ---------------------------------------------------------------------------
describe('mergeMetadataForRecheck', () => {
    test('returns copy of original when enrichedMetadata is null', () => {
        const original = { title: 'Test', genres: ['Drama'] };
        const result = classificationMetadataService.mergeMetadataForRecheck(original, null);
        expect(result).toEqual(original);
        expect(result).not.toBe(original); // must be a copy
    });

    test('returns copy of original when enrichedMetadata is undefined', () => {
        const original = { title: 'Test', genres: ['Drama'] };
        const result = classificationMetadataService.mergeMetadataForRecheck(original, undefined);
        expect(result).toEqual(original);
    });

    test('replaces empty genres with enriched genres', () => {
        const result = classificationMetadataService.mergeMetadataForRecheck(
            { genres: [] },
            { genres: ['Action', 'Drama'] }
        );
        expect(result.genres).toEqual(['Action', 'Drama']);
    });

    test('keeps existing genres when enriched list is shorter', () => {
        const result = classificationMetadataService.mergeMetadataForRecheck(
            { genres: ['Action', 'Drama', 'Thriller'] },
            { genres: ['Action'] }
        );
        expect(result.genres).toEqual(['Action', 'Drama', 'Thriller']);
    });

    test('does not replace genres when enriched is empty', () => {
        const result = classificationMetadataService.mergeMetadataForRecheck(
            { genres: ['Drama'] },
            { genres: [] }
        );
        expect(result.genres).toEqual(['Drama']);
    });

    test('replaces short overview with longer richer one', () => {
        const result = classificationMetadataService.mergeMetadataForRecheck(
            { overview: 'Short.' },
            { overview: 'A much longer, richer authoritative overview that adds significant context for classification.' }
        );
        expect(result.overview).toContain('authoritative');
    });

    test('does not replace overview if incoming is only slightly longer (< 20 chars more) and existing is long', () => {
        const existing = 'An overview that is definitely long enough to qualify as sufficient context for classification purposes.';
        const incoming = existing + ' One extra bit.'; // 15 chars more — below the 20-char threshold

        const result = classificationMetadataService.mergeMetadataForRecheck(
            { overview: existing },
            { overview: incoming }
        );
        expect(result.overview).toBe(existing);
    });

    test('does not replace overview with empty string', () => {
        const result = classificationMetadataService.mergeMetadataForRecheck(
            { overview: 'Existing overview.' },
            { overview: '' }
        );
        expect(result.overview).toBe('Existing overview.');
    });

    test('replaces belongs_to_collection with longer-named version', () => {
        const result = classificationMetadataService.mergeMetadataForRecheck(
            { belongs_to_collection: { name: 'TDK' } },
            { belongs_to_collection: { name: 'The Dark Knight Collection' } }
        );
        expect(result.belongs_to_collection.name).toBe('The Dark Knight Collection');
    });

    test('does not replace belongs_to_collection with shorter-named version', () => {
        const result = classificationMetadataService.mergeMetadataForRecheck(
            { belongs_to_collection: { name: 'The Dark Knight Collection' } },
            { belongs_to_collection: { name: 'TDK' } }
        );
        expect(result.belongs_to_collection.name).toBe('The Dark Knight Collection');
    });

    test('preserves all non-merged fields from original', () => {
        const result = classificationMetadataService.mergeMetadataForRecheck(
            { title: 'Test', tmdb_id: 42, year: '2020', custom_field: 'keep' },
            { genres: ['Drama'] }
        );
        expect(result.title).toBe('Test');
        expect(result.tmdb_id).toBe(42);
        expect(result.year).toBe('2020');
        expect(result.custom_field).toBe('keep');
    });
});
