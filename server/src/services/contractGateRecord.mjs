/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { CONTRACT_PRECONDITION_CHECKS } from '../config/migrationClass.mjs';
import { isUpgradeHoldReason } from '../config/upgradeMaintenanceContract.mjs';

/**
 * The saved gate record: one `schema_upgrade_work` row of kind `contract_gate` per gated
 * migration file, keyed by the file name. It records whether the update was held, why,
 * how many attempts to apply it failed, and, once the ledger has the file, when it was
 * applied (`completed_at` is written in the same transaction as the ledger row). The
 * runner writes it while it applies the file; upgrade maintenance reads it and changes
 * it only through an administrator's Cancel and Retry. Literal SQL on this table only.
 *
 * `resume_after` keeps only fixed fields: `failure` (a CONTRACT_FAILURE_KINDS id),
 * `sqlstate`, and for a failed precondition `referenceId`, `check` and `count`.
 */

/** Failed attempts after which the update waits for an administrator's Retry. */
export const CONTRACT_GATE_MAX_ATTEMPTS = 3;
/** Wait before the automatic retry after the first and second failed attempt (database clock). */
export const CONTRACT_GATE_RETRY_BACKOFF_MS = Object.freeze([60_000, 120_000]);
/** Why an attempt did not complete. Stored as an id; the page has fixed copy for each. */
export const CONTRACT_FAILURE_KINDS = Object.freeze([
  'precondition', 'timeout', 'lock_timeout', 'database_busy', 'connection_lost', 'sql_error', 'interrupted',
]);
/** Saved failure reasons: the hold reason the failure produces. */
const FAILURE_REASONS = new Set(['contract_precondition_failed', 'contract_attempt_failed']);

const STATUSES = new Set(['pending', 'running', 'paused', 'complete', 'failed', 'cancelled']);
const SQLSTATE = /^[0-9A-Z]{5}$/;
const REFERENCE_ID = /^[a-z_][a-z0-9_]{0,62}\.[a-z_][a-z0-9_]{0,62}$/;
const iso = value => (value instanceof Date ? value.toISOString() : typeof value === 'string' ? value : null);

const COLUMNS = `w.work_key, w.domain, w.status, w.reason_id, w.attempts, w.revision, w.resume_after,
  w.started_at, w.updated_at, w.completed_at,
  EXISTS (SELECT 1 FROM public.schema_migrations m WHERE m.filename = w.work_key) AS applied`;

/** Keeps only the known fields of the saved failure; anything else is dropped. */
function readFailure(value) {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const precondition = source.failure === 'precondition';
  return {
    failure: CONTRACT_FAILURE_KINDS.includes(source.failure) ? source.failure : null,
    sqlstate: typeof source.sqlstate === 'string' && SQLSTATE.test(source.sqlstate) ? source.sqlstate : null,
    referenceId: precondition && typeof source.referenceId === 'string' && REFERENCE_ID.test(source.referenceId) ? source.referenceId : null,
    check: precondition && CONTRACT_PRECONDITION_CHECKS.includes(source.check) ? source.check : null,
    count: precondition && Number.isSafeInteger(source.count) && source.count > 0 ? source.count : null,
  };
}

/** Compact JSON with the known failure fields; null fields are left out. */
function writeFailure(fields = {}) {
  const known = readFailure(fields);
  return JSON.stringify(Object.fromEntries(Object.entries(known).filter(([, value]) => value !== null)));
}

export function presentContractGate(row) {
  if (!row) return null;
  const status = STATUSES.has(row.status) ? row.status : 'failed';
  const applied = row.applied === true;
  return Object.freeze({
    workKind: 'contract_gate',
    workKey: row.work_key,
    domain: row.domain,
    status,
    reasonId: isUpgradeHoldReason(row.reason_id) ? row.reason_id : row.reason_id ? 'contract_attempt_failed' : null,
    attempts: Number(row.attempts) || 0,
    maxAttempts: CONTRACT_GATE_MAX_ATTEMPTS,
    revision: Number(row.revision),
    ...readFailure(row.resume_after),
    startedAt: iso(row.started_at),
    updatedAt: iso(row.updated_at),
    completedAt: iso(row.completed_at),
    appliedAt: applied && status === 'complete' ? iso(row.completed_at) : null,
    applied,
  });
}

const presentFirst = ({ rows }) => presentContractGate(rows[0] ?? null);

const selectRow = async (queryable, workKey) => presentFirst(await queryable.query(`SELECT ${COLUMNS} FROM public.schema_upgrade_work w
  WHERE w.work_kind = 'contract_gate' AND w.work_key = $1`, [workKey]));

const selectRowForUpdate = async (queryable, workKey) => presentFirst(await queryable.query(`SELECT ${COLUMNS} FROM public.schema_upgrade_work w
  WHERE w.work_kind = 'contract_gate' AND w.work_key = $1 FOR UPDATE OF w`, [workKey]));

/** The saved record for one gated file, or null (also when the table does not exist yet). */
export async function readContractGate(queryable, workKey) {
  const table = await queryable.query("SELECT to_regclass('public.schema_upgrade_work') IS NOT NULL AS present");
  if (table.rows[0]?.present !== true) return null;
  return selectRow(queryable, workKey);
}

/** Runner, inside its gate transaction: creates the record on first use and locks it. */
export async function lockContractGate(client, { workKey, domain }) {
  await client.query(`INSERT INTO public.schema_upgrade_work (work_kind, work_key, domain, status)
    VALUES ('contract_gate', $1, $2, 'pending') ON CONFLICT (work_kind, work_key) DO NOTHING`, [workKey, domain]);
  return selectRowForUpdate(client, workKey);
}

/** Runner: locks the record at the start of the file's own transaction. */
export async function lockContractGateForApply(client, workKey) {
  return selectRowForUpdate(client, workKey);
}

/**
 * Runner, when the update is held before an attempt: a pending record keeps its status and
 * revision and notes the first reason; a record left `running` by an attempt that never
 * saved its result becomes a failed, interrupted attempt (its attempt was already counted,
 * and `updated_at` is kept, because the retry wait is measured from it). Other records are
 * not changed: their saved failure or cancel explains the hold.
 */
export async function saveContractGateHold(client, { record, reasonId }) {
  if (record.status === 'pending' && record.reasonId !== reasonId) {
    await client.query(`UPDATE public.schema_upgrade_work SET reason_id = $2, updated_at = now()
      WHERE work_kind = 'contract_gate' AND work_key = $1 AND status = 'pending'`, [record.workKey, reasonId]);
  } else if (record.status === 'running') {
    await client.query(`UPDATE public.schema_upgrade_work
      SET status = 'failed', reason_id = 'contract_attempt_failed', resume_after = $2::jsonb, revision = revision + 1
      WHERE work_kind = 'contract_gate' AND work_key = $1 AND status = 'running'`,
    [record.workKey, writeFailure({ failure: 'interrupted' })]);
  }
}

/** Runner: the gate passed. A new attempt is counted before the file runs, so a crash still counts. */
export async function startContractGateAttempt(client, workKey) {
  return presentFirst(await client.query(`WITH started AS (
      UPDATE public.schema_upgrade_work SET status = 'running', reason_id = NULL, attempts = attempts + 1,
        resume_after = '{}'::jsonb, revision = revision + 1, started_at = now(), updated_at = now(),
        verified_at = NULL, completed_at = NULL
      WHERE work_kind = 'contract_gate' AND work_key = $1
      RETURNING *)
    SELECT ${COLUMNS} FROM started w`, [workKey]));
}

/** Runner, inside the file's transaction after its ledger row: applied, in the same commit. */
export async function markContractGateApplied(client, { workKey, revision }) {
  const { rowCount } = await client.query(`UPDATE public.schema_upgrade_work
    SET status = 'complete', reason_id = NULL, revision = revision + 1, updated_at = now(),
        verified_at = now(), completed_at = now()
    WHERE work_kind = 'contract_gate' AND work_key = $1 AND revision = $2 AND status = 'running'`, [workKey, revision]);
  return rowCount === 1;
}

/** Runner, after the file's transaction rolled back: the failed attempt and why. */
export async function recordContractGateFailure(client, { workKey, revision, reasonId, failure }) {
  if (!FAILURE_REASONS.has(reasonId)) throw new Error('contract_gate_failure_reason_invalid');
  const { rowCount } = await client.query(`UPDATE public.schema_upgrade_work
    SET status = 'failed', reason_id = $3, resume_after = $4::jsonb, revision = revision + 1, updated_at = now()
    WHERE work_kind = 'contract_gate' AND work_key = $1 AND revision = $2 AND status = 'running'`,
  [workKey, revision, reasonId, writeFailure(failure)]);
  return rowCount === 1;
}

/**
 * A failed record normalised: a record left `running` (no runner runs beside upgrade
 * maintenance, which holds the maintenance lock exclusively) is a failed, interrupted
 * attempt. `failedAt` is when the failure was saved (database clock).
 */
export function normalizeContractGate(record) {
  if (!record) return null;
  if (record.status === 'running') {
    return { ...record, status: 'failed', reasonId: 'contract_attempt_failed', failure: 'interrupted', failedAt: record.updatedAt };
  }
  if (record.status === 'failed') {
    return { ...record, reasonId: FAILURE_REASONS.has(record.reasonId) ? record.reasonId : 'contract_attempt_failed',
      failedAt: record.updatedAt };
  }
  return { ...record, failedAt: null };
}

/** When the next automatic attempt is due, or null when none is (pending, waiting for Retry, cancelled). */
export function contractGateRetryAt(record, backoffMs = CONTRACT_GATE_RETRY_BACKOFF_MS) {
  const gate = normalizeContractGate(record);
  if (gate?.status !== 'failed' || gate.reasonId !== 'contract_attempt_failed' || gate.attempts >= CONTRACT_GATE_MAX_ATTEMPTS) return null;
  const failedAt = Date.parse(gate.failedAt ?? '');
  if (Number.isNaN(failedAt)) return null;
  return new Date(failedAt + (backoffMs[Math.max(0, gate.attempts - 1)] ?? backoffMs.at(-1) ?? 0)).toISOString();
}

/** Whether the administrator's Cancel and Retry apply now. */
export function contractGateActionAvailability(record) {
  const gate = normalizeContractGate(record);
  const waiting = gate?.status === 'failed' && gate.attempts >= CONTRACT_GATE_MAX_ATTEMPTS;
  return {
    cancel: gate?.status === 'pending' || (gate?.status === 'failed' && !waiting),
    retry: gate?.status === 'cancelled' || gate?.status === 'failed',
  };
}

/** The upgrade page's `apply` step from the record. */
export function summarizeApplyStep(record) {
  const gate = normalizeContractGate(record);
  if (!gate) return { id: 'apply', status: 'pending', progress: null, updatedAt: null, lastError: null };
  const problem = ['failed', 'cancelled'].includes(gate.status) && gate.reasonId ? { reasonId: gate.reasonId, at: gate.updatedAt } : null;
  return { id: 'apply', status: gate.status, progress: null, updatedAt: gate.updatedAt, lastError: problem };
}

/** The status route's `apply` object, or null when the held update is not gated. */
export function presentApplyStatus(record) {
  const gate = normalizeContractGate(record);
  if (!gate) return null;
  return {
    workKind: 'contract_gate',
    workKey: gate.workKey,
    revision: gate.revision,
    status: gate.status,
    reasonId: gate.reasonId,
    attempts: gate.attempts,
    maxAttempts: gate.maxAttempts,
    failure: gate.failure,
    sqlstate: gate.sqlstate,
    referenceId: gate.referenceId,
    check: gate.check,
    count: gate.count,
    retryAt: contractGateRetryAt(record),
    waitingForAdministrator: gate.status === 'cancelled'
      || (gate.status === 'failed' && gate.attempts >= CONTRACT_GATE_MAX_ATTEMPTS),
    updatedAt: gate.updatedAt,
    appliedAt: gate.appliedAt,
  };
}

async function bounded(database, work) {
  return database.withTransaction(async client => {
    await client.query("SET LOCAL statement_timeout = '5s'");
    await client.query("SET LOCAL lock_timeout = '3s'");
    return work(client);
  });
}

/**
 * An administrator's change, compare-and-set on the revision the page showed. Inside one
 * bounded transaction the record is locked and changes only while it still has that revision
 * and `allowed(record)` holds. Otherwise `settled(record)` decides between `unchanged` (already
 * done; a repeated request is answered without acting) and `conflict`.
 */
async function changeContractGate(database, { workKey, revision, allowed, settled, change }) {
  return bounded(database, async client => {
    const current = await selectRowForUpdate(client, workKey);
    if (!current) return { outcome: 'not_found', work: null };
    if (current.revision !== revision || !allowed(current)) {
      return { outcome: settled(current) ? 'unchanged' : 'conflict', work: current };
    }
    const work = presentFirst(await change(client));
    return { outcome: 'changed', work };
  });
}

/**
 * Cancel: the update is not applied automatically and stays held with
 * `operator_confirmation_required` until an administrator selects Retry. Allowed while it
 * waits to be applied (pending) or to be retried automatically.
 */
export function cancelContractGate(database, { workKey, revision }) {
  return changeContractGate(database, { workKey, revision,
    allowed: current => contractGateActionAvailability(current).cancel,
    settled: current => current.status === 'cancelled',
    change: client => client.query(`WITH changed AS (
      UPDATE public.schema_upgrade_work SET status = 'cancelled', reason_id = 'operator_confirmation_required',
        revision = revision + 1, updated_at = now(), verified_at = NULL, completed_at = NULL
      WHERE work_kind = 'contract_gate' AND work_key = $1 RETURNING *)
      SELECT ${COLUMNS} FROM changed w`, [workKey]) });
}

/**
 * After a pre-update backup was restored, inside the restore's records transaction: the gate
 * record of the update the backup preceded is cancelled (`operator_confirmation_required`), so
 * an image that packages it does not apply it again until an administrator selects Retry. The
 * restored table holds the record as it was when the backup was taken, or none.
 */
export async function cancelContractGateAfterRestore(client, { workKey, domain }) {
  return presentFirst(await client.query(`WITH changed AS (
      INSERT INTO public.schema_upgrade_work (work_kind, work_key, domain, status, reason_id, revision, resume_after)
      VALUES ('contract_gate', $1, $2, 'cancelled', 'operator_confirmation_required', 1, '{}'::jsonb)
      ON CONFLICT (work_kind, work_key) DO UPDATE SET status = 'cancelled', reason_id = 'operator_confirmation_required',
        attempts = 0, resume_after = '{}'::jsonb, revision = public.schema_upgrade_work.revision + 1, updated_at = now(),
        started_at = NULL, verified_at = NULL, completed_at = NULL
      RETURNING *)
    SELECT ${COLUMNS} FROM changed w`, [workKey, domain]));
}

/** Retry: a failed or cancelled update is applied again as soon as nothing else holds it, with a fresh attempt budget. */
export function retryContractGate(database, { workKey, revision }) {
  return changeContractGate(database, { workKey, revision,
    allowed: current => contractGateActionAvailability(current).retry,
    settled: current => current.status === 'pending' || current.status === 'complete',
    change: client => client.query(`WITH changed AS (
      UPDATE public.schema_upgrade_work SET status = 'pending', reason_id = NULL, attempts = 0,
        resume_after = '{}'::jsonb, revision = revision + 1, updated_at = now(), started_at = NULL,
        verified_at = NULL, completed_at = NULL
      WHERE work_kind = 'contract_gate' AND work_key = $1 RETURNING *)
      SELECT ${COLUMNS} FROM changed w`, [workKey]) });
}
