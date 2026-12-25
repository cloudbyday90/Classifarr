/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { backgroundResourceAdmission } from './backgroundResourceAdmission.mjs';
import { INVENTORY_DESCRIPTION_REFRESH_STATE_SQL } from './inventoryDescriptionRefreshRepository.mjs';
import { createContentsRequestScorer } from './libraryContentsRequestScoring.mjs';
import { claimContentsScoreRequests, closeUnfinishedContentsScores, hasPendingContentsScores,
  saveContentsScore } from './libraryContentsScoreRepository.mjs';

const REQUESTS_PER_RUN = 10;
const AFTER_START_MS = 60_000;
const AFTER_REQUEST_MS = 5_000;
const NEXT_RUN_MS = 1_000;
const WHILE_BUSY_MS = 30_000;
const AFTER_FAILURE_MS = 5 * 60_000;

/**
 * Scores the noted requests in the background, one run at a time. It starts only while no request is being classified
 * and no library is being synced, and what it has not finished when the app stops is still noted after a restart.
 */
export function createContentsScoreWorker({ database, logger, admission = backgroundResourceAdmission,
  scoreRequests = createContentsRequestScorer(database) }) {
  const stopping = new AbortController();
  let timer = null, active = null, wokenDuringRun = false;

  async function scoreClaimed(embeddingConfig) {
    const claimed = await claimContentsScoreRequests(database, { limit: REQUESTS_PER_RUN });
    const failures = [];
    for (const mediaType of new Set(claimed.map(request => request.mediaType))) {
      const requests = claimed.filter(request => request.mediaType === mediaType);
      for await (const scored of scoreRequests({ mediaType, requests, embeddingConfig, signal: stopping.signal })) {
        // One request that cannot be scored or saved must not use up the attempts of the others.
        try {
          if (scored.error) throw scored.error;
          await saveContentsScore(database, scored);
        } catch (error) { failures.push(error); }
      }
    }
    if (failures.length > 0) throw failures[0];
  }

  /** @returns {Promise<number | null>} when to look again; null when nothing is waiting */
  async function run() {
    await closeUnfinishedContentsScores(database);
    if (!await hasPendingContentsScores(database)) return null;
    const { rows: [state] } = await database.query(INVENTORY_DESCRIPTION_REFRESH_STATE_SQL);
    const permit = state?.busy ? { allowed: false } : admission.tryAcquire('embedding');
    if (!permit.allowed) return WHILE_BUSY_MS;
    try { await scoreClaimed(state ?? null); } finally { permit.release(); }
    return NEXT_RUN_MS;
  }

  function schedule(delayMs) {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      active = run().catch((error) => {
        if (!stopping.signal.aborted) logger.warn('Scoring from library contents will be tried again', { error: error.message });
        return AFTER_FAILURE_MS;
      }).then((next) => {
        active = null;
        const delay = next ?? (wokenDuringRun ? AFTER_REQUEST_MS : null);
        wokenDuringRun = false;
        if (delay !== null && !stopping.signal.aborted) schedule(delay);
      });
    }, delayMs);
    timer.unref();
  }

  return {
    run,
    start() { schedule(AFTER_START_MS); },
    /** A request was noted. An earlier time that is already set stays. */
    wake() {
      if (active) wokenDuringRun = true;
      else if (!timer && !stopping.signal.aborted) schedule(AFTER_REQUEST_MS);
    },
    async stop() {
      stopping.abort(new Error('contents_scoring_stopped'));
      clearTimeout(timer);
      await active;
    },
  };
}
