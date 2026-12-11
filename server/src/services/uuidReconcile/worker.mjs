/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { createLogger } from '../../utils/logger.mjs';
import { RECONCILE_BATCH_SIZE, recordReconcileFailure, runReconcileBatch } from './batch.mjs';
import { readUpgradeWork, setUpgradeWorkPaused } from './status.mjs';
import { UUID_RECONCILE_REGISTRY } from './registry.mjs';

/**
 * One reconciler tick: the batches of a single enrolment, bounded by count and wall time.
 * The normal runtime runs ticks from the scheduler (admission applies); upgrade maintenance
 * runs the same tick from its coordinator. Both hold the reconciler's session lock, and
 * every batch runs on that lock's connection, so a lost lock also ends the transaction.
 */
export const RECONCILE_TICK_BOUNDS = Object.freeze({ batchSize: RECONCILE_BATCH_SIZE, maxBatches: 20, maxMs: 5_000 });
/** A complete enrolment is counted again at most this often, so a writer that left NULLs behind reopens it. */
export const RECONCILE_REVERIFY_AFTER = '10 minutes';
const CONTINUE = new Set(['filled', 'fill_done', 'reopened']);

const REASON_BY_CODE = new Map([
  ['55P03', 'database_busy'], ['40001', 'database_busy'], ['40P01', 'database_busy'],
  ['57014', 'batch_timeout'], ['25P04', 'batch_timeout'], ['23505', 'uid_conflict'],
]);
const CONNECTION_CODES = /^(?:08\w{3}|57P0[123]|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE)$/;

/** Fixed reason for a failed batch; error text never leaves this function. */
export function classifyReconcileError(error) {
  const code = typeof error?.code === 'string' ? error.code : '';
  if (REASON_BY_CODE.has(code)) return REASON_BY_CODE.get(code);
  if (CONNECTION_CODES.test(code) || error?.message === 'database_connection_lost') return 'database_unavailable';
  return 'batch_failed';
}

/** Which enrolment this tick serves: the first in registry order with work, else one due a re-check. */
async function chooseEnrolment(query, registry) {
  await query('BEGIN READ ONLY');
  try {
    await query("SET LOCAL statement_timeout = '5s'");
    await query("SET LOCAL lock_timeout = '1s'");
    const present = await query("SELECT to_regclass('public.schema_upgrade_work') IS NOT NULL AS present");
    if (present.rows[0]?.present !== true) { await query('COMMIT'); return null; }
    const { rows } = await query(`SELECT e.ordinality::int AS position, w.status,
        (w.status = 'complete' AND w.verified_at < now() - $3::interval) AS reverify_due
      FROM unnest($1::text[], $2::text[]) WITH ORDINALITY AS e(kind, key, ordinality)
      LEFT JOIN public.schema_upgrade_work w ON w.work_kind = e.kind AND w.work_key = e.key
      ORDER BY e.ordinality`,
    [registry.map(enrolment => enrolment.workKind), registry.map(enrolment => enrolment.referenceId), RECONCILE_REVERIFY_AFTER]);
    await query('COMMIT');
    const statusOf = new Map(rows.map(row => [registry[row.position - 1].referenceId, row.status]));
    // A reference copies its target's uid, so it waits while an enrolled backfill of that target
    // is not complete (still filling, paused or failed); it would only reopen sweep after sweep.
    const targetReady = enrolment => {
      const own = registry.find(other => other.mode === 'fill_own_uid' && other.table === enrolment.target.table);
      return !own || statusOf.get(own.referenceId) === 'complete';
    };
    const pick = rows.find(row => {
      const enrolment = registry[row.position - 1];
      if (enrolment.mode === 'fill_reference' && !targetReady(enrolment)) return false;
      return (row.status === null && enrolment.mode === 'fill_reference') || row.status === 'pending' || row.status === 'running';
    });
    if (pick) return { enrolment: registry[pick.position - 1], reverify: false };
    const due = rows.find(row => row.reverify_due === true
      && (registry[row.position - 1].mode !== 'fill_reference' || targetReady(registry[row.position - 1])));
    return due ? { enrolment: registry[due.position - 1], reverify: true } : null;
  } catch (error) {
    try { await query('ROLLBACK'); } catch { /* Connection loss ends the transaction too. */ }
    throw error;
  }
}

/**
 * Three cancellation layers: `stop()` (registered so scheduler shutdown or the upgrade
 * coordinator's stop ends the loop), the lock lease's `signal` (lock or connection loss),
 * and a saved `paused` status, read by every batch under the work row's lock. A batch
 * already running finishes within its own transaction limits; nothing after it starts.
 */
export function createReconcileWorker({ registry = UUID_RECONCILE_REGISTRY, fence, bounds = RECONCILE_TICK_BOUNDS,
  runBatch = runReconcileBatch, recordFailure = recordReconcileFailure, logger = createLogger('UuidReconcile'),
  monotonicNow = () => performance.now() }) {
  if (!['shared', 'exclusive'].includes(fence)) throw new Error('uuid_reconcile_fence_invalid');
  let stopped = false;
  const cancelled = signal => stopped || signal?.aborted === true;

  async function tick({ query, signal }) {
    if (registry.length === 0) return { status: 'idle', reason: 'nothing_enrolled' };
    if (cancelled(signal)) return { status: 'stopped' };
    let choice;
    let batches = 0;
    let last = null;
    try {
      choice = await chooseEnrolment(query, registry);
      if (!choice) return { status: 'idle', reason: 'nothing_to_do' };
      const startedAt = monotonicNow();
      while (batches < bounds.maxBatches && monotonicNow() - startedAt < bounds.maxMs) {
        if (cancelled(signal)) return { status: 'stopped', referenceId: choice.enrolment.referenceId, batches, outcome: last };
        last = (await runBatch({ query, enrolment: choice.enrolment, fence, batchSize: bounds.batchSize,
          reverify: choice.reverify && batches === 0 })).outcome;
        batches += 1;
        if (!CONTINUE.has(last)) break;
      }
      return { status: 'ran', referenceId: choice.enrolment.referenceId, batches, outcome: last };
    } catch (error) {
      // Lock or connection loss: the transaction is gone and nothing can be recorded on this session.
      if (signal?.aborted || !choice) throw error;
      const reasonId = classifyReconcileError(error);
      try { await recordFailure({ query, enrolment: choice.enrolment, reasonId }); }
      catch { /* The next tick retries; the failed batch committed nothing. */ }
      logger.warn('Upgrade preparation batch rolled back; it is retried on the next run', {
        referenceId: choice.enrolment.referenceId, reasonId, batches },
      { dedupeKey: `uuid-reconcile-failed:${choice.enrolment.referenceId}:${reasonId}`, dedupeWindowMs: 300_000 });
      return { status: 'error', referenceId: choice.enrolment.referenceId, reasonId, batches };
    }
  }

  return {
    tick,
    stop() { stopped = true; },
    get stopped() { return stopped; },
  };
}

/**
 * Upgrade maintenance's reconciler: the same tick under the exclusive maintenance lock the
 * process already holds, plus status and the administrator's pause and resume. The upgrade
 * coordinator calls `runTick` single-flight with its hold assessment. `database` is the
 * database module (`withSessionAdvisoryLock`, `withTransaction`, `query`, `DB_ADVISORY_LOCKS`).
 */
export function createUpgradeReconcileDriver({ database, registry = UUID_RECONCILE_REGISTRY,
  worker = createReconcileWorker({ registry, fence: 'exclusive' }) }) {
  return {
    async runTick() {
      if (registry.length === 0 || worker.stopped) return { status: 'idle', reason: 'nothing_enrolled' };
      let result = { status: 'busy' };
      const acquired = await database.withSessionAdvisoryLock(database.DB_ADVISORY_LOCKS.UUID_RECONCILE,
        async ({ signal, query }) => { result = await worker.tick({ signal, query }); });
      return acquired ? result : { status: 'deferred', reason: 'reconciler_busy' };
    },
    readWork: () => readUpgradeWork({ database, registry }),
    setPaused: (action, paused) => setUpgradeWorkPaused({ database, registry, action, paused }),
    stop: () => worker.stop(),
  };
}
