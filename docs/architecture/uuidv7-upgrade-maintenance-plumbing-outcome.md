# Upgrade maintenance plumbing outcome

A held migration outcome now reaches upgrade maintenance from every supported
start path. The supervised image exits its maintenance child with 77 and starts
the application in upgrade maintenance. The bare in-process start and external
schema mode switch to it in the same process. The upgrade server answers
`/health` with 200 `maintenance`, serves sign-in and setup status only, and holds
the runtime maintenance lock exclusively. Exit 79 leaves it, and the supervisor
then re-runs maintenance once. Only PostgreSQL below 18 produces a hold today.
See the [design](uuidv7-upgrade-maintenance-plumbing-design.md) and the
[program record](uuidv7-key-replacement-program-design.md).

## What shipped

| File | Change |
| --- | --- |
| `server/src/config/upgradeMaintenanceContract.mjs` | New: the eight reason ids and copy, exits 77 and 79, `readHeldOutcome`, `SchemaMaintenanceHeldError` |
| `server/src/config/migrations.mjs` | The in-process runner singleton opts in to the held outcome |
| `server/src/config/operatingMode.mjs` | `CLASSIFARR_RUNTIME_MODE=upgrade` is rejected |
| `server/src/config/embeddedSchemaHandoff.mjs` | `supervised-held-v1` and `supervised-held-final-v1` routing hints |
| `server/src/services/databaseSchemaMaintenance.mjs` | Opts in; a hold skips only the completeness check |
| `server/src/services/databaseSchemaReadiness.mjs` | The version refusal carries the held outcome |
| `server/src/services/migrationDiagnosticContract.mjs` | Safe reasons, kind `upgrade_held`, fixed guidance |
| `server/src/services/upgradeHoldAssessment.mjs` | New: read-only assessment of what holds the update |
| `server/src/scripts/runCompatibleStartupMaintenance.mjs`, `runDatabaseSchemaMaintenance.mjs` | Held is exit 77 |
| `server/src/bootstrap/embeddedCompatibleStartupMaintenance.mjs` | Reports `held` and passes 77 through |
| `server/src/bootstrap/embeddedChildProcess.mjs` | `upgradeMaintenance: 'rerun' \| 'final'` launch |
| `server/src/bootstrap/embeddedSupervisor.mjs`, `server/src/scripts/runEmbeddedSupervisor.mjs` | Upgrade child on 77; one re-run after 79 |
| `server/src/bootstrap/runtimeAdmission.mjs` | Shared session pinning; exclusive `acquireUpgradeMaintenanceAdmission` |
| `server/src/bootstrap/startupSchemaMigrations.mjs` | New: the in-process schema step, run once |
| `server/src/bootstrap/startupPreflight.mjs` | Skips a completed step; refuses a hold before binding the logger |
| `server/src/bootstrap/startApplication.mjs` | Third branch: upgrade maintenance |
| `server/src/bootstrap/createUpgradeApp.mjs`, `upgradeRuntime.mjs` | New: the minimal upgrade server |
| `docs/migrations.md`, `docs/POSTGRESQL.md` | Exit 77 and 79; upgrade maintenance mode |

## Decisions recorded

- **Exit codes.** Held is 77 and ready is 79. 76 belongs to the image-index
  worker. Both are read only when the child was not signalled.
- **Ready contract.** `createUpgradeRerunRequest` closes HTTP and exits 79, at
  most once. Supervised with a re-run left: maintenance runs once more, then
  normal start. Supervised final, bare and external: the process ends, and the
  next start continues as today.
- **One re-run per supervisor start.** A second 79 fails the supervisor with
  `upgrade_rerun_exhausted`, and the restart policy takes over. This is the only
  departure from "Docker owns restart policy". It is recorded in the supervisor
  module and the design.
- **In-process detection before normal imports.** `startApplication` runs the
  schema step itself, so no normal module side effect or DB logger binding comes
  before upgrade maintenance.
- **Own assessment.** The upgrade server decides what it serves from a read-only
  assessment. A routing hint or caller outcome cannot keep a process in upgrade
  maintenance. With no reason, it exits 79 at once.
- **Exclusive admission.** The runtime maintenance lock is held exclusively for
  the process lifetime. Normal admission, restore and offline maintenance are
  refused or deferred beside it.
- **Disclosure.** Unauthenticated callers get the reason ids only, because a held
  fresh database has no administrator to sign in. The design gives the full
  justification.

## Spec corrections

- **Exit 76 is not free.** The image-index worker uses it
  (`image_index_database_unavailable`).
- **The in-process path cannot be detected in `startupPreflight`.** By then the
  normal runtime graph is imported and the logger is bound to the database.
  Detection moved to `startApplication`; preflight keeps a defensive refusal.
- **`runDatabaseSchemaMaintenance.mjs` had to change.** It mapped every
  non-complete result to 75, which would report a hold as busy.
- **The selected deployment is not wired.** It has its own maintenance child and
  an external-mode application. A hold there remains `maintenance_failed`.
- **P0-5's integration expectation changed.** "A runner that opts in returns the
  held outcome on the maintenance session" now expects the held result instead
  of `schema_maintenance_incomplete`, as P0-5 anticipated.
- **An in-process re-run was not defined for bare and external starts.** They
  exit 79 and rely on the next start, because the upgrade process already holds
  admission and must not load the normal runtime graph.

## Ownership

Source digests only. Analysis digests and reviews are unchanged, no entry was
added, and the list stays at its cap. New files need no entry.

| File | Review | Source digest |
| --- | --- | --- |
| `server/src/bootstrap/embeddedChildProcess.mjs` | `supervised_schema_maintenance` | `73a39581…` → `8c7d8b21c174f5dcbee7166c8259cdc41f7da20f4636678baede2a5661bc3a77` |
| `server/src/bootstrap/embeddedSupervisor.mjs` | `selected_deployment_lifecycle` | `5d61c884…` → `7eed2ca65fabe72fd8998fc1271bad9a8d6a976e56c7269660bc72445cf5b419` |
| `server/src/scripts/runEmbeddedSupervisor.mjs` | `startup_restore_refusal` | `774f37d7…` → `9d9410170a2373184b78e09a95a363f1e428841c7319dd5e20038edb16860cee` |
| `server/src/bootstrap/startApplication.mjs` | `supervised_schema_maintenance` | `1650438a…` → `281b6b5ab141061cffe6339a7df53197cda58bc8c5378d70eb8562351770e852` |
| `server/src/bootstrap/startupPreflight.mjs` | `supervised_schema_maintenance` | `0ab76e82…` → `08bc43b5ef6b22bafd9a2a88b2014d0bb2b3297a1b479a2691be60443f7c001b` |
| `server/src/bootstrap/embeddedCompatibleStartupMaintenance.mjs` | `startup_restore_refusal` | `6028f9ec…` → `bacba94f221b8c682431b1ae1d65a68d233d0b353faa30b9e108c60c0f878e98` |
| `server/src/scripts/runCompatibleStartupMaintenance.mjs` | `startup_restore_refusal` | `710172be…` → `1f28ae2fa6738f6dd7339538a6728fe1a130c3cd766f68e1b259cd3c802f7c8c` |
| `server/src/config/embeddedSchemaHandoff.mjs` | `supervised_schema_maintenance` | `e82da133…` → `6754256db0c4246a3b430b4434e2960468a6422ce8dcb84c557d1f094b2f87c5` |
| `server/src/scripts/runDatabaseSchemaMaintenance.mjs` | `selected_maintenance_handoff` | `53f4996e…` → `f4f8ade063835043e4e6986e95e9b162651b25bf26ee1279c16a19f686ddfea8` |
| `server/src/services/databaseSchemaMaintenance.mjs` | `startup_restore_refusal` | `9e3a57b9…` → `bf55279fd088909fd27cf03f00c444999f78841a6943fea07cd468ae7b563935` |
| `server/src/services/databaseSchemaReadiness.mjs` | `supervised_schema_maintenance` | `f55d9b1d…` → `b99f505cd9a42abd1ddfaff8fb7840284a03444c582b8e3a6f68c2536215fa26` |
| `server/src/config/migrations.mjs` | `analysis_debt` | `9e618dac…` → `4057fcd717d9285165e633b52faceafb16963893efc45a8ee6fd88fdda982ec0` |

Review text against the change:

- `supervised_schema_maintenance` says mandatory failure or deferral blocks web
  launch. Failure and deferral still do. A hold is neither: it launches the
  upgrade server, never the normal web runtime. The text is narrower than the
  behaviour and should mention the hold when the reviews are next revised.
- `startup_restore_refusal` says the refusal still blocks normal startup with no
  new query or retry. Restore refusal (78) is unchanged and still blocks. The one
  maintenance re-run after 79 is a new, bounded retry of schema maintenance, not
  of the restore refusal. It holds for restore, and is worth a sentence at the
  next revision.
- `selected_deployment_lifecycle` and `selected_maintenance_handoff` still hold:
  the selected path is unchanged, and only typed schema refusal maps to 78.
- `analysis_debt` still holds; only the singleton's options changed.

## Verification

Run on Windows with Node 24.18.1 on December 11, 2026. Integration tests used
the repository's Testcontainers PostgreSQL 18.

- New unit suites, 105 tests:
  - `embeddedSupervisorUpgrade.test.mjs` (31): held starts the upgrade child;
    ready leads to one re-run and a normal start, in event order; a second hold
    is final and a second ready fails with `upgrade_rerun_exhausted`; exits 1,
    75, 78 and 79 from maintenance are unchanged; held without the upgrade
    composition fails; a signalled child is never held; failed re-run, stop
    during re-run, ready racing a stop, failing upgrade child; invalid
    compositions; launch environment and stdio; the handoff reader; exit 77 from
    the maintenance command and launcher.
  - `startApplicationUpgrade.test.mjs` (14): held hints with `supervisor` and
    `restart` re-run modes; in-process hold releases shared admission before
    taking exclusive; completed and failing in-process steps; external held
    versus not run, and a look-alike error refused; supervised readiness never
    enters upgrade; hand-set mode rejected; restore precedence; admission refusal
    and loss.
  - `upgradeRuntime.test.mjs` (11): start and signal stop; no reason gives exit
    79 without HTTP; the coordinator hook and idempotent ready request; forced
    exit; invalid re-run mode; listen error; state validation; sign-in
    availability; the import graph excludes normal runtime and never calls
    `setLoggerDb`.
  - `createUpgradeApp.test.mjs` (20): health 200 and 503; setup status and live
    reason updates; the sign-in subset; sign-in unavailable; the 503 fence; CSRF;
    root redirect.
  - `upgradeMaintenancePlumbing.test.mjs` (29): vocabulary, exit codes and
    `readHeldOutcome`; the hand-set mode; the singleton opt-in; maintenance
    returning a hold while still checking the ledger and gate; exit 77 from the
    command; readiness outcomes for pending, applied and fresh; the read-only
    assessment; the in-process step and preflight; diagnostics for all eight
    reasons.
- Targeted unit set, 79 suites and 40,357 tests, passed (one skipped). It
  includes the suites above, `startApplication`, `startupPreflight`,
  `embedded*`, the restore suites, `migrationDiagnostics`,
  `databaseSchemaMaintenance`, `databaseServerVersion`,
  `policyProductLanguageSurfaceScan`, `codeHealth` and `inventoryOwnershipGate`.
- Full server unit suite: 1,980 suites, 66,010 tests passed, one skipped. The
  only failure is the known `node24SecurityRuntime` "DNS rejects embedded NUL
  input" case.
- Integration, 9 suites and 74 tests, passed:
  - `upgrade-maintenance-plumbing` (7) on a `template0` database: maintenance
    returns the hold with only the legacy file applied and completes once
    supported; a fresh database holds before the snapshot; the assessment
    follows the ledger and version and writes nothing; the exclusive admission
    defers maintenance and refuses normal admission, and the reverse; the upgrade
    server's health, setup status, sign-in states and fence on the real pool;
    exit 79 when nothing holds.
  - `migration-runner-rules`, `schema-maintenance`, `migration-system`,
    `restore-admission-seed`, `restore-admission-seed-evidence`,
    `runtime-admission`, `backup-restore-session` and `ollama-gateway-tls`.
  - Two earlier runs hit `ECONNRESET` on the first query of the first suite
    (`migration-system`, then `restore-admission-seed`). Both passed on rerun and
    in the final combined run.
- Server lint, type check and both knip runs; `lint:docs`, `check-copyright`,
  `migration:check`, `inventory:ownership:check` and `git diff --check`,
  including the new files, all passed.

## Follow-up: selected deployment wired (December 11, 2026)

The "selected deployment is not wired" correction above no longer holds.
[P0-6c](uuidv7-selected-deployment-upgrade-design.md)
([outcome](uuidv7-selected-deployment-upgrade-outcome.md)) composes the upgrade
child for the selected deployment's normal startup. A hold there now starts
upgrade maintenance through the same supervisor, exits 77 and 79 and the same
held hints, which the hint reader now also accepts in external schema mode. The
record above is left as it was written.
