/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { performance } from 'node:perf_hooks';
import * as db from '../config/database.mjs';
import { createSelfCheck } from './libraryContentsSelfCheck.mjs';

export const SELF_CHECK_TASK = 'library-contents-self-check';
export const SELF_CHECK_STARTUP_MS = 300_000;

/** Every minute asks whether a test is due, which is one small query per media type. */
export function registerSelfCheckSchedule(scheduler, { workers = ['movie', 'tv'].map(mediaType => createSelfCheck(db, mediaType)),
  steadyNow = () => performance.now() } = {}) {
  scheduler.libraryContentsSelfCheckWorker?.stop();
  scheduler.libraryContentsSelfCheckWorker = { stop: () => workers.forEach(worker => worker.stop()) };
  const start = steadyNow();
  const run = async () => {
    // The schedule may tick before the delayed first run.
    if (steadyNow() - start < SELF_CHECK_STARTUP_MS) return { status: 'deferred', reason: 'startup' };
    for (const worker of workers) {
      const result = await worker.run();
      if (result.status === 'failed') throw new Error(`library_contents_self_check_unavailable:${result.reason}`);
      // One test per run, so that other scheduled work gets its turn.
      if (result.status !== 'cooldown') return result;
    }
    return { status: 'cooldown' };
  };
  scheduler.schedule(SELF_CHECK_TASK, '* * * * *', run, null, { noOverlap: true });
  scheduler.scheduleInitial(SELF_CHECK_TASK, SELF_CHECK_STARTUP_MS, run);
}
