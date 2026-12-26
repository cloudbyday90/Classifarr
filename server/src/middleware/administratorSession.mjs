/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { ForbiddenError } from '../utils/appError.mjs';

/** Only for an administrator who is signed in to the app. An API key is refused, also beside a session. */
export function requireAdministratorSession(req, _res, next) {
  if (req.apiKey || req.headers['x-api-key'] !== undefined || req.user?.role !== 'admin' ||
    req.user?.type !== 'access' || req.user?.token_use) throw new ForbiddenError('An administrator access session is required');
  next();
}
