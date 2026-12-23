/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { upgradeApplyActionLimiterConfig, upgradeBackupActionLimiterConfig, upgradeRestoreActionLimiterConfig,
  upgradeStatusLimiterConfig, upgradeWorkActionLimiterConfig } from '../config/rateLimits.mjs';
import { authenticateToken } from '../middleware/auth.mjs';
import { ForbiddenError, ValidationError } from '../utils/appError.mjs';
import { ADMIN_SESSION_REQUIRED, createUpgradeWorkActionHandler, requireAdminAccessSession } from './upgradeWorkActions.mjs';
import { createUpgradeBackupActionHandler } from './upgradeBackupActions.mjs';
import { createUpgradeApplyActionHandler } from './upgradeApplyActions.mjs';
import { createUpgradeRestoreActionHandler } from './upgradeRestoreActions.mjs';

const BACKUP_ROUTES = Object.freeze([
  ['/backup/cancel', 'cancel'],
  ['/backup/retry', 'retry'],
  ['/backup/delete-oldest', 'deleteOldest'],
  ['/backup/attest', 'attest'],
]);

const APPLY_ROUTES = Object.freeze([
  ['/apply/cancel', 'cancel'],
  ['/apply/retry', 'retry'],
]);

const RESTORE_ROUTES = Object.freeze([
  ['/restore/start', 'start'],
  ['/restore/cancel', 'cancel'],
  ['/restore/retry-records', 'retryRecords'],
]);

/**
 * The upgrade maintenance routes: the only /api paths besides sign-in and setup status
 * that upgrade maintenance serves. Administrator access session only, never an API key;
 * no-store; rate limited; CSRF applies to the actions (createUpgradeApp guards all of /api).
 * `getStatus()` is the coordinator's status; `getState()` is `{ reasons, signInAvailable }`.
 * With `pauseWork` and `resumeWork` (the coordinator's), the upgrade preparation pause and
 * resume routes are served; each names one work row and the revision the administrator saw.
 * With `backupActions` (the coordinator's `{ cancel, retry, deleteOldest, attest }`), the
 * pre-contract backup routes are served the same way, and with `applyActions` (`{ cancel,
 * retry }`) the Cancel and Retry of the held update's apply step. With `restoreActions`
 * (`{ start, cancel, retryRecords }`), the pre-update backup restore routes; each names the
 * backup and the revision of its saved request, and a start carries the typed short id.
 */
export function createUpgradeRouter({ getStatus, getState, pauseWork = null, resumeWork = null, backupActions = null,
  applyActions = null, restoreActions = null, authenticate = authenticateToken, limiter = rateLimit(upgradeStatusLimiterConfig),
  actionLimiter = rateLimit(upgradeWorkActionLimiterConfig), backupLimiter = rateLimit(upgradeBackupActionLimiterConfig),
  applyLimiter = rateLimit(upgradeApplyActionLimiterConfig), restoreLimiter = rateLimit(upgradeRestoreActionLimiterConfig) }) {
  const router = express.Router();
  const gate = (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (req.headers['x-api-key'] !== undefined) throw new ForbiddenError(ADMIN_SESSION_REQUIRED);
    // Same answer as the sign-in routes: a database without an administrator has no session to check.
    if (!getState().signInAvailable) {
      return res.status(503).json({ error: 'Sign-in is unavailable until the database update is applied.',
        code: 'UPGRADE_SIGN_IN_UNAVAILABLE' });
    }
    return next();
  };
  router.get('/status', gate, limiter, authenticate, requireAdminAccessSession, (req, _res, next) => {
    if (Object.keys(req.query).length) throw new ValidationError('Upgrade status does not accept query parameters');
    next();
  }, (_req, res) => res.json(getStatus()));
  if (typeof pauseWork === 'function' && typeof resumeWork === 'function') {
    router.post('/work/pause', gate, actionLimiter, authenticate, requireAdminAccessSession,
      createUpgradeWorkActionHandler(pauseWork));
    router.post('/work/resume', gate, actionLimiter, authenticate, requireAdminAccessSession,
      createUpgradeWorkActionHandler(resumeWork));
  }
  for (const [path, name] of BACKUP_ROUTES) {
    if (typeof backupActions?.[name] !== 'function') continue;
    router.post(path, gate, backupLimiter, authenticate, requireAdminAccessSession,
      createUpgradeBackupActionHandler(name, backupActions[name]));
  }
  for (const [path, name] of APPLY_ROUTES) {
    if (typeof applyActions?.[name] !== 'function') continue;
    router.post(path, gate, applyLimiter, authenticate, requireAdminAccessSession,
      createUpgradeApplyActionHandler(applyActions[name]));
  }
  for (const [path, name] of RESTORE_ROUTES) {
    if (typeof restoreActions?.[name] !== 'function') continue;
    router.post(path, gate, restoreLimiter, authenticate, requireAdminAccessSession,
      createUpgradeRestoreActionHandler(name, restoreActions[name]));
  }
  return router;
}
