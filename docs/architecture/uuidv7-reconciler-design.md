# Upgrade work state and reconciler design

Unit P0-7 of the [UUIDv7 key replacement program](uuidv7-key-replacement-program-design.md).
It adds the saved state of upgrade preparation work (`schema_upgrade_work`) and
the background reconciler that fills and verifies the `uid` columns a later
expand file adds. The registry ships empty: nothing runs against a table until a
conversion phase enrols it. See the [outcome](uuidv7-reconciler-outcome.md).

## Scope

- One additive migration, `20261222_120100_add_schema_upgrade_work.sql`.
- `server/src/services/uuidReconcile/`: `registry.mjs` (enrolments),
  `batch.mjs` (one batch), `worker.mjs` (one bounded tick, the upgrade driver),
  `status.mjs` (status, domain state, pause and resume).
- `server/src/services/uuidReconcileScheduler.mjs`: the normal runtime schedule.
- Upgrade maintenance: the coordinator runs the same tick before each hold
  assessment; the assessment holds with `reconcile_incomplete` or
  `reconcile_paused`; pause and resume routes on the upgrade router.
- Normal runtime: `GET /api/system/upgrade-work`, pause and resume, an
  **Upgrade preparation** card on System and one Command Center alert.

Out of scope: any enrolment (P0-8 onwards), the pre-contract dump and contract
gate work kinds (the table accepts their kinds; P0-9 and P0-12 write them).

## Settled decisions this design follows

- Admission is the scheduler's runner only; no background resource admission.
- An administrator's pause is saved, survives restarts and holds the contract
  with a reason of its own.
- Unresolved loose references block unless the reference survives deletion
  (`survivesTargetDeletion` from the reference manifest).
- The application dual-writes. The reconciler never writes an integer column
  and never mints a legacy value.
- In upgrade maintenance the coordinator drives the same batch function under
  the exclusive maintenance lock the process already holds.
- The backfill ceiling is persisted per table by the expand file, never taken
  from the reconciler's clock.
- `fill_own_uid` uses ordered row locks with a carried ordinal and a saved
  position, never `FOR UPDATE SKIP LOCKED`.

## Schema

```sql
CREATE TABLE IF NOT EXISTS public.schema_upgrade_work (
    work_kind text NOT NULL, work_key text NOT NULL, domain text NOT NULL,
    status text NOT NULL DEFAULT 'pending', rows_total bigint,
    rows_done bigint NOT NULL DEFAULT 0, rows_unresolved bigint NOT NULL DEFAULT 0,
    resume_after jsonb, backfill_ceiling timestamptz, reason_id text,
    attempts integer NOT NULL DEFAULT 0, revision bigint NOT NULL DEFAULT 0,
    last_fill_at timestamptz, verified_at timestamptz, started_at timestamptz,
    updated_at timestamptz NOT NULL DEFAULT now(), completed_at timestamptz,
    PRIMARY KEY (work_kind, work_key),
    CHECK (work_kind IN ('key_backfill','reference_reconcile','pre_contract_dump','contract_gate')),
    CHECK (status IN ('pending','running','paused','complete','failed','cancelled')),
    CHECK (work_key ~ '^[A-Za-z0-9_.+:-]{1,200}$'),
    CHECK (domain ~ '^[a-z][a-z0-9_]{0,62}$'),
    CHECK (reason_id IS NULL OR reason_id ~ '^[a-z][a-z0-9_]{1,63}$'),
    CHECK (counts >= 0),
    CHECK ((work_kind = 'key_backfill') = (backfill_ceiling IS NOT NULL)),
    CHECK (resume_after IS NULL OR (jsonb object AND pg_column_size <= 2048)),
    CHECK (status <> 'complete' OR (verified_at AND completed_at
      AND (last_fill_at IS NULL OR verified_at > last_fill_at)))
);
```

The constraint names and exact expressions are in the migration file.

- **Ceiling.** `backfill_ceiling` is a typed column, required exactly for
  `key_backfill`. The expand file that adds a table's `uid` inserts the row with
  `now() - interval '1 millisecond'` in the same transaction, once. The
  reconciler never inserts a `key_backfill` row, so it cannot start a backfill
  without that ceiling. Batches read it from the locked row in SQL; it never
  passes through JavaScript.
- **Position.** `resume_after` is the reconciler's keyset position:
  `{ phase: 'fill' | 'verify', sweep, after: { ms, key: [text], ordinal } | null }`.
  `ms` is the clamped UTC millisecond as timestamp text, `key` the legacy key
  values as decimal text, `ordinal` the last ordinal used in that millisecond.
  At completion it is reduced to `{ phase: 'verify', sweep }`. An expand file
  that already filled every row in one statement inserts its row with
  `{"phase":"verify","sweep":1}` so the first batch only verifies.
- **Revision.** Changes on every status transition. Pause and resume
  compare-and-set on it.
- **Complete means verified after the last change.** `last_fill_at` moves with
  every batch that filled a row; the table refuses `complete` unless
  `verified_at` is later. `verified_at` is the verifying transaction's start,
  so it is later than every committed fill.

The reference manifest classifies the five counters as non-reference integers,
`reason_id` as a symbolic text id and `resume_after` as opaque JSON owned by the
reconciler.

## Registry

Each enrolment is frozen and validated at import:

| Field | Rule |
| --- | --- |
| `referenceId` | The manifest id and the work key: `table.key` for an own uid, `table.source` for a reference |
| `domain` | The domain a gated file names in `requires=reconcile:<domain>` |
| `mode` | `fill_own_uid` (work kind `key_backfill`) or `fill_reference` (`reference_reconcile`) |
| `table`, `keyColumns` (1 to 4), `uidColumn` | Identifiers matching `^[a-z_][a-z0-9_]{0,62}$`, quoted again where SQL is built |
| `createdAt` | Own uid only: `{ column, type: 'timestamptz' | 'timestamp' }` or `null`. A `timestamp` is read as UTC |
| `sourceColumn`, `target` | Reference only: `uidColumn` is `<source>_uid`; `target` is `{ table, legacyColumn, uidColumn }` |
| `survivesTargetDeletion` | Reference only, from the manifest |

Order is run order. A reference may not precede its target's own-uid
enrolment. Tests require every enrolment to name a manifest key or reference in
state `expanded` or `reconciled` with the same target and deletion rule, every
`expanded` key and reference to be enrolled, and every packaged
`reconcile:<domain>` gate to name a domain with enrolments.

## One batch

`runReconcileBatch` is one transaction on the caller's pinned connection:

1. `BEGIN`; `statement_timeout` 5 s, `lock_timeout` 1 s,
   `transaction_timeout` 10 s, `search_path` `pg_catalog, public, pg_temp`.
2. Fence. `shared` (normal runtime): `pg_try_advisory_xact_lock_shared(2024)`,
   then the restore gate (`policy_native_intent_reconciliation_restore_gates`,
   row 1, `ready`). Either refusal rolls back as `deferred`. `exclusive`
   (upgrade maintenance) skips both: the process holds 2024 exclusively, and
   every path into upgrade maintenance already passed the restore gate.
3. No work table: `unavailable`. A reference inserts its own row on first use
   (`ON CONFLICT DO NOTHING`). The work row is then read `FOR UPDATE`, which
   serializes the batch with pause and resume.
4. `paused` rolls back. `failed`, `cancelled` and `complete` are skipped,
   except a `complete` row due a re-check, which verifies.
5. Fill or verify, then save counters, position and status, and commit.

**Large tables.** The first walk has no index for its order, and verification reads the whole
table, so one statement's time grows with the table. The 5 seconds stay: they also bound how
long normal work waits for a batch's row locks. Instead, the [rehearsal](uuidv7-rehearsal-harness-design.md#preparation-steps)
times every batch at ten times the real size and fails over 1 second. The remedy is an index
for that table in the file that adds the column, for example a partial one on its key
`WHERE uid IS NULL`; the contract file drops it.

### `fill_own_uid`

```sql
WITH work AS (            -- ceiling and position from the locked row
  SELECT backfill_ceiling AS ceiling, (resume_after #>> '{after,ms}')::timestamp AS after_ms,
         (resume_after #>> '{after,key,0}')::bigint AS after_id,
         (resume_after #>> '{after,ordinal}')::bigint AS after_ordinal
  FROM schema_upgrade_work WHERE work_kind = 'key_backfill' AND work_key = $1
), batch AS (             -- next NULL uids in (clamped ms, legacy id) order
  SELECT t.id AS legacy_id, b.backfill_at,
         date_trunc('milliseconds', b.backfill_at AT TIME ZONE 'UTC') AS backfill_ms
  FROM <table> t CROSS JOIN work
  CROSS JOIN LATERAL (SELECT GREATEST(LEAST(COALESCE(t.created_at, ceiling), ceiling),
                                      timestamptz 'epoch') AS backfill_at) b
  WHERE t.uid IS NULL AND (after_ms IS NULL OR (backfill_ms, t.id) > (after_ms, after_id))
  ORDER BY 3, 1 LIMIT $2 FOR UPDATE OF t
), numbered AS (          -- dense ordinal, carried within the saved millisecond
  SELECT ..., row_number() OVER (PARTITION BY backfill_ms ORDER BY legacy_id) - 1
    + CASE WHEN backfill_ms = after_ms THEN after_ordinal + 1 ELSE $3 END AS ordinal
  FROM batch CROSS JOIN work
), filled AS (
  UPDATE <table> t SET uid = classifarr_backfill_uuidv7(n.backfill_at, n.ordinal,
         substring(uuid_send(gen_random_uuid()) FROM 11 FOR 6))
  FROM numbered n WHERE t.id = n.legacy_id AND t.uid IS NULL RETURNING 1
)
SELECT walked, filled, last position;
```

The first sweep gives every row the value the one-statement backfill would:
same clamp, same millisecond partition, same dense ordinal by legacy id. A
short page ends the walk; verification follows.

### `fill_reference`

Walks every row of the referencing table in key-tuple order from `after.key`,
left-joins the target on the legacy value and sets `<source>_uid` where it is
NULL or disagrees. The update re-checks `source IS NOT DISTINCT FROM` the value
read, so a row a writer changed underneath is left for the next sweep. A row
whose target is missing keeps its sibling and counts as unresolved. A NULL
source gets a NULL sibling.

### Verify and later sweeps

Verification counts, in one statement, rows still to fill (own uid: NULL uid;
reference: NULL or disagreeing sibling where the target exists, or a sibling
with a NULL source) and unresolved references. Rows to fill reopen the work as
sweep `n + 1` from the start. Otherwise the row becomes `complete`, or `failed`
with `unresolved_references` when unresolved rows exist and the reference does
not survive deletion. A complete row is re-verified at most every 10 minutes,
by the database clock, so rows a non-dual-writing writer added reopen it.

Own-uid sweeps after the first use ordinal base 2^31, so their values sort after
the dense first walk in each millisecond and stay deterministic by id.
Uniqueness against an earlier sweep's values in the same millisecond rests on
the 42 bits of entropy; a collision is a rolled-back `uid_conflict` batch,
retried.

### Failures

A batch that throws rolls back. The worker then records the attempt in a
separate short transaction: `attempts + 1` and a fixed reason. The fifth
consecutive failure sets `failed` with a new revision, and the work waits for
an administrator. Error text never reaches the table, logs or the API.

| SQLSTATE or error | Reason |
| --- | --- |
| 55P03, 40001, 40P01 | `database_busy` |
| 57014, 25P04 | `batch_timeout` |
| 23505 | `uid_conflict` |
| 08xxx, 57P01-57P03, connection errors | `database_unavailable` |
| anything else | `batch_failed` |

## One tick

`createReconcileWorker({ registry, fence })` returns `{ tick, stop }`:

- Empty registry: returns at once, without touching the database.
- Chooses one enrolment in a `READ ONLY` transaction (5 s / 1 s): the first in
  registry order that is `pending` or `running`, or a reference with no row.
  A reference waits while an enrolled backfill of its target is not
  `complete`. Otherwise one complete enrolment due a re-check.
- Runs batches of that enrolment only: at most 20 batches of 500 rows, within
  5 s on a monotonic clock, while the outcome is `filled`, `fill_done` or
  `reopened`.

**Cancellation layers.** `stop()` (scheduler `resetState`, coordinator
`stop`), the session-lock lease's `signal` (lock or connection loss), and a
saved `paused` status read by every batch under the row lock. A batch already
running finishes within its own limits. After lock or connection loss the
error is rethrown and nothing is recorded: that session can no longer write.

## Normal runtime

`registerUuidReconcileSchedule` adds task `uuid-reconcile`, cron
`*/30 * * * * *`, `noOverlap`, quiet, no scheduler lock key, so an empty
registry costs nothing. The task body is admitted by the scheduler's runner
(FIFO slots, 15 s wait), then takes session lock 2030
(`DB_ADVISORY_LOCKS.UUID_RECONCILE`) on one pooled connection and runs every
statement of the tick on that connection, fence `shared`.

## Upgrade maintenance

`startUpgradeCoordinator` creates `createUpgradeReconcileDriver` with the
process's database module. Each coordinator check, single-flight as before:

1. `runTick()`: session lock 2030, then one tick with fence `exclusive`.
2. `readWork()`: the saved work, for the status.
3. The read-only hold assessment.

A failed tick or read is logged and never skips the assessment. `stop()` stops
the worker. The status fills the `reconcile` step (`status`, `progress`,
`updatedAt`, `lastError`), lists `work`, counts complete steps, and lists
`pause` and `resume` with availability.

**Hold reasons.** When the next pending program file is gated and requires
`reconcile:<domain>`, the assessment reads the saved work inside its read-only
transaction. A domain with any paused enrolment holds with `reconcile_paused`;
otherwise a domain not fully reconciled holds with `reconcile_incomplete`. A
domain is reconciled when every enrolment has a saved row that is `complete`
and verified. A domain with no enrolments never is. A database without a
ledger is not checked. Later gated files do not hold (changed December 23, 2026): after a
skipped release, a later domain's columns may only appear once the next file is applied, so
waiting for it kept that file's backup from ever starting.

**Writes while the logger is not bound to the database.** Upgrade maintenance
keeps logs off the database because the log tables convert first. The
reconciler's writes are not logs: they are the enrolled `uid` columns and the
reconciler's own `schema_upgrade_work` rows, which no phase converts and which
must commit in the same transaction as the batch they describe. Logs stay on
stdout and files.

## Actions and replay

Pause and resume take exactly `{ workKind, workKey, revision }` with an
enrolled `key_backfill` or `reference_reconcile` item. One bounded transaction
(5 s / 3 s) runs a compare-and-set:

```sql
UPDATE schema_upgrade_work SET status = <paused | pending | running>, reason_id = ...,
       attempts = <kept | 0>, revision = revision + 1, updated_at = now()
WHERE work_kind = $1 AND work_key = $2 AND revision = $3 AND status = ANY($5)
```

Pause applies to `pending` and `running`; resume to `paused` and `failed`
(back to `pending` if never started, else `running`, with attempts reset).
When nothing changed, the current row decides `unchanged` (already in the
requested state) or `conflict` (it moved on). A late or repeated request can
never act on a newer attempt. A batch holds the row while it runs, so the
change lands between batches.

| Route | Mode | Guards |
| --- | --- | --- |
| `POST /api/upgrade/work/pause`, `/resume` | Upgrade maintenance | Same as the status route (no API key, 503 without an administrator, administrator access session, `no-store`), CSRF, 10 a minute |
| `GET /api/system/upgrade-work` | Normal | Administrator access session only, no API key, no query, `no-store`, 20 a minute |
| `POST /api/system/upgrade-work/pause`, `/resume` | Normal | As above, CSRF, 10 a minute |

Answers: 200 `{ accepted, changed, work }`, 409
`UPGRADE_WORK_REVISION_CONFLICT` with the current item, 404
`UPGRADE_WORK_NOT_FOUND`, 409 `UPGRADE_WORK_ACTION_UNAVAILABLE` (upgrade
maintenance after ready), 400 for any other body. In upgrade maintenance a
change starts a check at once.

## Restricted runtime role

On the selected deployment the upgrade child and the normal application run as
`cf_runtime`: no CREATE on `public`, DML on tables the maintenance owner
creates, through default privileges. The migration therefore needs no grant.
Every statement here is DML on existing tables, advisory locks, the PUBLIC
constructor function and `SET LOCAL` of user settings. An integration test runs
the reconciler, status, both actions, failure accounting and the hold
assessment as a role with exactly those grants.

## UI

- **System**: an **Upgrade preparation** card, shown only when the
  administrator's read returns at least one item. One line per item with label,
  status, progress, unresolved count, fixed reason copy and Pause or Resume.
- **Upgrade page**: a "Preparing existing records" section with the same list;
  pause and resume are left out of the general Actions list.
- **Command Center**: one alert while any item is `failed`, linking to System.
  Other roles get no data and no alert.

## Notes for later units

- P0-8 and later: an expand file inserts its `key_backfill` row with the
  ceiling, in the same transaction that adds `uid`. Enrolling a table is a data
  change in `registry.mjs` that the ownership gate's analysis digest does not
  see; review the enrolled relation against the protected-relation list then.
- P0-9 and P0-12: `pre_contract_dump` and `contract_gate` rows are theirs; the
  status read and the reconcile step already ignore them.
