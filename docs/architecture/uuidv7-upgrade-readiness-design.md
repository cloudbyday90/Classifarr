# Upgrade readiness and lifecycle drill design

Unit P0-12 of the [UUIDv7 key replacement program](uuidv7-key-replacement-program-design.md).
It closes Phase 0 with three pieces: a CI drill that runs one key replacement end to end
on test-only tables, a release ordering rule enforced in CI, and an
**Upgrade readiness** card that tells administrators in normal operation whether a
future gated update could take its backup and apply. The
[outcome](uuidv7-upgrade-readiness-outcome.md) records what shipped.

Date: 2026-12-12. Source commit: `234dca483b32d5195bb5fbfc487b3df4b07cba64`.

## Scope

- An integration drill (Testcontainers, PostgreSQL 18) with test-only parent and child
  tables, test-only expand and contract files through the real runner and contract
  gate, dual writes and an older writer, the real reconciler, a real `pg_dump` and
  verification through the pre-contract backup driver, the contract, shape, lookup and
  evidence assertions, a restore into a second database, the interruption driver on
  both files, and a one-shot skip-release upgrade from the pinned release schema.
- The ordering rule: among a release's new files, a file that needs pre-contract work
  must sort before every file that does not. Checked in CI against the previous release
  tag; there is no runtime hold.
- The readiness card: scheduled cheap checks with a saved result, one Command Center
  alert while a blocker exists, and an administrator's on-demand backup rehearsal.
- Not in scope: a slowest-migration row (dropped by decision), a release-boundary
  table in the image, restore tooling, and any production enrolment.

## Settled decisions this design follows

| Decision | Where |
| --- | --- |
| Gated means effective requires include `dump` or `reconcile:` (`effectiveMigrationRequires`); a bare `tighten` is not gated for ordering | `requiresPreContractWork` in `migrationClass.mjs` |
| No runtime ordering hold (revised): the runner cannot see release boundaries and a skip-release upgrade must apply in one run | `migrations.mjs` unchanged |
| CI finds the newest reachable `v*` tag (semantic version order, HEAD's own tags excluded), lists its migrations with `git ls-tree`, and fails on the same order among the new files; without history or tags it prints a skip note and passes | `readReleaseBoundary`, `findReleaseOrderViolation` in `scripts/migration-rules.mjs`; `scripts/check-migrations.mjs` |
| Build and Test checks out the full history (`fetch-depth: 0`) so the CI check runs | `.github/workflows/ci.yml` |
| Readiness checks: first run 5 minutes after start, then every 6 hours, through the scheduler (admission applies) | `upgradeReadinessScheduler.mjs` |
| Checks: PostgreSQL 18 or newer (the version reader), `pg_dump` present and not older than the server, read access to every table (the pre-contract backup's catalog-only read), free space against the backup estimate, reconcile per domain ("nothing to prepare" with an empty registry), last pre-contract backup and age | `schemaUpgradeReadiness/checks.mjs` |
| Blockers: PostgreSQL below 18, `pg_dump` missing or older, an unreadable table, too little free space; everything else is informational | `schemaUpgradeReadiness/reasons.mjs` |
| One Command Center alert while any blocker exists | `useCommandCenterData.js` |
| The rehearsal: full dump and verification through the pre-contract backup services, bounded by their time limit, cancellable, a scheduler task, holding lock 2024 in shared mode, file deleted after verification, never a manifest, never retention, never evidence, never automatic | `schemaUpgradeReadiness/rehearsal.mjs` |
| Storage: `schema_upgrade_work` rows of the new kind `upgrade_readiness`, added by editing the work table's CHECK in place (no second migration) | `20261222_120100_add_schema_upgrade_work.sql`, `current.sql` |
| Strict administrator routes: access session only, no API keys, CSRF, rate limits, `no-store`, no query parameters, replay-safe actions naming item and revision | `systemRouteUpgradeReadiness.mjs` |
| Fixed snake_case reason ids; no SQL, tool output or error text reaches the page | reasons module, store readers, client presentation |

## Ordering rule: CI only

Revised 2026-12-12 by the user's decision on the first draft (see the outcome's
deviations): the rule is enforced in CI only. The first draft also held the update at
runtime, before applying anything, whenever a pending ungated file sorted before a
pending gated one. That hold was removed with its reason and copy.

Why there is no runtime hold: the runtime image has no record of release boundaries, so
it can only judge every pending file together. An installation that skips the release
carrying the expand files and goes straight to the release carrying the contract always
has the skipped release's ungated files sorting before the contract, which is legitimate.
The program record requires that skip-release upgrade (N-1 to the N+1 contract release in
one run) to keep working. The runner therefore applies pending files in order as before
and holds before the contract for its own preparation and backup.

Why the rule still matters: within one release, the backup taken before the first gated
file must hold exactly the previous release's schema, so the previous image can restore
it. A file of the same release that sorts before the gated file would already be in that
backup. CI, which can see the previous release tag, is where the rule is checkable.

`requiresPreContractWork(header)` and `findGatedOrderViolation(entries)` stay in
`migrationClass.mjs` as shared pure helpers; only the migration check calls them.

The drill proves the skip-release path: from the pinned release, the base, expand and
contract files are pending in one run. Base and expand (and any packaged file newer than
the pinned release) apply, the contract is held for `reconcile_incomplete` and
`dump_required`, the reconciler runs, the real backup driver takes and verifies a backup,
and the contract applies. The resulting ledger and schema equal the release-by-release
path's.

## CI ordering check

`readReleaseBoundary(git)` asks `git rev-parse --is-shallow-repository`, lists
`git tag --merged HEAD --list 'v*'`, removes `git tag --points-at HEAD` (so a release
build is compared with the release before it), drops names that do not parse, sorts by
`compareReleaseTags` (numbers, then a letter suffix such as `0c`, then prerelease
identifiers with numeric ones numerically), and lists the newest tag's
`database/migrations/` with `git ls-tree --name-only`. Any failure returns
`{ skipped: <reason> }` and the check prints a skip line and passes.

`findReleaseOrderViolation(files, released)` sorts the files absent from the tag,
classifies each with `readMigrationGates` and `requiresPreContractWork`, and applies the
same `findGatedOrderViolation`. Today it reports two new files since `v0.49.5-beta`, both
ungated.

The Build and Test job previously used the default shallow checkout (depth 1, no tags),
which would always skip. It now sets `fetch-depth: 0`, as the database tests job already
does for the pinned release schema. The repository's pack is about 52 MiB; the extra
fetch is the cost of a check that actually runs.

## Readiness checks

`runUpgradeReadinessChecks` performs one read-only transaction (`READ ONLY`,
`statement_timeout` 15 s, `lock_timeout` 1 s) with the version reader and the
pre-contract backup's literal catalog read, probes the tools with `--version`, checks the
pool's connection options, inspects the backup directory and its free space, reads the
saved reconcile work, and lists verified manifests. Each check is `{ id, state, reasonId,
details }` with `state` one of `ok`, `blocked`, `notice`, `info`, `unknown`. A failed
catalog read marks the four dependent checks `unknown` with `check_failed`; no error text
is kept.

Classification beyond the four blockers: `platform_unsupported` (development hosts),
`connection_unsupported` and `storage_unavailable` are notices, because an update still
has a way forward (the administrator's attestation, or fixing the folder) and the brief
listed only the four blockers. Reconcile states are `nothing_to_prepare`,
`reconcile_complete`, `reconcile_in_progress` and `reconcile_needs_attention`.

The result is saved under `(upgrade_readiness, checks)` as `complete` with the first
blocker as `reason_id` and compact JSON in `resume_after` (details are whitelisted per
check so the value stays within the table's 2048-byte bound). The status endpoint reads it; it never runs checks itself.

## Backup rehearsal

`createUpgradeBackupRehearsal` keeps the row `(upgrade_readiness, backup_rehearsal)` with
the same compare-and-set pattern as the backup row: every status change bumps
`revision`, progress saves keep it. Start creates the row at revision 0 when none exists
and is answered `unchanged` while one is pending or running. Cancel is answered
`unchanged` for a cancelled row.

The task body runs through `scheduler.runScheduledTask('upgrade-backup-rehearsal', ...)`:
admission applies, and a request the scheduler does not run is saved as
`rehearsal_not_admitted`. On its own pooled connection it takes
`pg_try_advisory_lock_shared(2024)` (refused: `maintenance_active`), checks the
directory, tools, connection, catalog and free space, removes stray partial and
manifest-less files, then runs `runPgDumpToFile` and `verifyDumpArchive` under one
overall time limit (`dumpTimeLimitMs`). It never calls `takeVerifiedDump`, so no
manifest is ever written: the file is not evidence and not counted by retention. The
attempt's files are removed in `finally` whatever the result, and the connection is
discarded, which also drops the session lock.

A row left `pending` or `running` by a stopped process is shown as `failed` with
`rehearsal_interrupted`, saved so by the next scheduled check, and Start on that
revision first saves it as interrupted. `scheduler.resetState()` stops a running
rehearsal; it is saved as interrupted and its file removed.

## Storage and ownership

The work table's kind CHECK gains `upgrade_readiness` in the existing migration and in
`current.sql` (hand-edited to the exact catalog form, because the snapshot tools build
Docker images). The table comment names the new kind. Every existing reader already
filters by kind. The reference manifest lists `preContractDump/workRow.mjs` and the new
`schemaUpgradeReadiness/store.mjs` as writers of `reason_id` and `resume_after` and as
readers of `resume_after`; `contractGateRecord.mjs` was already listed. The ownership
review is at its 100-group cap, so the rehearsal's new entry joins the existing
`analysis_debt` review, which covers indirect query arguments that static analysis
cannot follow; its reason gains one dated sentence describing the rehearsal's fixed
statements.

## Verification plan

- Unit: ordering helpers, CI helpers, checks, saved form, status, routes, schedule,
  copy sets, client card and alert.
- Integration: the lifecycle drill, release by release and as a one-shot skip; readiness
  and rehearsal on a real database and directory with stand-in tools; the existing
  contract gate suite unchanged.
- Gates: server and client lint, typecheck, knip, docs lint, ownership check,
  copyright, migration check and its tooling tests, whitespace check.
