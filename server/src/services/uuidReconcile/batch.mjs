/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { RUNTIME_MAINTENANCE_LOCK_KEY } from '../../utils/backupRestoreSessionContract.mjs';
import { quoteRegistryIdentifier as q } from './registry.mjs';

/**
 * One reconciler batch: one transaction on the caller's pinned client (the reconciler's
 * session-lock connection). Position and counters move only with committed rows, so a
 * batch that rolls back, times out or loses its connection changes nothing and the next
 * one repeats it. The reconciler writes only `uid` and `<column>_uid` columns: it never
 * writes an integer column and never mints a legacy value.
 *
 * `fence`:
 * - `shared`: the normal runtime. Each batch takes the runtime maintenance lock shared for
 *   its transaction and requires the restore gate to be ready, so it never runs across a
 *   restore or offline maintenance.
 * - `exclusive`: upgrade maintenance, which already holds that lock exclusively for its
 *   process lifetime. A shared request from a second session would wait on our own lock.
 */

export const RECONCILE_BATCH_SIZE = 500;
/** Ordinal base for a later sweep of a key backfill: it sorts after the dense first walk in each millisecond. */
export const SWEEP_ORDINAL_BASE = 2 ** 31;
const FENCES = new Set(['shared', 'exclusive']);
const WALK_STATUSES = new Set(['pending', 'running']);

const result = (outcome, extra = {}) => Object.freeze({ outcome, ...extra });

/** Saved position: `{ phase: 'fill' | 'verify', sweep, after: null | { ms?, key: [text], ordinal? } }`. */
export function readPosition(value) {
  const sweep = Number.isSafeInteger(value?.sweep) && value.sweep >= 0 ? value.sweep : 0;
  const phase = value?.phase === 'verify' ? 'verify' : 'fill';
  const after = value?.after && Array.isArray(value.after.key) ? value.after : null;
  return { phase, sweep, after: phase === 'fill' ? after : null };
}

function createdAtExpression(enrolment) {
  if (!enrolment.createdAt) return 'NULL::timestamptz';
  const column = `t.${q(enrolment.createdAt.column)}`;
  // A timestamp without time zone is read as UTC explicitly; the session time zone never decides it.
  return enrolment.createdAt.type === 'timestamp' ? `(${column} AT TIME ZONE 'UTC')` : column;
}

function keyTuple(alias, enrolment) {
  return enrolment.keyColumns.map(column => `${alias}.${q(column)}`).join(', ');
}

function keyAfter(enrolment) {
  return enrolment.keyColumns.map((_, index) => `(work.after_key ->> ${index})::bigint`).join(', ');
}

function keyText(alias, enrolment) {
  return enrolment.keyColumns.map((_, index) => `${alias}.k${index}::text`).join(', ');
}

function keyAliases(source, enrolment) {
  return enrolment.keyColumns.map((column, index) => `${source}.${q(column)} AS k${index}`).join(', ');
}

function keyJoin(enrolment) {
  return enrolment.keyColumns.map((column, index) => `c.${q(column)} = b.k${index}`).join(' AND ');
}

function keyOrderDesc(enrolment) {
  return enrolment.keyColumns.map((_, index) => `b.k${index} DESC`).join(', ');
}

/** Walks NULL uids in (clamped millisecond, legacy id) order from the saved position, carrying the ordinal. */
async function fillOwnUid(query, enrolment, { batchSize, ordinalBase }) {
  const table = `public.${q(enrolment.table)}`;
  const key = q(enrolment.keyColumns[0]);
  const uid = q(enrolment.uidColumn);
  const created = createdAtExpression(enrolment);
  const { rows } = await query(`WITH work AS (
      SELECT w.backfill_ceiling AS ceiling,
             (w.resume_after #>> '{after,ms}')::timestamp AS after_ms,
             (w.resume_after #>> '{after,key,0}')::bigint AS after_id,
             (w.resume_after #>> '{after,ordinal}')::bigint AS after_ordinal
      FROM public.schema_upgrade_work w
      WHERE w.work_kind = 'key_backfill' AND w.work_key = $1
    ), batch AS (
      SELECT t.${key} AS legacy_id, b.backfill_at,
             date_trunc('milliseconds', b.backfill_at AT TIME ZONE 'UTC') AS backfill_ms
      FROM ${table} t
      CROSS JOIN work
      CROSS JOIN LATERAL (SELECT GREATEST(LEAST(COALESCE(${created}, work.ceiling), work.ceiling),
        timestamptz 'epoch') AS backfill_at) b
      WHERE t.${uid} IS NULL
        AND (work.after_ms IS NULL OR (date_trunc('milliseconds', b.backfill_at AT TIME ZONE 'UTC'), t.${key})
          > (work.after_ms, work.after_id))
      ORDER BY 3, 1
      LIMIT $2
      FOR UPDATE OF t
    ), numbered AS (
      SELECT batch.legacy_id, batch.backfill_at, batch.backfill_ms,
             row_number() OVER (PARTITION BY batch.backfill_ms ORDER BY batch.legacy_id) - 1
               + CASE WHEN batch.backfill_ms = work.after_ms THEN work.after_ordinal + 1 ELSE $3::bigint END AS ordinal
      FROM batch CROSS JOIN work
    ), filled AS (
      UPDATE ${table} t
      SET ${uid} = public.classifarr_backfill_uuidv7(n.backfill_at, n.ordinal,
        substring(uuid_send(gen_random_uuid()) FROM 11 FOR 6))
      FROM numbered n
      WHERE t.${key} = n.legacy_id AND t.${uid} IS NULL
      RETURNING n.legacy_id
    )
    SELECT (SELECT count(*) FROM numbered)::int AS walked,
           (SELECT count(*) FROM filled)::int AS filled,
           0 AS unresolved,
           (SELECT jsonb_build_object('ms', n.backfill_ms, 'key', jsonb_build_array(n.legacy_id::text), 'ordinal', n.ordinal)
              FROM numbered n ORDER BY n.backfill_ms DESC, n.legacy_id DESC LIMIT 1) AS last`,
  [enrolment.referenceId, batchSize, ordinalBase]);
  return rows[0];
}

/**
 * Walks every row of the referencing table in key order and copies the target's uid where
 * the sibling is NULL or disagrees. The update re-checks the legacy value, so a row a
 * writer changed underneath is left for the next sweep instead of getting a stale uid. A
 * row whose target no longer exists keeps its sibling as it is and counts as unresolved.
 */
async function fillReference(query, enrolment, { batchSize }) {
  const table = `public.${q(enrolment.table)}`;
  const target = `public.${q(enrolment.target.table)}`;
  const source = q(enrolment.sourceColumn);
  const uid = q(enrolment.uidColumn);
  const legacy = q(enrolment.target.legacyColumn);
  const targetUid = q(enrolment.target.uidColumn);
  const { rows } = await query(`WITH work AS (
      SELECT w.resume_after #> '{after,key}' AS after_key
      FROM public.schema_upgrade_work w
      WHERE w.work_kind = 'reference_reconcile' AND w.work_key = $1
    ), batch AS (
      SELECT ${keyAliases('c', enrolment)}, c.${source} AS source, c.${uid} AS have,
             p.${legacy} AS found, p.${targetUid} AS want
      FROM ${table} c
      CROSS JOIN work
      LEFT JOIN ${target} p ON p.${legacy} = c.${source}
      WHERE work.after_key IS NULL OR (${keyTuple('c', enrolment)}) > (${keyAfter(enrolment)})
      ORDER BY ${keyTuple('c', enrolment)}
      LIMIT $2
    ), filled AS (
      UPDATE ${table} c
      SET ${uid} = b.want
      FROM batch b
      WHERE ${keyJoin(enrolment)}
        AND c.${source} IS NOT DISTINCT FROM b.source
        AND (b.source IS NULL OR b.found IS NOT NULL)
        AND c.${uid} IS DISTINCT FROM b.want
      RETURNING 1
    )
    SELECT (SELECT count(*) FROM batch)::int AS walked,
           (SELECT count(*) FROM filled)::int AS filled,
           (SELECT count(*) FROM batch b WHERE b.source IS NOT NULL AND b.found IS NULL AND b.have IS NULL)::int AS unresolved,
           (SELECT jsonb_build_object('key', jsonb_build_array(${keyText('b', enrolment)}))
              FROM batch b ORDER BY ${keyOrderDesc(enrolment)} LIMIT 1) AS last`,
  [enrolment.referenceId, batchSize]);
  return rows[0];
}

/** Rows a sweep must visit: NULL uids for a key backfill, every row for a reference. */
async function countSweep(query, enrolment) {
  const table = `public.${q(enrolment.table)}`;
  const { rows } = enrolment.mode === 'fill_own_uid'
    ? await query(`SELECT count(*)::bigint AS total FROM ${table} WHERE ${q(enrolment.uidColumn)} IS NULL`)
    : await query(`SELECT count(*)::bigint AS total FROM ${table}`);
  return Number(rows[0].total);
}

/** One bounded count per enrolment: rows still to fill or disagreeing, and unresolved rows. */
async function verifyCounts(query, enrolment) {
  const table = `public.${q(enrolment.table)}`;
  const uid = q(enrolment.uidColumn);
  if (enrolment.mode === 'fill_own_uid') {
    const { rows } = await query(`SELECT count(*)::bigint AS pending, 0::bigint AS unresolved FROM ${table} WHERE ${uid} IS NULL`);
    return { pending: Number(rows[0].pending), unresolved: 0 };
  }
  const target = `public.${q(enrolment.target.table)}`;
  const source = q(enrolment.sourceColumn);
  const legacy = q(enrolment.target.legacyColumn);
  const targetUid = q(enrolment.target.uidColumn);
  const { rows } = await query(`SELECT
      count(*) FILTER (WHERE (c.${source} IS NOT NULL AND p.${legacy} IS NOT NULL
        AND (c.${uid} IS NULL OR c.${uid} IS DISTINCT FROM p.${targetUid}))
        OR (c.${source} IS NULL AND c.${uid} IS NOT NULL))::bigint AS pending,
      count(*) FILTER (WHERE c.${source} IS NOT NULL AND p.${legacy} IS NULL AND c.${uid} IS NULL)::bigint AS unresolved
    FROM ${table} c
    LEFT JOIN ${target} p ON p.${legacy} = c.${source}`);
  return { pending: Number(rows[0].pending), unresolved: Number(rows[0].unresolved) };
}

async function fillStep(query, enrolment, row, position, batchSize) {
  const sweepStart = position.after === null;
  const total = sweepStart ? await countSweep(query, enrolment) : null;
  const ordinalBase = position.sweep > 0 ? SWEEP_ORDINAL_BASE : 0;
  const walk = enrolment.mode === 'fill_own_uid'
    ? await fillOwnUid(query, enrolment, { batchSize, ordinalBase })
    : await fillReference(query, enrolment, { batchSize });
  const walked = Number(walk.walked);
  const filled = Number(walk.filled);
  const unresolved = Number(walk.unresolved);
  // A short page means the walk reached the end of the table: verification comes next.
  const done = walked < batchSize;
  const next = done ? { phase: 'verify', sweep: position.sweep, after: null }
    : { phase: 'fill', sweep: position.sweep, after: walk.last ?? position.after };
  await query(`UPDATE public.schema_upgrade_work
    SET status = 'running',
        revision = revision + CASE WHEN status = 'running' THEN 0 ELSE 1 END,
        started_at = COALESCE(started_at, now()),
        rows_total = CASE WHEN $3::boolean THEN $4::bigint ELSE rows_total END,
        rows_done = CASE WHEN $3::boolean THEN 0 ELSE rows_done END + $5::bigint,
        rows_unresolved = CASE WHEN $3::boolean THEN 0 ELSE rows_unresolved END + $6::bigint,
        resume_after = $7::jsonb,
        last_fill_at = CASE WHEN $8::int > 0 THEN now() ELSE last_fill_at END,
        attempts = 0, reason_id = NULL, updated_at = now()
    WHERE work_kind = $1 AND work_key = $2`,
  [row.work_kind, row.work_key, sweepStart, total, walked, unresolved, JSON.stringify(next), filled]);
  return result(done ? 'fill_done' : 'filled', { walked, filled, unresolved });
}

async function verifyStep(query, enrolment, row, position) {
  const { pending, unresolved } = await verifyCounts(query, enrolment);
  if (pending > 0) {
    // Rows a writer added or changed behind the walk: start another sweep from the beginning.
    await query(`UPDATE public.schema_upgrade_work
      SET status = 'running',
          revision = revision + CASE WHEN status = 'running' THEN 0 ELSE 1 END,
          started_at = COALESCE(started_at, now()),
          resume_after = $3::jsonb, attempts = 0, reason_id = NULL, updated_at = now()
      WHERE work_kind = $1 AND work_key = $2`,
    [row.work_kind, row.work_key, JSON.stringify({ phase: 'fill', sweep: position.sweep + 1, after: null })]);
    return result('reopened', { pending });
  }
  const blocking = unresolved > 0 && !enrolment.survivesTargetDeletion;
  // verified_at is this transaction's start, later than every committed fill batch;
  // the table's check constraint refuses `complete` otherwise.
  await query(`UPDATE public.schema_upgrade_work
    SET status = $3,
        revision = revision + CASE WHEN status = $3 THEN 0 ELSE 1 END,
        reason_id = $4,
        rows_unresolved = $5::bigint,
        verified_at = now(),
        completed_at = CASE WHEN $3 = 'complete' AND status <> 'complete' THEN now() ELSE completed_at END,
        resume_after = $6::jsonb,
        attempts = 0, updated_at = now()
    WHERE work_kind = $1 AND work_key = $2`,
  [row.work_kind, row.work_key, blocking ? 'failed' : 'complete', blocking ? 'unresolved_references' : null,
    unresolved, JSON.stringify({ phase: 'verify', sweep: position.sweep, after: null })]);
  return result(blocking ? 'failed' : 'complete', { unresolved });
}

/** Consecutive failed batches before work stops as `failed` and waits for an administrator. */
export const RECONCILE_MAX_ATTEMPTS = 5;

/**
 * After a batch rolled back: count the attempt and save its fixed reason, in a separate
 * short transaction on the same session. The fifth consecutive failure stops the work as
 * `failed` (a new revision) until an administrator resumes it.
 */
export async function recordReconcileFailure({ query, enrolment, reasonId, maxAttempts = RECONCILE_MAX_ATTEMPTS }) {
  await query('BEGIN');
  try {
    await query("SET LOCAL statement_timeout = '5s'");
    await query("SET LOCAL lock_timeout = '1s'");
    await query(`UPDATE public.schema_upgrade_work
      SET attempts = attempts + 1,
          reason_id = $3,
          status = CASE WHEN attempts + 1 >= $4 THEN 'failed' ELSE status END,
          revision = revision + CASE WHEN attempts + 1 >= $4 THEN 1 ELSE 0 END,
          updated_at = now()
      WHERE work_kind = $1 AND work_key = $2 AND status IN ('pending', 'running')`,
    [enrolment.workKind, enrolment.referenceId, reasonId, maxAttempts]);
    await query('COMMIT');
  } catch (error) {
    try { await query('ROLLBACK'); } catch { /* The session may be gone with the failure. */ }
    throw error;
  }
}

/**
 * Runs one batch for `enrolment`. Returns `{ outcome }`:
 * `filled` (more to walk), `fill_done` (walk ended; verify next), `reopened` (verify found
 * rows to fill; a new sweep starts), `complete`, `failed` (blocking unresolved references),
 * `paused`, `skipped` (complete, failed or cancelled), `missing` (no saved row; a key
 * backfill cannot start without the ceiling its expand file saves), `deferred` (fence) or
 * `unavailable` (no work table on this schema). Throws on a database error after rolling back.
 * `reverify` re-checks a complete enrolment, reopening it when rows appeared.
 */
export async function runReconcileBatch({ query, enrolment, fence, batchSize = RECONCILE_BATCH_SIZE, reverify = false }) {
  if (!FENCES.has(fence)) throw new Error('uuid_reconcile_fence_invalid');
  if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > RECONCILE_BATCH_SIZE) {
    throw new Error('uuid_reconcile_batch_size_invalid');
  }
  await query('BEGIN');
  let open = true;
  const finish = async (commit, value) => {
    open = false;
    if (commit === 'COMMIT') await query('COMMIT');
    else await query('ROLLBACK');
    return value;
  };
  try {
    await query("SET LOCAL statement_timeout = '5s'");
    await query("SET LOCAL lock_timeout = '1s'");
    await query("SET LOCAL transaction_timeout = '10s'");
    await query('SET LOCAL search_path = pg_catalog, public, pg_temp');
    if (fence === 'shared') {
      const admission = await query('SELECT pg_try_advisory_xact_lock_shared($1) AS acquired', [RUNTIME_MAINTENANCE_LOCK_KEY]);
      if (admission.rows[0]?.acquired !== true) return await finish('ROLLBACK', result('deferred', { reason: 'runtime_or_restore_active' }));
      const gate = await query('SELECT gate_state FROM public.policy_native_intent_reconciliation_restore_gates WHERE gate_id = 1');
      if (gate.rows[0]?.gate_state !== 'ready') return await finish('ROLLBACK', result('deferred', { reason: 'restore_verification_required' }));
    }
    const present = await query("SELECT to_regclass('public.schema_upgrade_work') IS NOT NULL AS present");
    if (present.rows[0]?.present !== true) return await finish('ROLLBACK', result('unavailable', { reason: 'work_table_missing' }));
    if (enrolment.mode === 'fill_reference') {
      await query(`INSERT INTO public.schema_upgrade_work (work_kind, work_key, domain, resume_after)
        VALUES ('reference_reconcile', $1, $2, '{"phase":"fill","sweep":0,"after":null}'::jsonb)
        ON CONFLICT (work_kind, work_key) DO NOTHING`, [enrolment.referenceId, enrolment.domain]);
    }
    // The row lock serialises this batch with an administrator's pause or resume.
    const { rows } = await query(`SELECT work_kind, work_key, status, resume_after
      FROM public.schema_upgrade_work WHERE work_kind = $1 AND work_key = $2 FOR UPDATE`,
    [enrolment.workKind, enrolment.referenceId]);
    const row = rows[0];
    if (!row) return await finish('ROLLBACK', result('missing', { reason: 'backfill_ceiling_missing' }));
    if (row.status === 'paused') return await finish('ROLLBACK', result('paused'));
    const position = readPosition(row.resume_after);
    if (row.status === 'complete' && reverify) {
      return await finish('COMMIT', await verifyStep(query, enrolment, row, { ...position, phase: 'verify' }));
    }
    if (!WALK_STATUSES.has(row.status)) return await finish('ROLLBACK', result('skipped', { status: row.status }));
    const outcome = position.phase === 'verify'
      ? await verifyStep(query, enrolment, row, position)
      : await fillStep(query, enrolment, row, position, batchSize);
    return await finish('COMMIT', outcome);
  } catch (error) {
    if (open) {
      open = false;
      try { await query('ROLLBACK'); } catch { /* The connection may be gone; the transaction is then gone with it. */ }
    }
    throw error;
  }
}
