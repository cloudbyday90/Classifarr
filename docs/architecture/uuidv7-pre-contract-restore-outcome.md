# Pre-contract restore outcome

December 13, 2026. Built on `uuidv7-phase0` from `7bf81f3d6` (not yet committed).

Administrators can now restore the verified backup that upgrade maintenance keeps before
a gated update, from the web interface. In normal mode the System page saves a restore
request after the typed short id and, after a second confirmation, restarts into upgrade
maintenance. There, an open request holds every start with `restore_requested`, and the
restore runs: the backup is verified again, then the whole `public` schema is replaced in
one transaction. Afterwards the update the backup preceded is saved as cancelled and the
page names the release that matches the restored database. See the
[design](uuidv7-pre-contract-restore-design.md) and the
[program record](uuidv7-key-replacement-program-design.md).

## Built against the design

| Design | Built |
| --- | --- |
| `pg_restore --clean --if-exists --single-transaction` through the bounded tool child | **Replaced (option A).** `pg_restore --clean` fails over a contracted database: a contract's foreign key depends on the backup's unique index (`cannot drop index ... because other objects depend on it`). The restore now runs `psql -X -q --no-password -v ON_ERROR_STOP=1 --file=-`, writes `BEGIN` and a preamble (`DROP SCHEMA public CASCADE; CREATE SCHEMA public;` and the schema's owner, access list, comment and schema-scoped default privileges as read before), then pipes `pg_restore --file=- --no-owner --no-privileges <file>` into it and writes `COMMIT` last |
| Grants re-applied afterwards by schema maintenance | The `public` schema's own owner and ACL are restored by the preamble; object grants come from the backup's SQL minus ownership and privileges, as before |
| Cancellation until the transaction starts, then Stop and roll back | As designed. Both children are killed with SIGKILL on any stderr, failed exit, spawn error, cancel, timeout or output limit, before psql gets its `COMMIT` |
| Selected deployment offers no restore until the layout has an app-owned backup folder | The layout now provisions `/app/data/schema-upgrade-backups`, so backups work there. Restore stays refused (below) |
| A table of release labels and last packaged migration shipped with each image | `scripts/generate-release-migration-map.mjs` writes `database/release-migrations.json` in CI from every reachable release tag (`--require` in the verification build and the publish job, with full history); the image copies `database/`. A local build without it names the update and the backup's image revision |
| Supervisor routes a start with an open request into upgrade maintenance | Supervisor unchanged: the migration runner and the hold assessment read the open `pre_contract_restore` row and hold with `restore_requested` (after the ledger check, before anything is applied), so the existing exit 77 path reaches upgrade maintenance |

### The pipeline

`server/src/services/preContractRestore/restorePipeline.mjs` runs the two shell-free
children. psql is spawned first with a piped stdin, then pg_restore with stdin ignored.
`BEGIN` and the preamble are written, then pg_restore's stdout is piped into psql without
ending it. Only after pg_restore exits 0 with no stderr is `COMMIT` written and psql's stdin
ended. psql does not run with `--single-transaction`: it takes any end of input as success,
so it would commit half a backup if Classifarr died during the restore (found in review on
December 23, 2026; the suite now replays a real restore's input cut at five points). Every other path stops both children first and destroys the stdin, so the open
transaction is rolled back. The call settles only after both children are joined. The
rejection carries only `failure` (`cancelled`, `timeout`, `stderr`, `output_limit`,
`spawn`, `exit`) and `spawnCode`; no tool text is kept. pg_restore runs with
`PATH=/usr/bin:/bin` and `LANG=C`; psql gets the pool's connection parameters only, with
statement and lock timeouts lifted for its own connection and notices kept on the server.
psql's collation version warning is the one stderr output accepted, by the same filter as
[the backup's](uuidv7-pre-contract-dump-design.md#the-tool-child).

### Free space

The old data stays until `COMMIT`, so the restore writes a whole second copy beside it.
`space.mjs` requires `ceil(databaseBytes × 1.2) + 1 GiB`, as for a backup, free on the disk of
the server's `data_directory`, using the database size in the manifest. It is checked when an
administrator asks (409 `UPGRADE_RESTORE_SPACE_INSUFFICIENT`, in normal mode before the restart)
and again after the backup is verified, just before the marker is written
(`space_insufficient`). Only a server at a loopback address or a socket path can be measured.
For any other, or when the folder is not visible here, the free space is unknown: the page
states what the restore needs and does not refuse. The write-ahead log of the restore is
covered only by the reserve, and a restore that still fills the disk is rolled back.

### Authority and what the restore replaces

- **psql is in the image.** The Dockerfile installs `postgresql18`, which depends on
  `postgresql18-client`; the entrypoint already runs `psql`. The restore uses
  `/usr/bin/psql` beside `/usr/bin/pg_dump` and `/usr/bin/pg_restore`. No Dockerfile
  change was needed. The availability check probes `psql --version` and requires a
  major not older than pg_restore's (`pg_dump_older_than_server` otherwise,
  `pg_dump_missing` when absent).
- **Superuser only.** Dropping `public` drops the extensions installed in it, and
  several (pg_prewarm, pg_stat_statements) only a superuser can create again. A role
  that is not a superuser is refused with `role_cannot_replace_database`. The compatible
  image connects as a superuser.
- **Nothing outside `public`.** `current.sql` creates no other schema, every extension
  is created `WITH SCHEMA public` (intarray, pg_prewarm, pg_stat_statements, pg_trgm,
  vector), and there are no publications, event triggers, large objects or default
  privileges. The availability check counts other non-system schemas, publications and
  large objects and refuses with the new reason `database_outside_public` when any
  exist. Roles are cluster objects and are not touched.
- **Extensions and data.** The integration suite proves the extensions and their
  versions, the 25 `vector(3)` rows and the HNSW nearest-neighbour order (and a GIN
  trigram index) are identical after the restore.

## Accepted deviations

- **Exit 84** (`UPGRADE_RESTORE_RESTART_EXIT`): the confirmed restart ends the normal
  runtime through the same graceful shutdown as SIGTERM, with 84.
- **Supervisor unchanged.** Supervised, 84 is an ordinary application exit: the
  container exits non-zero and Docker's restart policy (`unless-stopped` in the shipped
  compose files) starts it again, where the runner's hold routes it into upgrade
  maintenance. Without a restart policy the administrator starts the container.
- **Short id is the last 8 characters** of the dump id (`pcd-<time>-<8 hex>`), its
  random part, not the first 8, which are the same `pcd-2026` for every backup.
- **JWT secret captured before the restore.** Upgrade maintenance reads the active
  signing secret before the restore starts and verifies sessions with it while the
  restore holds the tables, so an administrator whose session outlives the confirmed
  restart keeps seeing progress. That is a "remember me" session: every other session
  ends when the process restarts. The page then renews it, which answers 503
  `UPGRADE_RESTORE_RUNNING` like sign-in until the restore ends, so it says a backup is
  being restored and asks for a sign-in afterwards if the restored database no longer
  knows the session. Review note:
  the captured secret stays in use until upgrade maintenance restarts, so sessions issued
  before the restore keep working there even if the backup holds an older secret. Only
  administrators can reach upgrade maintenance, so this was accepted.
- **One open request.** A request is opened, new or again, only while no other backup's
  request is open. Openings take turns on a transaction lock, so two administrators at the
  same moment cannot both succeed; the second gets a conflict.
- **Crash marker with the backup rows.** Before the restore, `<dumpId>.restore.json`
  is written beside the backup with the restore, gate and backup rows as they were. While
  it exists the backup is never contract evidence (`restore_in_progress`), and the next
  start of upgrade maintenance decides from the ledger digest whether the restore
  committed and finishes or discards the records.

## Selected deployment: known limit

The selected deployment takes and keeps backups but cannot restore one from the web
interface. Normal mode reports `schema_maintenance_external` (the separate maintenance
child would not read a saved request), and upgrade maintenance reports
`role_cannot_replace_database` (`cf_runtime` is not a superuser). Follow-up: a restore
child under the database owner identity inside the selection lease, with the backup
folder handed over by descriptor, running the same verified one-transaction replay. See
[the selected deployment outcome](uuidv7-selected-deployment-upgrade-outcome.md#later-pre-update-backup-and-restore).

## What shipped

| Area | Files |
| --- | --- |
| Restore service | `server/src/services/preContractRestore/` (`reasons`, `workRow`, `availability`, `verifySource`, `releaseMap`, `restoreTool`, `restorePipeline`, `records`, `driver`, `service`) |
| Hold and routing | `config/migrations.mjs` (`restore_requested` hold), `upgradeHoldAssessment.mjs`, `upgradeCoordinator.mjs` (suspends checks, the backup and the reconciler while restoring), `config/upgradeMaintenanceContract.mjs` (reason, copy, exit 84), `bootstrap/runtimeLifecycle.mjs` (exit code through the graceful shutdown) |
| Records | `contractGateRecord.mjs` (`cancelContractGateAfterRestore`), `preContractDump/{driver,manifest,storage}.mjs` (interrupt, restore marker) |
| Sign-in while restoring | `services/auth.mjs` (`readActiveJwtSecret`, known secret), `middleware/auth.mjs` (`createTokenAuthenticator`), `bootstrap/createUpgradeApp.mjs`, `bootstrap/upgradeRuntime.mjs` |
| Routes | `routes/upgrade.mjs` and `upgradeRestoreActions.mjs` (`/api/upgrade/restore/*`), `systemRouteUpgradeRestore.mjs` and `systemRouteShared.mjs` (`/api/system/upgrade-restore*`), `config/rateLimits.mjs` (6 a minute) |
| Layout | `bootstrap/embeddedApplicationLayout.mjs`, `selectedApplicationConfiguration.mjs`, `scripts/embeddedIsolationDrill/applicationLayoutProbe.mjs` |
| Schema | `20261222_120100_add_schema_upgrade_work.sql` (kind `pre_contract_restore`, unreleased file edited in place), `current.sql`, `reference-manifest.json` |
| Release map | `scripts/generate-release-migration-map.mjs`, `.github/workflows/ci.yml`, `.gitignore`, `package.json` (`test:tooling:migrations`) |
| Client | `api/upgradeApi.js` (`runUpgradeRestoreAction`), `api/systemHealthApi.js`, `utils/upgradeRestorePresentation.js`, `components/system/UpgradeRestorePanel.vue`, `UpgradeRestoreCard.vue`, `views/UpgradeMaintenance.vue` (section, `restoring` access state), `views/System.vue` |
| Docs | `docs/migrations.md`, `docs/api/system.md`, `RELEASE_NOTES.md`, the design status, the dump and selected deployment outcomes |

Ownership: `restoreTool.mjs` is a newly scanned source, attached to
`explicit_schema_maintenance_boundary` with a dated sentence in its reason (the review
list stays at 100). Source digests were refreshed for the migration, `current.sql`,
`embeddedApplicationLayout.mjs`, `runtimeLifecycle.mjs`,
`selectedApplicationConfiguration.mjs`, `config/migrations.mjs`,
`applicationLayoutProbe.mjs` and `services/auth.mjs`; their analysis digests are
unchanged.

## Verification

Run on Windows with Node 24.18.1 on December 13, 2026. Integration suites used the
repository's Testcontainers PostgreSQL 18 and the pinned rehearsal release; the restore
ran the real `pg_restore` and `psql` inside the container through the same pipeline code.

- **Acceptance:** `uuid-lifecycle-drill` 15 of 15, including "the in-app restore: the
  kept backup replaces the contracted database, the older set is accepted and the
  update waits" (the case `pg_restore --clean` failed) and the rebuild restore that
  brings back the rows and the integer key.
- `pre-contract-restore` 3 of 3: a restore that fails late (at `CREATE POLICY`, after
  the schema was dropped) leaves the ledger, catalog, rows, extensions and the public
  schema's owner and access list unchanged, saves `restore_failed`, keeps the gate and
  leaves no marker or restore connection; the retry restores the ledger, catalog and 25
  `vector(3)` rows, the extensions, the HNSW nearest-neighbour order and the schema's
  access list, cancels the gate, and the older migration set is accepted while the full
  set holds with `operator_confirmation_required`. A tie between two equally near
  vectors made the first full run flaky; the query point is now off-grid.
- Integration set (13 suites: the two above, `pre-contract-dump`, `contract-gate`,
  `upgrade-maintenance-plumbing`, `selected-upgrade-maintenance`, `upgrade-readiness`,
  `migration-runner-rules`, `migration-system`, `uuid-rehearsal`, `uuid-reconcile`,
  `reference-manifest`, `backfill-uuidv7-constructor`): 116 passed, 2 skipped (the
  Linux-only dump cases), and the restore case above, which passed alone after the fix.
- Unit: `preContractRestore` and `preContractRestoreDriver` 46, `upgradeRestoreRouting`
  31 (service, routes, exit 84, runner hold, coordinator suspend, 503 while restoring),
  `upgradeMaintenanceCopy` 4 (restore copy equals the reason set, no tool names);
  release map tooling 32 with `check-migrations`.
- Client: `upgradeRestorePresentation`, `UpgradeRestorePanel`, `UpgradeRestoreCard`,
  `UpgradeMaintenance` (restore section, refused action, `restoring` access state), API
  tests: 8 files, 98 tests.
- Full server unit suite: 2,002 suites, 67,265 passed, one skipped. Three suites the
  change touched failed and were fixed (`uuidReconcileStatus` and `migrationDiagnostics`
  fixtures now answer the restore request read; the release map step moved before the
  Docker Hub login, which must directly precede the image build) and pass alone; the
  known `node24SecurityRuntime` DNS case also failed alone.
- Full client suite: 505 files, 8,047 tests passed.
- Server lint, type check, `lint:knip`, `lint:knip:production`; client lint;
  `lint:docs`, `inventory:ownership:check`, `check-copyright`, `migration:check`,
  `test:tooling:migrations` and `git diff --check` pass.
- Not run in this unit: an image build or the selected deployment drill.
- Added December 23, 2026: the free space check and the accepted collation warning, with unit
  and page tests, and a real restore on a database with a changed collation version.
- Added December 23, 2026: the restore ran on a built image, and its index builds no longer
  use parallel workers, which had left under 1 MB of a default container's shared memory
  free. See the [Phase 0 outcome](uuidv7-phase-0-outcome.md#in-app-restore).
