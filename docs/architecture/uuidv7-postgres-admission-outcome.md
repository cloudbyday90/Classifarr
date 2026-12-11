# PostgreSQL admission check outcome

Classifarr now reads the connected PostgreSQL server's version through one
reader. Below 18, the migration runner applies nothing from the first program
migration on, and readiness refuses when such a migration is packaged. System
Information and Command Center show the result. No program migration exists
yet, so no install is refused by this release. A PostgreSQL 17 server only sees
the warning. See the [design](uuidv7-postgres-admission-design.md) and the
[program record](uuidv7-key-replacement-program-design.md).

## What shipped

| File | Change |
| --- | --- |
| `server/src/services/databaseServerVersion.mjs` | New: the reader, the minimum (18), the reason id, display formatting |
| `server/src/config/migrations.mjs` | Version read before the first pending program file, or before the snapshot on a fresh database when one is packaged; held outcome returned on opt-in, thrown otherwise |
| `server/src/services/databaseSchemaReadiness.mjs` | Refuses `postgres_version_unsupported` below 18 when a program migration is packaged |
| `server/src/routes/systemRouteSystemInfo.mjs` | `GET /api/system/status` gains `postgres` |
| `client/src/utils/postgresVersionPresentation.js` | New: presents the server's decision and the copy |
| `client/src/views/System.vue` | Warning row in System Information |
| `client/src/composables/useCommandCenterData.js` | Memory-only status subscription and one alerts row |
| `client/src/api/systemHealthApi.js` | Documents the new field |
| `.env.example` | Unread `DATABASE_URL` removed; minimum stated |
| `docs/POSTGRESQL.md`, `docs/api/system.md`, `docs/migrations.md`, `RELEASE_NOTES.md` | Minimum, response field, runner check, "Before upgrading" |

## Decisions recorded

- **Held outcome.** A frozen `{ status: 'held', heldBefore, reasons:
  ['postgres_version_unsupported'], applied, total, postgres }`. The runner
  returns it only with `returnHeldOutcome: true`. Otherwise it throws
  `Error('postgres_version_unsupported')` carrying the same object as
  `error.outcome`. Nothing from the boundary on is applied either way. The
  design lists the six steps upgrade maintenance mode must wire.
- **Fresh database.** The runner holds before the schema snapshot, with
  `heldBefore: 'current.sql'`, because the snapshot includes every packaged
  program file. It writes nothing, not even the ledger table.
- **Readiness.** Refuses only when the build packages a program migration,
  whether pending or applied. With none packaged it neither reads the version
  nor refuses, so external PostgreSQL 17 installs keep starting on this release.
- **No upper bound.** Newer majors are supported and not flagged.
- **Copy.** "PostgreSQL 18 or newer is required. This server reports 17.4.
  Embedded installs upgrade automatically; for an external server, upgrade
  PostgreSQL and restart Classifarr." The Command Center row uses the first two
  sentences and opens System. No command text.

## Spec corrections

- **"The reader uses literal SQL, no entry"** holds only when the literal is
  written inside the `.query()` call. A module-level constant was reported as
  `unreviewed_source` by `inventory:ownership:check`.
- **The runner preflight did not cover a fresh database.** The snapshot loads
  program files without passing through the pending loop. The hold is placed
  before it.
- **Returning the held result to today's callers would be unsafe.** The bare
  in-process start would log success and start normal runtime on a partial
  schema. Hence the opt-in and the default throw.
- **Readiness "same reason" without a condition** would refuse every external
  PostgreSQL 17 install on a release that needs nothing from 18. It is
  conditional on a packaged program file.
- **"In practice visible only as supported."** On this release a PostgreSQL 17
  server runs normally and does see the warning, so it gets a notice before
  the first release that needs 18. This is a side effect, not a separate
  notice release.
- **Unstated dependencies.** `RELEASE_NOTES.md` had no unreleased section, so
  one was added. Removing `DATABASE_URL` from `.env.example` required removing
  it from the deferred-settings list in `selectedTuningConfiguration.test.mjs`.
  `migrationDiagnostics.test.mjs` needed its strict query fixture to answer the
  version read.
- **Saved diagnostics.** `postgres_version_unsupported` is not in the
  diagnostic contract's safe reasons, so a saved report records `unknown`. This
  is left for upgrade maintenance mode, which owns the held path.

## Ownership

Source digests only. Analysis digests and reviews are unchanged, no entry was
added, and the list stays at its cap.

| File | Review | Source digest |
| --- | --- | --- |
| `server/src/config/migrations.mjs` | `analysis_debt` | `5a07e390c80a64702cfe52227d1ce31f889874e1e82a4244f93c518af57f0ab0` → `9e618dac309be02a72d2d1d4911e85202796a022195959803b24cbad3721b5a6` |
| `server/src/services/databaseSchemaReadiness.mjs` | `supervised_schema_maintenance` | `cb2650e5f76f2606e3e45e8b4d2878533cd9d7a1f5e024ac213fa0558d1bd030` → `f55d9b1ddaf216928e50fdf5cb05139ef3047ca260d6af5d7c73ec44d346c0ff` |

Analysis digests: `93d6e3fa8502e42affd4fa42cf775c3dfd9c62e7d96ce044398290ea165c0c08`
and `b586b70a8a2b4fcad86959f3eadeb00bc124606dd6cc2e24ec722e174f3d0d64`.

## Verification

Run on Windows with Node 24.18.1 on December 11, 2026. Integration tests used
the repository's Testcontainers PostgreSQL (`pgvector/pgvector:0.8.7-pg18`).

- Server unit suites passed, 19 suites and 39,257 tests:
  - `databaseServerVersion.test.mjs` (21): the reader for 18.7, 18.0, 17.4, 19.1
    and 9.6.24; refusal of unreadable values. Readiness refusing below 18 for a
    packaged program file, applied or pending, before the completeness check,
    read-only, with the session discarded. Ready at 18; unknown ledger rows
    reported first. A PostgreSQL 17 server with the real migration set stays
    ready without a version read.
  - `migrations.test.mjs` (39): below 18 the legacy file applies, the version is
    read once outside a transaction, no program file runs, no
    `migration_failed` event, and the frozen outcome is attached to the error.
    The opt-in returns it. At 18 and 23 the files apply. No read without a
    pending program file. Injected reader, unreadable version, and a fresh
    database holding before the snapshot with no writes.
  - `systemStatus.test.mjs` (6): `postgres` for 18.4 and 17.4, `null` when
    unreadable or failing, other fields unaffected.
  - Also `databaseSchemaMaintenance`, `migrationDiagnostics`, `migrationClass`,
    `startupPreflight`, `startApplication`, `embeddedDatabaseStartupPreflight`,
    `restoreAdmissionSeed`, `restoreRuntimeBoundary`, `schemaReleaseReplay`,
    `libraryProfileUpgradeRehearsal`, `selectedTuningConfiguration`,
    `inventoryOwnershipGate`, `ciPreflight`, `packageMetadataImports`,
    `policyProductLanguageSurfaceScan` and `codeHealth`.
- Integration suites passed, 7 suites and 66 tests. `migration-runner-rules`
  (11) adds three:
  - the reader reports the Testcontainers server as major 18, supported;
  - on a `template0` database with the server reported as 17.4, the in-process
    runner applies the legacy file, creates neither program table and refuses
    with the outcome attached;
  - an opted-in runner on the maintenance session returns held, and the
    postflight still refuses with `schema_maintenance_incomplete`, which
    upgrade maintenance mode must change.

  The other six suites are `schema-maintenance`, `migration-system`,
  `restore-admission-seed`, `legacy-migration`, `migration-routes` and
  `pg-runtime-contract`.
- Client: the targeted set passed, 11 files and 137 tests. The
  `postgresVersionPresentation` tests check the copy, unknown shapes and the
  derived version text. `SystemView` checks the warning row and its absence when
  supported, unreadable or omitted. `useCommandCenterData` checks one row, the
  System action and no row when supported. `commandCenterContextModules`
  checks the rendered alert opening `/system`. The other files are the Command
  Center view suites (now mocking the status call), `router` and
  `systemHealthApi`. The full client suite passed, 494 files and 7,865 tests.
- Server lint, type check and both configured knip runs; client lint and type
  check; `lint:docs`, `check-copyright`, `inventory:ownership:check` and
  `git diff --check`, including the new files, all passed.
