/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { parseUpgradeWorkAction } from '../services/uuidReconcile/status.mjs';
import { ForbiddenError, ValidationError } from '../utils/appError.mjs';

export const ADMIN_SESSION_REQUIRED = 'An administrator access session is required';

/** Administrator access session only: never an API key, a refresh or purpose token, or another role. */
export function requireAdminAccessSession(req, _res, next) {
  if (req.apiKey || req.headers['x-api-key'] !== undefined || req.user?.role !== 'admin'
    || req.user?.type !== 'access' || req.user?.token_use) {
    throw new ForbiddenError(ADMIN_SESSION_REQUIRED);
  }
  next();
}

const FAILURES = Object.freeze({
  conflict: [409, 'UPGRADE_WORK_REVISION_CONFLICT', 'This work changed since it was shown. Review its current status and try again.'],
  not_found: [404, 'UPGRADE_WORK_NOT_FOUND', 'This upgrade preparation work does not exist.'],
  unavailable: [409, 'UPGRADE_WORK_ACTION_UNAVAILABLE', 'Upgrade preparation cannot be changed now.'],
});

/**
 * Pause or resume handler. The body names one work row and the revision the administrator
 * saw: `{ workKind, workKey, revision }`, nothing else. A repeated request answers
 * `changed: false`; a request for an older revision answers 409 with the current row, so
 * a late or replayed request never acts on a newer attempt.
 * `act(action)` resolves `{ outcome: 'changed'|'unchanged'|'conflict'|'not_found'|'unavailable', work }`.
 */
export function createUpgradeWorkActionHandler(act) {
  return async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (Object.keys(req.query).length) throw new ValidationError('Upgrade preparation actions do not accept query parameters');
    const action = parseUpgradeWorkAction(req.body);
    if (!action) throw new ValidationError('Name the work with workKind, workKey and the revision shown');
    const result = await act(action);
    if (result.outcome === 'changed' || result.outcome === 'unchanged') {
      return res.json({ accepted: true, changed: result.outcome === 'changed', work: result.work });
    }
    const [status, code, error] = FAILURES[result.outcome] ?? FAILURES.unavailable;
    return res.status(status).json({ accepted: false, error, code, work: result.work ?? null });
  };
}
