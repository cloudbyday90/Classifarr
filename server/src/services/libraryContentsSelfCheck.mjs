/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { createHash } from 'node:crypto';
import { createAutomaticEvaluationWorker } from './automaticEvaluationWorker.mjs';
import { createInventoryDiscoveryAdmission } from './inventoryDiscoveryAdmission.mjs';
import { createReplayCounts } from './libraryContentsReplayCounts.mjs';
import { REPLAY_REPORT_VERSION } from './libraryContentsReplayReport.mjs';
import { LIBRARY_CONTENTS_SCORE_VERSION, SIMILAR_TITLES_STATUS_IDS } from './libraryContentsScore.mjs';
import { createSelfCheckRepository } from './libraryContentsSelfCheckRepository.mjs';
import { replayInThread } from './libraryContentsSelfCheckThreadClient.mjs';

export const SELF_CHECK_LOCKS = Object.freeze({ movie: 0x4c434d56, tv: 0x4c435456 });
export const SELF_CHECK_REASON_IDS = Object.freeze({
  // Waiting
  BUSY: 'busy',
  MEMORY_PRESSURE: 'memory_pressure',
  MEMORY_UNKNOWN: 'memory_unknown',
  /** It goes on in the next minute, so that other scheduled work gets its turn. */
  PAUSED: 'paused',
  // Not possible
  NO_TITLES: 'no_titles',
  TOO_MUCH_CONTENT: 'too_much_content',
  TOO_MANY_DESCRIPTIONS: 'too_many_descriptions',
  // Failed
  DEADLINE: 'deadline',
  TEST_FAILED: 'test_failed',
});
const { BUSY, MEMORY_PRESSURE, MEMORY_UNKNOWN, PAUSED } = SELF_CHECK_REASON_IDS;
const WAITING_REASONS = [BUSY, MEMORY_PRESSURE, MEMORY_UNKNOWN, PAUSED];

/** A scheduled task holds one of a few places, so a long test gives it back and continues from what it saved. */
const RUN_MS = 120_000;
const SAVE_EVERY_MS = 15_000;
/** Only a thread that hangs takes this long: a run ends at the first step after RUN_MS. */
const DEADLINE_MS = 600_000;

const errors = { [BUSY]: 'library_contents_self_check_busy', [PAUSED]: 'library_contents_self_check_paused' };

export function selfCheckReason(error) {
  if (WAITING_REASONS.includes(error?.reason)) return error.reason;
  const waiting = Object.keys(errors).find(reason => errors[reason] === error?.message);
  if (waiting) return waiting;
  return error?.name === 'TimeoutError' || ['57014', '25P04'].includes(error?.code)
    ? SELF_CHECK_REASON_IDS.DEADLINE : SELF_CHECK_REASON_IDS.TEST_FAILED;
}

/**
 * Everything a test depends on, and what it counts. The same fingerprint gives the same report, so a test that was
 * interrupted before another number was added is not continued, and its report is not kept either.
 */
function fingerprintOf({ revision, descriptions, answerRows, policies }) {
  const hash = createHash('sha256').update(JSON.stringify([REPLAY_REPORT_VERSION, LIBRARY_CONTENTS_SCORE_VERSION, createReplayCounts(), revision,
    descriptions && [descriptions.status, descriptions.representation], answerRows, policies]));
  for (const description of descriptions?.hashes ?? []) hash.update(description);
  return hash.digest('hex');
}

/** A test is due when there was none, its time has come, it was interrupted, or the libraries or the formula changed. */
export function isSelfCheckDue({ libraries, status, check_due: checkDue, outdated, synced }) {
  if (libraries === 0) return false;
  if (!status || checkDue || status === 'running') return true;
  return ['complete', 'not_possible'].includes(status) && (outdated || synced);
}

/**
 * Tests the contents score on the libraries of one media type, in the background and one run at a time. It starts only
 * while nothing else is being done with the libraries, makes room when that changes, and continues after a restart.
 * Nothing reads the result to place a title.
 */
export function createSelfCheck(database, mediaType, { repository = createSelfCheckRepository(database, mediaType),
  withAdmission = createInventoryDiscoveryAdmission(database), runReplay = replayInThread, now = Date.now, runMs = RUN_MS,
  saveEveryMs = SAVE_EVERY_MS } = {}) {
  async function test(snapshot, state, signal) {
    const { revision: _revision, ...input } = snapshot;
    const { libraryIds, entries, descriptions } = input;
    const fingerprint = fingerprintOf(snapshot);
    const answer = result => ({ fingerprint, libraryIds, incomplete: descriptions?.status === SIMILAR_TITLES_STATUS_IDS.FAILED, ...result });
    if (state.has_report && state.input_fingerprint === fingerprint) return answer({ unchanged: true });
    if (entries.length === 0) return answer({ reason: SELF_CHECK_REASON_IDS.NO_TITLES });
    if (!descriptions) return answer({ reason: SELF_CHECK_REASON_IDS.TOO_MANY_DESCRIPTIONS });

    await repository.start(signal);
    const resume = await repository.readProgress(fingerprint, signal);
    const startedAt = now();
    let savedAt = startedAt;
    async function onProgress(progress) {
      const isOver = now() - startedAt >= runMs;
      if (!isOver && now() - savedAt < saveEveryMs) return;
      await repository.saveProgress(fingerprint, progress, signal);
      savedAt = now();
      if (isOver) throw new Error(errors[PAUSED]);
      await repository.assertIdle(signal);
    }
    const { report, limit } = await runReplay({ ...input, resume },
      { signal: AbortSignal.any([signal, AbortSignal.timeout(DEADLINE_MS)]), onProgress });
    return answer(limit ? { reason: SELF_CHECK_REASON_IDS.TOO_MUCH_CONTENT } : { report });
  }

  return createAutomaticEvaluationWorker({
    withSessionAdvisoryLock: database.withSessionAdvisoryLock, lock: SELF_CHECK_LOCKS[mediaType], now,
    repository: { ...repository,
      async readState(signal) {
        const state = await repository.readState(signal);
        return { ...state, cooling_down: !isSelfCheckDue(state) };
      },
      fail: (reason, signal) => (WAITING_REASONS.includes(reason) ? repository.wait(reason, signal) : repository.fail(reason, signal)),
    },
    withEvaluation: (callback, signal) => withAdmission(async (admitted) => {
      await repository.assertIdle(admitted);
      return callback(admitted);
    }, { signal }),
    runEvaluation: test, failureCode: selfCheckReason, deferredCodes: WAITING_REASONS,
  });
}
