/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { rateLimit } from 'express-rate-limit';
import { upgradeRestoreActionLimiterConfig, upgradeStatusLimiterConfig } from '../config/rateLimits.mjs';
import { getPreContractRestoreService } from '../services/preContractRestore/service.mjs';
import { ValidationError } from '../utils/appError.mjs';
import { createUpgradeRestoreActionHandler } from './upgradeRestoreActions.mjs';
import { requireAdminAccessSession } from './upgradeWorkActions.mjs';

/**
 * Normal runtime: the upgrade readiness card's "Restore the pre-update backup" section.
 * Mounted after `authenticateToken` on /api/system. Administrator access session only, never
 * an API key; no-store; no query parameters; rate limited; CSRF applies as on every /api write.
 * Request saves the restore request after the typed short id; Restart ends this process so the
 * next start restores in upgrade maintenance; Cancel withdraws a request. Each names the backup
 * and the revision shown, so a late or repeated request never acts twice.
 */
export function registerUpgradeRestoreRoutes(router, { service = null,
  limiter = rateLimit(upgradeStatusLimiterConfig), actionLimiter = rateLimit(upgradeRestoreActionLimiterConfig) } = {}) {
  const restore = () => service ?? getPreContractRestoreService();
  router.get('/upgrade-restore', limiter, requireAdminAccessSession, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (Object.keys(req.query).length) throw new ValidationError('Backup restore status does not accept query parameters');
    res.json(await restore().readStatus());
  });
  router.post('/upgrade-restore/request', actionLimiter, requireAdminAccessSession,
    createUpgradeRestoreActionHandler('request', (action, user) => restore().request(action, user)));
  router.post('/upgrade-restore/restart', actionLimiter, requireAdminAccessSession,
    createUpgradeRestoreActionHandler('restart', (action, user) => restore().confirmRestart(action, user)));
  router.post('/upgrade-restore/cancel', actionLimiter, requireAdminAccessSession,
    createUpgradeRestoreActionHandler('cancel', (action, user) => restore().cancel(action, user)));
}
