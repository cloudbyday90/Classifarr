/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { groupSameTitles } from '../../services/libraryContentsInventory.mjs';
import { CONTENTS_MODEL_STATE_SQL, SNAPSHOT_MAXIMUM_AGE_MS, createContentsModelSnapshots } from '../../services/libraryContentsModelSnapshot.mjs';
import { projectLibraryContents } from '../../services/libraryContentsProjection.mjs';
import { learnForRequests } from '../../services/libraryContentsRequestLearning.mjs';
import { GENERATED_SETUPS, toLibraryRow } from '../fixtures/generatedInstallations.mjs';
import { createMockLogger } from '../helpers/mockFactory.mjs';

const SECOND = 1000, MINUTE = 60 * SECOND;
const { titles, libraryIds } = GENERATED_SETUPS.different_contents(5);
const toEntries = list => list.flatMap(title => title.libraryIds.map(libraryId => ({ key: title.key, libraryId, descriptionHash: `hash of ${title.key}`,
  identity: { imdbId: `tt${title.tmdbId}`, tvdbId: null, sourceKey: null }, contents: projectLibraryContents(toLibraryRow(title, libraryId), { ratingCountry: 'US' }) })));
const entries = toEntries(titles);
const inUse = { state: 'in_use', onlyOfItsKind: false };
const report = level => ({ libraries: [{ libraryId: 1, verified: { level } }], pairs: [{ libraryIds: [1, 2], separable: true }],
  pairLevels: [{ libraryIds: [3, 4], levels: [] }] });

let types, reading, admission, permit, logger, readInventory, learn, readStates, readStatus, query, snapshots, tested;

beforeEach(() => {
  jest.useFakeTimers();
  types = { movie: { enabled: true, marker: 'a', revision: 'r1', states: [inUse] } };
  reading = { failing: false };
  tested = report(90);
  permit = { allowed: true, release: jest.fn() };
  admission = { tryAcquire: jest.fn(() => permit) };
  logger = createMockLogger();
  query = jest.fn(async (sql) => {
    if (sql !== CONTENTS_MODEL_STATE_SQL) return { rows: [] };
    if (reading.failing) throw new Error('connection lost');
    return { rows: Object.entries(types).map(([media_type, { enabled, marker }]) => ({ media_type, enabled, marker })) };
  });
  readInventory = jest.fn(async (_client, { mediaType }) => {
    if (types[mediaType].failing) throw new Error('connection lost');
    return { libraryIds, ratingCountry: 'US', revision: types[mediaType].revision, entries };
  });
  learn = jest.fn(async input => learnForRequests(input));
  readStates = jest.fn(async ({ mediaType }) => new Map(types[mediaType].states.map((state, index) => [index + 1, state])));
  readStatus = jest.fn(async () => ({ mediaTypes: ['movie', 'tv'].map(mediaType => ({ mediaType, report: tested })) }));
  snapshots = createContentsModelSnapshots({ database: { withTransaction: callback => callback({ query }) }, logger, admission, readInventory, learn, readStates, readStatus });
});
afterEach(async () => { await snapshots.stop(); jest.useRealTimers(); });

const pass = ms => jest.advanceTimersByTimeAsync(ms);
const startAndRead = async () => { snapshots.start(); await pass(15 * SECOND); };
const stateQueries = () => query.mock.calls.filter(([sql]) => sql === CONTENTS_MODEL_STATE_SQL).length;

describe('when it works at all', () => {
  test('with every switch off it looks once after the start and never again', async () => {
    types.movie.enabled = false;
    snapshots.start();
    await pass(60 * MINUTE);
    expect(stateQueries()).toBe(1);
    expect(readStates).not.toHaveBeenCalled();
    expect(readInventory).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
  });

  test('the first request after a switch was turned on finds none and starts it', async () => {
    types.movie.enabled = false;
    await startAndRead();
    types.movie.enabled = true;
    expect(snapshots.take('movie')).toBeNull();
    await pass(SECOND);
    expect(snapshots.take('movie')).toMatchObject({ mediaType: 'movie', libraryIds, inventoryRevision: 'r1' });
  });

  test('a switch that is turned on while it looks is not missed', async () => {
    let answer;
    query.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    await startAndRead();
    expect(snapshots.take('movie')).toBeNull();
    answer({ rows: [{ media_type: 'movie', enabled: false, marker: 'a' }] });
    await pass(SECOND);
    expect(snapshots.take('movie')).not.toBeNull();
  });

  test('it ends, and lets go of what it held, when the last switch is turned off', async () => {
    await startAndRead();
    expect(snapshots.take('movie')).not.toBeNull();
    types.movie.enabled = false;
    await pass(MINUTE);
    expect(jest.getTimerCount()).toBe(0);
    expect(snapshots.take('movie')).toBeNull();
  });

  test.each([
    ['is on but not in use', { state: 'not_in_use', onlyOfItsKind: false }],
    ['is the only one of its kind', { state: 'in_use', onlyOfItsKind: true }],
  ])('nothing is read for a library that %s, until that changes', async (_name, state) => {
    types.movie.states = [state];
    await startAndRead();
    await pass(30 * MINUTE);
    expect(readInventory).not.toHaveBeenCalled();
    types.movie.states = [state, inUse];
    await pass(MINUTE);
    expect(snapshots.take('movie')).not.toBeNull();
  });
});

describe('what it holds', () => {
  test('what the learner learned, what the last test showed, and no contents of a title', async () => {
    await startAndRead();
    const { profiles, titles: index, knowledge } = snapshots.take('movie');
    expect(profiles).toEqual(learnForRequests({ mediaType: 'movie', libraryIds, entries, titles: [{ key: 'other', identity: {} }], sharedKnown: false }).shared);
    expect(profiles.itemCounts.get(1)).toBeGreaterThan(0);
    expect([...index.entries]).toEqual(entries.map(({ key, libraryId, descriptionHash }) => ({ key, libraryId, descriptionHash })));
    expect(knowledge).toEqual({ verifiedLevels: new Map([[1, 90]]), separablePairs: new Map([['1:2', true]]), pairLevels: tested.pairLevels });
  });

  test('without a test that counts, nothing is reliable', async () => {
    tested = null;
    await startAndRead();
    expect(snapshots.take('movie').knowledge).toEqual({ verifiedLevels: new Map(), separablePairs: new Map(), pairLevels: [] });
  });

  test('recognises a title that a library holds, as the grouping of titles does', async () => {
    const source = { key: 'source:abc', libraryId: 1, descriptionHash: null, contents: entries[0].contents, identity: { imdbId: null, tvdbId: 77, sourceKey: 'source:abc' } };
    readInventory.mockResolvedValue({ libraryIds, ratingCountry: 'US', revision: 'r1', entries: [...entries, source] });
    await startAndRead();
    const { holds } = snapshots.take('movie').titles;
    const asked = [
      { key: entries[0].key, identity: {} }, { key: 'movie:999999', identity: {} }, { key: 'movie:999999', identity: { imdbId: entries[3].identity.imdbId } },
      { key: 'movie:999999', identity: { tvdbId: 77 } }, { key: 'movie:999999', identity: { tvdbId: 78, imdbId: 'tt0' } }, { key: 'request:1', identity: { sourceKey: 'source:abc' } },
    ];
    const expected = asked.map((title) => {
      const groups = groupSameTitles([...entries, source, title]);
      return [...entries, source].some(({ key }) => groups.get(key) === groups.get(title.key));
    });
    expect(asked.map(holds)).toEqual(expected);
    expect(expected).toEqual([true, false, true, true, false, true]);
  });
});

describe('keeping up', () => {
  test('a change that leaves a sign is read within a minute', async () => {
    await startAndRead();
    types.movie.marker = 'b';
    types.movie.revision = 'r2';
    await pass(MINUTE);
    expect(snapshots.take('movie').inventoryRevision).toBe('r2');
    expect(learn).toHaveBeenCalledTimes(2);
  });

  test('without a sign everything is read again within ten minutes, and learned again only when something changed', async () => {
    await startAndRead();
    const { profiles } = snapshots.take('movie');
    await pass(8 * MINUTE);
    expect(readInventory).toHaveBeenCalledTimes(1);
    tested = report(95);
    await pass(2 * MINUTE);
    expect(readInventory).toHaveBeenCalledTimes(2);
    expect(learn).toHaveBeenCalledTimes(1);
    expect(snapshots.take('movie').profiles).toBe(profiles);
    expect(snapshots.take('movie').knowledge.verifiedLevels).toEqual(new Map([[1, 95]]));
    types.movie.revision = 'r2';
    await pass(10 * MINUTE);
    expect(snapshots.take('movie').inventoryRevision).toBe('r2');
  });

  test('waits for a quiet moment, but not forever', async () => {
    await startAndRead();
    admission.tryAcquire.mockImplementation(kind => (kind === 'embedding' ? { allowed: false } : permit));
    admission.tryAcquire.mockClear();
    types.movie.marker = 'b';
    types.movie.revision = 'r2';
    await pass(13 * MINUTE);
    expect(new Set(admission.tryAcquire.mock.calls.flat())).toEqual(new Set(['embedding']));
    expect(snapshots.take('movie').inventoryRevision).toBe('r1');
    await pass(3 * MINUTE);
    expect(snapshots.take('movie').inventoryRevision).toBe('r2');
  });

  test('the first one does not wait for the queue whose requests need it', async () => {
    admission.tryAcquire.mockImplementation(kind => (kind === 'embedding' ? { allowed: false } : permit));
    await startAndRead();
    expect(snapshots.take('movie')).not.toBeNull();
    expect(permit.release).toHaveBeenCalledTimes(1);
  });

  test('without room it tries again after a few seconds', async () => {
    admission.tryAcquire.mockReturnValue({ allowed: false });
    await startAndRead();
    expect(readInventory).not.toHaveBeenCalled();
    admission.tryAcquire.mockReturnValue(permit);
    await pass(5 * SECOND);
    expect(snapshots.take('movie')).not.toBeNull();
  });
});

describe('failures', () => {
  test.each([
    ['the state of the libraries', () => { reading.failing = true; }, () => { reading.failing = false; }],
    ['the libraries', () => { types.movie.failing = true; }, () => { types.movie.failing = false; }],
    ['whether a library is in use', () => { readStates.mockRejectedValue(new Error('connection lost')); }, () => { readStates.mockResolvedValue(new Map([[1, inUse]])); }],
  ])('keeps the earlier one for half an hour when %s cannot be read, and recovers', async (_name, fail, recover) => {
    await startAndRead();
    fail();
    await pass(SNAPSHOT_MAXIMUM_AGE_MS - MINUTE);
    expect(snapshots.take('movie')).not.toBeNull();
    await pass(MINUTE);
    expect(snapshots.take('movie')).toBeNull();
    expect(logger.warn).toHaveBeenCalledTimes(1);
    recover();
    await pass(MINUTE);
    expect(snapshots.take('movie')).not.toBeNull();
  });

  test('requests do not make it try more often during an outage', async () => {
    types.movie.failing = true;
    await startAndRead();
    for (let index = 0; index < 20; index++) {
      expect(snapshots.take('movie')).toBeNull();
      await pass(SECOND);
    }
    expect(readInventory).toHaveBeenCalledTimes(1);
  });

  test('one media type that cannot be read does not keep the other one from being ready', async () => {
    types.movie.failing = true;
    types.tv = { enabled: true, marker: 'a', revision: 'r9', states: [inUse] };
    await startAndRead();
    expect(snapshots.take('movie')).toBeNull();
    expect(snapshots.take('tv')).toMatchObject({ mediaType: 'tv', inventoryRevision: 'r9' });
    expect(permit.release).toHaveBeenCalledTimes(2);
  });
});

test('stopping ends a refresh that is running, and leaves no timer', async () => {
  let seen;
  readInventory.mockImplementation((_client, { signal }) => new Promise((_resolve, reject) => {
    seen = signal;
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  }));
  await startAndRead();
  expect(seen.aborted).toBe(false);
  await snapshots.stop();
  expect(seen.aborted).toBe(true);
  expect(permit.release).toHaveBeenCalledTimes(1);
  expect(logger.warn).not.toHaveBeenCalled();
  expect(snapshots.take('movie')).toBeNull();
  expect(jest.getTimerCount()).toBe(0);
});
