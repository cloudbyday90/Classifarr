/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { assessUpgradeHold } from './upgradeHoldAssessment.mjs';
import { createLogger } from '../utils/logger.mjs';
import { createUpgradeReconcileDriver } from './uuidReconcile/worker.mjs';
import { summarizeReconcileStep } from './uuidReconcile/status.mjs';

// stdout and files only: upgrade maintenance never binds the logger to the database.
const logger = createLogger('UpgradeCoordinator');

/**
 * One read-only assessment every 30 s. Each is a single READ ONLY transaction on one
 * pooled connection (5 s statement and 1 s lock limits, a 5 s pool connect limit),
 * destroyed afterwards. A hold that clears while the server is up (an external
 * PostgreSQL upgraded underneath) reaches the ready exit within about half a minute.
 */
export const UPGRADE_ASSESSMENT_INTERVAL_MS = 30_000;

/** The pre-contract sequence, in order. Saved status per step arrives with the work that runs it. */
export const UPGRADE_STEPS = Object.freeze(['reconcile', 'backup', 'verify', 'apply']);

/** Administrator actions that have no work to control yet, and why. */
const UNAVAILABLE_ACTIONS = Object.freeze({
  cancel: 'nothing_running',
  retry: 'nothing_to_retry',
});

const unavailable = id => Object.freeze({ accepted: false, code: 'action_unavailable', action: id,
  reason: UNAVAILABLE_ACTIONS[id] });

const pendingStep = id => ({ id, status: 'pending', progress: null, updatedAt: null, lastError: null });

/**
 * Owns the upgrade state while upgrade maintenance runs. Single-flight: the next check is
 * scheduled only after the previous one settles. stop() cancels the schedule; an in-flight
 * check finishes within its own limits and its result is discarded. Calls requestRerun at
 * most once, and only when a check succeeds with no reason left.
 *
 * With `reconcile` (the upgrade reconcile driver), each check first runs one bounded
 * reconciler tick under the exclusive maintenance lock this process holds, then reads the
 * saved work for the status, then assesses. The only writes are the reconciler's own:
 * enrolled `uid` columns and its `schema_upgrade_work` rows. Logs stay off the database.
 */
export function createUpgradeCoordinator({ database, state, requestRerun, rerun, schemaEnvironment = {},
  assessment = null, assess = assessUpgradeHold, intervalMs = UPGRADE_ASSESSMENT_INTERVAL_MS, reconcile = null,
  now = () => new Date(), timers = { setTimeout, clearTimeout } }) {
  if (!Number.isSafeInteger(intervalMs) || intervalMs < 1) throw new Error('upgrade_assessment_interval_invalid');
  let stopped = false;
  let ready = false;
  let timer = null;
  let inFlight = null;
  let work = [];
  let postgres = assessment?.postgres ?? null;
  let heldBefore = assessment?.heldBefore ?? null;
  const check = { lastCheckedAt: assessment ? now().toISOString() : null, nextCheckAt: null, lastFailedAt: null, failure: null };

  const schedule = () => {
    if (stopped || ready) return;
    check.nextCheckAt = new Date(now().getTime() + intervalMs).toISOString();
    timer = timers.setTimeout(() => { timer = null; checkNow(); }, intervalMs);
    timer?.unref?.();
  };

  const refreshWork = async () => {
    try { work = await reconcile.readWork(); }
    catch { logger.warn('Upgrade maintenance could not read saved preparation status'); }
  };

  const runReconcile = async () => {
    try {
      const result = await reconcile.runTick();
      if (result?.status === 'error') logger.warn('Upgrade preparation batch rolled back', { reasonId: result.reasonId });
    } catch {
      logger.warn('Upgrade preparation could not run; it is retried on the next check');
    }
    if (!stopped) await refreshWork();
  };

  const runCheck = async () => {
    if (reconcile) {
      await runReconcile();
      if (stopped) return;
    }
    let result;
    try {
      result = await assess({ database, environment: schemaEnvironment });
      if (stopped) return;
      // Closed set only: an unknown reason is a failed check, never a cleared hold.
      state.setReasons(result.reasons);
    } catch (error) {
      if (stopped) return;
      check.lastFailedAt = now().toISOString();
      check.failure = 'assessment_failed';
      logger.warn('Upgrade maintenance could not check the held update; it stays held', { error: error?.message });
      return;
    }
    check.lastCheckedAt = now().toISOString();
    check.failure = null;
    postgres = result.postgres ?? null;
    heldBefore = result.heldBefore ?? null;
    if (result.reasons.length === 0) {
      ready = true;
      check.nextCheckAt = null;
      requestRerun('cleared');
    }
  };

  function checkNow() {
    if (stopped || ready) return Promise.resolve();
    if (inFlight) return inFlight;
    if (timer) { timers.clearTimeout(timer); timer = null; }
    inFlight = runCheck().finally(() => { inFlight = null; schedule(); });
    return inFlight;
  }

  const getStatus = () => {
    const { reasons } = state.getState();
    const steps = UPGRADE_STEPS.map(id => (id === 'reconcile' && reconcile ? summarizeReconcileStep(work) : pendingStep(id)));
    const pausable = work.some(row => row.actions.pause);
    const resumable = work.some(row => row.actions.resume);
    return {
      mode: 'upgrade',
      state: ready ? 'ready' : 'held',
      reasons: reasons.map(id => (id === 'postgres_version_unsupported' && postgres ? { id, postgres: { ...postgres } } : { id })),
      heldBefore,
      steps,
      progress: { stepsComplete: steps.filter(step => step.status === 'complete').length, stepsTotal: UPGRADE_STEPS.length },
      lastError: null,
      work: work.map(row => ({ ...row, actions: { ...row.actions } })),
      actions: [
        ...Object.entries(UNAVAILABLE_ACTIONS).map(([id, reason]) => ({ id, available: false, unavailableReason: reason })),
        { id: 'pause', available: pausable, unavailableReason: pausable ? null : 'nothing_to_pause' },
        { id: 'resume', available: resumable, unavailableReason: resumable ? null : 'nothing_paused' },
      ],
      rerun,
      check: { intervalMs, ...check },
    };
  };

  /**
   * Pause or resume one work row, named by kind, key and the revision the administrator
   * saw. Refused once the update is ready or the coordinator stopped. A changed row
   * refreshes the saved status and starts a check, which joins one already in flight.
   */
  const setPaused = async (action, paused) => {
    if (!reconcile || stopped || ready) return { outcome: 'unavailable', work: null };
    const outcome = await reconcile.setPaused(action, paused);
    if (outcome.outcome === 'changed') {
      await refreshWork();
      checkNow().catch(error => logger.warn('Upgrade maintenance check after a preparation change failed', { error: error?.message }));
    }
    return outcome;
  };

  return {
    start() { schedule(); },
    stop() {
      stopped = true;
      reconcile?.stop();
      if (timer) { timers.clearTimeout(timer); timer = null; }
      check.nextCheckAt = null;
    },
    checkNow,
    getStatus,
    cancel: () => unavailable('cancel'),
    retry: () => unavailable('retry'),
    pauseWork: action => setPaused(action, true),
    resumeWork: action => setPaused(action, false),
  };
}

/**
 * startUpgradeServer's coordinator hook: the first check is one interval after the start
 * assessment. The reconciler runs inside each check.
 */
export function startUpgradeCoordinator(context) {
  const coordinator = createUpgradeCoordinator({
    reconcile: createUpgradeReconcileDriver({ database: context.database }), ...context });
  coordinator.start();
  return coordinator;
}
