/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { rateLimit } from 'express-rate-limit';
import { upgradeStatusLimiterConfig, upgradeWorkActionLimiterConfig } from '../config/rateLimits.mjs';
import { getUpgradeReadinessService, parseRehearsalAction } from '../services/schemaUpgradeReadiness/service.mjs';
import { ValidationError } from '../utils/appError.mjs';
import { requireAdminAccessSession } from './upgradeWorkActions.mjs';

const FAILURES = Object.freeze({
  conflict: [409, 'UPGRADE_REHEARSAL_REVISION_CONFLICT', 'The backup rehearsal changed since it was shown. Review its current status and try again.'],
  not_found: [404, 'UPGRADE_REHEARSAL_NOT_FOUND', 'There is no backup rehearsal to cancel.'],
  unavailable: [409, 'UPGRADE_REHEARSAL_UNAVAILABLE', 'The backup rehearsal cannot be changed now.'],
});

function createRehearsalActionHandler(act) {
  return async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (Object.keys(req.query).length) throw new ValidationError('Upgrade readiness actions do not accept query parameters');
    const action = parseRehearsalAction(req.body);
    if (!action) throw new ValidationError('Name the backup rehearsal with workKind, workKey and the revision shown');
    const result = await act(action, { userId: req.user?.id ?? null, username: req.user?.username ?? null });
    if (result.outcome === 'changed' || result.outcome === 'unchanged') {
      return res.json({ accepted: true, changed: result.outcome === 'changed', work: result.work });
    }
    const [status, code, error] = FAILURES[result.outcome] ?? FAILURES.unavailable;
    return res.status(status).json({ accepted: false, error, code, work: result.work ?? null });
  };
}

/**
 * Normal runtime: the upgrade readiness card's saved checks and the administrator's backup
 * rehearsal. Mounted after `authenticateToken` on /api/system. Administrator access session
 * only, never an API key; no-store; no query parameters; rate limited. Start and Cancel name
 * the rehearsal and the revision shown, so a late or repeated request never acts twice.
 */
export function registerUpgradeReadinessRoutes(router, { service = null,
  limiter = rateLimit(upgradeStatusLimiterConfig), actionLimiter = rateLimit(upgradeWorkActionLimiterConfig) } = {}) {
  const readiness = () => service ?? getUpgradeReadinessService();
  router.get('/upgrade-readiness', limiter, requireAdminAccessSession, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (Object.keys(req.query).length) throw new ValidationError('Upgrade readiness does not accept query parameters');
    res.json(await readiness().readStatus());
  });
  router.post('/upgrade-readiness/rehearsal/start', actionLimiter, requireAdminAccessSession,
    createRehearsalActionHandler((action, user) => readiness().startRehearsal(action, user)));
  router.post('/upgrade-readiness/rehearsal/cancel', actionLimiter, requireAdminAccessSession,
    createRehearsalActionHandler((action, user) => readiness().cancelRehearsal(action, user)));
}
