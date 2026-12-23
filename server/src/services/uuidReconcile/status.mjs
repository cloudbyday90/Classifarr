/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { enrolmentsForDomain, UUID_RECONCILE_REGISTRY } from './registry.mjs';

/**
 * Saved status of upgrade preparation work, read by the normal-mode system route, the
 * upgrade maintenance status route and the hold assessment, plus the administrator's
 * pause and resume. Everything here reads or writes `schema_upgrade_work` only, and
 * treats a schema without that table as "no work".
 */

/** Fixed reasons a work row may carry. The client has copy for each; nothing else is stored. */
export const UPGRADE_WORK_REASONS = Object.freeze([
  'database_busy',
  'batch_timeout',
  'database_unavailable',
  'uid_conflict',
  'batch_failed',
  'backfill_ceiling_missing',
  'unresolved_references',
  'paused_by_administrator',
]);

const RECONCILE_KINDS = new Set(['key_backfill', 'reference_reconcile']);
const ACTION_KINDS = Object.freeze(['key_backfill', 'reference_reconcile']);
const PAUSABLE = Object.freeze(['pending', 'running']);
const RESUMABLE = Object.freeze(['paused', 'failed']);
const WORK_KEY = /^[A-Za-z0-9_.+:-]{1,200}$/;
const MAX_ROWS = 500;

const iso = value => (value instanceof Date ? value.toISOString() : value ?? null);
const count = value => (value === null || value === undefined ? null : Number(value));
const knownReason = value => (UPGRADE_WORK_REASONS.includes(value) ? value : value ? 'batch_failed' : null);

function presentRow(row, enrolment) {
  const status = row.status;
  const actionable = Boolean(enrolment) && RECONCILE_KINDS.has(row.work_kind) && row.revision !== null;
  return {
    workKind: row.work_kind,
    workKey: row.work_key,
    domain: row.domain,
    mode: enrolment?.mode ?? null,
    status,
    rowsTotal: count(row.rows_total),
    rowsDone: count(row.rows_done) ?? 0,
    rowsUnresolved: count(row.rows_unresolved) ?? 0,
    reasonId: knownReason(row.reason_id),
    attempts: count(row.attempts) ?? 0,
    revision: count(row.revision),
    verifiedAt: iso(row.verified_at),
    startedAt: iso(row.started_at),
    updatedAt: iso(row.updated_at),
    completedAt: iso(row.completed_at),
    enrolled: Boolean(enrolment),
    saved: row.revision !== null,
    actions: {
      pause: actionable && PAUSABLE.includes(status),
      resume: actionable && RESUMABLE.includes(status),
    },
  };
}

/** Enrolments without a saved row: a reference row appears with its first batch; a key backfill needs its expand file's row. */
function unsavedRow(enrolment) {
  return {
    work_kind: enrolment.workKind, work_key: enrolment.referenceId, domain: enrolment.domain,
    status: enrolment.mode === 'fill_own_uid' ? 'failed' : 'pending',
    rows_total: null, rows_done: 0, rows_unresolved: 0,
    reason_id: enrolment.mode === 'fill_own_uid' ? 'backfill_ceiling_missing' : null,
    attempts: 0, revision: null, verified_at: null, started_at: null, updated_at: null, completed_at: null,
  };
}

/**
 * Every saved reconcile work row (at most 500), plus each enrolment that has none yet. The
 * pre-contract backup's row has its own status. `database` is anything with `query`: the
 * pool module, a pinned client or a transaction client.
 */
export async function readUpgradeWork({ database, registry = UUID_RECONCILE_REGISTRY }) {
  const present = await database.query("SELECT to_regclass('public.schema_upgrade_work') IS NOT NULL AS present");
  const rows = present.rows[0]?.present === true ? (await database.query(`SELECT work_kind, work_key, domain, status,
      rows_total, rows_done, rows_unresolved, reason_id, attempts, revision, verified_at, started_at, updated_at, completed_at
    FROM public.schema_upgrade_work WHERE work_kind IN ('key_backfill', 'reference_reconcile')
    ORDER BY work_kind, work_key LIMIT ${MAX_ROWS}`)).rows : [];
  const byKey = new Map(registry.map(enrolment => [`${enrolment.workKind}:${enrolment.referenceId}`, enrolment]));
  const seen = new Set();
  const work = rows.map(row => {
    const key = `${row.work_kind}:${row.work_key}`;
    seen.add(key);
    return presentRow(row, byKey.get(key));
  });
  for (const enrolment of registry) {
    if (!seen.has(`${enrolment.workKind}:${enrolment.referenceId}`)) work.push(presentRow(unsavedRow(enrolment), enrolment));
  }
  return work;
}

const reconcileRows = work => work.filter(row => RECONCILE_KINDS.has(row.workKind));

/** The upgrade page's reconcile step, from the work list. */
export function summarizeReconcileStep(work) {
  const rows = reconcileRows(work);
  const statuses = new Set(rows.map(row => row.status));
  let status = 'pending';
  if (statuses.has('failed')) status = 'failed';
  else if (statuses.has('paused')) status = 'paused';
  else if (statuses.has('running')) status = 'running';
  else if (rows.length > 0 && rows.every(row => row.status === 'complete')) status = 'complete';
  const counted = rows.filter(row => row.rowsTotal !== null);
  const progress = counted.length ? {
    done: counted.reduce((sum, row) => sum + Math.min(row.rowsDone, row.rowsTotal), 0),
    total: counted.reduce((sum, row) => sum + row.rowsTotal, 0),
  } : null;
  const updated = rows.map(row => row.updatedAt).filter(Boolean).sort();
  const problems = rows.filter(row => row.reasonId && row.reasonId !== 'paused_by_administrator'
    && (row.status === 'failed' || row.attempts > 0)).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  return {
    id: 'reconcile',
    status,
    progress,
    updatedAt: updated.at(-1) ?? null,
    lastError: problems.length ? { reasonId: problems[0].reasonId, at: problems[0].updatedAt } : null,
  };
}

/** Reconciled: every enrolment of the domain is complete, verified after its last fill (the table enforces it). */
export function isDomainReconciled(work, registry, domain) {
  const enrolments = enrolmentsForDomain(registry, domain);
  // A gate that names a domain with nothing enrolled is a packaging defect; it never passes.
  if (enrolments.length === 0) return false;
  return enrolments.every(enrolment => work.some(row => row.workKind === enrolment.workKind
    && row.workKey === enrolment.referenceId && row.saved && row.status === 'complete' && row.verifiedAt !== null));
}

/** `reconciled`, `paused` (an administrator paused some of it) or `incomplete`. */
export function domainReconcileState(work, registry, domain) {
  if (isDomainReconciled(work, registry, domain)) return 'reconciled';
  const paused = enrolmentsForDomain(registry, domain).some(enrolment => work.some(row =>
    row.workKind === enrolment.workKind && row.workKey === enrolment.referenceId && row.status === 'paused'));
  return paused ? 'paused' : 'incomplete';
}

/**
 * Re-opens the complete work of these domains after a gated file's own precondition found
 * rows still to prepare (SQLSTATE CF001): each complete enrolment goes back to `running` with
 * a verification next, so the reconciler counts again and fills what a writer left behind
 * before the update is tried again. Paused, failed and unfinished work is left as it is.
 * `database` is anything with `query`. Returns how many rows were re-opened.
 */
export async function reopenDomainReconcileWork({ database, registry = UUID_RECONCILE_REGISTRY, domains }) {
  const enrolments = registry.filter(enrolment => domains.includes(enrolment.domain));
  if (enrolments.length === 0) return 0;
  const { rowCount } = await database.query(`UPDATE public.schema_upgrade_work
    SET status = 'running', reason_id = NULL, attempts = 0, revision = revision + 1, updated_at = now(),
        resume_after = jsonb_build_object('phase', 'verify', 'sweep',
          CASE WHEN jsonb_typeof(resume_after -> 'sweep') = 'number' THEN (resume_after ->> 'sweep')::bigint ELSE 0 END,
          'after', NULL)
    WHERE status = 'complete' AND (work_kind, work_key) IN (SELECT * FROM unnest($1::text[], $2::text[]))`,
  [enrolments.map(enrolment => enrolment.workKind), enrolments.map(enrolment => enrolment.referenceId)]);
  return rowCount ?? 0;
}

/** Validates an action body: `{ workKind, workKey, revision }`. Returns the action or null. */
export function parseUpgradeWorkAction(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const keys = Object.keys(body);
  if (keys.length !== 3 || !['workKind', 'workKey', 'revision'].every(key => keys.includes(key))) return null;
  const { workKind, workKey, revision } = body;
  if (!ACTION_KINDS.includes(workKind) || typeof workKey !== 'string' || !WORK_KEY.test(workKey)) return null;
  if (!Number.isSafeInteger(revision) || revision < 0) return null;
  return Object.freeze({ workKind, workKey, revision });
}

/**
 * Pause or resume one enrolled work row. Compare-and-set on the revision the
 * administrator saw: a late or repeated request can never act on a newer attempt.
 * Outcomes: `changed` (new revision), `unchanged` (already in the requested state),
 * `conflict` (the row moved on), `not_found`. A batch holds the row while it runs, so
 * the change lands between batches; the next batch reads it.
 */
export async function setUpgradeWorkPaused({ database, registry = UUID_RECONCILE_REGISTRY, action, paused }) {
  const enrolment = registry.find(entry => entry.workKind === action.workKind && entry.referenceId === action.workKey);
  if (!enrolment) return { outcome: 'not_found', work: null };
  return database.withTransaction(async client => {
    await client.query("SET LOCAL statement_timeout = '5s'");
    await client.query("SET LOCAL lock_timeout = '3s'");
    const changed = await client.query(`UPDATE public.schema_upgrade_work
      SET status = CASE WHEN $4::boolean THEN 'paused' WHEN started_at IS NULL THEN 'pending' ELSE 'running' END,
          reason_id = CASE WHEN $4::boolean THEN 'paused_by_administrator' ELSE NULL END,
          attempts = CASE WHEN $4::boolean THEN attempts ELSE 0 END,
          revision = revision + 1,
          updated_at = now()
      WHERE work_kind = $1 AND work_key = $2 AND revision = $3
        AND status = ANY($5::text[])
      RETURNING work_kind, work_key, domain, status, rows_total, rows_done, rows_unresolved, reason_id, attempts,
        revision, verified_at, started_at, updated_at, completed_at`,
    [action.workKind, action.workKey, action.revision, paused, paused ? PAUSABLE : RESUMABLE]);
    if (changed.rows[0]) return { outcome: 'changed', work: presentRow(changed.rows[0], enrolment) };
    const current = await client.query(`SELECT work_kind, work_key, domain, status, rows_total, rows_done, rows_unresolved,
        reason_id, attempts, revision, verified_at, started_at, updated_at, completed_at
      FROM public.schema_upgrade_work WHERE work_kind = $1 AND work_key = $2`, [action.workKind, action.workKey]);
    const row = current.rows[0];
    if (!row) return { outcome: 'not_found', work: null };
    const settled = paused ? row.status === 'paused' : !RESUMABLE.includes(row.status) && row.status !== 'complete';
    return { outcome: settled ? 'unchanged' : 'conflict', work: presentRow(row, enrolment) };
  });
}
