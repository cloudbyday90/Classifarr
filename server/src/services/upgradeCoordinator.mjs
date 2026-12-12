/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { assessUpgradeHold } from './upgradeHoldAssessment.mjs';
import { createLogger } from '../utils/logger.mjs';
import { createUpgradeReconcileDriver } from './uuidReconcile/worker.mjs';
import { summarizeReconcileStep } from './uuidReconcile/status.mjs';
import { createPreContractDumpDriver } from './preContractDump/driver.mjs';
import { DUMP_HOLD_REASONS } from './preContractDump/reasons.mjs';
import { cancelContractGate, contractGateActionAvailability, presentApplyStatus, retryContractGate,
  summarizeApplyStep } from './contractGateRecord.mjs';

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

/** The backup's administrator actions, and why each is unavailable without a backup to control. */
const UNAVAILABLE_ACTIONS = Object.freeze({
  cancel: 'nothing_running',
  retry: 'nothing_to_retry',
  delete_oldest: 'storage_not_full',
  attest: 'backup_possible',
});

const pendingStep = id => ({ id, status: 'pending', progress: null, updatedAt: null, lastError: null });
const onlyBackupHolds = reasons => reasons.length > 0 && reasons.every(reason => DUMP_HOLD_REASONS.includes(reason));

/**
 * Owns the upgrade state while upgrade maintenance runs. Single-flight: the next check is
 * scheduled only after the previous one settles. stop() cancels the schedule; an in-flight
 * check finishes within its own limits and its result is discarded. Calls requestRerun at
 * most once, and only when a check succeeds with no reason left.
 *
 * With `reconcile` (the upgrade reconcile driver), each check first runs one bounded
 * reconciler tick under the exclusive maintenance lock this process holds, then reads the
 * saved work for the status, then assesses.
 *
 * With `dump` (the pre-contract backup driver), a check whose assessment names a backup
 * target and finds only backup reasons holding the update runs the backup inside the check
 * (so never twice at once and never beside a reconciler tick), then assesses again; the
 * update is ready as soon as the verified backup clears the last reason. Writes: the
 * reconciler's (`uid` columns and its work rows) and the backup's (its work row and the
 * backup directory). Logs stay off the database.
 *
 * The `apply` step is the saved contract gate record of the held file (the assessment reads
 * it). The update itself is applied by the maintenance re-run after the ready exit, through
 * the runner's gate, never here. An administrator may Cancel it while it waits to be applied
 * (it then stays held until Retry) and Retry it once it was cancelled or failed; both name
 * the record's revision. Writes: only those two changes to the gate record.
 */
export function createUpgradeCoordinator({ database, state, requestRerun, rerun, schemaEnvironment = {},
  assessment = null, assess = assessUpgradeHold, intervalMs = UPGRADE_ASSESSMENT_INTERVAL_MS, reconcile = null,
  dump = null, gateStore = { cancel: cancelContractGate, retry: retryContractGate }, now = () => new Date(),
  timers = { setTimeout, clearTimeout } }) {
  if (!Number.isSafeInteger(intervalMs) || intervalMs < 1) throw new Error('upgrade_assessment_interval_invalid');
  let stopped = false;
  let ready = false;
  let timer = null;
  let inFlight = null;
  let again = false;
  let work = [];
  let postgres = assessment?.postgres ?? null;
  let heldBefore = assessment?.heldBefore ?? null;
  let gate = assessment?.gate ?? null;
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

  /** One assessment; false when it failed (the update stays held). */
  const assessOnce = async () => {
    let result;
    try {
      result = await assess({ database, environment: schemaEnvironment });
      if (stopped) return null;
      // Closed set only: an unknown reason is a failed check, never a cleared hold.
      state.setReasons(result.reasons);
    } catch (error) {
      if (stopped) return null;
      check.lastFailedAt = now().toISOString();
      check.failure = 'assessment_failed';
      logger.warn('Upgrade maintenance could not check the held update; it stays held', { error: error?.message });
      return null;
    }
    check.lastCheckedAt = now().toISOString();
    check.failure = null;
    postgres = result.postgres ?? null;
    heldBefore = result.heldBefore ?? null;
    gate = result.gate ?? null;
    if (dump) await dump.refresh(result.dump ?? null);
    return result;
  };

  const runBackup = async target => {
    try {
      const outcome = await dump.runIfDue(target);
      return outcome?.ran === true || !['not_due', 'waiting_for_administrator', 'backoff'].includes(outcome?.reason);
    } catch (error) {
      logger.warn('The pre-contract backup could not be started; it is checked again shortly', { error: error?.message });
      return false;
    }
  };

  const runCheck = async () => {
    if (reconcile) {
      await runReconcile();
      if (stopped) return;
    }
    let result = await assessOnce();
    if (!result) return;
    if (dump && result.dump && onlyBackupHolds(result.reasons)) {
      const changed = await runBackup(result.dump);
      if (stopped) return;
      if (changed) result = await assessOnce();
      if (!result) return;
    }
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
    inFlight = runCheck().finally(() => {
      inFlight = null;
      if (again && !stopped && !ready) { again = false; checkNow(); } else schedule();
    });
    return inFlight;
  }

  /** A check now, or right after the one in flight (whose assessment may predate the change). */
  const checkSoon = () => {
    if (inFlight) { again = true; return; }
    checkNow().catch(error => logger.warn('Upgrade maintenance check after an administrator action failed', { error: error?.message }));
  };

  /** The backup's or its verification's last problem first, then the apply step's. */
  const stepLastError = steps => {
    const failed = steps.find(step => (step.id === 'backup' || step.id === 'verify') && step.lastError)
      ?? steps.find(step => step.id === 'apply' && step.lastError);
    return failed ? { step: failed.id, ...failed.lastError } : null;
  };

  const applyActions = () => {
    const available = !ready && !stopped ? contractGateActionAvailability(gate) : { cancel: false, retry: false };
    return [
      { id: 'cancel_apply', available: available.cancel, unavailableReason: available.cancel ? null : 'apply_not_waiting' },
      { id: 'retry_apply', available: available.retry, unavailableReason: available.retry ? null : 'apply_nothing_to_retry' },
    ];
  };

  const backupActions = () => {
    const available = new Map((dump?.actions() ?? []).map(action => [action.id, action]));
    return Object.entries(UNAVAILABLE_ACTIONS).map(([id, reason]) => {
      const action = !ready && !stopped ? available.get(id) : null;
      return action?.available ? { id, available: true, unavailableReason: null }
        : { id, available: false, unavailableReason: action?.unavailableReason ?? reason };
    });
  };

  const getStatus = () => {
    const { reasons } = state.getState();
    const backupSteps = dump ? dump.steps() : [pendingStep('backup'), pendingStep('verify')];
    const steps = UPGRADE_STEPS.map(id => {
      if (id === 'reconcile' && reconcile) return summarizeReconcileStep(work);
      if (id === 'apply') return summarizeApplyStep(gate);
      return backupSteps.find(step => step.id === id) ?? pendingStep(id);
    });
    const pausable = work.some(row => row.actions.pause);
    const resumable = work.some(row => row.actions.resume);
    return {
      mode: 'upgrade',
      state: ready ? 'ready' : 'held',
      reasons: reasons.map(id => (id === 'postgres_version_unsupported' && postgres ? { id, postgres: { ...postgres } } : { id })),
      heldBefore,
      steps,
      progress: { stepsComplete: steps.filter(step => step.status === 'complete').length, stepsTotal: UPGRADE_STEPS.length },
      lastError: stepLastError(steps),
      work: work.map(row => ({ ...row, actions: { ...row.actions } })),
      backup: dump?.status() ?? null,
      apply: presentApplyStatus(gate),
      actions: [
        ...backupActions(),
        ...applyActions(),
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

  /**
   * One backup action (`cancel`, `retry`, `deleteOldest`, `attest`) on the backup the
   * administrator saw. Refused once the update is ready or the coordinator stopped. A
   * change starts a check (after the one in flight), so a retried backup starts at once.
   */
  const backupAction = name => async (action, user) => {
    if (!dump || stopped || ready) return { outcome: 'unavailable', work: null };
    const result = await dump[name](action, user);
    if (result.outcome === 'changed') checkSoon();
    return result;
  };

  /**
   * Cancel or Retry of the held update's apply step, on the gate record the administrator saw.
   * Refused once the update is ready or the coordinator stopped. A change is logged with the
   * administrator (container log) and starts a check, so a retried update continues at once.
   */
  const applyAction = name => async (action, user) => {
    if (stopped || ready) return { outcome: 'unavailable', work: null };
    if (!gate || action.workKey !== gate.workKey) return { outcome: 'not_found', work: null };
    const result = await gateStore[name](database, action);
    if (result.work) gate = result.work;
    if (result.outcome === 'changed') {
      logger.warn(name === 'cancel' ? 'An administrator cancelled applying the held update; it stays held until Retry'
        : 'An administrator asked to apply the held update again', { heldBefore: action.workKey,
        userId: user?.userId ?? null, username: user?.username ?? null });
      checkSoon();
    }
    return result;
  };

  return {
    start() {
      // The start assessment's backup target, so the page shows the backup before the first check.
      if (dump && assessment?.dump) dump.refresh(assessment.dump);
      schedule();
    },
    stop() {
      stopped = true;
      reconcile?.stop();
      dump?.stop();
      if (timer) { timers.clearTimeout(timer); timer = null; }
      check.nextCheckAt = null;
    },
    checkNow,
    getStatus,
    pauseWork: action => setPaused(action, true),
    resumeWork: action => setPaused(action, false),
    backupActions: Object.freeze({
      cancel: backupAction('cancel'),
      retry: backupAction('retry'),
      deleteOldest: backupAction('deleteOldest'),
      attest: backupAction('attest'),
    }),
    applyActions: Object.freeze({
      cancel: applyAction('cancel'),
      retry: applyAction('retry'),
    }),
  };
}

/**
 * startUpgradeServer's coordinator hook: the first check is one interval after the start
 * assessment. The reconciler and the pre-contract backup run inside each check.
 */
export function startUpgradeCoordinator(context) {
  const coordinator = createUpgradeCoordinator({
    reconcile: createUpgradeReconcileDriver({ database: context.database }),
    dump: createPreContractDumpDriver({ database: context.database }), ...context });
  coordinator.start();
  return coordinator;
}
