/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { ValidationError } from '../utils/appError.mjs';

const WORK_KEY = /^[A-Za-z0-9_.+-]{1,200}\.sql$/;

const FAILURES = Object.freeze({
  conflict: [409, 'UPGRADE_WORK_REVISION_CONFLICT', 'This update step changed since it was shown. Review its current status and try again.'],
  not_found: [404, 'UPGRADE_WORK_NOT_FOUND', 'This update is not the one waiting to be applied.'],
  unavailable: [409, 'UPGRADE_WORK_ACTION_UNAVAILABLE', 'The update step cannot be changed now.'],
});

/** Validates an apply action body: exactly `{ workKind: 'contract_gate', workKey, revision }`. */
export function parseUpgradeApplyAction(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const keys = Object.keys(body);
  if (keys.length !== 3 || !['workKind', 'workKey', 'revision'].every(key => keys.includes(key))) return null;
  const { workKind, workKey, revision } = body;
  if (workKind !== 'contract_gate' || typeof workKey !== 'string' || !WORK_KEY.test(workKey)) return null;
  if (!Number.isSafeInteger(revision) || revision < 0) return null;
  return Object.freeze({ workKind, workKey, revision });
}

/** The gate record as an action answer: its state and revision; the full detail is in the status. */
function summarizeWork(work) {
  if (!work) return null;
  return { workKind: 'contract_gate', workKey: work.workKey, status: work.status, reasonId: work.reasonId,
    attempts: work.attempts, revision: work.revision, updatedAt: work.updatedAt };
}

/**
 * Handler for Cancel or Retry of the held update's apply step. The body names the update and
 * the revision the administrator saw; a repeated request answers `changed: false`, and a
 * request for an older revision answers 409 with the current record, so a late or replayed
 * request never acts on a newer attempt. `act(action, user)` resolves `{ outcome, work }`.
 */
export function createUpgradeApplyActionHandler(act) {
  return async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (Object.keys(req.query).length) throw new ValidationError('Upgrade apply actions do not accept query parameters');
    const action = parseUpgradeApplyAction(req.body);
    if (!action) throw new ValidationError('Name the update with workKind, workKey and the revision shown');
    const user = { userId: String(req.user.id), username: typeof req.user.username === 'string' ? req.user.username : '' };
    const result = await act(action, user);
    const work = summarizeWork(result.work);
    if (result.outcome === 'changed' || result.outcome === 'unchanged') {
      return res.json({ accepted: true, changed: result.outcome === 'changed', work });
    }
    const [status, code, error] = FAILURES[result.outcome] ?? FAILURES.unavailable;
    return res.status(status).json({ accepted: false, error, code, work });
  };
}
