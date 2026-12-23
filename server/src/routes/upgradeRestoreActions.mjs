/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { ValidationError } from '../utils/appError.mjs';

const DUMP_ID = /^pcd-\d{8}T\d{6}Z-[a-f0-9]{8}$/;
const MAX_CONFIRMATION_LENGTH = 64;

/** Extra body fields per action, beyond `{ workKind, workKey, revision }`. */
const EXTRA_FIELDS = Object.freeze({
  start: ['confirmation'],
  request: ['confirmation'],
  restart: [],
  cancel: [],
  retryRecords: [],
});

const FAILURES = Object.freeze({
  conflict: [409, 'UPGRADE_WORK_REVISION_CONFLICT', 'This restore changed since it was shown. Review its current status and try again.'],
  not_found: [404, 'UPGRADE_WORK_NOT_FOUND', 'This backup cannot be restored here.'],
  unavailable: [409, 'UPGRADE_WORK_ACTION_UNAVAILABLE', 'The backup restore cannot be changed now.'],
  confirmation_mismatch: [400, 'UPGRADE_RESTORE_CONFIRMATION_REQUIRED', 'Type the backup\'s short id exactly as shown.'],
  space_insufficient: [409, 'UPGRADE_RESTORE_SPACE_INSUFFICIENT', 'There is not enough free disk space to restore this backup.'],
});

/**
 * Validates a restore action body: exactly `{ workKind: 'pre_contract_restore', workKey,
 * revision }`, where `workKey` is the backup's id and `revision` the saved request's revision
 * the page showed (0 when there is none), plus `confirmation` (the typed short id) for a
 * request. Returns the action or null.
 */
export function parseUpgradeRestoreAction(name, body) {
  const extra = EXTRA_FIELDS[name];
  if (!extra || !body || typeof body !== 'object' || Array.isArray(body)) return null;
  const expected = ['workKind', 'workKey', 'revision', ...extra];
  const keys = Object.keys(body);
  if (keys.length !== expected.length || !expected.every(key => keys.includes(key))) return null;
  const { workKind, workKey, revision } = body;
  if (workKind !== 'pre_contract_restore' || typeof workKey !== 'string' || !DUMP_ID.test(workKey)) return null;
  if (!Number.isSafeInteger(revision) || revision < 0) return null;
  const action = { workKind, workKey, revision };
  if (extra.includes('confirmation')) {
    if (typeof body.confirmation !== 'string' || body.confirmation.length > MAX_CONFIRMATION_LENGTH) return null;
    action.confirmation = body.confirmation;
  }
  return Object.freeze(action);
}

/** The restore row as an action answer: its state and revision; the full detail is in the status. */
function summarizeWork(work) {
  if (!work) return null;
  return { workKind: 'pre_contract_restore', workKey: work.workKey, status: work.status, reasonId: work.reasonId,
    attempts: work.attempts, revision: work.revision, updatedAt: work.updatedAt };
}

/**
 * Handler for one restore action. The body names the backup and the revision the
 * administrator saw; a repeated request answers `changed: false`, and a request for an older
 * revision answers 409 with the current row, so a late or replayed request never acts on a
 * newer attempt. The signed-in administrator is passed on for the container log and the
 * restore record. `act(action, user)` resolves `{ outcome, work, restart? }`.
 */
export function createUpgradeRestoreActionHandler(name, act) {
  return async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (Object.keys(req.query).length) throw new ValidationError('Backup restore actions do not accept query parameters');
    const action = parseUpgradeRestoreAction(name, req.body);
    if (!action) throw new ValidationError('Name the backup with workKind, workKey, the revision shown and the fields this action needs');
    const user = { userId: String(req.user.id), username: typeof req.user.username === 'string' ? req.user.username : '' };
    const result = await act(action, user);
    const work = summarizeWork(result.work);
    if (result.outcome === 'changed' || result.outcome === 'unchanged') {
      return res.json({ accepted: true, changed: result.outcome === 'changed', work,
        ...(result.restart ? { restart: { ...result.restart } } : {}) });
    }
    const [status, code, error] = FAILURES[result.outcome] ?? FAILURES.unavailable;
    return res.status(status).json({ accepted: false, error, code, work });
  };
}
