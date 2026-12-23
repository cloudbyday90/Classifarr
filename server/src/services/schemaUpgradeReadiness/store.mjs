/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { isReadinessReason, isRehearsalReason, UPGRADE_READINESS_CHECKS, UPGRADE_READINESS_STATES } from './reasons.mjs';

/**
 * The `schema_upgrade_work` rows of kind `upgrade_readiness`: `checks` (the last scheduled
 * readiness checks) and `backup_rehearsal` (the administrator's backup rehearsal). Neither is
 * upgrade evidence and no other reader uses them. Literal SQL only, DML on this one table.
 * Every rehearsal status change bumps `revision`, so Start and Cancel name the attempt the
 * administrator saw; progress saves inside one status keep it.
 */

export const READINESS_WORK_KIND = 'upgrade_readiness';
export const CHECKS_KEY = 'checks';
export const REHEARSAL_KEY = 'backup_rehearsal';

const STATUSES = new Set(['pending', 'running', 'complete', 'failed', 'cancelled']);
const INSTANT = /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/;
const version = value => {
  const parts = typeof value === 'string' ? value.split('.') : [];
  return parts.length >= 1 && parts.length <= 3 && /^\d{1,3}$/.test(parts[0]) && parts.slice(1).every(part => /^\d{1,4}$/.test(part)) ? value : null;
};
const iso = value => (value instanceof Date ? value.toISOString() : typeof value === 'string' ? value : null);
const count = value => (Number.isSafeInteger(value) && value >= 0 ? value : null);
const text = (value, pattern) => (typeof value === 'string' && pattern.test(value) ? value : null);
const objectOf = value => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});

/** Compact JSON (well under the table's 2 KiB bound): null fields are left out. */
export function compactJson(fields) {
  const keep = value => value !== null && value !== undefined;
  return JSON.stringify(Object.fromEntries(Object.entries(fields).filter(([, value]) => keep(value))));
}

const DETAIL_FIELDS = Object.freeze({
  serverVersion: version,
  minimumMajor: count,
  pgDumpVersion: version,
  serverMajor: count,
  relations: count,
  neededBytes: count,
  availableBytes: count,
  databaseBytes: count,
  domains: count,
  prepared: count,
  attention: count,
  createdAt: value => text(value, INSTANT),
});

function readDetails(value) {
  const source = objectOf(value);
  const details = {};
  for (const [key, read] of Object.entries(DETAIL_FIELDS)) {
    const parsed = read(source[key]);
    if (parsed !== null) details[key] = parsed;
  }
  return details;
}

/** Keeps only known checks and fields of the saved checks; anything else is dropped. */
export function readSavedChecks(value) {
  const source = objectOf(value);
  const items = objectOf(source.items);
  return {
    checkedAt: text(source.checkedAt, INSTANT),
    items: UPGRADE_READINESS_CHECKS.filter(id => Object.hasOwn(items, id)).map(id => {
      const item = objectOf(items[id]);
      return Object.freeze({
        id,
        state: UPGRADE_READINESS_STATES.includes(item.state) ? item.state : 'unknown',
        reasonId: isReadinessReason(item.reasonId) ? item.reasonId : null,
        details: Object.freeze(readDetails(item.details)),
      });
    }),
  };
}

/** The saved form of one checks run: `{ checkedAt, items: [{ id, state, reasonId, details }] }`. */
export function writeSavedChecks({ checkedAt, items }) {
  return JSON.stringify({ checkedAt, items: Object.fromEntries(items.map(item => [item.id,
    { state: item.state, ...(item.reasonId ? { reasonId: item.reasonId } : {}), details: readDetails(item.details) }])) });
}

/** Keeps only known fields of the rehearsal's saved progress and result. */
export function readRehearsalProgress(value) {
  const source = objectOf(value);
  return {
    phase: ['dump', 'verify'].includes(source.phase) ? source.phase : null,
    failedPhase: ['dump', 'verify'].includes(source.failedPhase) ? source.failedPhase : null,
    bytes: count(source.bytes),
    databaseBytes: count(source.databaseBytes),
    neededBytes: count(source.neededBytes),
    availableBytes: count(source.availableBytes),
    timeLimitMs: count(source.timeLimitMs),
    durationMs: count(source.durationMs),
    tableDataEntries: count(source.tableDataEntries),
  };
}

export function presentRehearsalRow(row) {
  if (!row) return null;
  return Object.freeze({
    workKind: READINESS_WORK_KIND,
    workKey: REHEARSAL_KEY,
    status: STATUSES.has(row.status) ? row.status : 'failed',
    reasonId: row.reason_id ? (isRehearsalReason(row.reason_id) ? row.reason_id : 'dump_failed') : null,
    revision: Number(row.revision),
    startedAt: iso(row.started_at),
    updatedAt: iso(row.updated_at),
    completedAt: iso(row.completed_at),
    ...readRehearsalProgress(row.resume_after),
  });
}

async function bounded(database, work) {
  return database.withTransaction(async client => {
    await client.query("SET LOCAL statement_timeout = '5s'");
    await client.query("SET LOCAL lock_timeout = '3s'");
    return work(client);
  });
}

/** Both saved rows, or nulls (also when the table does not exist yet). */
export async function readReadinessRows(queryable) {
  const present = await queryable.query("SELECT to_regclass('public.schema_upgrade_work') IS NOT NULL AS present");
  if (present.rows[0]?.present !== true) return { checks: null, rehearsal: null };
  const { rows } = await queryable.query(`SELECT work_key, status, reason_id, attempts, revision, resume_after, started_at, updated_at, completed_at FROM public.schema_upgrade_work
    WHERE work_kind = 'upgrade_readiness' AND work_key IN ('checks', 'backup_rehearsal')`);
  const checks = rows.find(row => row.work_key === CHECKS_KEY);
  return {
    checks: checks ? readSavedChecks(checks.resume_after) : null,
    rehearsal: presentRehearsalRow(rows.find(row => row.work_key === REHEARSAL_KEY) ?? null),
  };
}

/** Saves one checks run; the row's reason is the first blocker, if any. */
export async function saveReadinessChecks(database, result) {
  const blocker = result.items.find(item => item.state === 'blocked')?.reasonId ?? null;
  await bounded(database, client => client.query(`INSERT INTO public.schema_upgrade_work
      (work_kind, work_key, domain, status, reason_id, resume_after, revision, verified_at, completed_at, updated_at)
    VALUES ('upgrade_readiness', 'checks', 'upgrade_readiness', 'complete', $1, $2::jsonb, 0, now(), now(), now())
    ON CONFLICT (work_kind, work_key) DO UPDATE SET status = 'complete', reason_id = EXCLUDED.reason_id,
      resume_after = EXCLUDED.resume_after, revision = public.schema_upgrade_work.revision + 1,
      verified_at = now(), completed_at = now(), updated_at = now()`, [blocker, writeSavedChecks(result)]));
}

/**
 * Compare-and-set change of the rehearsal row. Inside one bounded transaction the row is
 * locked; it changes only while it still has the `revision` the caller saw and a status in
 * `from`. With `create`, a missing row is created when the caller saw none (revision 0).
 * `change(row)` returns `{ status, reasonId, resumeAfter, started }` or null to leave it.
 * When the row moved on, `settled(row)` decides between `unchanged` and `conflict`.
 * Outcomes: `{ outcome: 'changed' | 'unchanged' | 'conflict' | 'not_found', work }`.
 */
export async function changeRehearsal(database, { revision, from, change, settled = () => false, create = false }) {
  return bounded(database, async client => {
    const { rows } = await client.query(`SELECT work_key, status, reason_id, attempts, revision, resume_after, started_at, updated_at, completed_at FROM public.schema_upgrade_work
      WHERE work_kind = 'upgrade_readiness' AND work_key = 'backup_rehearsal' FOR UPDATE`);
    const current = presentRehearsalRow(rows[0] ?? null);
    if (!current) {
      if (!create || revision !== 0) return { outcome: 'not_found', work: null };
      const next = await change(null);
      if (!next) return { outcome: 'unchanged', work: null };
      const inserted = await client.query(`INSERT INTO public.schema_upgrade_work
          (work_kind, work_key, domain, status, reason_id, resume_after)
        VALUES ('upgrade_readiness', 'backup_rehearsal', 'upgrade_readiness', $1, $2, $3::jsonb)
        ON CONFLICT (work_kind, work_key) DO NOTHING RETURNING work_key, status, reason_id, attempts, revision, resume_after, started_at, updated_at, completed_at`,
      [next.status, next.reasonId ?? null, compactJson(next.resumeAfter ?? {})]);
      return inserted.rows[0] ? { outcome: 'changed', work: presentRehearsalRow(inserted.rows[0]) } : { outcome: 'conflict', work: null };
    }
    if (current.revision !== revision || !from.includes(current.status)) {
      return { outcome: settled(current) ? 'unchanged' : 'conflict', work: current };
    }
    const next = await change(current);
    if (!next) return { outcome: 'unchanged', work: current };
    const reasonId = next.reasonId ?? null;
    if (!STATUSES.has(next.status) || (reasonId !== null && !isRehearsalReason(reasonId))) throw new Error('upgrade_rehearsal_transition_invalid');
    const updated = await client.query(`UPDATE public.schema_upgrade_work
      SET status = $1, reason_id = $2, resume_after = $3::jsonb, revision = revision + 1, updated_at = now(),
          started_at = CASE WHEN $4::boolean THEN now() ELSE started_at END,
          verified_at = CASE WHEN $1 = 'complete' THEN now() ELSE NULL END,
          completed_at = CASE WHEN $1 = 'complete' THEN now() ELSE NULL END
      WHERE work_kind = 'upgrade_readiness' AND work_key = 'backup_rehearsal'
      RETURNING work_key, status, reason_id, attempts, revision, resume_after, started_at, updated_at, completed_at`, [next.status, reasonId, compactJson(next.resumeAfter ?? {}), next.started === true]);
    return { outcome: 'changed', work: presentRehearsalRow(updated.rows[0]) };
  });
}

/** Saves progress inside one status (phase, bytes) without a new revision. */
export async function saveRehearsalProgress(database, { revision, resumeAfter }) {
  return bounded(database, async client => {
    const { rows } = await client.query(`UPDATE public.schema_upgrade_work SET resume_after = $2::jsonb, updated_at = now()
      WHERE work_kind = 'upgrade_readiness' AND work_key = 'backup_rehearsal' AND revision = $1
      RETURNING work_key, status, reason_id, attempts, revision, resume_after, started_at, updated_at, completed_at`, [revision, compactJson(resumeAfter)]);
    return presentRehearsalRow(rows[0] ?? null);
  });
}
