# Migration runner rules outcome

New migrations now declare a class on line 2. They run under a per-file time
bound, pass a lint, and report their duration. Every path that runs migrations,
including a bare `node src/index.mjs` start, refuses a database whose ledger
lists a file the build does not package. No schema or migration file changed,
and no existing file is in regime. See the
[design](uuidv7-migration-runner-rules-design.md) and the
[program record](uuidv7-key-replacement-program-design.md).

## What shipped

| File | Change |
| --- | --- |
| `server/src/config/migrationClass.mjs` | New: regime boundary, class header parser, class and gate constants, reserved SQLSTATE |
| `server/src/config/migrationTimeBudget.mjs` | New: the per-file budget, lower-only overrides, the `SET LOCAL` statement |
| `server/src/config/migrations.mjs` | Ledger guard before the pending set; header check and session limits for in-regime files; `durationMs`, `overBudget` and `migrationClass` on `migration_committed` |
| `scripts/migration-rules.mjs` | New: program lint rules |
| `scripts/check-migrations.mjs` | Applies the program rules to in-regime files |
| `scripts/create-migration.mjs` | Template writes the one-line licence and a class header |
| `package.json`, `.github/workflows/ci.yml` | `test:tooling:migrations`, run in CI after `migration:check` |
| `docs/migrations.md`, `database/migrations/README.md` | Describe the guard, the header and the time bound |

## Decisions recorded

- **Regime boundary.** `UUID_PROGRAM_FIRST_MIGRATION = '20261122_200001_'`,
  the filename prefix one second after the newest existing file. All 343
  existing files are exempt; the first file sorting later is in regime. The
  first program migration replaces the constant with its exact name. A rebase
  onto newer `main` migrations moves the boundary past them.
- **Reserved SQLSTATE.** `CF001`, as `CONTRACT_PRECONDITION_SQLSTATE`. The
  spec proposed class `CF` without fixing a code; P0-9 maps it to held.
- **Budget.** `lock_timeout` 5 s, `statement_timeout` 90 s and
  `transaction_timeout` 90 s per in-regime file, set with `SET LOCAL` inside the
  file's transaction. The rehearsal budget is 30 s: production logs a warning
  and sets `overBudget` above it. P0-11 enforces it on the 10x copy.
- **Files lower only lock and statement limits.** See the correction below.
- **Developer-facing change.** A bare `node src/index.mjs` against a database
  migrated by a newer build or another branch now stops with
  `schema_version_not_supported`. The log explains the cause and the fix:
  run that build or use a separate `POSTGRES_DB`, and never delete ledger rows.
  Before, the in-process runner ignored unknown rows. A non-empty ledger with no
  packaged files now refuses with `schema_migration_files_unavailable` instead
  of reporting the database as up to date.
- **Header strictness.** Single spaces, no repeated or unknown keys, snake_case
  `domain` required for `expand`, `contract` and `tighten`. `requires` is only
  accepted on gated classes, with gates `dump` and `reconcile:<domain>`. An
  in-regime file without a valid header fails before its transaction opens.
- **Extra lint rule.** Top-level transaction control is rejected, because a
  `COMMIT` inside a file ends the time bound and splits the file from its
  ledger row.

## Spec corrections

- **A file cannot lower `transaction_timeout`.** PostgreSQL 18 arms the timer
  only when none is running. After the runner's `SET LOCAL`, a file's own
  `SET LOCAL transaction_timeout = '200ms'` had no effect: the file slept 1 s
  and committed. `SET LOCAL transaction_timeout = 0` disarmed a 500 ms runner
  bound, and a 1.5 s file committed. The lint therefore forbids any
  `transaction_timeout` setting in a file. "Files may lower" holds for
  `lock_timeout` and `statement_timeout` only. The integration suite keeps both
  cases as regression tests.
- **Review ID.** The spec lists `migrations.mjs` under `analysis_debt`, and
  the ownership manifest agrees. It is not under
  `explicit_schema_maintenance_boundary`, which covers migration files.
- **The in-process limit was 30 s, not unbounded.** The bare path inherited the
  pool's 30 s `statement_timeout`. In-regime files now get 90 s on both paths.

## Ownership

`server/src/config/migrations.mjs`, review `analysis_debt`: source digest
`e587a5611b3f62e3a8cccb5e394f57b900fbc7d2eee3c18ee15752df10022e1e` →
`5a07e390c80a64702cfe52227d1ce31f889874e1e82a4244f93c518af57f0ab0`. The analysis
digest `93d6e3fa8502e42affd4fa42cf775c3dfd9c62e7d96ce044398290ea165c0c08` is
unchanged. No review was added; the list stays at its cap.

## Verification

Run on Windows with Node 24.18.1 on December 11, 2026. Integration tests used
the repository's Testcontainers PostgreSQL (`pgvector/pgvector:0.8.7-pg18`). The
runner-rules suite ran on a throwaway database created from `template0`.

- `migrations.test.mjs` passed 30 tests: budget constants, lower-only overrides,
  the guard refusing before any transaction, `SET LOCAL` only inside in-regime
  transactions and before the file SQL, `durationMs`, `overBudget` and class on
  `migration_committed`, and a missing header failing before `BEGIN`.
- `migrationClass.test.mjs` passed 46 tests: regime boundary against every
  existing file and runner order, valid and invalid headers, unknown class,
  duplicate keys, domain rules and `requires` lists.
- `scripts/__tests__/check-migrations.test.mjs` passed 14 tests. These include
  `migration:check` on the real directory, every rule both ways, and the
  generator template passing the rules.
- `migration-runner-rules.test.mjs` passed 8 tests:
  - PostgreSQL 18 exposes `transaction_timeout`.
  - An in-regime file commits with `5s`/`90s`/`90s` in effect and reports
    `durationMs`; a legacy file sees the session values.
  - A file over a lowered 1 s budget is terminated with `25P04` on the
    maintenance path, well before its 10 s sleep. The saved diagnostic
    records it, the table and ledger row are absent, and the next maintenance
    run converges.
  - The same termination on the in-process path leaves the ledger unchanged.
  - A file-lowered `statement_timeout` fires with `57014` and rolls back.
  - The two `transaction_timeout` cases above.
  - An unknown ledger row makes the runner refuse before applying anything.
- Existing integration suites that drive the runner passed: `schema-maintenance`
  (fixtures now carry a header), `migration-system`, `restore-admission-seed`,
  `restore-admission-seed-evidence`, `legacy-migration` and `migration-routes`.
  With the new suite that is 7 suites and 61 tests.
- Related unit suites passed, 14 suites and 39,046 tests:
  - `migrationDiagnostics` (its fixture now carries a header);
  - `databaseSchemaMaintenance`, `startupPreflight`, `restoreAdmissionSeed`,
    `restoreRuntimeBoundary`, `schemaReleaseReplay` and
    `libraryProfileUpgradeRehearsal`;
  - `inventoryOwnershipGate`, `ciPreflight`,
    `policyProductLanguageSurfaceScan`, `codeHealth` and
    `packageMetadataImports`.
- `npm run migration:check` reports zero files in regime. Server lint and type
  check passed, with no warning in this unit's files. Both configured knip runs,
  `lint:docs`, `check-copyright`, `esm:check-static-imports`,
  `inventory:ownership:check`, the four `policy:*` gates and `git diff --check`
  passed.

Over the 343 existing files, the program rules would flag only real
violations. Seven files contain top-level `BEGIN;`/`COMMIT;`. One adds
`gen_random_uuid()` defaults to three provider configuration tables. All are exempt.
