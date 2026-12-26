/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import * as db from '../config/database.mjs';
import { createLogger } from '../utils/logger.mjs';
import { CONTENTS_UNAVAILABLE_IDS, decideFromContents, isDecidedByContents } from './libraryContentsDecision.mjs';
import { createContentsModelSnapshots } from './libraryContentsModelSnapshot.mjs';
import { createContentsRequestRecorder } from './libraryContentsRequestRecorder.mjs';
import { createContentsScoreWorker } from './libraryContentsScoreWorker.mjs';

// Empty until the app has started, so classification works the same without it.
let recorder = null, decider = null;

export const readContentsRequestRecorder = () => recorder;

/** Takes the input of decideFromContents without `snapshot`, and gives its answer. */
export const readContentsDecider = () => decider;

function createContentsDecider({ database, logger, snapshots }) {
  return async (input) => {
    if (!isDecidedByContents(input)) return null;
    const answer = await decideFromContents({ ...input, snapshot: snapshots.take(input.request.mediaType) }, { database, logger });
    if (answer.unavailable === CONTENTS_UNAVAILABLE_IDS.NO_SNAPSHOT) snapshots.wake();
    return answer;
  };
}

/**
 * From here on, requests can be compared with what the libraries hold while they are decided, and classified requests
 * are noted and scored. Only the normal start of the app calls this.
 */
export function startContentsRequestScoring({ database = db, logger = createLogger('LibraryContents'), ...options } = {}) {
  const worker = createContentsScoreWorker({ database, logger, ...options });
  const snapshots = createContentsModelSnapshots({ database, logger, ...options });
  const installed = createContentsRequestRecorder({ database, logger, onPending: () => worker.wake() });
  recorder = installed;
  decider = createContentsDecider({ database, logger, snapshots });
  worker.start();
  snapshots.start();
  return {
    /** For a shutdown: no more reading in the background. A request that is still being classified is decided and noted as before. */
    stopReading: () => snapshots.stop(),
    async stop() {
      if (recorder === installed) recorder = decider = null;
      await Promise.all([worker.stop(), snapshots.stop()]);
    },
  };
}
