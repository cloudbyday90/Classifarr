/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { setImmediate as nextTurn } from 'node:timers/promises';
import { Worker } from 'node:worker_threads';

/** Copying one part takes a few milliseconds, so the main thread can answer requests in between. */
const ROWS_PER_MESSAGE = 1000;

/**
 * Runs replayLibraryContents in a worker thread. The thread runs fixed code and gets no environment. The vectors are
 * shared with it, not copied. It has ended when this returns, also after a cancellation.
 *
 * @param {object} input see replayLibraryContents
 * @param {object} options
 * @param {AbortSignal} options.signal
 * @param {(progress: { next: number, total: number, counts: object }) => Promise<void>} options.onProgress called for the
 *   latest step only when the one before has settled; an error it throws ends the replay
 */
export async function replayInThread({ entries, current: { items, requests }, ...input }, { signal, onProgress, WorkerClass = Worker }) {
  signal.throwIfAborted();
  const worker = new WorkerClass(new URL('./libraryContentsSelfCheckThread.mjs', import.meta.url), {
    workerData: { ...input, requests, role: 'library-contents-self-check' },
    env: { LOG_LEVEL: 'fatal', FILE_LOGGING_ENABLED: 'false' }, execArgv: [], stdout: true, stderr: true,
    resourceLimits: { maxOldGenerationSizeMb: 768, maxYoungGenerationSizeMb: 64 },
  });
  worker.stdout?.resume();
  worker.stderr?.resume();
  let onAbort, reporting = Promise.resolve(), latest = null;
  try {
    const finished = new Promise((resolve, reject) => {
      const fail = () => reject(new Error('library_contents_self_check_thread_unavailable'));
      onAbort = () => reject(signal.reason);
      worker.on('message', ({ result, progress }) => {
        if (result) return resolve(result);
        const waiting = latest !== null;
        latest = progress;
        if (waiting) return;
        reporting = reporting.then(async () => {
          const step = latest;
          latest = null;
          await onProgress(step);
        });
        reporting.catch(reject);
      });
      worker.once('error', fail);
      worker.once('messageerror', fail);
      worker.once('exit', fail);
      signal.addEventListener('abort', onAbort, { once: true });
    });
    finished.catch(() => {}); // swallow-error: it can fail while the entries are still being sent; awaiting it below reports that
    for (let index = 0; index < entries.length && !signal.aborted; index += ROWS_PER_MESSAGE) {
      worker.postMessage({ entries: entries.slice(index, index + ROWS_PER_MESSAGE), items: items.slice(index, index + ROWS_PER_MESSAGE) });
      await nextTurn();
    }
    worker.postMessage({ complete: true });
    return await finished;
  } finally {
    signal.removeEventListener('abort', onAbort);
    await worker.terminate();
    // A step that is still being saved must not overwrite what the caller saves next.
    await reporting.catch(() => {}); // swallow-error: a failed step has already ended the replay through reject
  }
}
