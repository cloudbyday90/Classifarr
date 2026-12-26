/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { getEventListeners } from 'node:events';
import { CONTENTS_DECISION_MS, QUEUED_CONTENTS_DECISION_MS, decideFromContents } from '../../services/libraryContentsDecision.mjs';
import { projectLibraryContents } from '../../services/libraryContentsProjection.mjs';
import { learnForRequests } from '../../services/libraryContentsRequestLearning.mjs';
import { createSchedulerTaskAdmission } from '../../services/schedulerTaskAdmission.mjs';
import { GENERATED_SETUPS, toLibraryRow, toRequestMetadata } from '../fixtures/generatedInstallations.mjs';
import { createMockLogger } from '../helpers/mockFactory.mjs';

const { titles, libraryIds } = GENERATED_SETUPS.different_contents(5);
const [requested, ...held] = titles;
const [own] = requested.libraryIds;
const entries = held.flatMap(title => title.libraryIds.map(libraryId => ({ key: title.key, libraryId, descriptionHash: null, identity: {},
  contents: projectLibraryContents(toLibraryRow(title, libraryId), { ratingCountry: 'US' }) })));
const { shared: profiles } = learnForRequests({ mediaType: 'movie', libraryIds, entries, titles: [{ key: 'other', identity: {} }], sharedKnown: false });
const allPairs = libraryIds.flatMap(a => libraryIds.filter(b => b > a).map(b => [`${a}:${b}`, true]));
const nearest = { status: 'available', reason: null, described: 9, compared: 9, items: Array.from({ length: 5 }, () => ({ libraryIds: [own], similarity: 0.95 })) };
const never = () => new Promise(() => {});

let snapshot, states, thresholds, find, database, logger, turns, libraries, metadata, createFinder, finderOptions;

beforeEach(() => {
  jest.useFakeTimers();
  metadata = { ...toRequestMetadata(requested), overview: 'PRIVATE STORY', title: 'PRIVATE TITLE' };
  snapshot = { mediaType: 'movie', libraryIds, ratingCountry: 'US', inventoryRevision: 'a'.repeat(64), profiles, titles: { entries, holds: () => false },
    knowledge: { verifiedLevels: new Map(libraryIds.map(id => [id, 85])), separablePairs: new Map(allPairs), pairLevels: [] } };
  states = new Map([[own, { state: 'in_use', onlyOfItsKind: false, verifiedLevel: 85 }]]);
  thresholds = new Map(libraryIds.map(id => [id, 85]));
  find = jest.fn(async () => nearest);
  createFinder = jest.fn((options) => { finderOptions = options; return find; });
  libraries = libraryIds;
  database = { withTransaction: jest.fn(callback => callback({ query: async () => ({ rows: [{ embedding_config: { rag_enabled: true }, library_ids: libraries }] }) })) };
  logger = createMockLogger();
  turns = createSchedulerTaskAdmission({ slots: 1, maxWaitMs: 60_000 });
});
afterEach(() => { jest.useRealTimers(); });

const decide = (input = {}) => decideFromContents({ request: { mediaType: 'movie', metadata }, candidates: libraryIds.map(libraryId => ({ libraryId, declared: null })),
  states, snapshot, thresholds, ...input }, { database, logger, turns, createFinder });
const unavailable = reason => ({ status: 'unavailable', unavailable: reason, libraryId: null, score: 0, reasons: [], result: null, strength: null, inventoryRevision: null });
/** The answer, how long it took, and that nothing is left behind. */
async function settle(promise) {
  let answer, tookMs = 0;
  promise.then((value) => { answer = value; });
  await jest.advanceTimersByTimeAsync(0);
  while (answer === undefined && tookMs < 20_000) { await jest.advanceTimersByTimeAsync(100); tookMs += 100; }
  return { answer, tookMs, timers: jest.getTimerCount() };
}

test('a request that clearly belongs to one library is a strong match, with everything that was used to say so', async () => {
  const answer = await decide();
  expect(answer).toMatchObject({ status: 'strong', libraryId: own, reasons: [], unavailable: null, inventoryRevision: snapshot.inventoryRevision,
    strength: { strong: true, libraryId: own, verifiedLevel: 85 }, result: { status: 'scored', weaknesses: [], similarTitles: { status: 'available' }, unreadable: [] } });
  expect(answer.score).toBe(answer.result.ranking[0].score);
  expect(answer.result.ranking).toHaveLength(libraryIds.length);
  expect(find).toHaveBeenCalledWith({ overview: 'PRIVATE STORY', sameTitleKeys: [] });
  expect(finderOptions.embeddingConfig).toEqual({ rag_enabled: true });
  expect(jest.getTimerCount()).toBe(0);
});

test.each([
  ['no library is switched on', () => new Map()],
  ['the library that is switched on is not in use', () => new Map([[own, { state: 'not_in_use', onlyOfItsKind: false, verifiedLevel: null }]])],
  ['it is the only library of its kind', () => new Map([[own, { state: 'in_use', onlyOfItsKind: true, verifiedLevel: null }]])],
  ['the library in use cannot receive this title', () => new Map([[999, { state: 'in_use', onlyOfItsKind: false, verifiedLevel: 85 }]])],
])('nothing is read or asked when %s', async (_name, readStates) => {
  states = readStates();
  expect(await decide()).toBeNull();
  expect(database.withTransaction).not.toHaveBeenCalled();
  expect(createFinder).not.toHaveBeenCalled();
});

describe('what makes a match weak', () => {
  test('a threshold that nobody could read is never reached', async () => {
    thresholds.delete(own);
    expect(await decide()).toMatchObject({ status: 'weak', reasons: ['below_operator_threshold'] });
  });

  test('the test that was read for this request counts, not the one in the snapshot', async () => {
    states.set(own, { ...states.get(own), verifiedLevel: null });
    expect(await decide()).toMatchObject({ status: 'weak', reasons: ['no_verified_level'], strength: { verifiedLevel: null } });
    expect(snapshot.knowledge.verifiedLevels.get(own)).toBe(85);
  });

  test('a model that does not answer is a failed source, and the score is still given', async () => {
    find.mockResolvedValue({ status: 'failed', reason: 'model_unavailable', described: 9 });
    expect(await decide()).toMatchObject({ status: 'weak', unavailable: null, reasons: expect.arrayContaining(['source_failed']), result: { failed: ['similar_titles'] } });
  });
});

describe('no answer', () => {
  test.each([
    ['there is no snapshot', () => { snapshot = null; }],
    ['a candidate is not in the snapshot', () => { snapshot = { ...snapshot, libraryIds: libraryIds.slice(1) }; }],
    ['a library was added or switched off since', () => { libraries = [...libraryIds, 99]; }],
    ['a library holds the title already', () => { snapshot = { ...snapshot, titles: { entries, holds: ({ key }) => key === requested.key } }; }],
  ])('when %s', async (_name, prepare) => {
    prepare();
    expect(await decide()).toMatchObject(unavailable('no_snapshot'));
    expect(find).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  test.each([
    ['the database fails', () => { database.withTransaction.mockRejectedValue(new Error('connection lost')); }, 'connection lost'],
    ['the search fails', () => { find.mockRejectedValue(new Error('connection lost')); }, 'connection lost'],
    ['the request cannot be read', () => { metadata.contentAnalysis = { get detections() { throw new Error('PRIVATE'); } }; }, 'contents_request_unreadable'],
  ])('when %s, and says so without the title', async (_name, prepare, error) => {
    prepare();
    expect(await decide()).toMatchObject(unavailable('failed'));
    expect(logger.warn).toHaveBeenCalledWith(expect.any(String), { error });
  });

  test.each([
    ['the database gives no connection', () => { database.withTransaction.mockImplementation(never); }],
    ['the local model hangs', () => { find.mockImplementation(never); }],
  ])('within the deadline when %s', async (_name, prepare) => {
    prepare();
    const { answer, tookMs, timers } = await settle(decide());
    expect(answer).toMatchObject(unavailable('deadline'));
    expect(tookMs).toBe(CONTENTS_DECISION_MS);
    expect(timers).toBe(0);
  });

  test('the work is told to stop, and its late result changes nothing', async () => {
    let finish;
    find.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const { answer } = await settle(decide({ deadlineMs: 300 }));
    const before = structuredClone(answer);
    expect(finderOptions.signal.aborted).toBe(true);
    finish(nearest);
    await jest.advanceTimersByTimeAsync(1000);
    expect(answer).toEqual(before);
    expect(answer).toMatchObject(unavailable('deadline'));
  });

  test('work that ends after the deadline is late, even when no timer had a turn', async () => {
    const now = jest.spyOn(performance, 'now');
    find.mockImplementation(async () => { now.mockReturnValue(1e9); return nearest; });
    try { expect(await decide()).toMatchObject(unavailable('deadline')); } finally { now.mockRestore(); }
  });

  test('each read gets only the time that is left', async () => {
    find.mockImplementation(async () => {
      await new Promise((resolve) => { setTimeout(resolve, 3000); });
      await finderOptions.readDatabase(async () => ({ rows: [] }));
      return nearest;
    });
    await settle(decide());
    const [first, second] = database.withTransaction.mock.calls.map(([, { timeoutMs, readOnly }]) => ({ timeoutMs, readOnly }));
    expect(first).toEqual({ timeoutMs: 5050, readOnly: true });
    expect(second).toEqual({ timeoutMs: 2050, readOnly: true });
  });

  test('a title from the queue has more time, but no single read asks for more than the database allows', async () => {
    const longest = 15_000;
    database.withTransaction.mockImplementation(async (callback, { timeoutMs }) => {
      if (timeoutMs > longest) throw new RangeError('refused');
      return callback({ query: async () => ({ rows: [{ embedding_config: null, library_ids: libraries }] }) });
    });
    expect(await decide({ deadlineMs: QUEUED_CONTENTS_DECISION_MS })).toMatchObject({ status: 'strong', unavailable: null });
  });

  test('waits for its turn as long as its own deadline allows, and no longer', async () => {
    let finish;
    find.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const first = decide({ deadlineMs: QUEUED_CONTENTS_DECISION_MS });
    const { answer, tookMs } = await settle(decide());
    expect(answer).toMatchObject(unavailable('busy'));
    expect(tookMs).toBe(CONTENTS_DECISION_MS);
    const patient = decide({ deadlineMs: QUEUED_CONTENTS_DECISION_MS });
    await jest.advanceTimersByTimeAsync(20_000);
    finish(nearest);
    expect(await first).toMatchObject({ status: 'strong' });
    expect(await patient).toMatchObject({ status: 'strong' });
    expect(turns.snapshot()).toMatchObject({ active: 0, queued: 0 });
    expect(jest.getTimerCount()).toBe(0);
  });

  test('a decision that gave up while it waited does nothing with a turn that it gets later', async () => {
    let finish;
    find.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const first = decide();
    await settle(decide({ deadlineMs: 300 }));
    const reads = database.withTransaction.mock.calls.length;
    finish(nearest);
    expect(await first).toMatchObject({ status: 'strong' });
    await jest.advanceTimersByTimeAsync(0);
    expect(turns.snapshot()).toMatchObject({ active: 0, queued: 0 });
    expect(database.withTransaction).toHaveBeenCalledTimes(reads);
  });

  test('a turn is given back only when the work has really ended', async () => {
    let finish;
    find.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    await settle(decide({ deadlineMs: 300 }));
    expect((await settle(decide())).answer).toMatchObject(unavailable('busy'));
    finish(nearest);
    expect((await settle(decide())).answer).toMatchObject({ status: 'strong' });
  });
});

describe('a classification that is cancelled', () => {
  test('stops the work at once, and leaves no listener and no timer', async () => {
    find.mockImplementation(never);
    const { signal, abort } = (controller => ({ signal: controller.signal, abort: () => controller.abort() }))(new AbortController());
    const deciding = decide({ signal });
    await jest.advanceTimersByTimeAsync(200);
    expect(getEventListeners(signal, 'abort')).toHaveLength(1);
    abort();
    expect(await deciding).toMatchObject(unavailable('failed'));
    expect(finderOptions.signal.aborted).toBe(true);
    expect(getEventListeners(signal, 'abort')).toHaveLength(0);
    expect(jest.getTimerCount()).toBe(0);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  test('before it started does nothing', async () => {
    expect(await decide({ signal: AbortSignal.abort() })).toMatchObject(unavailable('failed'));
    expect(database.withTransaction).not.toHaveBeenCalled();
  });

  test('a finished answer leaves no listener either', async () => {
    const { signal } = new AbortController();
    expect(await decide({ signal })).toMatchObject({ status: 'strong' });
    expect(getEventListeners(signal, 'abort')).toHaveLength(0);
  });
});
