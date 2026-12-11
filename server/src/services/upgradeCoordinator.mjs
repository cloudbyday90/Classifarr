/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { assessUpgradeHold } from './upgradeHoldAssessment.mjs';
import { createLogger } from '../utils/logger.mjs';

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

/** Administrator actions. Each reports why it is unavailable until the work it controls exists. */
const UPGRADE_ACTIONS = Object.freeze({
  cancel: 'nothing_running',
  retry: 'nothing_to_retry',
});

const unavailable = id => Object.freeze({ accepted: false, code: 'action_unavailable', action: id,
  reason: UPGRADE_ACTIONS[id] });

/**
 * Owns the upgrade state while upgrade maintenance runs. Single-flight: the next check is
 * scheduled only after the previous one settles. stop() cancels the schedule; an in-flight
 * check finishes within its own limits and its result is discarded. Calls requestRerun at
 * most once, and only when a check succeeds with no reason left. Writes nothing.
 */
export function createUpgradeCoordinator({ database, state, requestRerun, rerun, schemaEnvironment = {},
  assessment = null, assess = assessUpgradeHold, intervalMs = UPGRADE_ASSESSMENT_INTERVAL_MS,
  now = () => new Date(), timers = { setTimeout, clearTimeout } }) {
  if (!Number.isSafeInteger(intervalMs) || intervalMs < 1) throw new Error('upgrade_assessment_interval_invalid');
  let stopped = false;
  let ready = false;
  let timer = null;
  let inFlight = null;
  let postgres = assessment?.postgres ?? null;
  let heldBefore = assessment?.heldBefore ?? null;
  const check = { lastCheckedAt: assessment ? now().toISOString() : null, nextCheckAt: null, lastFailedAt: null, failure: null };

  const schedule = () => {
    if (stopped || ready) return;
    check.nextCheckAt = new Date(now().getTime() + intervalMs).toISOString();
    timer = timers.setTimeout(() => { timer = null; checkNow(); }, intervalMs);
    timer?.unref?.();
  };

  const runCheck = async () => {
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
    return {
      mode: 'upgrade',
      state: ready ? 'ready' : 'held',
      reasons: reasons.map(id => (id === 'postgres_version_unsupported' && postgres ? { id, postgres: { ...postgres } } : { id })),
      heldBefore,
      steps: UPGRADE_STEPS.map(id => ({ id, status: 'pending', progress: null, updatedAt: null })),
      progress: { stepsComplete: 0, stepsTotal: UPGRADE_STEPS.length },
      lastError: null,
      actions: Object.entries(UPGRADE_ACTIONS).map(([id, reason]) => ({ id, available: false, unavailableReason: reason })),
      rerun,
      check: { intervalMs, ...check },
    };
  };

  return {
    start() { schedule(); },
    stop() {
      stopped = true;
      if (timer) { timers.clearTimeout(timer); timer = null; }
      check.nextCheckAt = null;
    },
    checkNow,
    getStatus,
    cancel: () => unavailable('cancel'),
    retry: () => unavailable('retry'),
  };
}

/** startUpgradeServer's coordinator hook: the first check is one interval after the start assessment. */
export function startUpgradeCoordinator(context) {
  const coordinator = createUpgradeCoordinator(context);
  coordinator.start();
  return coordinator;
}
