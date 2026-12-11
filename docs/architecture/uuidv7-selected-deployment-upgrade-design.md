# Selected deployment upgrade maintenance

December 11, 2026. Unit P0-6c of the
[UUIDv7 key replacement program](uuidv7-key-replacement-program-design.md).
[P0-6a](uuidv7-upgrade-maintenance-plumbing-design.md) carried a held schema
update into upgrade maintenance on every start path except the selected
deployment, where a hold still ended as `maintenance_failed`. This unit wires
that path with P0-6a's contract, unchanged. The P0-6b
[coordinator, status route and page](uuidv7-upgrade-maintenance-view-design.md)
come with it, because the upgrade server is started the same way. No schema
change, no migration file, no new exit code, handoff value, route or page.

## Settled scope

- The selected deployment and the compatible image behave the same for the
  operator: health 200 `maintenance`, the upgrade page, normal features off.
- The P0-6a contract is reused: exits 77 and 79, the `supervised-held-v1` and
  `supervised-held-final-v1` hints, `createUpgradeRerunRequest`, the upgrade
  runtime and the shared supervisor.
- Only a held outcome enters upgrade maintenance. Every other maintenance
  result keeps today's selected behaviour.
- Restore takes precedence. `CLASSIFARR_RUNTIME_MODE=upgrade` set by hand stays
  rejected.
- One maintenance re-run per supervisor start. A second hold stays in upgrade
  maintenance; a second ready exit ends the deployment with
  `upgrade_rerun_exhausted`.

## How the selected path is composed

The selected deployment is not activated in the shipped image. The Dockerfile
and `docker-entrypoint.sh` start the compatible supervisor. Only the embedded
isolation drill (`identityStartupWorker.mjs` and
`selectedDeploymentLifecycleProbe.mjs`) calls the selected composition, in a
disposable container built from the production image target. This unit makes
the component ready for upgrade maintenance before any production dispatch.

| Layer | Module | Role |
| --- | --- | --- |
| Trusted root caller | Drill worker or probe | Holds the migration journal lease for the whole run |
| Lifecycle | `selectedDeploymentLifecycle.mjs` | Compiles the saved environment, checks the separated accounts and umask, composes the children |
| Startup | `embeddedSelectedStartup.mjs` | Verified selection inside `adopt`, then the shared supervisor |
| Supervisor | `embeddedSupervisor.mjs` | The same module as the compatible image |
| Maintenance child | `embeddedSelectedMaintenance.mjs` → `su-exec` database identity → `runSelectedMaintenance.mjs` | Exact environment check, then `runSchemaMaintenanceCommand` |
| Application child | `embeddedSelectedApplication.mjs` → `su-exec` application identity → `runSelectedApplication.mjs` | Exact environment check and key pin, then `startApplication` with `CLASSIFARR_SCHEMA_MAINTENANCE=external` as `cf_runtime` |
| Restore HTTP child | `embeddedSelectedRestoreHttp.mjs` | Restricted restore interface; no schema maintenance |

`selectedRuntimeComposition` builds the same children for the drill's
identity-startup worker.

## What was missing

1. **Maintenance already exits 77.** P0-6a changed
   `runDatabaseSchemaMaintenance.mjs` to return 77 for a held result. The
   selected worker returns the command's code unchanged, the output observer
   keeps it unless output overflowed or a stream failed, and the launcher
   reports only exit 78. No code change is needed, and only typed schema
   refusal still maps to 78. Tests now pin the held code at each step.
2. **No upgrade child.** The shared supervisor treats 77 as held only when it is
   given `startUpgradeApplication`. The selected startup never passed one, so 77
   was `maintenance_failed`.
3. **The application child refused the hint.** `readEmbeddedSchemaHandoff`
   accepted every hint only in startup schema mode, and the selected
   application's environment check refuses any extra key.

## Changes

| File | Change |
| --- | --- |
| `server/src/config/embeddedSchemaHandoff.mjs` | The held hints are also accepted in external schema mode; `supervised-v1` stays startup-only |
| `server/src/bootstrap/embeddedSelectedApplication.mjs` | `upgradeMaintenance: 'rerun' \| 'final'` adds the held hint to the exact environment; the boundary admits that one key with one of its two values |
| `server/src/bootstrap/embeddedSelectedStartup.mjs` | Accepts and forwards `startUpgradeApplication`; refused with restore HTTP or one-shot restore |
| `server/src/bootstrap/selectedDeploymentLifecycle.mjs` | Normal mode composes the upgrade child: the normal launcher with the same identity and settings |
| `server/src/bootstrap/embeddedSelectedRuntimeComposition.mjs` | The same for the drill's composition; restore has none |
| `server/src/scripts/embeddedIsolationDrill/selectedDeploymentLifecycleProbe.mjs` | A fourth scenario: a held first maintenance, the real upgrade child, the re-run and a normal start |

`startApplication.mjs`, `upgradeRuntime.mjs`, `upgradeMaintenanceContract.mjs`,
the supervisor, the maintenance launcher and both worker entries are unchanged.

## Exit and handoff contract

| Step | Compatible image | Selected deployment |
| --- | --- | --- |
| Held maintenance | Child exits 77 | Child exits 77 |
| Upgrade child | `startEmbeddedApplication({ upgradeMaintenance })` | `startSelectedApplication({ upgradeMaintenance })` |
| Hint | `supervised-held-v1`, then `supervised-held-final-v1` | Same values |
| Upgrade start | `startApplication` held branch, `rerun: 'supervisor'` or `'restart'` | Same branch and values |
| Ready | `createUpgradeRerunRequest` exits 79 | Same |
| Re-run | The supervisor runs maintenance once more | Same supervisor; inside the same selection lease and adoption, with no new journal read, verification or database start |

### Why exact reuse works

The selected application already runs `startApplication`. Its held branch comes
before readiness, Ollama routing, normal admission and the normal runtime
import, so the schema mode is never consulted on that branch. The assessment
receives `schemaEnvironment: {}`, as on the compatible image, and uses the
packaged migration directory. The only architectural difference is that the
selected application runs in external schema mode, and that difference is
confined to the hint reader.

### Hint reader

- `supervised-v1` stays startup-only. It means "maintenance completed, verify
  the ledger" and selects supervised readiness, which external mode must not
  run.
- `supervised-held-v1` and `supervised-held-final-v1` are accepted in startup or
  external schema mode, in normal operating mode only. Restore mode still
  refuses them.
- Exposure. A hint set by hand on a separately managed external deployment now
  routes to the upgrade server. That matches what P0-6a accepted for startup
  mode: the hint only selects the route, and the server's own assessment
  decides. With nothing held it exits 79 at once. The compatible entrypoint
  (`embedded_schema_handoff_unsupported`) and the selected deployment compiler
  (`selected_deployment_setting_unreviewed`) both refuse the variable in saved
  settings.

### Application boundary

`assertSelectedApplicationBoundary` still requires the exact constructed
environment. The held hint is the only optional key, with exactly
`supervised-held-v1` or `supervised-held-final-v1`. `supervised-v1`, any other
value and any other extra key are refused before the database or service
modules load.

## Identity and admission

The upgrade child runs under the separate application OS identity and the
`cf_runtime` peer role, like the normal application. It needs:

- `pg_try_advisory_lock` on the runtime maintenance key. Advisory locks need no
  privilege, and normal admission already takes the shared form of the same
  key.
- Reads of the migration ledger and server version, then `users` and settings.
  The normal application already makes all of these reads.

While the upgrade child holds the lock exclusively, the maintenance child would
defer. The supervisor starts the re-run only after the upgrade child has exited
and been joined, and process exit ends its admission session.

## Restore precedence

- Restore HTTP composes no schema maintenance and no upgrade child.
  `runSelectedEmbeddedStartup` refuses `startUpgradeApplication` beside
  `restoreHttp` or `maintenanceOnly`, before any selection effect.
- `startApplication` still refuses a held hint outside normal operating mode.

## Operator view

Unchanged from P0-6a and P0-6b: health 200 `maintenance`, setup status with the
reason ids, the sign-in subset, the 503 fence, the upgrade page and the 30 s
coordinator. The page's "what happens next" copy follows the `rerun` value,
which the hint selects exactly as on the compatible image.

## Tests

- Unit `embeddedSelectedStartupUpgrade.test.mjs`, mirroring P0-6a's
  `embeddedSupervisorUpgrade.test.mjs` through the selected startup, plus the
  selected composition, launch, boundary and maintenance exit.
- Integration `selected-upgrade-maintenance.test.mjs` on a disposable
  `template0` database. The real lifecycle, launchers, worker entries, schema
  command, `startApplication`, upgrade server and coordinator run, and a
  fixture runner holds the update. Only `su-exec`, the child Node processes and
  the embedded PostgreSQL are simulated. Each child runs its real entry in the
  test process with its own sessions, which end when it exits.
- Drill. The lifecycle probe gains a held scenario on the real image. The first
  maintenance reports 77 without running. The real upgrade child finds nothing
  holding the update on PostgreSQL 18 and exits 79. Real maintenance then runs
  and normal HTTP becomes healthy.

## Limits

- **Not activated.** The selected deployment still has no production
  dispatcher. This unit does not change that.
- **Drill not run here.** Building images was out of scope for this unit, so the
  drill's held scenario was added but not run. It must pass before the selected
  deployment is activated.
- **No served hold in the drill.** None of the eight reasons occurs on the
  drill's PostgreSQL 18 before P0-7, so the drill's upgrade child exits ready
  without serving HTTP. The integration suite covers the served hold.

## Ownership

Source digests of six pinned files change. Analysis digests are unchanged, no
review id is added and no entry is added. The outcome lists each file and
whether its review text still holds.
