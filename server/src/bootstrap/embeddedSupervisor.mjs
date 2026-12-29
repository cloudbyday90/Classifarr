/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { setTimeout as sleep } from 'node:timers/promises';
import { waitForEmbeddedExit } from './embeddedChildProcess.mjs';
import { watchEmbeddedDatabase } from './embeddedDatabaseMonitor.mjs';
import { SCHEMA_MAINTENANCE_HELD_EXIT, UPGRADE_READY_EXIT, UPGRADE_RESTORE_RESTART_EXIT } from '../config/upgradeMaintenanceContract.mjs';

const exitedWith = (result, code) => result?.signal === null && result.code === code;
// Stops that nobody asked for. The next start tells the operator about them.
const NOTED_STOPS = ['database_process_ended', 'database_lock_missing', 'database_lock_changed', 'application_exit'];
const UNANSWERED_START = ['database_operation_timeout', 'database_operation_unjoined'];

/**
 * Docker owns restart policy; this owns drain order. One deliberate exception: a held
 * upgrade. Maintenance that exits SCHEMA_MAINTENANCE_HELD_EXIT starts the upgrade
 * maintenance child instead of the application. When that child exits
 * UPGRADE_READY_EXIT, this supervisor re-runs schema maintenance once, in process,
 * and then starts the application. The budget is one re-run per supervisor start:
 * a second hold stays in upgrade maintenance, and a second ready exit ends the
 * supervisor so the container's restart policy decides. No other failure is retried.
 *
 * `openNotices` gives a function that sends notices to a normal application. `leaveStopNote` keeps the reason of a
 * stop that nobody asked for. Both are best effort and never change what the supervisor does.
 */
export async function runEmbeddedSupervisor({
  database, startApplication, processRef = process, report: diagnostic = () => {},
  delay = sleep, waitForExit = waitForEmbeddedExit, startMaintenance = null,
  attachRuntimeMaintenance = null, startUpgradeApplication = null,
  maintenanceTimeoutMs = 200_000,
  maintenanceOnly = false, openNotices = null, leaveStopNote = null,
}) {
  if (typeof maintenanceOnly !== 'boolean' || (maintenanceOnly
    && (typeof startMaintenance !== 'function' || startApplication != null || attachRuntimeMaintenance != null))) {
    throw new Error('maintenance_only_composition_invalid');
  }
  if (startUpgradeApplication !== null && (typeof startUpgradeApplication !== 'function'
    || typeof startMaintenance !== 'function' || maintenanceOnly)) throw new Error('upgrade_composition_invalid');
  const monitor = new AbortController();
  const adoption = new AbortController();
  const report = (...args) => { try { diagnostic(...args); } catch { /* diagnostics cannot interrupt cleanup */ } };
  const operationReason = error => ['database_operation_timeout', 'database_operation_cancelled', 'database_operation_unjoined']
    .includes(error?.code) ? error.code : undefined;
  let request;
  let wake;
  const stopped = new Promise(resolve => { wake = resolve; });
  const requestStop = event => {
    if (request) { if (event.failed) request.failed = true; return; }
    request = event; adoption.abort(); wake();
  };
  // The application often notices first that its database is gone, and exits because of it.
  const reasonToNote = () => {
    if (!request.failed || !NOTED_STOPS.includes(request.reason)) return null;
    if (request.reason !== 'application_exit') return request.reason;
    try { return database.processState() === 'gone' ? 'database_process_ended' : request.reason; }
    catch { return request.reason; }
  };
  const onTerm = () => requestStop({ reason: 'SIGTERM', failed: false });
  const onInt = () => requestStop({ reason: 'SIGINT', failed: false });
  processRef.on('SIGTERM', onTerm);
  processRef.on('SIGINT', onInt);
  let application;
  let applicationKind;
  let maintenance;
  let maintenanceStopped = true;
  let watching;
  let adopted = false;
  let failed = false;
  let applicationStopped = true;
  let runtimeMaintenance, runtimeMaintenanceStopped = true;
  let sendNotice = null, noteReason = null;
  let rerunsLeft = 1;
  // Resolves 'normal' or 'upgrade', or null when a host stop cancelled the run.
  const maintain = async () => {
    maintenance = startMaintenance();
    maintenanceStopped = false;
    report('maintenance_started');
    // A host signal cancels the handoff. No normal process exists in this phase.
    const result = await waitForExit(Promise.race([
      maintenance.done, stopped.then(() => null),
    ]), maintenanceTimeoutMs);
    if (!result) return null;
    maintenanceStopped = true;
    if (startUpgradeApplication && exitedWith(result, SCHEMA_MAINTENANCE_HELD_EXIT)) {
      report('maintenance_held');
      return 'upgrade';
    }
    if (result.code !== 0 || result.signal !== null) throw new Error('maintenance_failed');
    report('maintenance_completed');
    return 'normal';
  };
  // Starts synchronously. The promise resolves true only when the upgrade child exits ready while a re-run remains.
  const launch = kind => {
    let resolve;
    const ready = new Promise(done => { resolve = done; });
    const upgrade = kind === 'upgrade';
    const onFatal = () => requestStop({ reason: 'application_failure', failed: true });
    applicationKind = kind;
    application = upgrade ? startUpgradeApplication({ onFatal, rerunAvailable: rerunsLeft > 0 }) : startApplication({ onFatal });
    applicationStopped = false;
    application.done.then(
      result => {
        const readyExit = upgrade && exitedWith(result, UPGRADE_READY_EXIT);
        // A ready exit that races a host stop is clean; the stop is already draining.
        if (readyExit && request) return;
        if (readyExit && rerunsLeft > 0) { resolve(true); return; }
        resolve(false);
        requestStop({ reason: readyExit ? 'upgrade_rerun_exhausted'
          : exitedWith(result, UPGRADE_RESTORE_RESTART_EXIT) ? 'restart_requested' : 'application_exit',
          failed: readyExit || result.code !== 0 || result.signal !== null });
      },
      () => requestStop({ reason: 'application_exit_unconfirmed', failed: true }),
    );
    if (!upgrade && attachRuntimeMaintenance) {
      runtimeMaintenance = attachRuntimeMaintenance(application, () => requestStop({ reason: 'maintenance_exit_unconfirmed', failed: true }));
      runtimeMaintenanceStopped = false;
    }
    if (!upgrade && openNotices) {
      try { sendNotice = openNotices(application); } catch { /* The container log still has every event. */ }
    }
    watching ??= watchEmbeddedDatabase({ database, signal: monitor.signal, requestStop, delay, report,
      notify: notice => sendNotice?.(notice) });
    report(upgrade ? 'upgrade_maintenance' : 'supervising');
    return ready;
  };
  try {
    await database.adopt({ signal: adoption.signal });
    adopted = true;
    let next = request ? null : 'normal';
    if (next && startMaintenance) {
      next = await maintain();
      if (next && maintenanceOnly) requestStop({ reason: 'maintenance_completed', failed: false });
    }
    while (next && !request) {
      const ready = launch(next);
      // The application never exits ready; only the upgrade child can lead to a re-run.
      if (next === 'normal' || !await Promise.race([stopped.then(() => false), ready])) break;
      // The upgrade child has exited ready and is joined; nothing else runs during the re-run.
      application = null;
      applicationStopped = true;
      rerunsLeft -= 1;
      report('upgrade_ready');
      next = await maintain();
    }
    await stopped;
    // A cancelled one-shot restore is not a completed restoration, even if drained cleanly.
    failed = request.failed || (maintenanceOnly && request.reason !== 'maintenance_completed');
    noteReason = reasonToNote();
    report('stopping', noteReason ?? request.reason);
  } catch (error) {
    failed = true;
    if (!request && !adopted && UNANSWERED_START.includes(error?.code)) noteReason = 'database_start_unconfirmed';
    report('startup_failed', operationReason(error));
  } finally {
    monitor.abort();
    const noted = noteReason && leaveStopNote
      ? Promise.resolve().then(() => leaveStopNote(noteReason)).catch(() => {}) : null; // swallow-error: the stop goes on without a note
    // Cancel online maintenance concurrently with application drain. Join before stopping PG.
    const maintenanceDrain = runtimeMaintenance ? Promise.resolve().then(() => runtimeMaintenance.stop())
      .then(() => { runtimeMaintenanceStopped = true; }, () => { failed = true; report('maintenance_exit_unconfirmed'); }) : null;
    if (maintenance && !maintenanceStopped) {
      try {
        maintenance.signal('SIGTERM');
        await waitForExit(maintenance.done, 2000);
        maintenanceStopped = true;
      } catch {
        failed = true;
        try {
          maintenance.signal('SIGKILL');
          await waitForExit(maintenance.done, 2000);
          maintenanceStopped = true;
        } catch { report('maintenance_exit_unconfirmed'); }
      }
    }
    if (application) {
      try {
        application.signal('SIGTERM');
        const result = await waitForExit(application.done, 15_000);
        applicationStopped = true;
        // A ready exit that raced a host stop is a clean upgrade child exit.
        const cleanReady = applicationKind === 'upgrade' && exitedWith(result, UPGRADE_READY_EXIT);
        if ((result.code !== 0 || result.signal !== null) && !cleanReady) failed = true;
      } catch {
        failed = true;
        report('application_drain_failed');
        try {
          application.signal('SIGKILL');
          await waitForExit(application.done, 2000);
          applicationStopped = true;
        } catch { report('application_exit_unconfirmed'); }
      }
      if (applicationStopped) report('application_stopped');
    }
    // The monitor waits for an unfinished read while the application drains, so that
    // it does not use up the host's shutdown window. Join it before stopping PG.
    const databaseProbeJoined = (await watching)?.joined !== false;
    if (!databaseProbeJoined) failed = true;
    await maintenanceDrain;
    if (adopted && applicationStopped && maintenanceStopped && runtimeMaintenanceStopped && databaseProbeJoined) {
      try {
        await database.stop();
        report('database_stopped');
      } catch (error) {
        failed = true;
        report('database_shutdown_unconfirmed', operationReason(error));
      }
    }
    await noted;
    processRef.removeListener('SIGTERM', onTerm);
    processRef.removeListener('SIGINT', onInt);
  }
  // A worker can report fatal uncertainty while an earlier host stop is draining.
  failed ||= request?.failed === true;
  report(failed ? 'failed' : 'stopped');
  return failed ? 1 : 0;
}
