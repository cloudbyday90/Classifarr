# Backfill UUIDv7 constructor

December 11, 2026. Unit P0-10 of the
[UUIDv7 key replacement program](uuidv7-key-replacement-program-design.md).
One SQL function builds the UUIDv7 that an existing row receives when its
table gains a `uid`. Backfilled rows sort by (creation millisecond, legacy ID)
and below every row that `uuidv7()` stamps after the migration. Expand files
and the reconciler's `fill_own_uid` mode call it. It is never a column default.
This is the first migration under the
[runner rules](uuidv7-migration-runner-rules-design.md), so it also switches on
the [PostgreSQL 18 admission check](uuidv7-postgres-admission-design.md) for
every build that packages it.

## Function

```sql
public.classifarr_backfill_uuidv7(created_at timestamptz, ordinal bigint, entropy bytea) RETURNS uuid
```

`LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE SET search_path = pg_catalog`. It is
not `STRICT`: a NULL argument raises instead of returning a NULL `uid`.

| Bits | Field | Source |
| --- | --- | --- |
| 0–47 | `unix_ts_ms` | `floor(extract(epoch FROM created_at AT TIME ZONE 'UTC') * 1000)` |
| 48–51 | version | `0111` |
| 52–63 | `rand_a` | ordinal bits 31–20 |
| 64–65 | variant | `10` |
| 66–85 | top of `rand_b` | ordinal bits 19–0 |
| 86–127 | rest of `rand_b` | low 42 bits of `entropy` |

The version and variant bits are constant, so byte order (PostgreSQL compares
`uuid` with `memcmp`) is the order of (millisecond, ordinal, entropy). The
text is built from hexadecimal pieces and cast to `uuid`, which keeps every
intermediate value below 2^48 and away from signed `bigint` overflow.

### Ordinal

The ordinal is **0-based**: 0 to 4,294,967,295 (2^32 − 1). Callers number rows
with `row_number() OVER (PARTITION BY <millisecond> ORDER BY <legacy id>) - 1`.
A negative ordinal or one of 2^32 or more raises SQLSTATE `22003`. It never
wraps and never spills into the next millisecond, because either would break
the ordering promise. No table comes close: 2^32 rows would have to share one
millisecond.

Within one table and one backfill, (millisecond, ordinal) pairs are distinct,
so the outputs are unique by construction, not by chance. The entropy only
makes values unguessable across installations.

### Entropy

Exactly **6 bytes**; any other length raises `22023`. The low 42 bits are used
and the top 6 bits of the first byte are ignored. PostgreSQL has no core
`gen_random_bytes` (that is pgcrypto, which Classifarr does not install), so
callers take 6 bytes of a version 4 UUID, all of which are random:

```sql
substring(uuid_send(gen_random_uuid()) FROM 11 FOR 6)
```

`gen_random_uuid()` is volatile and is evaluated per row in the caller. The
constructor itself stays deterministic: the same three arguments always give
the same UUID.

### Immutability

The function reads no clock, no table and no setting. It converts
`created_at` with `AT TIME ZONE 'UTC'` and takes the epoch of the resulting
`timestamp`, both of which PostgreSQL marks immutable. The session time zone
therefore cannot change the encoded instant (`extract(epoch FROM timestamptz)`
is only stable, so it is not used). Because it cannot read the clock, the
migration time and the clamp are the caller's job, below.

### Other refusals

- NULL in any argument: `22004`. Callers substitute the backfill ceiling for a
  missing creation time, so a NULL here is a caller defect.
- `infinity`, `-infinity`, a time before 1970, or a time beyond 2^48
  milliseconds (year 10889): `22008`. The caller pattern floors at the epoch
  and clamps at the ceiling, so these only reach the function from a caller
  that skipped the pattern.

## Migration time and the clamp

The **backfill ceiling** is the last millisecond before the migration:

```sql
now() - interval '1 millisecond'
```

`now()` is the start of the transaction that attaches the `uid` default. The
instant passed to the function is
`GREATEST(LEAST(COALESCE(<creation>, ceiling), ceiling), timestamptz 'epoch')`:

- A creation time after the ceiling (clock skew, imported rows, or a row in
  the migration's own millisecond) is clamped to it.
- A NULL creation time, and every row of a table with no creation column, uses
  it.
- A creation time before 1970 floors at the epoch rather than failing the
  file.

Why one millisecond below, not the migration time itself: PostgreSQL 18's
`uuidv7()` puts a sub-millisecond fraction in `rand_a` and random bits in
`rand_b`. A backfilled value in the migration's own millisecond with a large
ordinal could sort above a `uuidv7()` stamped later in that millisecond. With
the ceiling one millisecond below, every backfilled `unix_ts_ms` is smaller
than that of any `uuidv7()` taken at or after `now()`, so "below every new row"
holds on the timestamp field alone. Rows inside the last millisecond lose
nothing but that millisecond.

The ceiling is fixed once per table: the expand file's `now()`. Rows that get
`DEFAULT uuidv7()` after the expand commits have later timestamps. A
reconciler that fills the table later must reuse that expand-time ceiling, not
its own clock; otherwise a clamped row could sort above rows inserted between
expand and reconcile.

## Time zones

`timestamptz` columns pass through unchanged. `timestamp without time zone`
columns (58 `created_at` columns today) are read as UTC explicitly:
`(t.created_at AT TIME ZONE 'UTC')`. An implicit cast to `timestamptz` would
use the session time zone and encode a different instant. If an installation
wrote local wall-clock time into such a column, its backfilled instants are
offset by that zone. That shifts display order against other tables and
nothing else, because order is never authority.

## Caller patterns

Each pattern is the one the integration suite runs. Replace `t`, `id`,
`created_at` and `uid` with the table's names.

### Expand file: one statement

For a table whose backfill fits the 90 s file bound, in the same file that adds
the nullable `uid` and attaches `DEFAULT uuidv7()`:

```sql
WITH ceiling AS (SELECT now() - interval '1 millisecond' AS at),
candidates AS (
  SELECT t.id, GREATEST(LEAST(COALESCE(t.created_at, ceiling.at), ceiling.at), timestamptz 'epoch') AS backfill_at
  FROM t CROSS JOIN ceiling
  WHERE t.uid IS NULL
),
numbered AS (
  SELECT id, backfill_at,
         row_number() OVER (PARTITION BY date_trunc('milliseconds', backfill_at AT TIME ZONE 'UTC') ORDER BY id) - 1 AS ordinal
  FROM candidates
)
UPDATE t
SET uid = public.classifarr_backfill_uuidv7(n.backfill_at, n.ordinal, substring(uuid_send(gen_random_uuid()) FROM 11 FOR 6))
FROM numbered n
WHERE t.id = n.id;
```

- `timestamp without time zone` column: use `(t.created_at AT TIME ZONE 'UTC')`
  in place of `t.created_at`.
- No creation column: use `NULL::timestamptz` in place of `t.created_at`.
  Every row then shares the ceiling millisecond and is numbered by legacy ID.
- The partition key is the clamped instant truncated to the millisecond as a
  UTC `timestamp`. That is the same millisecond the function encodes, and the
  session time zone cannot move it.

### Reconciler: batches

A batched fill must produce the ordinals one statement would have produced:
dense, 0-based, per clamped millisecond, by legacy ID. A batch therefore walks
the NULL rows in (millisecond, legacy ID) order from a saved position and
continues the ordinal when the batch starts inside the saved millisecond.
`$1` is the table's expand-time ceiling; `$2`, `$3` and `$4` are the saved
millisecond (a UTC `timestamp`), legacy ID and ordinal, all NULL at the start;
`$5` is the batch size.

```sql
WITH keyed AS (
  SELECT t.id, b.backfill_at, date_trunc('milliseconds', b.backfill_at AT TIME ZONE 'UTC') AS backfill_ms
  FROM t
  CROSS JOIN LATERAL (SELECT GREATEST(LEAST(COALESCE(t.created_at, $1::timestamptz), $1::timestamptz),
    timestamptz 'epoch') AS backfill_at) b
  WHERE t.uid IS NULL
),
batch AS (
  SELECT id, backfill_at, backfill_ms FROM keyed
  WHERE $2::timestamp IS NULL OR (backfill_ms, id) > ($2::timestamp, $3::bigint)
  ORDER BY backfill_ms, id
  LIMIT $5
),
numbered AS (
  SELECT id, backfill_at, backfill_ms,
         row_number() OVER (PARTITION BY backfill_ms ORDER BY id) - 1
           + CASE WHEN backfill_ms = $2::timestamp THEN $4::bigint + 1 ELSE 0 END AS ordinal
  FROM batch
)
UPDATE t
SET uid = public.classifarr_backfill_uuidv7(n.backfill_at, n.ordinal, substring(uuid_send(gen_random_uuid()) FROM 11 FOR 6))
FROM numbered n
WHERE t.id = n.id
RETURNING n.backfill_ms, n.id, n.ordinal;
```

The caller saves the greatest returned (`backfill_ms`, `id`) and its ordinal
in the same transaction as the batch. This is correct because after expand the
set of NULL `uid` rows only shrinks: the default stamps every new row, and the
reconciler never mints a value for a row that already has one.

Two consequences for the reconciler framework, which is designed separately:

- It must persist the expand-time ceiling with the table's work and pass it as
  `$1`.
- Skipping locked rows would leave a gap and later give two rows the same
  ordinal. The values stay unique through entropy, but that pair is then
  ordered randomly. Since the row set is closed, the batch can lock in order
  under `lock_timeout` instead.

The `ORDER BY backfill_ms, id` scan sorts the remaining NULL rows on each
batch. For a large table this wants an index that serves the order, or a
one-statement fill inside the budget. An alternative that needs no ordering
scan is to pass the legacy ID itself as the ordinal when every legacy ID is
below 2^32. It gives the same (millisecond, legacy ID) order, but its ordinals
are not dense `row_number()` values. It is not adopted here, because the
settled decision names `row_number()`; the reconciler design may propose it.

## What the order means

Backfilled UUID order equals (creation millisecond, legacy ID). Where
`created_at` disagrees with ID order, for example on restored or imported rows,
UUID order follows `created_at`. Microseconds inside one millisecond do not
reorder legacy IDs. As the program record requires, this order is display
convenience only. Display queries keep `ORDER BY created_at, id`, and nothing
uses UUID order as commit order, replacement authority or replay proof.

## Regime boundary

`UUID_PROGRAM_FIRST_MIGRATION` in `server/src/config/migrationClass.mjs` was
the prefix `20261122_200001_`. As the runner rules planned, the first program
migration replaces it with its own exact name,
`20261211_202315_add_backfill_uuidv7_constructor.sql`. The file passes the
lint, gets the per-file bound and reports `migrationClass: 'additive'`. All
343 earlier files stay exempt.

A rebase onto a `main` migration that sorts after this file makes that
migration in regime too: it needs a class header. A `main` migration that sorts
before this file stays exempt.

## PostgreSQL 18 now applies

Packaging this file is the condition the admission check waits for:

- The runner reads the server version before the first pending program file,
  and on a fresh database before `current.sql`.
- Readiness reads it on every supervised and external start, because a program
  file is packaged.
- Below 18 both refuse with `postgres_version_unsupported`. Until upgrade
  maintenance mode serves the held outcome, that refusal stops the process.

The function body itself needs only PostgreSQL 14 or later. The refusal comes
from the program's minimum, not from this SQL.

## Schema snapshot

`database/schema/current.sql` was regenerated with `scripts/dump-schema.mjs`.
The authoritative wrappers need either the developer's running container or a
newly built image, so the tool ran with `DUMP_CONTAINER` pointing at a
throwaway `pgvector/pgvector:0.8.7-pg18` container. That container had loaded
the committed snapshot and then this migration. The diff is the function, its
comment, one ledger entry and the generated header. The `pg_dump` banner now
reads 18.6. The drift check and the schema-release replay normalise those
banner lines.

## Ownership

The migration is a new entry under `explicit_schema_maintenance_boundary`,
like the files before it. `current.sql` changes source digest only and keeps
its review. No review was added.

## Not in this unit

- Any `uid` column, expand file or enrolled table.
- The reconciler, and where it stores the ceiling and batch position.
- Release notes: the PostgreSQL 18 requirement is already in the unreleased
  notes from the admission check.
