/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { rateLimit } from 'express-rate-limit';
import { upgradeStatusLimiterConfig, upgradeWorkActionLimiterConfig } from '../config/rateLimits.mjs';
import { readUpgradeWork, setUpgradeWorkPaused, summarizeReconcileStep } from '../services/uuidReconcile/status.mjs';
import { UUID_RECONCILE_REGISTRY } from '../services/uuidReconcile/registry.mjs';
import { ValidationError } from '../utils/appError.mjs';
import { createUpgradeWorkActionHandler, requireAdminAccessSession } from './upgradeWorkActions.mjs';

/**
 * Normal runtime: saved upgrade preparation work, and the administrator's pause and resume.
 * Mounted after `authenticateToken` on /api/system. Administrator access session only,
 * never an API key; no-store; rate limited. The scheduler's next run reads a change.
 */
export function registerUpgradeWorkRoutes(router, { db, registry = UUID_RECONCILE_REGISTRY,
  limiter = rateLimit(upgradeStatusLimiterConfig), actionLimiter = rateLimit(upgradeWorkActionLimiterConfig) }) {
  router.get('/upgrade-work', limiter, requireAdminAccessSession, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (Object.keys(req.query).length) throw new ValidationError('Upgrade preparation status does not accept query parameters');
    const work = await readUpgradeWork({ database: db, registry });
    res.json({ work, step: summarizeReconcileStep(work) });
  });
  router.post('/upgrade-work/pause', actionLimiter, requireAdminAccessSession,
    createUpgradeWorkActionHandler(action => setUpgradeWorkPaused({ database: db, registry, action, paused: true })));
  router.post('/upgrade-work/resume', actionLimiter, requireAdminAccessSession,
    createUpgradeWorkActionHandler(action => setUpgradeWorkPaused({ database: db, registry, action, paused: false })));
}
