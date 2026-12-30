/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { jest, test, expect } from '@jest/globals';
import { QueueRefillService, REFILL_QUEUE_BATCH_LIMIT } from '../services/queueRefillService.mjs';
import { readRefillCandidatePage } from '../services/queueRefillCandidates.mjs';
import { INVENTORY_TMDB_CURRENT_SQL } from '../services/queueInventoryTmdbRefill.mjs';
import { inventoryObservationValidityCases } from './helpers/inventoryObservationValidityCases.mjs';

const now = new Date('2026-09-05T12:00:00Z');
const row = (record, overrides = {}) => ({ id: 1, through_id: 6000, scan_count: 1, scan_after_id: 1, media_type: 'movie', tmdb_id: 7,
    needs_standard_enrichment: false, metadata: { inventory_tmdb: record == null ? record :
        { production_companies: [], fetched_at: now.toISOString(), ...record } },
    inventory_tmdb_checked_at: now, inventory_tmdb_fetched_at: now,
    inventory_tmdb_attempted_at: new Date(now.getTime() - 7 * 3600000), ...overrides });
const logger = () => ({ debug: jest.fn(), info: jest.fn(), error: jest.fn() });

test.each(inventoryObservationValidityCases)('fresh $name has explicit reusable=$reusable', async ({ record, reusable }) => {
    const item = row(record);
    const page = await readRefillCandidatePage({ query: jest.fn().mockResolvedValue({ rows: [item] }) }, null);
    expect(page.rows).toEqual(reusable ? [] : [item]);
});

test.each([
    ['fresh', 0, 7, false], ['expiry boundary', 30, 7, true], ['future fetch', -1, 7, true],
    ['retry boundary', 31, 6, true], ['backoff', 31, 5, false],
    ['future attempt', 31, -1, false],
])('%s uses the database clock and existing boundaries', async (_name, days, hours, due) => {
    const item = row(inventoryObservationValidityCases[0].record, {
        inventory_tmdb_fetched_at: new Date(now.getTime() - days * 86400000),
        inventory_tmdb_attempted_at: new Date(now.getTime() - hours * 3600000),
    });
    const page = await readRefillCandidatePage({ query: jest.fn().mockResolvedValue({ rows: [item] }) });
    expect(page.rows).toHaveLength(due ? 1 : 0);
});

test('a full fresh page advances progress; a short page wraps the next call', async () => {
    const fresh = Array.from({ length: REFILL_QUEUE_BATCH_LIMIT }, (_, n) => row(inventoryObservationValidityCases[1].record, {
        id: n + 1, scan_count: REFILL_QUEUE_BATCH_LIMIT, scan_after_id: REFILL_QUEUE_BATCH_LIMIT,
    }));
    const broken = row(null, { id: 5001, scan_count: 1000, scan_after_id: 6000 });
    const exhausted = { id: null, through_id: 6000, scan_count: 0, scan_after_id: null };
    const query = jest.fn().mockResolvedValueOnce({ rows: fresh }).mockResolvedValueOnce({ rows: [broken] }).mockResolvedValueOnce({ rows: [exhausted] });
    const service = new QueueRefillService({ db: { query } });
    expect(await service.selectRefillCandidates()).toEqual([]);
    expect(await service.selectRefillCandidates()).toEqual([broken]);
    expect(await service.selectRefillCandidates()).toEqual([]);
    expect(query.mock.calls.map(call => call[1])).toEqual([[6, 0, null, 30], [6, 5000, 6000, 30], [6, 0, null, 30]]);
});

test('a round after a start and one every six hours read titles whose record looks current', async () => {
    const more = { id: null, through_id: 6000, scan_count: REFILL_QUEUE_BATCH_LIMIT, scan_after_id: REFILL_QUEUE_BATCH_LIMIT };
    const last = { id: null, through_id: 6000, scan_count: 1000, scan_after_id: 6000 };
    const query = jest.fn().mockResolvedValueOnce({ rows: [more] }).mockRejectedValueOnce(new Error('offline'))
        .mockResolvedValueOnce({ rows: [last] }).mockResolvedValueOnce({ rows: [more] }).mockResolvedValueOnce({ rows: [last] })
        .mockResolvedValue({ rows: [last] });
    let clock = now.getTime();
    const service = new QueueRefillService({ db: { query }, now: () => clock });
    const skips = () => query.mock.calls.map(([sql]) => sql.includes(INVENTORY_TMDB_CURRENT_SQL));
    await service.selectRefillCandidates();
    await expect(service.selectRefillCandidates()).rejects.toThrow('offline');
    for (let page = 0; page < 4; page++) await service.selectRefillCandidates();
    // Two pages and a failed read belong to the first round.
    expect(skips()).toEqual([false, false, false, true, true, true]);
    expect(query.mock.calls.map(call => call[1])).toEqual([[6, 0, null, 30], [6, 5000, 6000, 30], [6, 5000, 6000, 30],
        [6, 0, null, 30], [6, 5000, 6000, 30], [6, 0, null, 30]]);
    for (const hours of [5.9, 0.2, 0.2]) { clock += hours * 3600000; await service.selectRefillCandidates(); }
    expect(skips().slice(6)).toEqual([true, false, true]);
});

test('a full round whose work could not be queued is repeated', async () => {
    const query = jest.fn().mockResolvedValue({ rows: [row(null)] });
    const enqueueTask = jest.fn().mockRejectedValueOnce(new Error('queue unavailable')).mockResolvedValue(undefined);
    const service = new QueueRefillService({ db: { query }, enqueueTask, logger: logger(), now: () => now.getTime() });
    await expect(service.refillQueue()).rejects.toThrow('queue unavailable');
    await service.refillQueue();
    await service.refillQueue();
    expect(query.mock.calls.map(([sql]) => sql.includes(INVENTORY_TMDB_CURRENT_SQL))).toEqual([false, false, true]);
});

test('an ineligible scanned page still advances to the next bounded page', async () => {
    const ineligible = { id: null, through_id: 6000, scan_count: REFILL_QUEUE_BATCH_LIMIT, scan_after_id: REFILL_QUEUE_BATCH_LIMIT };
    const broken = row(null, { id: 5001, scan_count: 1000, scan_after_id: 6000 });
    const query = jest.fn().mockResolvedValueOnce({ rows: [ineligible] }).mockResolvedValueOnce({ rows: [broken] });
    const service = new QueueRefillService({ db: { query } });

    expect(await service.selectRefillCandidates()).toEqual([]);
    expect(await service.selectRefillCandidates()).toEqual([broken]);
    expect(query.mock.calls.map(call => call[1])).toEqual([[6, 0, null, 30], [6, 5000, 6000, 30]]);
});

test('candidate rows retain ascending ID order without a payload SQL sort', async () => {
    const query = jest.fn().mockResolvedValue({ rows: [
        row(null, { id: 4 }),
        row(null, { id: 3 }),
        row(null, { id: 1 }),
    ] });

    const page = await readRefillCandidatePage({ query });

    expect(page.rows.map(item => item.id)).toEqual([1, 3, 4]);
});

test('refill emits aggregate receipt buckets without exposing a candidate row', async () => {
    const recorder = { record: jest.fn() };
    const item = row(null, { scan_count: 2, scan_after_id: 2 });

    await readRefillCandidatePage({ query: jest.fn().mockResolvedValue({ rows: [item] }) }, null, recorder);

    expect(recorder.record).toHaveBeenCalledWith(expect.objectContaining({
        operationId: 'queue_refill_candidates',
        scannedIdCount: 2,
        candidateCount: 1,
    }));
    expect(recorder.record.mock.calls[0][0]).not.toHaveProperty('id');
    expect(recorder.record.mock.calls[0][0]).not.toHaveProperty('metadata');
});

test('read failure preserves the current checkpoint', async () => {
    const query = jest.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ rows: [] });
    const service = new QueueRefillService({ db: { query } });
    service.refillCursor = { afterId: 40, throughId: 70 };
    await expect(service.selectRefillCandidates()).rejects.toThrow('offline');
    await service.selectRefillCandidates();
    expect(query.mock.calls.map(call => call[1])).toEqual([[6, 40, 70, 30], [6, 40, 70, 30]]);
});

test('enqueue failure restores the checkpoint and permits retry', async () => {
    const query = jest.fn().mockResolvedValue({ rows: [row(null)] });
    const enqueueTask = jest.fn().mockRejectedValueOnce(new Error('queue unavailable')).mockResolvedValue(undefined);
    const service = new QueueRefillService({ db: { query }, enqueueTask, logger: logger() });
    service.refillCursor = { afterId: 40, throughId: 70 };
    await expect(service.refillQueue()).rejects.toThrow('queue unavailable');
    await expect(service.refillQueue()).resolves.toEqual({ queued: 1 });
    expect(query.mock.calls.map(call => call[1])).toEqual([[6, 40, 70, 30], [6, 40, 70, 30]]);
});

test('overlapping refills share selection and enqueue completion', async () => {
    let finish;
    const enqueueTask = jest.fn(() => new Promise(resolve => { finish = resolve; }));
    const query = jest.fn().mockResolvedValue({ rows: [row(null)] });
    const service = new QueueRefillService({ db: { query }, enqueueTask, logger: logger() });
    const first = service.refillQueue();
    await new Promise(resolve => { setImmediate(resolve); });
    const second = service.refillQueue();
    expect(enqueueTask).toHaveBeenCalledTimes(1);
    expect(query).toHaveBeenCalledTimes(1);
    finish();
    expect(await Promise.all([first, second])).toEqual([{ queued: 1 }, { queued: 1 }]);
});
