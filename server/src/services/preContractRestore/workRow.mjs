/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { isRestoreReason } from './reasons.mjs';

/**
 * The `schema_upgrade_work` row of kind `pre_contract_restore`, keyed by the dump id it
 * restores. It is the administrator's restore request and its record: who asked, which backup,
 * and how it ended. Literal SQL only, DML on this one table. Every status change bumps
 * `revision`, so an administrator's request names the attempt it saw.
 *
 * Statuses: `pending` (requested, waiting for upgrade maintenance to run it), `running`,
 * `complete` (restored), `failed` (not restored; the database is unchanged) and `cancelled`.
 * A pending, running or failed request is open: schema maintenance holds every start with
 * `restore_requested` until it completes or an administrator cancels it.
 *
 * The restore replaces this table too (it is in the backup), so the row of a completed restore
 * is written again afterwards from the values held in memory (see records.mjs).
 */

export const RESTORE_WORK_KIND = 'pre_contract_restore';
export const OPEN_RESTORE_STATUSES = Object.freeze(['pending', 'running', 'failed']);

const STATUSES = new Set(['pending', 'running', 'complete', 'failed', 'cancelled']);
const DUMP_ID = /^pcd-\d{8}T\d{6}Z-[a-f0-9]{8}$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/;
const MIGRATION = /^[A-Za-z0-9_.+-]{1,200}\.sql$/;
const iso = value => (value instanceof Date ? value.toISOString() : typeof value === 'string' ? value : null);
const count = value => (Number.isSafeInteger(value) && value >= 0 ? value : null);
const text = (value, pattern) => (typeof value === 'string' && pattern.test(value) ? value : null);
const objectOf = value => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});

export const isRestoreWorkKey = value => typeof value === 'string' && DUMP_ID.test(value);

/** Keeps only the known fields of the saved request and result; anything else is dropped. */
export function readRestoreDetails(value) {
  const source = objectOf(value);
  const by = objectOf(source.requestedBy);
  return {
    heldBefore: text(source.heldBefore, MIGRATION),
    ledgerDigest: text(source.ledgerDigest, /^[a-f0-9]{64}$/),
    ledgerCount: count(source.ledgerCount),
    bytes: count(source.bytes),
    databaseBytes: count(source.databaseBytes),
    dumpCreatedAt: text(source.dumpCreatedAt, INSTANT),
    buildRevision: text(source.buildRevision, /^(?:[a-f0-9]{40}|unknown)$/),
    requestedBy: typeof by.userId === 'string' && by.userId.length > 0 && by.userId.length <= 64
      ? { userId: by.userId, username: typeof by.username === 'string' ? by.username.slice(0, 64) : '' } : null,
    requestedAt: text(source.requestedAt, INSTANT),
    origin: ['normal', 'upgrade'].includes(source.origin) ? source.origin : null,
    phase: ['verify', 'restore', 'records'].includes(source.phase) ? source.phase : null,
    failedPhase: ['verify', 'restore', 'records'].includes(source.failedPhase) ? source.failedPhase : null,
    timeLimitMs: count(source.timeLimitMs),
    durationMs: count(source.durationMs),
    recordsSaved: typeof source.recordsSaved === 'boolean' ? source.recordsSaved : null,
  };
}

/** Compact JSON (well under the table's 2 KiB bound): null fields are left out. */
export function writeRestoreDetails(fields) {
  const known = readRestoreDetails(fields);
  return JSON.stringify(Object.fromEntries(Object.entries(known).filter(([, value]) => value !== null)));
}

export function presentRestoreWork(row) {
  if (!row) return null;
  return Object.freeze({
    workKind: RESTORE_WORK_KIND,
    workKey: row.work_key,
    status: STATUSES.has(row.status) ? row.status : 'failed',
    reasonId: row.reason_id ? (isRestoreReason(row.reason_id) ? row.reason_id : 'restore_failed') : null,
    attempts: Number(row.attempts) || 0,
    revision: Number(row.revision),
    startedAt: iso(row.started_at),
    updatedAt: iso(row.updated_at),
    completedAt: iso(row.completed_at),
    ...readRestoreDetails(row.resume_after),
  });
}

async function tablePresent(queryable) {
  const present = await queryable.query("SELECT to_regclass('public.schema_upgrade_work') IS NOT NULL AS present");
  return present.rows[0]?.present === true;
}

/** Every saved restore row, newest change first (none when the table does not exist yet). */
export async function readRestoreRows(queryable) {
  if (!await tablePresent(queryable)) return [];
  const { rows } = await queryable.query(`SELECT work_key, status, reason_id, attempts, revision, resume_after, started_at, updated_at, completed_at FROM public.schema_upgrade_work
    WHERE work_kind = 'pre_contract_restore' ORDER BY updated_at DESC, work_key DESC LIMIT 20`);
  return rows.map(presentRestoreWork);
}

/**
 * The open restore request (pending, running or failed), or null. Read by schema maintenance
 * before it applies anything, and by upgrade maintenance's own assessment.
 */
export async function readOpenRestoreRequest(queryable) {
  if (!await tablePresent(queryable)) return null;
  const { rows } = await queryable.query(`SELECT work_key, status, reason_id, attempts, revision, resume_after, started_at, updated_at, completed_at FROM public.schema_upgrade_work
    WHERE work_kind = 'pre_contract_restore' AND status IN ('pending', 'running', 'failed')
    ORDER BY updated_at DESC, work_key DESC LIMIT 1`);
  return presentRestoreWork(rows[0] ?? null);
}

async function bounded(database, work) {
  return database.withTransaction(async client => {
    await client.query("SET LOCAL statement_timeout = '5s'");
    await client.query("SET LOCAL lock_timeout = '3s'");
    return work(client);
  });
}

/**
 * Whether another request is open. Openings take turns on one transaction lock, held until the
 * caller's transaction ends, so two of them at the same moment cannot miss each other.
 */
async function otherRequestOpen(client, workKey) {
  await client.query("SELECT pg_advisory_xact_lock(hashtext('pre_contract_restore_open_request'))");
  const { rows } = await client.query(`SELECT 1 FROM public.schema_upgrade_work WHERE work_kind = 'pre_contract_restore'
    AND work_key <> $1 AND status IN ('pending', 'running', 'failed') LIMIT 1`, [workKey]);
  return rows.length > 0;
}

/**
 * Compare-and-set change of one restore row. Inside one bounded transaction the row is locked;
 * it changes only while it still has the `revision` the caller saw and a status in `from`. With
 * `create`, a missing row is created when the caller saw none (revision 0). A row is not opened,
 * new or again, while another restore request is open (`busy`). `change(row)` returns `{ status, reasonId,
 * details, started, attempts }` or null to leave it. When the row moved on, `settled(row)`
 * decides between `unchanged` (a repeated request) and `conflict`.
 * Outcomes: `{ outcome: 'changed' | 'unchanged' | 'conflict' | 'not_found' | 'busy', work }`.
 */
export async function changeRestoreWork(database, { workKey, revision, from, change, settled = () => false, create = false }) {
  if (!isRestoreWorkKey(workKey)) return { outcome: 'not_found', work: null };
  return bounded(database, async client => {
    const { rows } = await client.query(`SELECT work_key, status, reason_id, attempts, revision, resume_after, started_at, updated_at, completed_at FROM public.schema_upgrade_work
      WHERE work_kind = 'pre_contract_restore' AND work_key = $1 FOR UPDATE`, [workKey]);
    const current = presentRestoreWork(rows[0] ?? null);
    if (!current) {
      if (!create || revision !== 0) return { outcome: 'not_found', work: null };
      if (await otherRequestOpen(client, workKey)) return { outcome: 'busy', work: null };
      const next = await change(null);
      if (!next) return { outcome: 'unchanged', work: null };
      assertTransition(next);
      const inserted = await client.query(`INSERT INTO public.schema_upgrade_work
          (work_kind, work_key, domain, status, reason_id, attempts, resume_after, revision, started_at)
        VALUES ('pre_contract_restore', $1, 'upgrade_restore', $2, $3, $4, $5::jsonb, 1, CASE WHEN $6::boolean THEN now() END)
        ON CONFLICT (work_kind, work_key) DO NOTHING RETURNING work_key, status, reason_id, attempts, revision, resume_after, started_at, updated_at, completed_at`,
      [workKey, next.status, next.reasonId ?? null, next.attempts ?? 0, writeRestoreDetails(next.details ?? {}), next.started === true]);
      return inserted.rows[0] ? { outcome: 'changed', work: presentRestoreWork(inserted.rows[0]) } : { outcome: 'conflict', work: null };
    }
    if (current.revision !== revision || !from.includes(current.status)) {
      return { outcome: settled(current) ? 'unchanged' : 'conflict', work: current };
    }
    const next = await change(current);
    if (!next) return { outcome: 'unchanged', work: current };
    assertTransition(next);
    const opens = !OPEN_RESTORE_STATUSES.includes(current.status) && OPEN_RESTORE_STATUSES.includes(next.status);
    if (opens && await otherRequestOpen(client, workKey)) return { outcome: 'busy', work: null };
    const updated = await client.query(`UPDATE public.schema_upgrade_work
      SET status = $2, reason_id = $3, attempts = $4, resume_after = $5::jsonb, revision = revision + 1, updated_at = now(),
          started_at = CASE WHEN $6::boolean THEN now() ELSE started_at END,
          verified_at = CASE WHEN $2 = 'complete' THEN now() ELSE NULL END,
          completed_at = CASE WHEN $2 = 'complete' THEN now() ELSE NULL END
      WHERE work_kind = 'pre_contract_restore' AND work_key = $1 RETURNING work_key, status, reason_id, attempts, revision, resume_after, started_at, updated_at, completed_at`,
    [workKey, next.status, next.reasonId ?? null, next.attempts ?? current.attempts, writeRestoreDetails(next.details ?? {}),
      next.started === true]);
    return { outcome: 'changed', work: presentRestoreWork(updated.rows[0]) };
  });
}

function assertTransition(next) {
  if (!STATUSES.has(next.status) || (next.reasonId != null && !isRestoreReason(next.reasonId))
    || (next.attempts !== undefined && (!Number.isSafeInteger(next.attempts) || next.attempts < 0))) {
    throw new Error('pre_contract_restore_transition_invalid');
  }
}

/**
 * Inside the records transaction after a restore committed: the restore row as it is now known,
 * written whatever the restored table holds for that key. `revision` is the one the row had
 * before the restore plus one, so a request that named an earlier revision is still refused.
 */
export async function writeRestoreRowAfterRestore(client, { workKey, revision, status, reasonId, attempts, details }) {
  assertTransition({ status, reasonId, attempts });
  const { rows } = await client.query(`INSERT INTO public.schema_upgrade_work
      (work_kind, work_key, domain, status, reason_id, attempts, resume_after, revision, started_at, verified_at, completed_at, updated_at)
    VALUES ('pre_contract_restore', $1, 'upgrade_restore', $2, $3, $4, $5::jsonb, $6, now(),
      CASE WHEN $2 = 'complete' THEN now() END, CASE WHEN $2 = 'complete' THEN now() END, now())
    ON CONFLICT (work_kind, work_key) DO UPDATE SET status = EXCLUDED.status, reason_id = EXCLUDED.reason_id,
      attempts = EXCLUDED.attempts, resume_after = EXCLUDED.resume_after, revision = EXCLUDED.revision,
      verified_at = EXCLUDED.verified_at, completed_at = EXCLUDED.completed_at, updated_at = now()
    RETURNING work_key, status, reason_id, attempts, revision, resume_after, started_at, updated_at, completed_at`, [workKey, status, reasonId ?? null, attempts, writeRestoreDetails(details), revision]);
  return presentRestoreWork(rows[0]);
}
