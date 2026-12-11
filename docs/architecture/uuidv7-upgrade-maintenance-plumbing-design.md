# Upgrade maintenance plumbing

December 11, 2026. Unit P0-6a of the
[UUIDv7 key replacement program](uuidv7-key-replacement-program-design.md).
[P0-5](uuidv7-postgres-admission-design.md) defined the held runner outcome and
threw it to every caller. This unit carries a held outcome from every path that
applies or checks migrations into a minimal upgrade maintenance server, and back
out again when the hold clears. P0-6b adds the status route, the coordinator and
the client view. No schema change and no migration file.

## Settled scope

- Only a held outcome enters upgrade maintenance. Every other migration failure,
  deferral or refusal keeps today's behaviour, and the existing drills are
  unchanged.
- `CLASSIFARR_RUNTIME_MODE=upgrade` set by hand is rejected. Upgrade maintenance
  starts only from a held outcome.
- Restore mode takes precedence. It is checked before any upgrade routing, and a
  held routing hint in restore mode is refused.
- Hold reasons are a closed set of eight ids, each with fixed copy.

## Contract module

`server/src/config/upgradeMaintenanceContract.mjs` imports nothing, so the
supervisor, scripts, services and the upgrade server share it without pulling
in each other's graphs.

| Export | Value |
| --- | --- |
| `UPGRADE_HOLD_REASONS` | `postgres_version_unsupported`, `reconcile_incomplete`, `reconcile_paused` (added by the [reconciler](uuidv7-reconciler-design.md)), `dump_required`, `dump_unverified`, `dump_stale`, `contract_precondition_failed`, `contract_attempt_failed`, `operator_confirmation_required` |
| `UPGRADE_HOLD_REASON_COPY` | One fixed sentence or two per reason; no commands, paths or settings |
| `SCHEMA_MAINTENANCE_HELD_EXIT` | 77 |
| `UPGRADE_READY_EXIT` | 79 |
| `readHeldOutcome(value)` | A held result, or an error carrying one on `.outcome`, reduced to a frozen `{ status, heldBefore, reasons }`; anything else is `null` |
| `SchemaMaintenanceHeldError` | Thrown by the in-process preflight on a held schema |

Only `postgres_version_unsupported` is produced in this unit. The other seven
are reserved for P0-7 to P0-9, so the diagnostic contract, the copy and the
upgrade view are fixed before any producer exists.

`readHeldOutcome` is the only way any path decides "held". A result with
`status: 'held'` but an unknown reason, no reasons or a malformed `heldBefore`
is not held, and the path keeps its ordinary failure.

## Exit codes

| Code | Meaning | Where |
| --- | --- | --- |
| 0 | Complete | Maintenance child, maintenance command |
| 1 | Failure | All |
| 75 | Deferred or busy | Maintenance child, maintenance command |
| 77 | **Held**: nothing from the held update on was applied | Maintenance child, maintenance command |
| 78 | Restore verification required | Maintenance child, maintenance command |
| 79 | **Ready**: upgrade maintenance has nothing left holding the update | Upgrade maintenance application |

76 was the first candidate for held. It is taken: the image-index worker uses
70 to 74, 76 and 80 to 83. 77 and 79 appear nowhere else in the server, the
entrypoint, the Dockerfile or the documentation. The release-script fixtures use
73 to 75 in a separate process tree.

Both codes are only read with `signal === null`. A child killed by a signal is
never held or ready.

## Held, by path

| Path | Detection | Result |
| --- | --- | --- |
| Supervised (shipped image) | The maintenance child's runner opts in through `databaseSchemaMaintenance`; `runCompatibleStartupMaintenance` exits 77 | The supervisor starts the application in upgrade maintenance |
| Explicit maintenance command | Same service | Prints the outcome and exits 77 |
| Bare in-process start | `startApplication` runs the opted-in runner before importing normal runtime | Releases normal admission and starts upgrade maintenance in the same process |
| External schema mode | Readiness throws `postgres_version_unsupported` with a valid outcome | Same as in-process |
| External schema mode, not run | Readiness throws `schema_maintenance_required` (no outcome) | Unchanged refusal |
| Selected deployment | The selected maintenance child exits 77 through the same command | The shared supervisor starts the selected application in upgrade maintenance ([P0-6c](uuidv7-selected-deployment-upgrade-design.md)) |

### Runner opt-in

- The `migrationRunner` singleton is created with `returnHeldOutcome: true`. It
  is used only by the in-process start. `createMigrationRunner()` still defaults
  to throwing, so developer scripts and rehearsals are unchanged.
- `databaseSchemaMaintenance` passes `returnHeldOutcome: true` to its
  `runnerFactory`. A held result skips only the completeness check
  (`schema_maintenance_incomplete`). The postflight still reads the ledger,
  refuses unknown rows and checks the restore gate, and the pinned session is
  still destroyed.

### Wrapper

`embeddedCompatibleStartupMaintenance` reports `held` and passes 77 through
unchanged. Held is not `maintenance_failed`. The supervisor decides what to do
with it.

### Readiness

`databaseSchemaReadiness` attaches the held outcome to its
`postgres_version_unsupported` error, with `heldBefore` set to the first
unapplied program file, `null` when all are applied, or `current.sql` when the
database has no ledger. External mode uses this to tell held apart from "the
separately managed maintenance has not run".

### In-process start

`startupPreflight` runs migrations after normal runtime modules are imported and
the DB logger is bound. Detecting a hold there would be too late: normal module
side effects would have run, and the logger would write rows to tables that the
first contract converts. So `startApplication` runs the opted-in runner itself
(`startupSchemaMigrations.mjs`), after normal admission and before the normal
runtime import. A completed run is remembered per runner, and `startupPreflight`
skips it. If a hold reaches `startupPreflight` anyway, it throws
`SchemaMaintenanceHeldError` before binding the logger.

## Supervisor

`runEmbeddedSupervisor` composes `startUpgradeApplication` in normal mode only.
`embeddedSupervisor` requires that composition before it treats 77 as held;
without it, 77 is an ordinary `maintenance_failed`.

1. Maintenance exits 77. The supervisor reports `maintenance_held` and starts
   the application child with `CLASSIFARR_EMBEDDED_SCHEMA_HANDOFF` set to
   `supervised-held-v1`.
2. That child starts upgrade maintenance. It never runs
   `verifySupervisedSchemaReadiness`, never takes the shared normal admission,
   and holds the runtime maintenance lock exclusively for its whole process
   lifetime.
3. When nothing holds the update any more, the child exits 79.
4. The supervisor reports `upgrade_ready` and re-runs maintenance once. Exit 0
   starts the application normally. Exit 77 starts upgrade maintenance again,
   now with `supervised-held-final-v1`.
5. A second exit 79 ends the supervisor with failure (`upgrade_rerun_exhausted`).
   Any other application exit, a failed re-run, a host stop or a database loss
   ends it as today.

**One re-run per supervisor start.** A ready signal that does not lead to
progress would otherwise loop inside one container. The final upgrade child
knows it has no re-run left (`rerunAvailable: false`).

**Departure from "Docker owns restart policy".** The
[embedded supervisor design](embedded-supervisor-design.md) leaves every restart
to the container's policy. The program record reverses that for this case only:
after a ready exit the supervisor itself starts maintenance and then the
application, once. Every other exit still ends the supervisor, and the bound of
one re-run keeps the restart policy in charge of anything that repeats. The
supervisor module records this in its doc comment.

A stop requested while the upgrade child is running, or while it exits 79, wins.
Drain order is unchanged: application first, then the database monitor.

### Routing hint

The handoff values are `supervised-v1`, `supervised-held-v1` and
`supervised-held-final-v1`. The entrypoint policy already rejects any saved
value, so none can be set by hand, and the reader also refuses them outside
normal mode with startup schema maintenance. Since P0-6c the two held values are
also accepted in external schema mode, for the selected deployment's
application; `supervised-v1` is not. The hint only selects the route.
The upgrade server runs its own assessment and decides what is served.

## Leaving upgrade maintenance

`createUpgradeRerunRequest` in `upgradeRuntime.mjs` is the function the P0-6b
coordinator calls. It is idempotent. It closes the HTTP server and exits 79,
forcing the exit after 10 s if a request does not drain. With no server it exits
at once.

| Start path | `rerun` | After exit 79 |
| --- | --- | --- |
| Supervised, re-run left | `supervisor` | Maintenance runs once more in the same container, then normal start |
| Supervised, final | `restart` | The supervisor fails; the restart policy starts the container again |
| Bare in-process | `restart` | The process ends; the next start applies the update |
| External schema mode | `restart` | The process ends; the next start refuses until the separately managed maintenance has run, as today |

The in-process and external paths deliberately do not re-run in-process. They
already hold upgrade admission in the process that would have to become a
normal runtime, and the normal runtime's module graph must not load beside the
upgrade server. A clean process start is the simplest boundary that keeps
admission, logger binding and module side effects in today's order.

`startUpgradeServer` also requests the ready exit itself when its assessment
finds no reason. A stale hint therefore cannot keep a process in upgrade
maintenance.

## Upgrade maintenance server

`createUpgradeApp.mjs` and `upgradeRuntime.mjs`, modelled on the restore pair.

- **Admission.** `acquireUpgradeMaintenanceAdmission` pins one session and takes
  `pg_try_advisory_lock` (exclusive) on the runtime maintenance key, which normal
  runtime takes shared. Refusal is `upgrade_maintenance_admission_unavailable`.
  Loss is reported once and fences the process through `onAdmissionLost`, as for
  normal admission. The lock lives until the process exits.
- **Assessment.** `assessUpgradeHold` is read-only (`BEGIN READ ONLY`, 5 s
  statement and 1 s lock limits, session destroyed). It reads the ledger and,
  when a program migration is packaged, the server version. P0-7 to P0-9 add
  their observable reasons here or to the coordinator state.
- **Routes.**
  - `GET /health`: 200 `{ status: 'maintenance', operatingMode: 'upgrade',
    workersActive: false }`, or 503 when the database does not answer. The image
    health check is `curl -f`, so the container stays healthy and is not
    restarted.
  - `GET /api/setup/status`: `{ setupRequired: false, operatingMode: 'upgrade',
    upgradeReasons }`.
  - `/api/auth`: only `POST login`, `POST refresh`, `POST logout` and `GET me`.
    Without a users table or an administrator, all four return 503
    `UPGRADE_SIGN_IN_UNAVAILABLE`.
  - Every other `/api` path: 503 `UPGRADE_MAINTENANCE_ACTIVE`.
  - The built client, with `/` redirected to `/upgrade` (the view is P0-6b).
- **Not started.** No scheduler, queue, Discord, webhooks, workers or normal
  routes. `setLoggerDb` is never called, so logs stay on stdout and files.
- **Settings.** Runtime settings are refreshed read-only; a fresh database keeps
  defaults.
- **Signals.** SIGTERM and SIGINT close the server and exit 0 (forced 1 after
  10 s). Process exit ends the admission session and its lock.

### Unauthenticated disclosure

`GET /api/setup/status` and the startup log give the reason ids, and nothing
else, without sign-in. No version string, file name, count or ledger detail is
exposed.

Justification:

- A held fresh database has no users table and no administrator, so a view that
  required sign-in could never explain the hold (P0-5, step 6).
- The ids are a closed set of fixed strings, and their copy is static and
  shipped in the client. They reveal that an update is held and the general
  cause, which `/health` already implies by reporting `maintenance`.
- Detail that is specific to the install, such as the reported server version or
  the first held file, stays behind sign-in in P0-6b's status route, and in the
  container log.

## Diagnostics

`SAFE_REASONS` includes all eight ids. A saved report whose last error is a hold
reason has kind `upgrade_held`, guidance made of the reason's copy plus "Nothing
from the held update on was applied. Do not replay migrations or edit migration
history.", and no issue request. A returned hold records no failure, so no
report is written for it.

## Limits

- **Selected deployment.** Wired by
  [P0-6c](uuidv7-selected-deployment-upgrade-design.md) on December 11, 2026,
  with this unit's exit codes, hints and upgrade runtime. Until then a hold there
  was `maintenance_failed`.
- **Auth against a held schema.** Sign-in runs the current release's auth code on
  the pre-contract schema. P0-7 to P0-9 must keep `users` and the session tables
  readable by that code until the contract applies.
- **Detection at start only.** The assessment runs once per process. A hold that
  clears while upgrade maintenance runs needs the coordinator (P0-6b) to call the
  ready request.

## Ownership

Source digests of the pinned files change. Analysis digests are unchanged, no
review id is added, and the new files need no entry. The outcome record lists
each file and whether its review text still holds.

## Not in this unit

`/api/upgrade/status`, the coordinator, the client router guard, the upgrade
view and its API module, and the browser tests (P0-6b).
