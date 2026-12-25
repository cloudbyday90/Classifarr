/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import * as db from '../config/database.mjs';
import { createLogger } from '../utils/logger.mjs';
import { createContentsRequestRecorder } from './libraryContentsRequestRecorder.mjs';
import { createContentsScoreWorker } from './libraryContentsScoreWorker.mjs';

// Empty until the app has started, so classification works the same without it.
let recorder = null;

export const readContentsRequestRecorder = () => recorder;

/** From here on, classified requests are noted and scored. Only the normal start of the app calls this. */
export function startContentsRequestScoring({ database = db, logger = createLogger('LibraryContents'), ...options } = {}) {
  const worker = createContentsScoreWorker({ database, logger, ...options });
  const installed = createContentsRequestRecorder({ database, logger, onPending: () => worker.wake() });
  recorder = installed;
  worker.start();
  return {
    async stop() {
      if (recorder === installed) recorder = null;
      await worker.stop();
    },
  };
}
