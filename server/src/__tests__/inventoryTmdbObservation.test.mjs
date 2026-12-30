/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { jest, expect, test } from '@jest/globals';
import { normalizeOriginalLanguage, buildInventoryTmdbObservation, readInventoryTmdbObservation, inventoryTmdbObservationDue } from '../services/inventoryTmdbObservation.mjs';
import { QueueInventoryTmdbEnrichmentService } from '../services/queueInventoryTmdbEnrichmentService.mjs';
import { QueueRefillService } from '../services/queueRefillService.mjs';
import { buildLibraryProfileObservation } from '../services/libraryProfileObservation.mjs';

const now = Date.parse('2026-09-05T12:00:00Z');
const details = (type = 'movie') => ({ id: 7, original_language: 'JA', production_companies: [], keywords: { [type === 'movie' ? 'keywords' : 'results']: [{ name: ' space ' }, { name: 'space' }] } });
const record = () => buildInventoryTmdbObservation(details(), 7, 'movie', new Date(now).toISOString());
const payload = () => ({ tmdb_id: 7, media: { media_type: 'movie' } });

test.each([[null, null], [undefined, null], ['', null], ['unknown', null], ['en_US', null], ['en--US', null],
    ['und', null], ['zxx', null], ['mul', null], [' English ', null], [false, null], ['x'.repeat(200), null],
    ['EN-us', 'en-us'], ['zh-Hant', 'zh-hant'], ['ast', 'ast'], ['ja', 'ja']])('normalizes supplied language %j without guessing', (input, expected) => {
    expect(normalizeOriginalLanguage(input)).toBe(expected);
});
test.each(['movie', 'tv'])('accepts only the %s keyword envelope and records provenance', type => {
    expect(buildInventoryTmdbObservation(details(type), 7, type, 'time')).toEqual({ version: 1, tmdb_id: 7, media_type: type,
        keywords: ['space'], original_language: 'ja', production_companies: [], fetched_at: 'time' });
});
test.each([null, {}, { ...details(), id: 8 }, { ...details(), id: '7' }, { ...details(), media_type: 'tv' },
    { ...details(), keywords: { results: [] } }, { ...details(), keywords: { id: 8, keywords: [] } },
    { ...details(), keywords: { keywords: ['space'] } }, { ...details(), keywords: { keywords: [{ name: 'x'.repeat(161) }] } },
    { ...details(), keywords: { keywords: Array(501).fill({ name: 'space' }) } }])('rejects mismatched or malformed provider observation', value => {
    expect(buildInventoryTmdbObservation(value, 7, 'movie', 'time')).toBeNull();
});
test('valid empty keywords and unknown original language are cached without inventing coverage', () => {
    const observation = buildInventoryTmdbObservation({ id: 7, keywords: { keywords: [] } }, 7, 'movie', 'time');
    expect(observation).toMatchObject({ keywords: [], original_language: null });
    const item = { tmdb_id: 7, media_type: 'movie', metadata: { inventory_tmdb: observation } };
    expect(buildLibraryProfileObservation([item]).traits.language.observedCount).toBe(0);
    expect(inventoryTmdbObservationDue({ ...payload(), inventory_tmdb: observation, inventory_tmdb_fetched_at: new Date(now) }, 7, now)).toBe(false);
});
test.each([{ tmdb_id: 8 }, { media_type: 'tv' }, { tmdb_id: null }])('identity changes invalidate previously stored traits', changes => {
    expect(readInventoryTmdbObservation({ tmdb_id: 7, media_type: 'movie', metadata: { inventory_tmdb: record() }, ...changes })).toBeNull();
});
test.each([{ keywords: [null] }, { keywords: [42] }, { keywords: [' space '] }, { keywords: 'space' },
    { original_language: undefined }, { original_language: 'unknown' }, { version: 2 }, { tmdb_id: '7' }])('rejects malformed stored records', changes => {
    expect(readInventoryTmdbObservation({ tmdb_id: 7, media_type: 'movie', metadata: { inventory_tmdb: { ...record(), ...changes } } })).toBeNull();
});
test('source tags and legacy default language never masquerade as attributable traits', () => {
    const item = { tmdb_id: 7, media_type: 'movie', tags: ['local tag'], metadata: { original_language: 'en', tmdb: { keywords: ['legacy'], original_language: 'en' } } };
    const result = buildLibraryProfileObservation([item]);
    expect(result.traits.keywords.observedCount).toBe(0);
    expect(result.traits.language.observedCount).toBe(0);
    expect(new QueueRefillService().buildMetadataEnrichmentPayload(item)).toMatchObject({ tags: ['local tag'], keywords: [], original_language: null });
});
test('refill carries provider traits and marks observation-only backfill', () => {
    expect(new QueueRefillService().buildMetadataEnrichmentPayload({ tmdb_id: 7, media_type: 'movie',
        needs_standard_enrichment: false, tags: ['local'], metadata: { inventory_tmdb: record() } })).toMatchObject({
        inventory_tmdb_only: true, keywords: ['space'], tags: ['local'], original_language: 'ja',
    });
});
const stored = changes => ({ tmdb_id: 7, media_type: 'movie', metadata: { inventory_tmdb: { ...record(), ...changes } } });
test('genre IDs are stored with the other traits and travel with the item', () => {
    const observation = buildInventoryTmdbObservation({ ...details(), genres: [{ id: 27, name: 'Horror' }, { id: 27, name: 'Horror' },
        { id: 18, name: 'Drama' }] }, 7, 'movie', 'time');
    expect(observation).toMatchObject({ version: 1, genre_ids: [27, 18] });
    expect(readInventoryTmdbObservation(stored(observation))).toEqual({ keywords: ['space'], original_language: 'ja', genre_ids: [27, 18] });
    expect(new QueueRefillService().buildMetadataEnrichmentPayload(stored(observation))).toMatchObject({ genre_ids: [27, 18] });
});
test('a title without genres is stored as such, not as unread', () => {
    expect(buildInventoryTmdbObservation({ ...details(), genres: [] }, 7, 'movie', 'time')).toMatchObject({ genre_ids: [] });
});
test.each([[undefined], ['Horror'], [[{ name: 'Horror' }]], [[{ id: '27' }]]])('unusable provider genres %j do not cost the rest of the observation', genres => {
    const observation = buildInventoryTmdbObservation({ ...details(), genres }, 7, 'movie', 'time');
    expect(observation).toMatchObject({ keywords: ['space'] });
    expect(observation).not.toHaveProperty('genre_ids');
});
test('an observation saved before genre IDs existed stays readable and is not fetched early', () => {
    expect(readInventoryTmdbObservation(stored())).toEqual({ keywords: ['space'], original_language: 'ja' });
    expect(readInventoryTmdbObservation(stored({ genre_ids: 'Horror' }))).toEqual({ keywords: ['space'], original_language: 'ja' });
    expect(new QueueRefillService().buildMetadataEnrichmentPayload(stored())).not.toHaveProperty('genre_ids');
    const saved = days => ({ ...payload(), inventory_tmdb: { ...record(), production_companies: [] },
        inventory_tmdb_fetched_at: new Date(now - days * 86400000) });
    for (const days of [0, 1, 29]) expect(inventoryTmdbObservationDue(saved(days), 7, now, { requireCompanies: true })).toBe(false);
    expect(inventoryTmdbObservationDue(saved(30), 7, now)).toBe(true);
});test('cache freshness and retry cooldown are independent', () => {
    const stale = { ...payload(), inventory_tmdb: record(), inventory_tmdb_fetched_at: new Date(now - 31 * 86400000) };
    expect(inventoryTmdbObservationDue(stale, 7, now)).toBe(true);
    expect(inventoryTmdbObservationDue({ ...stale, inventory_tmdb_attempted_at: new Date(now - 3600000) }, 7, now)).toBe(false);
    expect(inventoryTmdbObservationDue({ ...stale, inventory_tmdb_attempted_at: new Date(now - 6 * 3600000) }, 7, now)).toBe(true);
});

test.each([undefined, null, 'invalid', 123, new Date(now + 1).toISOString(),
    new Date(now - 30 * 86400000).toISOString()])('company backfill repairs unusable provenance without a tight loop: %j', fetched_at => {
    const input = { ...payload(), inventory_tmdb: { ...record(), fetched_at }, inventory_tmdb_fetched_at: new Date(now) };
    expect(inventoryTmdbObservationDue(input, 7, now)).toBe(false);
    expect(inventoryTmdbObservationDue(input, 7, now, { requireCompanies: true })).toBe(true);
    expect(inventoryTmdbObservationDue({ ...input, inventory_tmdb_attempted_at: new Date(now - 3600000) },
        7, now, { requireCompanies: true })).toBe(false);
});

test.each([undefined, [{ name: '' }], 'invalid'])('legacy or malformed company sets remain eligible for bounded backfill: %j', production_companies => {
    const input = { ...payload(), inventory_tmdb: { ...record(), production_companies }, inventory_tmdb_fetched_at: new Date(now) };
    expect(inventoryTmdbObservationDue(input, 7, now, { requireCompanies: true })).toBe(true);
    expect(readInventoryTmdbObservation({ tmdb_id: 7, media_type: 'movie', metadata: { inventory_tmdb: input.inventory_tmdb } }))
        .toEqual({ keywords: ['space'], original_language: 'ja' });
});

test.each([
    ['no list', undefined], ['null', null], ['an unusable name', [{ id: 1, name: ' ' }]], ['one number for two names', [{ id: 1, name: 'A' }, { id: 1, name: 'B' }]],
    ['too many companies', Array.from({ length: 33 }, (_, n) => ({ id: n + 1, name: `Company ${n}` }))],
])('an answer without a usable company list counts as asked until its ordinary refresh: %s', (_name, production_companies) => {
    const observation = buildInventoryTmdbObservation({ ...details(), production_companies }, 7, 'movie', new Date(now).toISOString());
    expect(observation).toMatchObject({ keywords: ['space'], production_companies: null });
    const after = days => inventoryTmdbObservationDue({ ...payload(), inventory_tmdb: observation, inventory_tmdb_fetched_at: new Date(now),
        inventory_tmdb_attempted_at: new Date(now) }, 7, now + days * 86400000, { requireCompanies: true });
    expect([0.25, 1, 29.9].map(after)).toEqual([false, false, false]);
    expect(after(30)).toBe(true);
});

test('a company that TMDB lists under two numbers does not cost the title its companies', () => {
    const production_companies = [{ id: 158526, name: 'Synthetic Studio' }, { id: 6125, name: 'Synthetic Studio' }, { id: 3, name: 'Partner' }];
    expect(buildInventoryTmdbObservation({ ...details(), production_companies }, 7, 'movie', 'time').production_companies)
        .toEqual([{ id: 6125, name: 'Synthetic Studio' }, { id: 3, name: 'Partner' }]);
});

test('a fresh valid empty company set is complete and does not fetch repeatedly', () => {
    expect(inventoryTmdbObservationDue({ ...payload(), inventory_tmdb: record(), inventory_tmdb_fetched_at: new Date(now) },
        7, now, { requireCompanies: true })).toBe(false);
});
test.each(['movie', 'tv'])('fetches the existing typed %s detail method with no additional keyword request', async type => {
    const provider = { getApiKey: jest.fn().mockResolvedValue('fixture'), getMovieDetails: jest.fn().mockResolvedValue(details()), getTVDetails: jest.fn().mockResolvedValue(details('tv')) };
    const data = {};
    expect(await new QueueInventoryTmdbEnrichmentService({ tmdbService: provider, now: () => now }).enrich({ media: { media_type: type } }, data, 7)).toBe(true);
    expect(data.inventory_tmdb.media_type).toBe(type);
    expect(provider[type === 'movie' ? 'getMovieDetails' : 'getTVDetails']).toHaveBeenCalledWith(7);
    expect(provider[type === 'movie' ? 'getTVDetails' : 'getMovieDetails']).not.toHaveBeenCalled();
});
test('fresh stored observation avoids provider calls', async () => {
    const provider = { getApiKey: jest.fn() };
    expect(await new QueueInventoryTmdbEnrichmentService({ tmdbService: provider, now: () => now }).enrich({ ...payload(),
        inventory_tmdb: record(), inventory_tmdb_fetched_at: new Date(now) }, {}, 7)).toBe(false);
    expect(provider.getApiKey).not.toHaveBeenCalled();
});
test('a source conflict prevents direct inventory TMDb enrichment', async () => {
    const provider = { getApiKey: jest.fn(), getMovieDetails: jest.fn() };
    const logger = { debug: jest.fn() };
    const service = new QueueInventoryTmdbEnrichmentService({ logger, tmdbService: provider });
    expect(await service.enrich({ ...payload(), source_conflict_blocks_authority: true }, {}, 7)).toBe(false);
    expect(provider.getApiKey).not.toHaveBeenCalled();
    expect(provider.getMovieDetails).not.toHaveBeenCalled();
    expect(logger.debug).toHaveBeenCalledWith('Inventory TMDb observation skipped', {
        reason: 'current_source_identity_conflict',
    });
});
test('unconfigured provider does not claim an attempt', async () => {
    expect(await new QueueInventoryTmdbEnrichmentService({ tmdbService: { getApiKey: async () => null } }).enrich(payload(), {}, 7)).toBe(false);
});
test.each([new Error('private credential'), null])('provider failure or invalid response preserves prior data and logs only a reason', async failure => {
    const logger = { warn: jest.fn() };
    const service = new QueueInventoryTmdbEnrichmentService({ logger, tmdbService: { getApiKey: async () => 'fixture',
        getMovieDetails: async () => { if (failure) throw failure; return null; } } });
    const data = { other: true };
    expect(await service.enrich(payload(), data, 7)).toBe(true);
    expect(data).toEqual({ other: true });
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('private');
});
