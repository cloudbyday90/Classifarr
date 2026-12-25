/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { EventEmitter } from 'node:events';
import { describe, expect, jest, test } from '@jest/globals';
import { learnLibraryContents } from '../../services/libraryContentsProfiles.mjs';
import { projectLibraryContents } from '../../services/libraryContentsProjection.mjs';
import { learnForRequests } from '../../services/libraryContentsRequestLearning.mjs';
import { learnForRequestsInThread } from '../../services/libraryContentsRequestThreadClient.mjs';
import { GENERATED_SETUPS, toLibraryRow } from '../fixtures/generatedInstallations.mjs';

const { titles: held, libraryIds } = GENERATED_SETUPS.new_50_per_library(3);
const NO_ALIASES = { imdbId: null, tvdbId: null, sourceKey: null };
const toEntry = (title, libraryId, { key = title.key, identity = {} } = {}) => ({ key, libraryId, descriptionHash: 'a'.repeat(64),
  contents: projectLibraryContents(toLibraryRow(title, libraryId), { ratingCountry: 'US' }), identity: { ...NO_ALIASES, ...identity } });
const entries = held.flatMap(title => title.libraryIds.map(libraryId => toEntry(title, libraryId)));
const input = { mediaType: 'movie', libraryIds, entries, sharedKnown: false };
const unknownTitle = { key: 'movie:999999', identity: NO_ALIASES };
const learn = kept => learnLibraryContents({ entries: kept, libraryIds, mediaType: 'movie' });

describe('learnForRequests', () => {
  test('titles that no library holds share one result', () => {
    const learned = learnForRequests({ ...input, titles: [unknownTitle, { ...unknownTitle, key: 'movie:999998' }] });
    expect(learned).toEqual({ shared: learn(entries), titles: [{ sameTitleKeys: [], own: null }, { sameTitleKeys: [], own: null }] });
    expect(learnForRequests({ ...input, sharedKnown: true, titles: [unknownTitle] }).shared).toBeNull();
  });

  test('a title that a library holds is left out of its own result, under every ID that names it', () => {
    const [title] = held, identity = { ...NO_ALIASES, imdbId: 'tt0000001' };
    const other = toEntry(title, libraryIds.at(-1), { key: 'source:other', identity });
    const { shared, titles: [learned] } = learnForRequests({ ...input, entries: [...entries, other], titles: [{ key: title.key, identity }] });
    expect(shared).toBeNull();
    expect(learned.sameTitleKeys.sort()).toEqual([title.key, 'source:other'].sort());
    expect(learned.own).toEqual(learn(entries.filter(({ key }) => key !== title.key)));
  });
});

describe('learnForRequestsInThread', () => {
  test('gives the same result as learning in this thread', async () => {
    const titles = [unknownTitle, { key: held[0].key, identity: NO_ALIASES }];
    expect(await learnForRequestsInThread({ ...input, titles })).toEqual(learnForRequests({ ...input, titles }));
  });

  function createWorkerClass(answer) {
    const workers = [];
    class FakeWorker extends EventEmitter {
      constructor(url, options) { super(); this.options = options; this.messages = []; this.terminate = jest.fn(); workers.push(this); }
      postMessage(message) { this.messages.push(message); if (message.complete) answer(this); }
    }
    return { FakeWorker, workers };
  }
  const run = (answer, options) => {
    const { FakeWorker, workers } = createWorkerClass(answer);
    return { workers, learned: learnForRequestsInThread({ ...input, titles: [] }, { WorkerClass: FakeWorker, ...options }) };
  };

  test('sends bounded parts, without description hashes or the environment, and always ends the thread', async () => {
    const { FakeWorker, workers } = createWorkerClass(worker => worker.emit('message', { learned: 'done' }));
    const many = Array.from({ length: 2300 }, (_, index) => ({ ...entries[0], key: `movie:${index}` }));
    await expect(learnForRequestsInThread({ ...input, entries: many, titles: [] }, { WorkerClass: FakeWorker })).resolves.toBe('done');
    const [{ messages, options, terminate }] = workers;
    expect(messages.map(message => message.entries?.length ?? 'complete')).toEqual([1000, 1000, 300, 'complete']);
    expect(JSON.stringify([messages[0].entries[0], options.workerData])).not.toContain('descriptionHash');
    expect(options.env).toEqual({ LOG_LEVEL: 'fatal', FILE_LOGGING_ENABLED: 'false' });
    expect(terminate).toHaveBeenCalledTimes(1);
  });

  test.each([
    ['fails', worker => worker.emit('error', new Error('PRIVATE'))], ['ends early', worker => worker.emit('exit', 1)],
    ['answers something else', worker => worker.emit('message', {})],
  ])('a thread that %s is one short error', async (_name, answer) => {
    const { learned, workers } = run(answer);
    await expect(learned).rejects.toThrow(/^library_contents_thread_unavailable$/);
    expect(workers[0].terminate).toHaveBeenCalledTimes(1);
  });

  test('stops at once when asked to, and when it takes too long', async () => {
    const controller = new AbortController();
    const stopped = run(() => controller.abort(new Error('stopped')), { signal: controller.signal });
    await expect(stopped.learned).rejects.toThrow('stopped');
    expect(stopped.workers[0].terminate).toHaveBeenCalledTimes(1);
    const late = run(() => {}, { timeoutMs: 20 });
    await expect(late.learned).rejects.toMatchObject({ name: 'TimeoutError' });
    expect(late.workers[0].terminate).toHaveBeenCalledTimes(1);
    await expect(run(() => {}, { signal: AbortSignal.abort(new Error('already')) }).learned).rejects.toThrow('already');
  });
});
