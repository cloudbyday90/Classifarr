# PostgreSQL admission check

December 11, 2026. Unit P0-5 of the
[UUIDv7 key replacement program](uuidv7-key-replacement-program-design.md).
Program migrations need PostgreSQL 18 (`uuidv7()`, and `transaction_timeout`
from 17). This unit reads the connected server's version in one place, refuses
program migrations below 18, and shows the result in the normal UI. It defines
the held outcome that upgrade maintenance mode (P0-6) will serve. No schema
changes, and no migration file is added or edited.

## Reader

`server/src/services/databaseServerVersion.mjs` is the one reader:

```sql
SELECT current_setting('server_version_num')::int AS version_num
```

`readDatabaseServerVersion(queryable)` accepts anything with `query(sql)`: a
pool, a leased client or the maintenance adapter. It returns a frozen
`{ versionNum, major, minimumMajor: 18, supported }`.

- `major` is `floor(versionNum / 10000)`, which is right from PostgreSQL 10 and
  gives 9 for 9.6.
- `supported` is `major >= 18`. There is no upper bound and no warning for
  untested newer majors.
- A missing, non-integer or implausible value throws
  `postgres_version_unreadable`. Every caller below fails closed on it, except
  the status route, which reports `postgres: null`.

`MINIMUM_POSTGRES_MAJOR` (18) and `POSTGRES_VERSION_UNSUPPORTED`
(`postgres_version_unsupported`) are exported from the same module.
`formatServerVersion` gives display text such as `17.4`.

The deployment type is not consulted. The check concerns the server the pool is
connected to. The embedded image always runs 18, because the entrypoint upgrades
a 17 cluster with `pg_upgrade --link` before Node starts. The check still runs
there and is expected to pass.

## Runner preflight

`MigrationRunner.runSteps` serves every path that applies migrations: the bare
in-process start (`startupPreflight`), the supervised maintenance child and the
explicit maintenance command (`runDatabaseSchemaMaintenance`), and the
developer rehearsal and replay scripts. The check therefore lives in the runner,
in JavaScript. A SQL `DO` block that raises would be a thrown migration error,
which is the crash-restart loop of conflict C1.

The version is read at most once per run, outside any transaction, and only
when a program migration (`isUuidProgramMigration`) would otherwise be applied:

1. **Pending files.** Pending files are applied in order. Just before the first
   pending program file, the runner reads the version. Below 18 it stops: that
   file and every later one stay unapplied. Legacy files before the boundary
   have already been applied, each in its own transaction, as they would be
   today.
2. **Fresh database.** `current.sql` marks every packaged file applied,
   program files included. When the ledger table does not exist and any
   packaged file is in regime, the version is read before the snapshot. Below 18
   the runner holds before it: no snapshot, no ledger table, `heldBefore` is
   `current.sql`.

With no program file pending, and on a fresh database with none packaged, the
version is never read. That is the state of every release until the first
program migration ships, so production behaviour does not change with this
unit. The check writes nothing to the database.

The runner logs one error line. It states the minimum, the reported version
(`17.4`), the number of files not applied and the first of them. It then says
that embedded installs upgrade automatically, and that an external server needs
a PostgreSQL upgrade and a restart of Classifarr.

`readServerVersion` is a runner option so tests and the rehearsal harness can
report a version without a second server.

## Held outcome

| Field | Value |
| --- | --- |
| `status` | `'held'` |
| `heldBefore` | First program file not applied, or `'current.sql'` on a fresh database |
| `reasons` | `['postgres_version_unsupported']`, frozen |
| `applied` | Files applied in this run before the hold |
| `total` | Ledger rows after this run (previously applied plus `applied`) |
| `postgres` | The reader's object, so the upgrade view can show the version |

The object is frozen. `status`, `heldBefore` and `reasons` match the shape in
the P0-6 plan. `applied` and `total` keep the fields `startupPreflight` already
logs. `method` is omitted, because a held run did not finish a method.

### Thrown until a caller opts in

No caller can serve a held result yet. If the runner returned it, the bare
in-process start would log "Migrations complete" and start normal runtime on a
schema missing the program files. So the runner returns the outcome only when
it was created with `returnHeldOutcome: true`. Every other caller gets
`Error('postgres_version_unsupported')` with the same object on `error.outcome`.
Nothing is applied from the boundary on in either case.

Effect today, by path, once a program file is packaged:

| Path | Behaviour |
| --- | --- |
| Bare in-process start | Preflight throws `postgres_version_unsupported`; the process exits with the log line above |
| Supervised maintenance child | The runner throws; maintenance fails and the child exits 1, as for any failed migration |
| Opted-in runner on the maintenance session | The postflight still refuses the partial ledger with `schema_maintenance_incomplete` (the integration suite pins this) |

This loop already exists for any failing migration, and no regime file ships
before P0-6. Before this unit, the same server would have run the file and failed
on its first `uuidv7()`. Now nothing past the boundary is attempted.

## What P0-6 must wire

1. Create the runner with `returnHeldOutcome: true` in `startupPreflight` and
   in `databaseSchemaMaintenance.mjs` (through `runnerFactory`), and handle
   `result.status === 'held'`.
2. In `databaseSchemaMaintenance.mjs`, skip the `schema_maintenance_incomplete`
   postflight for a held result and return it. The startup maintenance script
   maps it to the new exit code, and the supervisor starts upgrade mode.
3. In external schema mode, treat a readiness failure of
   `postgres_version_unsupported` as "held", not "maintenance not run", and start
   upgrade mode.
4. Add `postgres_version_unsupported` to `SAFE_REASONS` in
   `migrationDiagnosticContract.mjs` with its own guidance. Today a saved
   diagnostic for it would read `unknown` and advise opening an issue.
5. Show the reason in the upgrade view with the copy below, built from
   `outcome.postgres`.
6. On a fresh database the hold comes before the snapshot, so the database has
   no tables and no administrator. The upgrade view must show this reason
   without requiring sign-in.

## Readiness

`verifySchemaReadiness` serves both external (`verifyRuntimeSchemaReadiness`)
and supervised (`verifySupervisedSchemaReadiness`) starts. Inside its read-only
transaction, after the ledger is read and checked for unknown files, and before
the "every packaged file applied" assertion, it uses the same reader. It throws
`postgres_version_unsupported` below 18.

**Decision: readiness refuses only when the build packages a program
migration.** With none packaged, readiness neither reads the version nor
refuses. Reasons:

- Refusing unconditionally would stop every external PostgreSQL 17 install on
  this release. Nothing in this release needs 18, and the program record ties
  refusal to a release that packages a program migration.
- "Packaged", not "pending": once a program file is applied, the schema depends
  on 18 whether or not anything is pending. A data restore onto an older server
  must not pass readiness.
- An unknown ledger row still reports `schema_version_not_supported` first,
  because that build cannot judge the schema at all.

So the normal-mode warning below is the only effect on a PostgreSQL 17 server
on this release.

## Normal-mode UI

`GET /api/system/status` gains `postgres`, the reader's object or `null`, next
to the existing `postgresVersion` string. It is read after the other status
queries and cannot fail the response. The client API layer documents the field.

`client/src/utils/postgresVersionPresentation.js` presents the server's
decision. It does not recompute it. A missing or malformed object is unknown,
never a warning.

- **System Information** (`System.vue`): when `supported` is `false`, a warning
  row in the card's grid, in the yellow warning text style of
  `PgvectorStartupPanel`'s CPU warning:

  > PostgreSQL 18 or newer is required. This server reports 17.4. Embedded
  > installs upgrade automatically; for an external server, upgrade PostgreSQL
  > and restart Classifarr.

- **Command Center** (`useCommandCenterData.js`): one `alerts` row,
  `postgres-version`, with the first two sentences and a **View System** action
  that opens `/system`. The status is read through its own memory-only
  `useSWR` subscription (5-minute TTL, 60-second poll while visible). It is
  outside the stale and last-updated announcements, because the fact changes
  only with a server upgrade.

The copy contains no commands. Upgrade mode (P0-6) uses the same sentences.

## What is not refused

Sign-in, the status route, the System page and reading the diagnostic. The
check never writes. Readiness and the runner refuse only as described above.

## Configuration and documentation

- `.env.example` documented `DATABASE_URL`, which the server never reads; the
  pool reads only `POSTGRES_*`. The line is removed, and the block states the
  minimum. `selectedTuningConfiguration.test.mjs` listed it as a deferred
  setting that must appear in the example; that entry is removed too.
- `docs/POSTGRESQL.md` gains "Minimum PostgreSQL version". `docs/api/system.md`
  documents `postgres`. `docs/migrations.md` describes the runner check.
- `RELEASE_NOTES.md` had no unreleased section. One is added with a "Before
  upgrading" item. The release-candidate check reads the first `## v` heading
  only, so an `## Unreleased` heading does not affect it.

## Ownership

`server/src/config/migrations.mjs` (review `analysis_debt`) and
`server/src/services/databaseSchemaReadiness.mjs` (review
`supervised_schema_maintenance`) change source digest only. Their analysis
digests are unchanged. The reader needs no entry because its `.query()` argument
is an inline literal. A module-level SQL constant makes the scanner report it as
unreviewed source.

## Not in this unit

- The held exit code, the supervisor branch, the upgrade server and view, and
  the diagnostic reason (P0-6).
- Any program migration. The boundary constant is unchanged.
