# Rehearsal harness and 10x amplifier design

Unit P0-11 of the [UUIDv7 key replacement program](uuidv7-key-replacement-program-design.md).
A developer and diagnostic drill that rehearses the key replacement migrations on a copy of
an installation, amplified to ten copies, inside its own disposable PostgreSQL container. It
checks references, evidence bytes, restore to the previous release, the per-file time budget
and interrupted migrations, and keeps one receipt. The
[outcome](uuidv7-rehearsal-harness-outcome.md) records what shipped and the measured numbers.

## Scope

- `npm run test:local:uuid-rehearsal` (root `package.json`) runs
  `server/src/scripts/runUuidRehearsal.mjs`; the implementation is in
  `server/src/scripts/uuidRehearsal/`.
- Input is a custom-format dump file (`--dump <file>`) or the built-in synthetic set
  (`--synthetic`, the default). `--copies <k>` (1 to 20, default 10), `--seed <n>` (the
  interruption points, random by default and recorded), `--no-interruption`.
- No schema change and no migration. No UI: this is an optional developer tool, like the
  other `test:local:*` drills. Operators never need it; the per-file limits that protect
  them are enforced by the runner itself.
- Not in scope: running it on a real dump (the program's next unit, with the owner's
  approval), the CI lifecycle drill and readiness card, and image-level restore (Phase 1).

## Refusing live targets

`arguments.mjs` refuses before anything is loaded:

- any argument that looks like a connection (`postgres://`, `postgresql:`, `jdbc:`,
  `tcp:`, `unix:`, `://`, or `host=`, `port=`, `dbname=`, `user=`, `password=`,
  `service=`), including as the dump path;
- the flags `--host`, `--port`, `--url`, `--database`, `--database-url`, `--db`,
  `--dbname`, `--connection`, `--connection-string`, `--user`, `--username`,
  `--password` and `--target`;
- a dump file that does not start with the custom-format magic `PGDMP`.

The tool never uses the application's database configuration: every runner, reconciler
and query is given a client for the rehearsal container explicitly. It starts its own container, and every
database it writes is named `uuid_rehearsal_*` inside it (`rehearsalDatabaseName` refuses
anything else). Dumps live only inside the container under `/tmp/uuid-rehearsal`. The
entry point sets `FILE_LOGGING_ENABLED=false` (and `LOG_LEVEL=fatal` unless set) before it
imports the application runtime, as the other rehearsal entry points do.

## Pipeline

`pipeline.mjs` runs these steps in one container
(`pgvector/pgvector:0.8.7-pg18` with the pinned 0.8.6 extension script, from
`pgvectorReplayContainer.mjs`, started with `shared_preload_libraries=pg_stat_statements`):

1. **Previous-release reference.** A database from `template0` gets the pinned release
   snapshot (`readPinnedReleaseSchema`, `v0.48.4-beta` at `a0e417f`) with its extension
   version, then the real runner replays the source's ledger through a filtered view of
   the packaged migration directory. For the synthetic source the ledger is every packaged
   file before the first key replacement file (`isUuidProgramMigration`); for a dump it is
   the dump's own ledger, read after restoring it. A dump whose ledger names files this
   checkout does not package is refused. A dump older than the pinned release gets no
   reference, and the two reference checks are skipped with that reason.
2. **Source.** Synthetic: a copy of the reference (`CREATE DATABASE ... TEMPLATE`) seeded
   by `seedSyntheticInstallation`. Dump: the restored dump. Then
   `supplementEmptySurfaces` adds Discord deliveries (and an outbox row for those still
   sending), queue decision witnesses and retry lineage proofs where the source has none,
   always pointing at History rows and tasks that exist. The source catalog must equal the
   reference catalog (`source_matches_pinned_release`). Then `idScan.mjs` reads every
   stored value of every listed JSON column and names ID-like fields the reference manifest
   does not list (`id_fields_declared`, below).
3. **Disk admission**, then **amplification** to `k` copies (below).
4. **Before the migration:** evidence digests, a verification snapshot, the extension
   versions, and a verified custom-format dump (`pg_dump -Fc`, its size, SHA-256 and
   `pg_restore --list` TABLE DATA count).
5. **Migrate** with the real runner (`createMigrationRunner`) over the packaged directory,
   with `returnHeldOutcome`, the contract gate (`createContractGate` with zero retry waits
   and an evidence reader built from the real pre-migration dump) and the reconcile
   registry. A reconcile hold runs the reconciler to idle; a failed gated attempt is
   retried; any other hold fails the run. Per-file `durationMs` comes from the runner's
   `migration_committed` event.
6. **After the migration:** digests and verification again with the same sampled keys,
   the ledger must hold every packaged file, then the migrated database is dropped.
7. **Restore** the pre-migration dump into a second database from `template0`, after
   creating the source's extensions at their recorded versions (so the restore cannot pick
   the image's newer default). Its catalog must equal the source catalog and the
   previous-release reference (`restore_matches_pinned_release`, which reuses the schema
   release replay's pinned target), its ledger the source ledger, and its digests, counts
   and references the source's.
8. **Interruption** on the restored copy and on scratch databases (below).

Each step's duration and the database and dump sizes go in the receipt.

## The previous-release check

The program settled a process-level previous-image check for Phase 0. The harness checks the
restored copy, not a running previous image: its normalized `pg_dump --schema-only` catalog
(`normalizeCatalogDump` from `schemaReleaseReplay.mjs`) must equal the catalog of the pinned
release replayed to the same ledger. For the synthetic source this is the full pinned
target of the schema release replay up to the last file before the key replacement files.
The comparison is exact after the replay's normalization; `catalogDifference` names the
first differing line.

## Amplifier

### Plan

`amplifierPlan.mjs` builds a static plan from the reference manifest, the hints file and
the catalog shape (`catalogShape.mjs` reads it from `current.sql` for tests or from the
live catalog for a run):

- **Key-offset cloning.** Copy `c` (1 to `k - 1`) adds `c × step(group)` to a table's
  sequence key and to every manifest-declared reference to it: foreign keys, loose
  references, shared keys, cursors, integer arrays, polymorphic references, and JSON paths
  with role `link` or `idempotency_key` and an integral encoding. A reference whose target
  is not cloned keeps its value (the copy points at the original row).
- **Groups.** Tables reached by one polymorphic reference or one multi-target JSON path
  share a group (union-find), so the one shift is right whichever target a row names. The
  only such group in the current schema is `radarr_config` and `sonarr_config`.
- **Step.** `step(group) = max over members of max(largest key, sequence position) + gap`
  (gap 1000). Copy `c` of key `v` lands in `[c × step, (c + 1) × step)`, so copies never
  collide. Per-group steps keep values small; a plan whose `k × step` exceeds a shifted
  column's integer type fails (`offset_overflow`).
- **Order.** Foreign key topological order (Kahn, alphabetical within a level). The graph
  is acyclic; the two self-references, `content_presets.based_on_preset_id` and
  `policy_intents.replaced_by_intent_id`, order nothing and are shifted with the table's
  own step. Loading with triggers disabled means order is for readability of failures, not
  correctness.
- **Unique values.** Every unique index of a cloned table must contain a column whose value
  changes per copy: a shifted key or reference, a shifted JSON member, or a hinted
  transform. Otherwise the plan fails (`unique_uncovered`). A transform declared on a
  column flows to columns that reference it (for example the Discord nonce to the outbox).
- **Generated columns** are left out of the insert; a `GENERATED ALWAYS` identity uses
  `OVERRIDING SYSTEM VALUE`.

### Fails closed

The plan has no issues only when every catalog table is in the manifest or has a hint,
every hint names a real table and column (a manifest table an older database lacks, such as
`schema_upgrade_work` before its file, is skipped), every cloned unique index changes per
copy, no reference chain is mixed or too deep, and no column would overflow. The amplifier
refuses to run with any issue and names them.

### Hints: `database/schema/reference-amplifier.json`

A separate file (contract `classifarr.reference-amplifier.v1`), so the manifest format is
unchanged. `gap` and, per table, either `{ "amplify": false, "category", "reason" }` or
`{ "uniqueTransforms": [{ "column", "kind", "key"?, "prefix"?, "length"? }], "note"? }`.
Transform kinds, all deterministic per source value and copy:

| Kind | Value for copy `n` |
| --- | --- |
| `suffix` | the value with `_c<n>` appended, truncated to the column length |
| `hex` | `prefix` + hex SHA-256 of `value:n`, `length` characters (default 64) |
| `token` | `prefix` + URL-safe base64 SHA-256 of `value:n`, `length` characters |
| `uuid` | `md5(value:n)::uuid` |

`key` applies `suffix` to one string member of a JSON column. 34 tables carry transforms.

### Tables that are not amplified

70 tables are `amplify: false`, each with a reason; 69 exist before the key replacement
files (the 70th is `schema_upgrade_work`). They keep their rows, and copies that reference
them point at the originals.

| Category | Count | Why |
| --- | --- | --- |
| `singleton` | 24 | One row by construction (fixed-value key or a check), such as `classification_history_totals` |
| `configuration` | 24 | One row per fixed name or provider, such as `settings`, `notification_config`, provider configs and policy controls |
| `slot` | 11 | One row per time bucket or measured slot, such as `ai_usage_monthly`; copies would collide on the bucket |
| `external_key` | 6 | Unique on an external identifier a copy cannot change, such as `classification_evidence` (TMDB) and `media_requests` (Overseerr) |
| `constraint_bound_evidence` | 2 | A check binds stored evidence to the row key (`policy_feedback_sources`, `policy_purpose_outcome_supplements`) |
| `upgrade_bookkeeping` | 3 | `schema_migrations`, `schema_upgrade_work`, `post_upgrade_tasks`: owned by the migrations under test |

### Load

One session: drop the HNSW and IVFFlat indexes of cloned tables, `SET session_replication_role
= replica`, set `classifarr.ingestion_protocol = 1` (the ingestion fence triggers are
`ENABLE ALWAYS`, so they fire even as a replica), one `INSERT ... SELECT ... CROSS JOIN
generate_series(1, k - 1)` per table in plan order, `setval` every cloned sequence to its
new maximum, recreate the vector indexes once, reset the session, drop the helper schema
(a plpgsql JSON shifter) and `ANALYZE`. Embeddings are cloned with their vectors. The
receipt's fidelity record lists the copies, gap, amplified and not amplified tables with
row counts before and after, the rebuilt indexes and the self-references. After loading,
`amplified_references_resolve` requires no constrained orphan and no more unresolved loose
references or JSON links than `k` times the source had.

## Evidence digests

Every manifest entry with `immutable: true` (50: 7 text columns, 36 JSON paths, 7 external
surfaces) is covered. The distinct columns behind them (18) are hashed:
sha256 over one line per row, `JSON.stringify([primary key as text, column::text])`, in
primary key order, read with a server-side cursor in a repeatable-read read-only
transaction. Surfaces stored only outside the database (6) are listed in the receipt as
external only. Digests are taken before the migration, after it and after the restore; a
changed digest, row count or presence fails `evidence_unchanged_by_*` naming
`table.column`.

## Memory for index builds

A Docker container has 64 MB of `/dev/shm` by default, and PostgreSQL shares a parallel
index build's memory through it. The harness's own index builds (after the copy load, and in
`restoreDump`) therefore use no parallel workers and 1 GB of private memory
(`HARNESS_INDEX_BUILD_SETTINGS`). The container and the rehearsed migrations keep the
defaults, so a migration that needs more than a real container offers fails here too.

## Connections that get no answer

On Docker Desktop a new connection to the container's published port is now and then
accepted, never answered, and reset after 30 seconds. Two real-data runs ended that way, and
so did a run on an empty database. On December 23, 2026 one measurement saw it on 4 of 3,113
connections, on every address form, and two later ones on none of 10,077. Where such a
connection is lost was not established.

Every pool of the harness therefore drops a new connection that has had no answer for five
seconds and opens another, at most five times (`retryUnansweredConnections`). No statement
has been sent at that point, so none can run twice. Refused connections and connections lost
later are reported as before. The receipt counts the retries in `connectionRetries`.

## Unlisted ID fields

The catalog diff proves that every JSON column is listed, not that every path inside it is.
`scanJsonIdFields` closes part of that gap with the source's own data (added December 23,
2026, after v0.49.7 brought seven new History paths that no test had flagged):

- Every non-null value is read with a cursor in a read-only transaction, before
  amplification. Opaque columns are skipped and columns an older database lacks are listed
  as absent.
- A member whose name looks like an ID and that no declared path or `nonReferenceKeys`
  entry covers fails `id_fields_declared` for phases 1, 3 and 4 (the pilot, the queue and
  History), whose paths are fully reviewed. For later phases it is only reported, because
  their review is still to come. A value too deep or too large to walk counts as a finding.
- Objects that use numbers as member names are listed for review only: they can be keyed by
  an ID, or by a year or a score.
- The receipt's `idScan` names fields, never values. A member name that is free text or a
  number is written as `.*`; only plain names and the application's own `classifarr.…`
  attribute names are kept.
- A declared list (`$.library_ids[*]`) also covers the member that holds it.

The scan sees only fields the source's data contains, so each phase still reviews its
writers by reading the code.

## Verification

`verifier.mjs` takes a snapshot of row counts; for every manifest reference the count of
non-null values with no target row; for every declared `link` and `idempotency_key` JSON
path the integral values and how many do not resolve; and the smallest and largest key of
each sequence-keyed table. `compareSnapshots` fails on a constrained (`fk`, `shared_pk`)
orphan, more unresolved loose references or JSON values than before, a changed JSON value
count, a changed row count (bookkeeping tables excepted), a sampled legacy key that does not
find exactly one row, and, once tables gain them, a `uid` lookup that disagrees with the
legacy key or a `legacy_id` that finds more than one row.

## Time budget

On a run with ten or more copies, a file over `MIGRATION_REHEARSAL_BUDGET_MS` (30 s, from
`server/src/config/migrationTimeBudget.mjs`) fails `migration_time_budget` naming the file.
With fewer copies durations are recorded and the check reads `recorded`. The CI test never
asserts timing.

### Preparation steps

Every reconciler batch of the main migration is timed, and the receipt keeps the number of
steps and the slowest one per enrolment (`migration.reconcileSteps`). On a run with ten or more
copies a step over 1 second fails `preparation_step_time`, naming the enrolment: the
application stops a statement after 5 seconds, and a fifth of that leaves room for slower
disks. The remedy is an index in the file that adds the column. With fewer copies, or with
nothing to prepare, the check reads `recorded`.

## Interruption

**(a) Every pending file.** On the restored copy, before the migration, each pending file in
order is started through a runner whose database client terminates its own session
(`pg_terminate_backend(pid, 5000)` from the container's admin connection) once, at a point
chosen by the seeded generator: before the file's SQL, while it runs (after a random delay
up to the file's measured duration; if the SQL finishes first, before the ledger row),
before the ledger row, or before the commit. If the SQL finishes while its session is being
terminated, the attempt waits for the termination, so it cannot commit first. The ledger and catalog must be unchanged by
the attempt, a rerun must apply the file, and after the last file the ledger and catalog
must equal the uninterrupted run's, and the evidence digests the source's.

**(b) Gated files at every statement boundary.** No packaged file is gated yet, so
`gatedFixtures.mjs` holds test-only files read from memory (never written to the migration
directory): the packaged constructor and work-table files, a probe table, its expand file
with a `fill_own_uid` enrolment, a contract file of four statements (the `CF001`
precondition block, `SET NOT NULL`, a unique index and a comment) and a file after it. A
ready template is reconciled and dumped for real evidence; a reference copy applies the
rest uninterrupted. For each boundary 0 to 4, a fresh copy runs the contract with
`SELECT pg_advisory_xact_lock(72011)` inserted at that boundary while the driver holds the
lock; once `pg_locks` shows the session waiting there it is terminated. The attempt must be
held with `contract_attempt_failed`, the gate must save `connection_lost`, the ledger and
catalog must be unchanged, and a rerun must converge to the reference ledger and catalog.

## Disk admission

The estimate is the source database size times `k` (every table counted as cloned, so it
errs high). The run proceeds only when twice that is free: the amplified database and its
dump, then the restored copy and the dump, are never on disk with a third full copy because
the migrated database is dropped first. A dump source first needs four times the dump file
size free to restore.

Free space is measured read-only: `df -Pk` inside the container on the data directory and
the dump directory, which sit on the Docker data root's filesystem. On Docker Desktop
(engine reports `Docker Desktop`) that filesystem lives in a growable disk image on the host,
so the host volume holding the image (`statfs` of its folder, at the fixed locations under
`%LOCALAPPDATA%\Docker\wsl`, `~/Library/Containers/com.docker.docker` or
`~/.docker/desktop`) bounds it too; the smaller value counts. On Windows, a data folder that was
moved in Docker Desktop's settings (`CustomWslDistroDir` in `%APPDATA%\Docker\settings-store.json`)
replaces the fixed one. If either cannot be measured, the run is refused with a receipt that says
why, rather than guessing.

## Cleanup

Everything lives in one container started with Testcontainers; stopping it with
`remove` and `removeVolumes` removes every database and dump. The pipeline stops it in a
`finally` block on success, failure and refusal. SIGINT and SIGTERM stop the container at
once, the running step fails, the pipeline cleans up and the receipt is written with the
interruption noted. Testcontainers' reaper removes the container if the process dies.
Sessions the drills terminate get an error listener so a terminated backend cannot end the
process. Only the receipt is kept.

## Receipt

`.tmp/uuid-rehearsal/<run-id>/receipt.json`, contract `classifarr.uuid-rehearsal-receipt.v1`,
validated by a strict zod schema before it is written (`receipt.mjs`). Run ids are
`YYYYMMDDTHHMMSSZ-<8 hex>`. It holds: outcome (`passed`, `failed` or `refused`) and
failure; source kind, dump size and SHA-256, supplements and the fixed limitation text
("one small instance plus synthetic supplements"); copies and seed; identifiers (source
commit, image, container id, server and `pg_dump` versions, extension versions, pinned
release, SHA-256 of the manifest and hints files, baseline ledger count and digest, pending
files); disk measurements and decision; fidelity; sizes; step timings; row counts and
evidence digests at each stage; verification totals; migration files with duration, class
and over-budget flag, holds, reconcile ticks and evidence requests; both interruption
records; and every check with `passed`, `failed`, `skipped` or `recorded`.

Checks: `source_matches_pinned_release`, `id_fields_declared`, `amplified_references_resolve` (k > 1),
`migration_time_budget`, `preparation_step_time`, `ledger_complete`, `evidence_unchanged_by_migration`,
`references_after_migration`, `restore_matches_source`, `restore_matches_pinned_release`,
`restore_ledger`, `evidence_unchanged_by_restore`, `restore_counts_and_references`,
`interruption_pending_files`, `interruption_gated_boundaries`, and
`reference_schema_available` when a dump predates the pinned release.

## Tests

- `server/src/__tests__/scripts/uuidRehearsal.test.mjs` (unit): plan coverage against
  `current.sql`, the manifest and the hints with no issues; every manifest key table cloned
  or hinted; fail closed on an unknown table, a stale hint and an uncovered unique index;
  topological order with self-references and a cycle; offset arithmetic and overflow;
  transform SQL; clone statements; index parsing; immutable entry coverage and evidence
  hashing with a fake client; receipt schema, BigInt handling, run ids and the single
  written file; live-target refusals, dump magic and argument bounds; the command refusing
  before loading its runtime; disk admission decisions and measurement; seeded kill points,
  catalog differences, and the gated files passing the packaged migration rules.
- `server/src/__tests__/scripts/rehearsalCliIsolation.test.mjs`: the new entry point added
  to the import isolation check.
- `server/src/__tests__/integration/uuid-rehearsal.test.mjs`: the whole pipeline on the
  synthetic set at `k = 2`, with no timing assertion; it checks every check passed, the
  receipt validates, the supplements, fidelity, digests, counts, both drills, and that the
  container is gone.

## Writer ownership

The rehearsal writes only to its own disposable container, but the ownership scanner sees
query calls. The review file is at its 100-review cap, so no review was added: the seven
new sources it lists are attached to the existing `maintenance_debt` review, which already
covers the schema release replay and the library profile upgrade rehearsal, offline
maintenance whose target databases must stay isolated from live ingestion. That fits: the
harness never connects to a running installation, and its writes (including the
protected `media_server_items` rows the synthetic set and the amplifier write, under the
fence's protocol marker) land in the rehearsal container only.

## Safeguards summary

- No connection string, host or credential is accepted; the application's database
  configuration is never used; every database name is checked against the rehearsal
  namespace.
- The plan fails closed; the amplifier runs only with no plan issue.
- One container holds everything and is always removed.
- No schema change, no migration, no change to the reference manifest format.
