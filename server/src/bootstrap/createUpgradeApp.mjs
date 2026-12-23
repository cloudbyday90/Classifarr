/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

import path from 'node:path';
import express from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { ensureCsrfCookie, csrfProtection } from '../middleware/csrf.mjs';
import { errorHandler } from '../middleware/errorHandler.mjs';
import { registerStaticApplicationDelivery } from './staticApplicationDelivery.mjs';

const AUTH_ROUTES = new Set(['POST /login', 'POST /refresh', 'POST /logout', 'GET /me']);
const unavailable = (_req, res) => res.status(503).json({
  error: 'Upgrade maintenance is active. Normal features return when the database update is applied.',
  code: 'UPGRADE_MAINTENANCE_ACTIVE',
});
const signInUnavailable = (_req, res) => res.status(503).json({
  error: 'Sign-in is unavailable until the database update is applied.',
  code: 'UPGRADE_SIGN_IN_UNAVAILABLE',
});
const restoreRunning = (_req, res) => res.status(503).json({
  error: 'A database backup is being restored. Sign-in returns when it finishes; this page keeps showing its progress.',
  code: 'UPGRADE_RESTORE_RUNNING',
});

/**
 * Upgrade maintenance HTTP surface. No ordinary API router or worker-bearing bootstrap
 * imports in this module. `getState()` returns `{ reasons, signInAvailable, restoring }`.
 * `upgradeRouter` (optional) serves `/api/upgrade` and authenticates its own requests.
 */
export function createUpgradeApp({ database, authRouter, getState, upgradeRouter = null,
  publicDir = path.resolve(import.meta.dirname, '../../public') }) {
  const app = express();
  const enforceHttps = process.env.ENFORCE_HTTPS_HEADERS === 'true';
  app.use(helmet({
    contentSecurityPolicy: { directives: { upgradeInsecureRequests: enforceHttps ? [] : null } },
    hsts: enforceHttps ? undefined : false,
  }));
  app.use(cookieParser());
  app.use(express.json({ limit: '100kb' }));
  app.use(ensureCsrfCookie);
  app.use('/api', (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  app.use('/api', csrfProtection);
  // Unauthenticated by design: a held fresh database has no administrator to sign in with.
  // Only the mode and the fixed reason ids are disclosed; no versions, files or paths.
  app.get('/api/setup/status', (_req, res) => res.json({
    setupRequired: false, operatingMode: 'upgrade', upgradeReasons: [...getState().reasons],
  }));
  app.use('/api/auth', (req, res, next) => {
    if (!AUTH_ROUTES.has(`${req.method} ${req.path}`)) return unavailable(req, res);
    // The sign-in routes read and write the tables a running restore replaces.
    if (getState().restoring) return restoreRunning(req, res);
    return getState().signInAvailable ? next() : signInUnavailable(req, res);
  }, authRouter);
  if (upgradeRouter) app.use('/api/upgrade', upgradeRouter);
  app.use('/api', unavailable);
  app.get('/health', async (_req, res) => {
    try {
      await database.query('SELECT 1');
      res.json({ status: 'maintenance', operatingMode: 'upgrade', workersActive: false });
    } catch {
      res.status(503).json({ status: 'unhealthy', operatingMode: 'upgrade' });
    }
  });
  app.get('/', (_req, res) => res.redirect('/upgrade'));
  registerStaticApplicationDelivery({ app, publicDir });
  app.use(errorHandler);
  return app;
}
