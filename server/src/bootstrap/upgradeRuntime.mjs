/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import { router as defaultAuthRouter } from '../routes/auth.mjs';
import { createUpgradeRouter } from '../routes/upgrade.mjs';
import { createUpgradeApp } from './createUpgradeApp.mjs';
import { refreshFromDatabase } from '../config/runtimeSettings.mjs';
import { assessUpgradeHold } from '../services/upgradeHoldAssessment.mjs';
import { startUpgradeCoordinator } from '../services/upgradeCoordinator.mjs';
import { isUpgradeHoldReason, UPGRADE_HOLD_REASON_COPY, UPGRADE_READY_EXIT } from '../config/upgradeMaintenanceContract.mjs';
import { createLogger } from '../utils/logger.mjs';
import { createTokenAuthenticator } from '../middleware/auth.mjs';
import { readActiveJwtSecret, verifyToken } from '../services/auth.mjs';

// The logger is never bound to the database here: the first converted tables are the
// log tables, and upgrade maintenance must not write rows in a shape about to change.
const logger = createLogger('UpgradeMaintenance');

/** Read-only: sign-in needs the users table and an administrator; a held fresh database has neither. */
export async function readSignInAvailability(database) {
  const table = await database.query("SELECT to_regclass('public.users') AS users_table");
  if (!table.rows[0]?.users_table) return false;
  const admin = await database.query("SELECT EXISTS (SELECT 1 FROM users WHERE role = 'admin') AS has_admin");
  return admin.rows[0]?.has_admin === true;
}

/**
 * Mutable serving state. Reasons only ever come from the closed set. While a backup restore
 * writes (`restoring`), sign-in is closed and the upgrade routes check sessions with the
 * signing secret read right before it started, so no request waits on the restored tables.
 */
export function createUpgradeState({ reasons, signInAvailable }) {
  let current = Object.freeze([]);
  let restoring = false;
  let restoreSecret = null;
  const state = {
    setReasons(next) {
      if (!Array.isArray(next) || !next.every(isUpgradeHoldReason)) throw new Error('upgrade_reason_invalid');
      current = Object.freeze([...new Set(next)]);
    },
    beginRestoreWrite(secret) {
      restoring = true;
      restoreSecret = typeof secret === 'string' && secret ? secret : null;
    },
    endRestoreWrite() {
      restoring = false;
      restoreSecret = null;
    },
    restoreSecret: () => (restoring ? restoreSecret : null),
    getState: () => ({ reasons: current, signInAvailable, restoring }),
  };
  state.setReasons(reasons);
  return state;
}

/**
 * Ends upgrade maintenance with UPGRADE_READY_EXIT once. Supervised: the supervisor re-runs
 * schema maintenance once and starts the application. Unsupervised (bare start or external
 * schema): the process exits, and the next start applies the update (bare start) or refuses
 * until the separately managed maintenance has run (external), exactly as today.
 */
export function createUpgradeRerunRequest({ processRef = process, getServer = () => null, forceAfterMs = 10_000 }) {
  let requested = false;
  return reason => {
    if (requested) return false;
    requested = true;
    logger.info('Upgrade maintenance is ready; ending this process so maintenance runs again', { reason });
    const exit = () => processRef.exit(UPGRADE_READY_EXIT);
    const server = getServer();
    if (!server) { exit(); return true; }
    // A request that does not drain cannot keep the ready signal from reaching the supervisor.
    const force = setTimeout(exit, forceAfterMs);
    force.unref?.();
    server.close(() => { clearTimeout(force); exit(); });
    return true;
  };
}

/**
 * Caller holds the exclusive upgrade maintenance admission for the whole process.
 * rerun: 'supervisor' when a ready exit leads to one in-process maintenance re-run,
 * 'restart' when it ends the process and the next start continues.
 * startCoordinator receives `{ database, state, requestRerun, rerun, schemaEnvironment,
 * assessment, assess }` and may return `{ getStatus, stop, pauseWork, resumeWork,
 * backupActions, applyActions }`; with getStatus, the status route is served, with pauseWork
 * and resumeWork the upgrade preparation actions, with backupActions the backup actions, and
 * with applyActions the Cancel and Retry of the held update's apply step, and with
 * restoreActions the restore of a pre-update backup. It also receives `onRestoreWriteStart`
 * and `onRestoreWriteEnd`, called around the restore's write (see createUpgradeState).
 */
export async function startUpgradeServer({ database, held = null, rerun = 'restart', schemaEnvironment = {},
  port = process.env.PORT || 21324, processRef = process, authRouter = defaultAuthRouter,
  assess = assessUpgradeHold, readSignIn = readSignInAvailability, refreshSettings = refreshFromDatabase,
  createApp = createUpgradeApp, startCoordinator = startUpgradeCoordinator, createRouter = createUpgradeRouter,
  readSecret = readActiveJwtSecret }) {
  if (!['supervisor', 'restart'].includes(rerun)) throw new Error('upgrade_rerun_mode_invalid');
  let server = null;
  const requestRerun = createUpgradeRerunRequest({ processRef, getServer: () => server });
  // Own detection: a routing hint or caller outcome cannot put this process into upgrade mode.
  const assessment = await assess({ database, environment: schemaEnvironment });
  if (assessment.reasons.length === 0) {
    logger.warn('Upgrade maintenance found nothing holding the update', { heldBefore: held?.heldBefore ?? null });
    requestRerun('not_held');
    return null;
  }
  const state = createUpgradeState({ reasons: assessment.reasons, signInAvailable: await readSignIn(database) });
  // Settings are read-only here; a fresh database has no settings table and keeps defaults.
  await refreshSettings();
  // Started before HTTP so the status route always has a coordinator. Its first check is one
  // interval after the start assessment; a ready request before listen exits at once.
  const coordinator = (await startCoordinator?.({ database, state, requestRerun, rerun, schemaEnvironment,
    assessment, assess,
    // Without a secret read (none saved, or the read failed) sessions are checked as usual.
    onRestoreWriteStart: async () => state.beginRestoreWrite(await readSecret(database).catch(() => null)),
    onRestoreWriteEnd: () => state.endRestoreWrite() })) ?? null;
  const upgradeRouter = typeof coordinator?.getStatus === 'function'
    ? createRouter({ getStatus: coordinator.getStatus, getState: state.getState,
      pauseWork: coordinator.pauseWork ?? null, resumeWork: coordinator.resumeWork ?? null,
      backupActions: coordinator.backupActions ?? null, applyActions: coordinator.applyActions ?? null,
      restoreActions: coordinator.restoreActions ?? null,
      authenticate: createTokenAuthenticator(token => verifyToken(token, { secret: state.restoreSecret() })) }) : null;
  const app = createApp({ database, authRouter, getState: state.getState, upgradeRouter });
  try {
    server = await new Promise((resolve, reject) => {
      const listener = app.listen(port, '0.0.0.0', () => resolve(listener));
      listener.once('error', reject);
    });
  } catch (error) {
    coordinator?.stop?.();
    throw error;
  }
  for (const reason of assessment.reasons) {
    logger.warn(`Upgrade maintenance mode: ${UPGRADE_HOLD_REASON_COPY[reason]}`, { reason, heldBefore: assessment.heldBefore });
  }
  const stop = () => {
    coordinator?.stop?.();
    // Process exit ends the pinned admission session and its exclusive lock.
    const force = setTimeout(() => processRef.exit(1), 10_000);
    force.unref?.();
    server.close(() => { clearTimeout(force); processRef.exit(0); });
  };
  processRef.once('SIGTERM', stop);
  processRef.once('SIGINT', stop);
  return server;
}
