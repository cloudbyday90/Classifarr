/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import express from 'express';
import rateLimit from 'express-rate-limit';
import { upgradeStatusLimiterConfig } from '../config/rateLimits.mjs';
import { authenticateToken } from '../middleware/auth.mjs';
import { ForbiddenError, ValidationError } from '../utils/appError.mjs';

const ADMIN_SESSION_REQUIRED = 'An administrator access session is required';

/**
 * The upgrade maintenance status route: the one /api path besides sign-in and setup
 * status that upgrade maintenance serves. Administrator access session only, never an
 * API key; no-store; rate limited. Action routes join this router with the work they
 * control, each with its own replay contract.
 * `getStatus()` is the coordinator's status; `getState()` is `{ reasons, signInAvailable }`.
 */
export function createUpgradeRouter({ getStatus, getState, authenticate = authenticateToken,
  limiter = rateLimit(upgradeStatusLimiterConfig) }) {
  const router = express.Router();
  router.get('/status', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (req.headers['x-api-key'] !== undefined) throw new ForbiddenError(ADMIN_SESSION_REQUIRED);
    // Same answer as the sign-in routes: a database without an administrator has no session to check.
    if (!getState().signInAvailable) {
      return res.status(503).json({ error: 'Sign-in is unavailable until the database update is applied.',
        code: 'UPGRADE_SIGN_IN_UNAVAILABLE' });
    }
    return next();
  }, limiter, authenticate, (req, _res, next) => {
    if (req.apiKey || req.user?.role !== 'admin' || req.user?.type !== 'access' || req.user?.token_use) {
      throw new ForbiddenError(ADMIN_SESSION_REQUIRED);
    }
    if (Object.keys(req.query).length) throw new ValidationError('Upgrade status does not accept query parameters');
    next();
  }, (_req, res) => res.json(getStatus()));
  return router;
}
