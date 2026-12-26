/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import { createContentsEvaluationCollector } from '../../services/libraryContentsCandidates.mjs';
import { createContentsRequestRecorder } from '../../services/libraryContentsRequestRecorder.mjs';
import { readContentsDecider, readContentsRequestRecorder, startContentsRequestScoring } from '../../services/libraryContentsRequestRuntime.mjs';
import { noteFailedRatingLookup } from '../../utils/ratingLookupFailures.mjs';
import { createMockLogger } from '../helpers/mockFactory.mjs';

const settle = () => new Promise(resolve => { setImmediate(resolve); });
const metadata = { media_type: 'movie', title: 'PRIVATE TITLE', overview: 'PRIVATE STORY' };
function decide({ libraries = [4, 6], ...result } = {}) {
  const collector = createContentsEvaluationCollector(metadata);
  libraries.forEach(library_id => collector.record({ id: library_id, library_id }, {
    candidate_diagnostics: { policy_constraints: { failed: library_id === 9, unknown_count: 0 } } }));
  return { method: 'policy_auto', confidence: 88, library: { id: 4 }, ...result,
    policyResult: collector.attachTo({ action: 'auto_classify', ranked: [{ library_id: 4, score: 88 }, { library_id: 6, score: 20 }] }) };
}
let database, logger, onPending, recorder;
beforeEach(() => {
  database = { query: jest.fn(async () => ({ rowCount: 1 })) };
  logger = createMockLogger();
  onPending = jest.fn();
  recorder = createContentsRequestRecorder({ database, logger, onPending });
});
const record = async (input) => {
  expect(recorder.record({ classificationId: 42, status: 'routed', metadata, result: decide(), ...input })).toBeUndefined();
  await settle();
  const values = database.query.mock.calls.at(-1)?.[1];
  return values && { id: values[0], status: values[1], reason: values[2], request: JSON.parse(values[3]) };
};

describe('noting a request', () => {
  test('saves the candidates and the decision, without the title or its description', async () => {
    const row = await record();
    expect(row).toEqual({ id: 42, status: 'pending', reason: null, request: { failed: [], excluded: [],
      candidates: [{ libraryId: 4, declared: null }, { libraryId: 6, declared: null }],
      decision: { status: 'routed', method: 'policy_auto', libraryId: 4, confidence: 88, leaderLibraryId: 4, leaderScore: 88 } } });
    expect(JSON.stringify(row)).not.toContain('PRIVATE');
    expect(onPending).toHaveBeenCalledTimes(1);
  });

  test('a question names the leader that was not chosen', async () => {
    const { request } = await record({ status: 'awaiting_decision', result: decide({ method: 'policy_engine', library: null, confidence: 0 }) });
    expect(request.decision).toMatchObject({ status: 'awaiting_decision', libraryId: null, confidence: 0, leaderLibraryId: 4, leaderScore: 88 });
  });

  test.each([
    ['is already known', { result: { method: 'exact_match', library: { id: 4 }, confidence: 100 } }, 'not_applicable', 'known_title'],
    ['no library may receive', { result: decide({ libraries: [9] }) }, 'not_applicable', 'no_eligible_library'],
    ['could not be evaluated', { result: { method: 'policy_engine', confidence: 0 } }, 'failed', 'candidates_unknown'],
  ])('a title that %s is saved as finished', async (_name, input, status, reason) => {
    expect(await record(input)).toMatchObject({ status, reason });
    expect(onPending).not.toHaveBeenCalled();
  });

  test('says when the rating could not be looked up', async () => {
    expect((await record({ metadata: noteFailedRatingLookup({ ...metadata }) })).request.failed).toEqual(['rating']);
  });

  test('a library item that is being checked is not a request', async () => {
    expect(await record({ metadata: { ...metadata, source_library_id: 4 } })).toBeUndefined();
  });

  test.each([
    ['a refused write', () => { database.query.mockRejectedValue(new Error('refused')); }, {}],
    ['a write that fails at once', () => { database.query.mockImplementation(() => { throw new Error('refused'); }); }, {}],
    ['a decision that cannot be read', () => {}, { result: { get policyResult() { throw new Error('refused'); } } }],
    ['missing metadata', () => {}, { metadata: null }],
    ['a runner that cannot be woken', () => { onPending.mockImplementation(() => { throw new Error('refused'); }); }, {}],
  ])('%s never reaches the caller', async (_name, prepare, input) => {
    prepare();
    await record(input);
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });
});

describe('a request that was compared while it was decided', () => {
  const candidates = [{ libraryId: 4, declared: null }, { libraryId: 6, declared: null }];
  const scored = { status: 'weak', unavailable: null, candidates, excluded: [], inventoryRevision: 'a'.repeat(64),
    result: { status: 'scored', version: 'v', ranking: [] } };
  let client;
  beforeEach(() => {
    client = { query: jest.fn(async () => ({ rowCount: 1 })) };
    database.withTransaction = jest.fn(async callback => callback(client));
  });
  const statements = () => client.query.mock.calls.filter(([, values]) => values);

  test('is saved with its score in one step, and nobody is asked to score it again', async () => {
    recorder.record({ classificationId: 42, status: 'routed', metadata, result: decide(), contents: scored });
    await settle();
    expect(database.withTransaction).toHaveBeenCalledTimes(1);
    const [inserted, finished] = statements().map(([, values]) => values);
    expect(inserted.slice(0, 3)).toEqual([42, 'pending', null]);
    expect(JSON.parse(inserted[3])).toMatchObject({ candidates, decision: { method: 'policy_auto', libraryId: 4 } });
    expect(finished).toEqual([42, 'scored', 'v', scored.inventoryRevision, JSON.stringify(scored.result), null]);
    expect(database.query).not.toHaveBeenCalled();
    expect(onPending).not.toHaveBeenCalled();
  });

  test.each([
    ['could not be compared in time', { ...scored, status: 'unavailable', unavailable: 'deadline', result: null }],
    ['was not compared', null],
    ['was compared for other libraries', { ...scored, candidates: candidates.slice(1) }],
    ['was compared before a library was left out', { ...scored, excluded: [{ libraryId: 9, reason: 'hard_limit' }] }],
  ])('is scored later when it %s', async (_name, contents) => {
    expect(await record({ contents })).toMatchObject({ id: 42, status: 'pending' });
    expect(database.withTransaction).not.toHaveBeenCalled();
    expect(onPending).toHaveBeenCalledTimes(1);
  });

  test('that turns out to be known keeps its reason', async () => {
    expect(await record({ contents: scored, result: { method: 'exact_match', library: { id: 4 }, confidence: 100 } }))
      .toMatchObject({ status: 'not_applicable', reason: 'known_title' });
  });

  test('a refused write never reaches the caller', async () => {
    database.withTransaction.mockRejectedValue(new Error('refused'));
    await record({ contents: scored });
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });
});

test('a request can be compared from the start of the app until it stops, and the first one asks for what it needs', async () => {
  jest.useFakeTimers({ doNotFake: ['setImmediate'] });
  try {
    expect(readContentsDecider()).toBeNull();
    database.withTransaction = jest.fn(async () => ({ rows: [] }));
    const scoring = startContentsRequestScoring({ database, logger });
    const compare = states => readContentsDecider()({ request: { mediaType: 'movie', metadata }, candidates: [{ libraryId: 4, declared: null }],
      states: new Map(states), thresholds: new Map() });
    expect(await compare([])).toBeNull();
    await jest.advanceTimersByTimeAsync(1000);
    expect(database.withTransaction).not.toHaveBeenCalled();
    expect(await compare([[4, { state: 'in_use', onlyOfItsKind: false, verifiedLevel: 85 }]])).toMatchObject({ status: 'unavailable', unavailable: 'no_snapshot' });
    await jest.advanceTimersByTimeAsync(1000);
    expect(database.withTransaction).toHaveBeenCalledTimes(1);
    await scoring.stopReading();
    expect(readContentsDecider()).not.toBeNull();
    expect(readContentsRequestRecorder()).not.toBeNull();
    await scoring.stop();
    expect(readContentsDecider()).toBeNull();
    expect(jest.getTimerCount()).toBe(0);
  } finally { jest.useRealTimers(); }
});

test('nothing is noted before the app has started or after it has stopped', async () => {
  jest.useFakeTimers({ doNotFake: ['setImmediate'] });
  try {
    expect(readContentsRequestRecorder()).toBeNull();
    const scoring = startContentsRequestScoring({ database, logger, scoreRequests: jest.fn() });
    readContentsRequestRecorder().record({ classificationId: 42, status: 'routed', metadata, result: decide() });
    await settle();
    expect(database.query).toHaveBeenCalledTimes(1);
    const second = startContentsRequestScoring({ database, logger, scoreRequests: jest.fn() });
    await scoring.stop();
    expect(readContentsRequestRecorder()).not.toBeNull();
    await second.stop();
    expect(readContentsRequestRecorder()).toBeNull();
    expect(jest.getTimerCount()).toBe(0);
  } finally { jest.useRealTimers(); }
});
