/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { AsyncResource } from 'node:async_hooks';
import { performance } from 'node:perf_hooks';
import { createLogger } from '../utils/logger.mjs';
import { classifyDatabaseFailureCause } from './databaseFailureCause.mjs';
import { errorLogCloser } from './errorLogAutoClose.mjs';
import { scheduledTaskFailureMessage } from './schedulerTaskRecovery.mjs';

const MODULE = 'SizeLimit';
const REST_MS = 86_400_000;

const learnedFit = (kind, titles) => ({
  message: `The ${kind} libraries are too large for the learned library fit`,
  limit: `The learned library fit works up to 50,000 ${titles}, 64 libraries and 250,000 different facts about their titles.`,
  effect: `Scoring does not use what the titles of a library have in common, so more ${titles} may wait for a review.`,
  stillWorks: 'Policies, similar titles, AI review and manual placement work as before.',
});
const evaluation = (name, limit, replaces) => ({
  message: `There is more data than the ${name} can read at once`, limit,
  effect: `The ${name} is paused.`,
  stillWorks: 'Classification and placement are not affected.', replaces,
});
const SAVED_DECISIONS = 'It reads a fixed number of saved decisions and libraries of its time window.';

/** Every part of Classifarr that stops at a size, with what an operator needs to know about it. */
export const SIZE_LIMIT_PARTS = Object.freeze({
  learned_fit_movie: learnedFit('movie', 'movies'),
  learned_fit_tv: learnedFit('TV', 'TV shows'),
  description_refresh: {
    message: 'The libraries are too large for similar-title data',
    limit: 'Similar-title data works up to 100,000 title descriptions.',
    effect: 'Similar titles are not refreshed any more, so they are missing from scoring and from the AI review.',
    stillWorks: 'Policies, the learned library fit, AI review and manual placement work as before.',
  },
  policy_comparison: evaluation('policy comparison', 'It reads up to 10,000 title descriptions and 64 libraries, and fewer descriptions with an embedding model of more than 2,000 dimensions.',
    // Failures from before this notice existed. Only here did they name their cause, so that no other one is closed.
    { task: 'automatic-source-pair-evaluation', taskFailureCode: 'automatic_source_pair_evaluation_unavailable:evidence_budget' }),
  destination_review: evaluation('review of saved destinations', SAVED_DECISIONS),
  evidence_audit: evaluation('evidence audit', SAVED_DECISIONS),
  purpose_review: evaluation('summary of destination reviews', SAVED_DECISIONS),
});

// A notice can outlive the lock scope of the task or request that caused it, which would then refuse its queries.
const noticeContext = new AsyncResource('SizeLimitNotice');

/**
 * A size limit is no fault that a repetition could heal. It is reported once in plain words, and the entry closes
 * by itself when the size is back under the limit. Callers need not wait, and nothing here ever rejects.
 */
export function createSizeLimitNotice({ database = null, closer = errorLogCloser, log = createLogger(MODULE) } = {}) {
  const known = new Map(); // What the log already says about each part: 'over' or 'under'.
  let work = Promise.resolve();

  function change(partId, state, write) {
    if (known.get(partId) === state) return Promise.resolve();
    known.set(partId, state);
    work = work.then(() => noticeContext.runInAsyncScope(write, null, SIZE_LIMIT_PARTS[partId])).catch(error => {
      if (known.get(partId) === state) known.delete(partId); // The next call tries again.
      log.debug('The notice about a size limit was not updated', { partId, failureCauseId: classifyDatabaseFailureCause(error) });
    });
    return work;
  }

  return Object.freeze({
    /** @param {object} [current] the counts that crossed the limit, if they are known */
    reached: (partId, current) => change(partId, 'over', async ({ message, replaces, ...explanation }) => {
      const db = database ?? await import('../config/database.mjs');
      const { rows } = await db.query(`SELECT 1 FROM error_log
        WHERE resolved = false AND level = 'WARN' AND module = $1 AND message = $2 LIMIT 1`, [MODULE, message]);
      if (!rows.length && !await log.warn(message, { ...explanation, ...(current ? { current } : {}),
        closes: 'This entry closes by itself when the size is back under the limit.' })) throw new Error('size_limit_notice_not_saved');
      if (replaces) {
        await closer.close({ level: 'ERROR', module: 'SchedulerService', message: scheduledTaskFailureMessage(replaces.task),
          metadataFilter: { taskFailureCode: replaces.taskFailureCode }, elapsedMs: 0, hold: 'never', kind: 'size_limit_reported', proof: partId,
          note: `Closed automatically. One entry of ${MODULE} now explains this. The original details are unchanged.` });
      }
    }),
    cleared: partId => change(partId, 'under', ({ message }) => closer.close({ level: 'WARN', module: MODULE, message,
      elapsedMs: 0, hold: 'never', kind: 'size_limit_ended', proof: partId,
      note: 'Closed automatically. This limit does not apply any more. The original details are unchanged.' })),
  });
}

export const sizeLimitNotice = createSizeLimitNotice();

// The task read everything that it needs, or it needs nothing any more.
const NOT_LIMITED = new Set(['evaluated', 'unchanged', 'up_to_date', 'warming_cache', 'empty_corpus', 'disabled', 'unsupported_provider']);
const PAUSED = Object.freeze({ status: 'paused', reason: 'size_limit' });

/**
 * Wraps the work of a scheduled task that stops at a size. Above the limit the task rests for a day, or until a
 * restart, and then looks again. Every other result passes unchanged.
 */
export function withSizeLimit(partId, attempt, { notice = sizeLimitNotice, steadyNow = () => performance.now() } = {}) {
  let restsUntil = -Infinity;
  return async () => {
    if (steadyNow() < restsUntil) return PAUSED;
    const result = await attempt();
    if (result?.status === 'failed' && result.reason === 'evidence_budget') {
      restsUntil = steadyNow() + REST_MS;
      await notice.reached(partId);
      return PAUSED;
    }
    if (NOT_LIMITED.has(result?.status === 'deferred' ? result.reason : result?.status)) await notice.cleared(partId);
    return result;
  };
}
