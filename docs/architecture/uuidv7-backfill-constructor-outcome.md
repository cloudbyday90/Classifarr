# Backfill UUIDv7 constructor outcome

The database now has `classifarr_backfill_uuidv7(created_at, ordinal,
entropy)`, the one function every later backfill uses to give an existing row
its UUIDv7. Backfilled rows sort by (creation millisecond, legacy ID) and below
every row that `uuidv7()` stamps after the migration. It is the first migration
under the runner rules, so builds that package it now require PostgreSQL 18.
No table gains a `uid` yet. See the
[design](uuidv7-backfill-constructor-design.md) and the
[program record](uuidv7-key-replacement-program-design.md).

## What shipped

| File | Change |
| --- | --- |
| `database/migrations/20261211_202315_add_backfill_uuidv7_constructor.sql` | New, `class=additive`: the function and its comment, by `CREATE OR REPLACE` |
| `database/schema/current.sql` | Regenerated: the function, its comment, one ledger entry |
| `database/schema/reference-manifest.json` | `snapshotMigration` names the new file |
| `server/src/config/migrationClass.mjs` | `UUID_PROGRAM_FIRST_MIGRATION` is the new file's exact name |
| `server/src/__tests__/integration/backfill-uuidv7-constructor.test.mjs` | New property and caller-pattern suite |
| `server/src/__tests__/migrationClass.test.mjs`, `scripts/__tests__/check-migrations.test.mjs` | The boundary is a real file; program files are linted |
| `server/src/__tests__/databaseServerVersion.test.mjs`, `server/src/__tests__/databaseSchemaMaintenance.test.mjs` | Readiness fixtures answer the version read that a packaged program file now causes |

## Decisions recorded

- **Layout.** 48-bit Unix milliseconds, version 7, ordinal bits 31–20 in
  `rand_a`, variant `10`, ordinal bits 19–0, then the low 42 bits of the
  entropy. Golden value: `('2026-03-08 06:59:59.999+00', 123456789,
  '\xa1b2c3d4e5f6')` gives `019ccc3e-e57f-7075-af34-55b2c3d4e5f6`.
- **Ordinal.** 0-based, 0 to 2^32 − 1. Callers pass
  `row_number() OVER (...) - 1`. Out of range raises `22003`; it never wraps or
  spills.
- **Entropy.** Exactly 6 bytes (`22023` otherwise), from
  `substring(uuid_send(gen_random_uuid()) FROM 11 FOR 6)`.
- **Immutability.** The function reads no clock or setting. It reads the
  instant as UTC through the immutable `AT TIME ZONE 'UTC'` and
  `extract(epoch FROM timestamp)`, so the session time zone cannot move it.
  `IMMUTABLE`, `PARALLEL SAFE`, not `STRICT`, `search_path = pg_catalog`.
- **Migration time and the clamp.** The caller supplies the backfill ceiling,
  `now() - interval '1 millisecond'` in the expand file. Future and NULL
  creation times, and tables with no creation column, use it. Times before
  1970 floor at the epoch. The ceiling is fixed per table at expand time, and a
  later reconciler reuses it.
- **Refusals.** NULL arguments `22004`; non-finite, pre-1970 or post-2^48
  millisecond instants `22008`.
- **Ownership and privileges.** No `GRANT`/`REVOKE`, like every other main
  database function. The snapshot is dumped without privileges.

## Spec corrections

- **`gen_random_bytes` is not available.** It belongs to pgcrypto, which
  Classifarr does not install. Six bytes of a version 4 UUID are used instead.
- **"Clamped to migration time" does not keep backfilled rows below new rows.**
  PostgreSQL 18's `uuidv7()` stores a sub-millisecond fraction in `rand_a` and
  random `rand_b`. A backfilled value in the migration millisecond with a large
  ordinal could sort above a later `uuidv7()` in that millisecond. The ceiling
  is therefore one millisecond below the migration's `now()`.
- **An immutable function cannot read migration time.** The caller passes the
  clamped instant. The reconciler cannot use its own clock either: it needs
  the expand-time ceiling, which the reconciler framework's work state must
  store. Its planned `schema_upgrade_work` has no field for it yet;
  `resume_after` could carry it with the batch position.
- **Batched fills need a carried ordinal.** A batch numbered on its own repeats
  ordinals. The design gives a batch that walks (millisecond, legacy ID) from a
  saved position and continues the ordinal. The reconciler plan's
  `FOR UPDATE SKIP LOCKED` would leave gaps and duplicate ordinals, ordered by
  chance. Because the row set is closed, ordered locking is enough.
- **`row_number()` is 1-based.** The 0-based range means callers subtract 1.
- **This is the first program migration, not the upgrade work table.** The
  reconciler plan expected its table to trip the PostgreSQL 18 check and the
  header lint first. This file does now.
- **Unlisted files.** The spec's file list omitted the boundary constant, the
  two boundary tests, the reference manifest's `snapshotMigration` and two
  readiness fixtures that now see a packaged program file.
- **Review of `current.sql`.** The snapshot is pinned under
  `evaluation_workload_controls`, not `explicit_schema_maintenance_boundary`.
  Only its source digest changes.
- **Pre-1970 creation times** were unaddressed. The caller pattern floors them
  at the epoch, so a damaged row cannot fail an expand file.

## Consequence for PostgreSQL 17

With a program migration packaged, the runner and readiness read the server
version. Below 18 they refuse with `postgres_version_unsupported`. Until
upgrade maintenance mode serves the held outcome, an external PostgreSQL 17
installation on a build with this file stops at startup. Embedded installs run
18. This file should therefore not be released ahead of upgrade maintenance
mode.

## Ownership

One new entry, review `explicit_schema_maintenance_boundary`:
`database/migrations/20261211_202315_add_backfill_uuidv7_constructor.sql`,
digest `875176c39050e16610410683c9c72d714506750c76ba16302f00ea931b2c6a6f`,
analysis digest
`04e04a0c54b20c36518d69b0d54759ec8dd0520bc3dd2fff18b1311ecf8241fe`.

`database/schema/current.sql`, review `evaluation_workload_controls`: source
digest `d8939ead5dffc2f2eb7ceb707dfc88119737685cc0a949e109d4f80ddb222d4f` →
`62784e809262772ec07a3457997abdfac7d341d87926b5bafed172e7ce0075b0`. Its
analysis digest
`e14bc799845cf5ec03091bed46a2f2f7c09c9ddbeec783b8945e099024fdfed9` is
unchanged. No review was added; the list stays at its cap.

## Verification

Run on Windows with Node 24.18.1 on December 11, 2026. Integration tests used
the repository's Testcontainers PostgreSQL (`pgvector/pgvector:0.8.7-pg18`).

- `backfill-uuidv7-constructor.test.mjs` passed 28 tests:
  - the catalog declares the function `IMMUTABLE`, parallel safe, not strict,
    with `search_path=pg_catalog`, and no column default uses it;
  - the file replays twice with an unchanged definition;
  - 2,000 seeded inputs, edges included, keep version 7, variant `10`, the
    input millisecond (also by `uuid_extract_timestamp`), the ordinal and 42
    entropy bits, and pass `canonicalDatabaseUuidV7`;
  - within one millisecond, 3,005 ordinals sort by ordinal against adversarial
    entropy; across milliseconds, the earlier millisecond wins at the largest
    ordinal and entropy;
  - same inputs give the golden value in UTC, `Asia/Kathmandu` and
    `America/St_Johns` sessions;
  - 13 refusals by SQLSTATE, and both ends of every range accepted;
  - `uuidv7()` output passes `canonicalDatabaseUuidV7`;
  - the expand pattern on 1,200 rows in 53 shared milliseconds, with
    out-of-order IDs, microseconds inside one millisecond and restored rows:
    order before (millisecond, legacy ID) equals order after (UUID), with
    dense 0-based ordinals;
  - future, `infinity`, NULL and migration-instant rows clamp to the ceiling,
    a 1900 row floors at the epoch, and everything sorts below `uuidv7()` both
    inside the transaction and against 2,000 fresh values after it;
  - a table with no creation column numbers every row in one millisecond by
    legacy ID;
  - a `timestamp` column under an `America/New_York` session encodes the UTC
    reading, where an implicit cast would not;
  - the batched reconciler pattern, 7 rows per batch, gives the same ordinals
    and order as one statement;
  - the real runner applies the file on a `template0` database as an
    `additive` program file within budget.
- `npm run test:local:schema-release-replay`: 122 files replayed onto the
  pinned release schema, 344 in total, catalog match with the new snapshot.
- Snapshot drift: the new `current.sql`, loaded fresh into a throwaway
  PostgreSQL 18 container and dumped again by `scripts/check-schema-snapshot.mjs`
  through `DUMP_CONTAINER`, reported up to date.
- `npm run migration:check` reports one file in regime and passes;
  `test:tooling:migrations` passed 14 tests.
- With the new suite, 12 integration suites ran 139 tests: `reference-manifest`,
  `migration-runner-rules`, `schema-maintenance`, `migration-system`,
  `legacy-migration`, `migration-routes`, both `restore-admission-seed`
  suites, `pg-runtime-contract`, `schema` and `policy-schema`. The one
  failure was a `migration-runner-rules` case that pins the maintenance
  postflight refusing a held run. Upgrade maintenance mode, in progress on the
  same branch, changes that behaviour on purpose.
- The full server unit suite ran 1,980 suites and 66,011 tests. Two failed: the
  local-only `node24SecurityRuntime` DNS NUL case, and the ownership gate test,
  which flagged only files changed by the parallel upgrade maintenance work.
- Server lint, type check, both knip runs, `lint:docs`, `check-copyright` and
  `git diff --check`, including the new files, passed.
