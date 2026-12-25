/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { DiscoveryDeferredError } from '../../services/inventoryDiscoveryAdmission.mjs';
import { replayLibraryContents } from '../../services/libraryContentsReplay.mjs';
import { REPLAY_REPORT_VERSION } from '../../services/libraryContentsReplayReport.mjs';
import { LIBRARY_CONTENTS_SCORE_VERSION } from '../../services/libraryContentsScore.mjs';
import { createSelfCheck, isSelfCheckDue, selfCheckReason } from '../../services/libraryContentsSelfCheck.mjs';
import { SELF_CHECK_STARTUP_MS, SELF_CHECK_TASK, registerSelfCheckSchedule } from '../../services/libraryContentsSelfCheckScheduler.mjs';
import { replayInThread } from '../../services/libraryContentsSelfCheckThreadClient.mjs';
import { GENERATED_SETUPS } from '../fixtures/generatedInstallations.mjs';
import { finishReplay, toReplayInput } from '../fixtures/libraryContentsReplayInput.mjs';

const input = toReplayInput(GENERATED_SETUPS.new_50_per_library(4));
const current = { items: [], requests: new Map() };
const signal = new AbortController().signal;

describe('the worker thread', () => {
  test('gives the same report as the replay itself', async () => {
    const { report } = await finishReplay(replayLibraryContents(input));
    const steps = [];
    const result = await replayInThread({ ...input, current, stepTitles: 50 }, { signal, onProgress: async step => void steps.push(step.next) });
    expect(result).toEqual({ report });
    expect(steps.length).toBeGreaterThan(0);
  });

  test('has ended when it is cancelled, or when a step cannot be saved', async () => {
    const controller = new AbortController(), reason = new Error('stopped');
    await expect(replayInThread({ ...input, current, stepTitles: 10 }, { signal: controller.signal, onProgress: async () => controller.abort(reason) }))
      .rejects.toBe(reason);
    await expect(replayInThread({ ...input, current }, { signal: controller.signal })).rejects.toBe(reason);
    await expect(replayInThread({ ...input, current, stepTitles: 10 }, { signal, onProgress: async () => { throw new Error('not saved'); } }))
      .rejects.toThrow('not saved');
  });

  test('that fails is reported without its message', async () => {
    await expect(replayInThread({ ...input, current, descriptions: null }, { signal })).rejects.toThrow('library_contents_self_check_thread_unavailable');
  });

  test('is waited for, and steps that come while one is saved are skipped', async () => {
    const worker = Object.assign(new EventEmitter(), { postMessage() {}, terminate: jest.fn(async () => {}) });
    const saved = [];
    let release;
    const running = replayInThread({ ...input, current }, { signal, WorkerClass: function WorkerClass() { return worker; },
      onProgress: async ({ next }) => { saved.push(next); if (saved.length === 1) await new Promise((resolve) => { release = resolve; }); } });
    for (const next of [1, 2, 3]) worker.emit('message', { progress: { next } });
    await nextTurn();
    for (const next of [4, 5]) worker.emit('message', { progress: { next } });
    release();
    await nextTurn();
    worker.emit('message', { result: { report: 'done' } });
    expect(await running).toEqual({ report: 'done' });
    expect(saved).toEqual([3, 5]);
    expect(worker.terminate).toHaveBeenCalledTimes(1);
  });
});

test.each([
  ['there are no libraries', { libraries: 0, status: null }, false],
  ['it never ran', { status: null }, true],
  ['it was interrupted', { status: 'running', check_due: false }, true],
  ['its time has come', { status: 'complete', check_due: true }, true],
  ['nothing changed', { status: 'complete', check_due: false, outdated: false, synced: false }, false],
  ['the libraries or the formula changed', { status: 'complete', outdated: true }, true],
  ['a sync has ended', { status: 'not_possible', synced: true }, true],
  ['it failed a moment ago', { status: 'failed', check_due: false, outdated: true, synced: true }, false],
])('whether a test is due when %s', (_, state, due) => {
  expect(Boolean(isSelfCheckDue({ libraries: 2, ...state }))).toBe(due);
});

test.each([
  [new DiscoveryDeferredError('memory_pressure'), 'memory_pressure'],
  [new Error('library_contents_self_check_busy'), 'busy'],
  [new Error('library_contents_self_check_paused'), 'paused'],
  [new DOMException('late', 'TimeoutError'), 'deadline'],
  [Object.assign(new Error('PRIVATE'), { code: '57014' }), 'deadline'],
  [new Error('PRIVATE'), 'test_failed'],
  [null, 'test_failed'],
])('the reason for %s', (error, reason) => { expect(selfCheckReason(error)).toBe(reason); });

describe('a self-check', () => {
  const prepared = { status: 'available', dimensions: 2, representation: ['v1', 'model', 'a', 2], hashes: ['a'] };
  const report = { contents: 'report' };
  const workers = [];
  afterEach(() => { workers.splice(0).forEach(worker => worker.stop()); });

  function setUp({ state = { libraries: 2, status: null }, snapshot = {}, ...options } = {}) {
    const calls = [];
    const note = (name, result) => jest.fn(async (...values) => { calls.push(name); return typeof result === 'function' ? result(...values) : result; });
    const repository = { readState: jest.fn(async () => state), assertIdle: note('idle'), start: note('start'), readProgress: note('resume', null),
      readSnapshot: note('read', { mediaType: 'movie', libraryIds: [1, 2], entries: [{}], revision: 'r1', answerRows: [], policies: [],
        descriptions: prepared, current, ...snapshot }),
      saveProgress: note('progress'), save: note('save', true), wait: note('wait'), fail: note('fail') };
    const runReplay = jest.fn(async () => ({ report }));
    const worker = createSelfCheck({ withSessionAdvisoryLock: async (_key, callback) => callback({}) }, 'movie',
      { repository, runReplay, withAdmission: (callback, { signal: admitted }) => callback(admitted), ...options });
    workers.push(worker);
    return { calls, repository, runReplay, worker };
  }
  const savedOf = ({ repository }) => repository.save.mock.calls[0][4];

  test('reads, tests and saves, with what an interrupted run had counted', async () => {
    const setup = setUp();
    setup.repository.readProgress.mockImplementation(async () => ({ next: 250, counts: {} }));
    expect(await setup.worker.run()).toEqual({ status: 'evaluated' });
    expect(setup.calls).toEqual(['idle', 'read', 'start', 'save']);
    expect(setup.runReplay.mock.calls[0][0]).toMatchObject({ resume: { next: 250 }, libraryIds: [1, 2] });
    expect(setup.runReplay.mock.calls[0][0]).not.toHaveProperty('revision');
    expect(savedOf(setup)).toMatchObject({ report, libraryIds: [1, 2], incomplete: false });
  });

  test('does not start before it is due, or while the libraries are in use', async () => {
    const early = setUp({ state: { libraries: 2, status: 'complete' } });
    expect(await early.worker.run()).toEqual({ status: 'cooldown' });
    expect(early.calls).toEqual([]);
    const busy = setUp();
    busy.repository.assertIdle.mockImplementation(async () => { throw new Error('library_contents_self_check_busy'); });
    expect(await busy.worker.run()).toEqual({ status: 'deferred', reason: 'busy' });
    expect(busy.calls).toEqual(['wait']);
  });

  test('keeps the report when nothing changed', async () => {
    const first = setUp();
    await first.worker.run();
    const fingerprint = first.repository.save.mock.calls[0][0];
    const again = setUp({ state: { libraries: 2, status: 'complete', check_due: true, has_report: true, input_fingerprint: fingerprint } });
    expect(await again.worker.run()).toEqual({ status: 'unchanged' });
    expect(again.runReplay).not.toHaveBeenCalled();
    expect(savedOf(again)).toMatchObject({ unchanged: true });
  });

  test.each([
    ['titles', { revision: 'r2' }], ['answers', { answerRows: [{}] }], ['rules', { policies: [{}] }],
    ['descriptions', { descriptions: { ...prepared, hashes: ['a', 'b'] } }],
    ['model that compares descriptions', { descriptions: { ...prepared, representation: ['v1', 'model', 'b', 2] } }],
  ])('tests again when the %s changed', async (_, snapshot) => {
    const first = setUp(), second = setUp({ snapshot });
    await first.worker.run();
    await second.worker.run();
    expect(second.repository.save.mock.calls[0][0]).not.toBe(first.repository.save.mock.calls[0][0]);
  });

  test('neither continues nor keeps a test that counted something else', async () => {
    // The same libraries and versions, without what was counted: how it was before categories were counted.
    const earlier = createHash('sha256').update(JSON.stringify([REPLAY_REPORT_VERSION, LIBRARY_CONTENTS_SCORE_VERSION, 'r1',
      [prepared.status, prepared.representation], [], []])).update('a').digest('hex');
    const setup = setUp({ state: { libraries: 2, status: 'complete', check_due: true, has_report: true, input_fingerprint: earlier } });
    setup.repository.readProgress.mockImplementation(async fingerprint => (fingerprint === earlier ? { next: 250, counts: {} } : null));
    expect(await setup.worker.run()).toEqual({ status: 'evaluated' });
    expect(setup.runReplay.mock.calls[0][0].resume).toBeNull();
    expect(savedOf(setup)).toMatchObject({ report });
  });

  test.each([
    ['no titles', { snapshot: { entries: [] } }, 'no_titles'],
    ['more descriptions than fit in memory', { snapshot: { descriptions: null } }, 'too_many_descriptions'],
    ['more content than can be learned', { runReplay: async () => ({ limit: 'budget' }) }, 'too_much_content'],
  ])('says that it is not possible with %s', async (_, options, reason) => {
    const setup = setUp(options);
    expect(await setup.worker.run()).toEqual({ status: 'evaluated' });
    expect(savedOf(setup)).toMatchObject({ reason, libraryIds: [1, 2] });
    expect(savedOf(setup).report).toBeUndefined();
  });

  test('looks again sooner while descriptions are not prepared', async () => {
    const setup = setUp({ snapshot: { descriptions: { status: 'failed', dimensions: 0, representation: null, hashes: [] } } });
    await setup.worker.run();
    expect(savedOf(setup)).toMatchObject({ incomplete: true });
  });

  test('saves its steps now and then, and gives its place back when its time is over', async () => {
    let time = 0;
    const step = async (onProgress, seconds, next) => { time = seconds * 1000; await onProgress({ next }); };
    const setup = setUp({ now: () => time, runReplay: async (_input, { onProgress }) => {
      for (const [seconds, next] of [[5, 1], [16, 2], [20, 3], [40, 4], [121, 5], [125, 6]]) await step(onProgress, seconds, next);
    } });
    expect(await setup.worker.run()).toEqual({ status: 'deferred', reason: 'paused' });
    expect(setup.repository.saveProgress.mock.calls.map(([, { next }]) => next)).toEqual([2, 4, 5]);
    expect(setup.calls.at(-1)).toBe('wait');
  });

  test('makes room when the libraries are needed, after saving what it counted', async () => {
    const setup = setUp({ saveEveryMs: 0, runReplay: async (_input, { onProgress }) => onProgress({ next: 1 }) });
    setup.repository.assertIdle.mockImplementationOnce(async () => {}).mockImplementation(async () => { throw new Error('library_contents_self_check_busy'); });
    expect(await setup.worker.run()).toEqual({ status: 'deferred', reason: 'busy' });
    expect(setup.repository.saveProgress).toHaveBeenCalledTimes(1);
  });

  test('records a failure without its message, and nothing after the app stopped', async () => {
    const failing = setUp({ runReplay: async () => { throw new Error('PRIVATE'); } });
    expect(await failing.worker.run()).toEqual({ status: 'failed', reason: 'test_failed' });
    expect(failing.repository.fail).toHaveBeenCalledWith('test_failed', expect.anything());
    const stopping = setUp({ runReplay: async () => { stopping.worker.stop(); throw new Error('cancelled'); } });
    expect(await stopping.worker.run()).toMatchObject({ status: 'stopped' });
    expect(stopping.repository.fail).not.toHaveBeenCalled();
    expect(await stopping.worker.run()).toEqual({ status: 'stopped' });
  });
});

describe('the schedule', () => {
  test('waits after the start, runs one test at a time and replaces an earlier worker', async () => {
    let time = 0;
    const earlier = { stop: jest.fn() }, results = { movie: 'cooldown', tv: 'evaluated' };
    const workers = ['movie', 'tv'].map(type => ({ run: jest.fn(async () => ({ status: results[type], reason: 'deadline' })), stop: jest.fn() }));
    const scheduler = { libraryContentsSelfCheckWorker: earlier, schedule: jest.fn(), scheduleInitial: jest.fn() };
    registerSelfCheckSchedule(scheduler, { workers, steadyNow: () => time });
    expect(earlier.stop).toHaveBeenCalledTimes(1);
    const [name, cron, run, lock, options] = scheduler.schedule.mock.calls[0];
    expect([name, cron, lock, options]).toEqual([SELF_CHECK_TASK, '* * * * *', null, { noOverlap: true }]);
    expect(scheduler.scheduleInitial).toHaveBeenCalledWith(SELF_CHECK_TASK, SELF_CHECK_STARTUP_MS, run);

    expect(await run()).toEqual({ status: 'deferred', reason: 'startup' });
    time = SELF_CHECK_STARTUP_MS;
    expect(await run()).toMatchObject({ status: 'evaluated' });
    results.movie = 'deferred';
    expect(await run()).toMatchObject({ status: 'deferred' });
    expect(workers.map(({ run: ran }) => ran.mock.calls.length)).toEqual([2, 1]);
    results.movie = 'failed';
    await expect(run()).rejects.toThrow('library_contents_self_check_unavailable:deadline');
    scheduler.libraryContentsSelfCheckWorker.stop();
    expect(workers.every(({ stop }) => stop.mock.calls.length === 1)).toBe(true);
  });
});
