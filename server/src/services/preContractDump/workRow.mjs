/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { isDumpReason } from './reasons.mjs';

/**
 * The `schema_upgrade_work` row of kind `pre_contract_dump`, keyed by the gated migration file
 * the backup is for. It mirrors the backup for the upgrade page and is never trusted alone:
 * the manifest on disk is the evidence. Literal SQL only, DML on this one table. Every status
 * change bumps `revision`, so an administrator action names the attempt it saw; progress
 * saves inside one status keep the revision.
 */

const STATUSES = new Set(['pending', 'running', 'paused', 'complete', 'failed', 'cancelled']);
const iso = value => (value instanceof Date ? value.toISOString() : typeof value === 'string' ? value : null);
const safeCount = value => (Number.isSafeInteger(value) && value >= 0 ? value : null);
const text = (value, pattern) => (typeof value === 'string' && pattern.test(value) ? value : null);

/** Keeps only known fields of the saved mirror; anything else is dropped. */
export function readResumeAfter(value) {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const attestedBy = source.attestedBy && typeof source.attestedBy === 'object' ? source.attestedBy : null;
  return {
    ledgerDigest: text(source.ledgerDigest, /^[a-f0-9]{64}$/),
    ledgerCount: safeCount(source.ledgerCount),
    phase: ['dump', 'verify'].includes(source.phase) ? source.phase : null,
    failedPhase: ['dump', 'verify'].includes(source.failedPhase) ? source.failedPhase : null,
    nextAttemptAt: text(source.nextAttemptAt, /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/),
    dumpId: text(source.dumpId, /^pcd-\d{8}T\d{6}Z-[a-f0-9]{8}$/),
    bytes: safeCount(source.bytes),
    databaseBytes: safeCount(source.databaseBytes),
    neededBytes: safeCount(source.neededBytes),
    availableBytes: safeCount(source.availableBytes),
    timeLimitMs: safeCount(source.timeLimitMs),
    evidence: ['dump', 'attestation'].includes(source.evidence) ? source.evidence : null,
    attestationId: text(source.attestationId, /^pca-\d{8}T\d{6}Z-[a-f0-9]{8}$/),
    attestedAt: text(source.attestedAt, /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/),
    attestedBy: attestedBy ? { userId: text(attestedBy.userId, /^.{1,64}$/s), username: typeof attestedBy.username === 'string' ? attestedBy.username.slice(0, 64) : '' } : null,
    unavailableReason: text(source.unavailableReason, /^[a-z][a-z0-9_]{1,63}$/),
    buildRevision: text(source.buildRevision, /^(?:[a-f0-9]{40}|unknown)$/),
  };
}

/** Compact JSON for the row (well under the table's 2 KiB bound): null fields are left out. */
export function writeResumeAfter(fields) {
  return JSON.stringify(Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== null && value !== undefined)));
}

export function presentDumpWork(row) {
  if (!row) return null;
  const saved = readResumeAfter(row.resume_after);
  return Object.freeze({
    workKind: 'pre_contract_dump',
    workKey: row.work_key,
    domain: row.domain,
    status: STATUSES.has(row.status) ? row.status : 'failed',
    reasonId: row.reason_id ? (isDumpReason(row.reason_id) ? row.reason_id : 'dump_failed') : null,
    attempts: Number(row.attempts) || 0,
    revision: Number(row.revision),
    startedAt: iso(row.started_at),
    updatedAt: iso(row.updated_at),
    completedAt: iso(row.completed_at),
    ...saved,
  });
}

async function bounded(database, work) {
  return database.withTransaction(async client => {
    await client.query("SET LOCAL statement_timeout = '5s'");
    await client.query("SET LOCAL lock_timeout = '3s'");
    return work(client);
  });
}

/** The saved row for one gated file, or null (also when the table does not exist yet). */
export async function readPreContractDumpWork(queryable, workKey) {
  const present = await queryable.query("SELECT to_regclass('public.schema_upgrade_work') IS NOT NULL AS present");
  if (present.rows[0]?.present !== true) return null;
  const { rows } = await queryable.query(`SELECT work_key, domain, status, reason_id, attempts, revision, resume_after,
      started_at, updated_at, completed_at
    FROM public.schema_upgrade_work WHERE work_kind = 'pre_contract_dump' AND work_key = $1`, [workKey]);
  return presentDumpWork(rows[0] ?? null);
}

/**
 * Creates the row for this backup identity, or resets one saved for a different ledger (a
 * restore or a different release reached the same file name). Returns the presented row.
 */
export async function ensurePreContractDumpWork(database, { workKey, domain, ledgerDigest, ledgerCount }) {
  const base = writeResumeAfter({ ledgerDigest, ledgerCount });
  return bounded(database, async client => {
    await client.query(`INSERT INTO public.schema_upgrade_work (work_kind, work_key, domain, status, resume_after)
      VALUES ('pre_contract_dump', $1, $2, 'pending', $3::jsonb)
      ON CONFLICT (work_kind, work_key) DO NOTHING`, [workKey, domain, base]);
    const { rows } = await client.query(`SELECT work_key, domain, status, reason_id, attempts, revision, resume_after,
        started_at, updated_at, completed_at
      FROM public.schema_upgrade_work WHERE work_kind = 'pre_contract_dump' AND work_key = $1 FOR UPDATE`, [workKey]);
    const current = presentDumpWork(rows[0]);
    if (current.ledgerDigest === ledgerDigest) return current;
    const reset = await client.query(`UPDATE public.schema_upgrade_work
      SET status = 'pending', reason_id = NULL, attempts = 0, resume_after = $2::jsonb, domain = $3,
          revision = revision + 1, updated_at = now(), started_at = NULL, verified_at = NULL, completed_at = NULL
      WHERE work_kind = 'pre_contract_dump' AND work_key = $1
      RETURNING work_key, domain, status, reason_id, attempts, revision, resume_after, started_at, updated_at, completed_at`,
    [workKey, base, domain]);
    return presentDumpWork(reset.rows[0]);
  });
}

/**
 * Compare-and-set status change. Inside one bounded transaction the row is locked; it changes
 * only while it still has the `revision` the caller saw and a status in `from`. `change(row)`
 * (may be async, and runs under the row lock) returns `{ status, reasonId, attempts,
 * resumeAfter, started }`, or null to leave the row as it is. When the row moved on,
 * `settled(row)` decides between `unchanged` (already in the requested state, so a repeated
 * request is answered without acting) and `conflict`. `complete` sets `verified_at` and
 * `completed_at`, as the table requires.
 *
 * Outcomes: `{ outcome: 'changed' | 'unchanged' | 'conflict' | 'not_found', work }`.
 */
export async function changePreContractDumpWork(database, { workKey, revision, from, change, settled = () => false }) {
  return bounded(database, async client => {
    const { rows } = await client.query(`SELECT work_key, domain, status, reason_id, attempts, revision, resume_after,
        started_at, updated_at, completed_at
      FROM public.schema_upgrade_work WHERE work_kind = 'pre_contract_dump' AND work_key = $1 FOR UPDATE`, [workKey]);
    const current = presentDumpWork(rows[0] ?? null);
    if (!current) return { outcome: 'not_found', work: null };
    if (current.revision !== revision || !from.includes(current.status)) {
      return { outcome: settled(current) ? 'unchanged' : 'conflict', work: current };
    }
    const next = await change(current);
    if (!next) return { outcome: 'unchanged', work: current };
    const reasonId = next.reasonId ?? null;
    if (!STATUSES.has(next.status) || (reasonId !== null && !isDumpReason(reasonId))
      || !Number.isSafeInteger(next.attempts) || next.attempts < 0) throw new Error('pre_contract_dump_transition_invalid');
    const updated = await client.query(`UPDATE public.schema_upgrade_work
      SET status = $2, reason_id = $3, attempts = $4, resume_after = $5::jsonb,
          revision = revision + 1, updated_at = now(),
          started_at = CASE WHEN $6::boolean THEN now() ELSE started_at END,
          verified_at = CASE WHEN $2 = 'complete' THEN now() ELSE NULL END,
          completed_at = CASE WHEN $2 = 'complete' THEN now() ELSE NULL END
      WHERE work_kind = 'pre_contract_dump' AND work_key = $1
      RETURNING work_key, domain, status, reason_id, attempts, revision, resume_after, started_at, updated_at, completed_at`,
    [workKey, next.status, reasonId, next.attempts, writeResumeAfter(next.resumeAfter ?? {}), next.started === true]);
    return { outcome: 'changed', work: presentDumpWork(updated.rows[0]) };
  });
}

/** Saves progress inside one status (phase, bytes) without a new revision. */
export async function savePreContractDumpProgress(database, { workKey, revision, resumeAfter }) {
  return bounded(database, async client => {
    const { rows } = await client.query(`UPDATE public.schema_upgrade_work
      SET resume_after = $3::jsonb, updated_at = now()
      WHERE work_kind = 'pre_contract_dump' AND work_key = $1 AND revision = $2
      RETURNING work_key, domain, status, reason_id, attempts, revision, resume_after, started_at, updated_at, completed_at`,
    [workKey, revision, writeResumeAfter(resumeAfter)]);
    return presentDumpWork(rows[0] ?? null);
  });
}

/**
 * Applied gated files from the ledger whose application is at least `soakDays` old by the
 * database clock (the ledger stores `applied_at` in the session time zone, compared in it).
 */
export async function readSoakedContracts(queryable, filenames, soakDays) {
  if (!filenames.length) return new Set();
  const { rows } = await queryable.query(`SELECT filename FROM public.schema_migrations
    WHERE filename = ANY($1::text[]) AND applied_at <= localtimestamp - make_interval(days => $2::int)`, [filenames, soakDays]);
  return new Set(rows.map(row => row.filename));
}
