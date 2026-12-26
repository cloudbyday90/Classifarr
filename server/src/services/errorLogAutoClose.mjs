/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { AsyncResource } from 'node:async_hooks';
import { performance } from 'node:perf_hooks';
import { createLogger } from '../utils/logger.mjs';
import { projectLogData } from '../utils/logging/logDataProjection.mjs';
import { classifyDatabaseFailureCause } from './databaseFailureCause.mjs';

const MAX_ROWS = 500; // The LIMIT of the statement below.
const MAX_ROUNDS = 8;
const LOOK_AGAIN_MS = 3_600_000;

// Nobody waits for a close, so it can outlive the lock scope of its caller, which would then refuse it.
// Created at module evaluation, which precedes every lock scope, like the context of the log writer.
const closingContext = new AsyncResource('ErrorLogClosing');

// Loaded with the first close, so that importing this module never creates a connection pool.
const applicationDatabase = {
  withTransaction: async work => (await import('../config/database.mjs')).withTransaction(work),
};

/**
 * Closes open log entries of a problem that is proven to have recovered. Adds a note and one metadata key;
 * nothing else in an entry changes, and an entry that somebody already closed is left alone.
 *
 * `hold` keeps the newest entry open: `never`, `always`, or `when_frequent` (3 or more in the day before).
 */
export function createErrorLogCloser(database = applicationDatabase) {
  async function closeMatching({ level, module, message, metadataFilter, elapsedMs, hold, note, kind, proof }) {
    const calledAt = performance.now();
    // The stored form, so that a missing or shortened value still finds the entry it was written to.
    const filter = metadataFilter === undefined ? null : JSON.stringify(projectLogData(metadataFilter));
    const recovery = JSON.stringify({ version: 1, kind, proof });
    let closed = 0;
    for (let round = 0; round < MAX_ROUNDS; round++) {
      const { rows } = await database.withTransaction(async client => {
        await client.query("SET LOCAL statement_timeout = '3s'; SET LOCAL lock_timeout = '1s'; SET LOCAL transaction_timeout = '5s'");
        // Waiting for a connection must not move the cut-off past the start of the proving run.
        const secondsAgo = (elapsedMs + performance.now() - calledAt) / 1000;
        return client.query(`
          WITH cut AS (
            SELECT (clock_timestamp() - make_interval(secs => $5::double precision))::timestamp AS at
          ), prior AS (
            SELECT count(*)::int AS n FROM error_log, cut
            WHERE level = $1 AND module = $2 AND message = $3
              AND ($4::jsonb IS NULL OR metadata @> $4::jsonb)
              AND created_at < cut.at AND created_at >= cut.at - INTERVAL '24 hours'
          ), newest AS (
            SELECT e.error_id FROM error_log e, cut
            WHERE e.resolved = false AND e.level = $1 AND e.module = $2 AND e.message = $3
              AND ($4::jsonb IS NULL OR e.metadata @> $4::jsonb) AND e.created_at < cut.at
            ORDER BY e.created_at DESC, e.error_id DESC LIMIT 1
          ), picked AS (
            SELECT e.error_id FROM error_log e, cut, prior
            WHERE e.resolved = false AND e.level = $1 AND e.module = $2 AND e.message = $3
              AND ($4::jsonb IS NULL OR e.metadata @> $4::jsonb) AND e.created_at < cut.at
              AND NOT (($6 = 'always' OR ($6 = 'when_frequent' AND prior.n >= 3))
                       AND e.error_id = (SELECT error_id FROM newest))
            ORDER BY e.created_at, e.error_id LIMIT 500
            FOR UPDATE OF e SKIP LOCKED
          )
          UPDATE error_log e SET resolved = true, resolved_at = CURRENT_TIMESTAMP, resolution_notes = $7,
            metadata = COALESCE(e.metadata, '{}'::jsonb) || jsonb_build_object('automaticRecovery',
              $8::jsonb || jsonb_build_object('failuresInPriorDay', prior.n, 'observedAt', CURRENT_TIMESTAMP))
          FROM picked, prior
          WHERE e.error_id = picked.error_id AND e.resolved = false
          RETURNING e.error_id
        `, [level, module, message, filter, secondsAgo, hold, note, recovery]);
      });
      closed += rows.length;
      if (rows.length < MAX_ROWS) break;
    }
    return closed;
  }

  return Object.freeze({
    /** @returns {Promise<number>} how many entries were closed */
    close: request => closingContext.runInAsyncScope(closeMatching, null, request),
  });
}

/**
 * Decides when to look. After a proven recovery it looks once and then at most once an hour, unless the problem
 * comes back in between. An unknown key looks at once, which covers a restart and entries from before an update.
 *
 * Callers do not wait for `recovered`. It never rejects and never logs above `debug`: a warning written here
 * would itself be an open entry.
 */
export function createErrorLogRecovery({ closer = errorLogCloser, now = () => performance.now(),
  log = createLogger('ErrorLogRecovery') } = {}) {
  const nextLooks = new Map();
  const close = async request => {
    try { await closer.close(request); } catch (error) {
      log.debug('Recovered log entries stay open until the next look', {
        kind: request.kind, failureCauseId: classifyDatabaseFailureCause(error),
      });
    }
  };
  return Object.freeze({
    async recovered(key, requests) {
      const time = now();
      if (time < (nextLooks.get(key) ?? time)) return;
      nextLooks.set(key, time + LOOK_AGAIN_MS);
      // Together, because each request counts its cut-off back from the moment it is called.
      await Promise.all(requests.map(close));
    },
    failed(key) { nextLooks.delete(key); },
  });
}

export const errorLogCloser = createErrorLogCloser();
export const errorLogRecovery = createErrorLogRecovery();
