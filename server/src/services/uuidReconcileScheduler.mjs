/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import * as database from '../config/database.mjs';
import { createReconcileWorker } from './uuidReconcile/worker.mjs';
import { UUID_RECONCILE_REGISTRY } from './uuidReconcile/registry.mjs';

export const UUID_RECONCILE_TASK = 'uuid-reconcile';
/** Every 30 s, the reclassification coordinator's cadence; noOverlap and scheduler admission apply. */
export const UUID_RECONCILE_CRON = '*/30 * * * * *';

/**
 * Normal runtime: one bounded reconciler tick per scheduler run. The task body is admitted
 * by the scheduler's runner, then holds the reconciler's session lock on one pooled
 * connection and runs every batch on it. With nothing enrolled it returns before touching
 * the database. `scheduler.resetState()` stops the worker.
 */
export function registerUuidReconcileSchedule(scheduler, { db = database, registry = UUID_RECONCILE_REGISTRY,
  worker = createReconcileWorker({ registry, fence: 'shared' }) } = {}) {
  scheduler.uuidReconcileWorker?.stop();
  scheduler.uuidReconcileWorker = worker;
  const run = async () => {
    if (registry.length === 0 || worker.stopped) return { status: 'idle', reason: 'nothing_enrolled' };
    let result = { status: 'busy' };
    const acquired = await db.withSessionAdvisoryLock(db.DB_ADVISORY_LOCKS.UUID_RECONCILE,
      async ({ signal, query }) => { result = await worker.tick({ signal, query }); });
    return acquired ? result : { status: 'deferred', reason: 'reconciler_busy' };
  };
  scheduler.schedule(UUID_RECONCILE_TASK, UUID_RECONCILE_CRON, run, null, { noOverlap: true, quiet: true });
}
