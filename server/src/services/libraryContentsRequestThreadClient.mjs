/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { setImmediate as nextTurn } from 'node:timers/promises';
import { Worker } from 'node:worker_threads';

/** Copying one part takes a few milliseconds, so the main thread can answer requests in between. */
const ENTRIES_PER_MESSAGE = 1000;
/** Each title that a library already holds is learned around on its own: seconds each in a very large library on a slow computer. */
const TIMEOUT_MS = 5 * 60_000;

/**
 * Runs learnForRequests in a worker thread: learning ten thousand titles takes a few hundred milliseconds. The thread
 * runs fixed code, gets no environment, titles or descriptions, and has ended when this returns.
 */
export async function learnForRequestsInThread({ entries, ...input }, { signal, WorkerClass = Worker, timeoutMs = TIMEOUT_MS } = {}) {
  signal?.throwIfAborted();
  const worker = new WorkerClass(new URL('./libraryContentsRequestThread.mjs', import.meta.url), {
    workerData: { ...input, role: 'library-contents-request' }, env: { LOG_LEVEL: 'fatal', FILE_LOGGING_ENABLED: 'false' },
    execArgv: [], resourceLimits: { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 32 },
  });
  const abort = AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])]);
  let onAbort;
  try {
    const answer = new Promise((resolve, reject) => {
      const fail = () => reject(new Error('library_contents_thread_unavailable'));
      onAbort = () => reject(abort.reason);
      worker.on('message', message => (message?.learned ? resolve(message.learned) : fail()));
      worker.once('error', fail);
      worker.once('exit', fail);
      abort.addEventListener('abort', onAbort, { once: true });
    });
    answer.catch(() => {}); // swallow-error: the thread can fail while entries are still being sent; awaiting the answer reports it
    for (let index = 0; index < entries.length && !abort.aborted; index += ENTRIES_PER_MESSAGE) {
      worker.postMessage({ entries: entries.slice(index, index + ENTRIES_PER_MESSAGE)
        .map(({ key, libraryId, contents, identity }) => ({ key, libraryId, contents, identity })) });
      await nextTurn();
    }
    worker.postMessage({ complete: true });
    return await answer;
  } finally {
    abort.removeEventListener('abort', onAbort);
    await worker.terminate();
  }
}
