# Selected deployment upgrade maintenance outcome

A held schema update on the selected deployment now starts upgrade maintenance
instead of failing as `maintenance_failed`. The selected maintenance child
already exited 77; the selected startup now gives the shared supervisor an
upgrade child. That child is the selected application, launched with P0-6a's
held hint. When the hold clears it exits 79, maintenance runs once more inside
the same selection lease, and the application starts normally. The exit codes,
hints, upgrade runtime, coordinator, status route and page are P0-6a's and
P0-6b's, unchanged. See the [design](uuidv7-selected-deployment-upgrade-design.md)
and the [program record](uuidv7-key-replacement-program-design.md).

## What shipped

| File | Change |
| --- | --- |
| `server/src/config/embeddedSchemaHandoff.mjs` | Held hints also accepted in external schema mode; `supervised-v1` stays startup-only |
| `server/src/bootstrap/embeddedSelectedApplication.mjs` | `upgradeMaintenance: 'rerun' \| 'final'` launch; the exact-environment boundary admits only the held hint, with its two values |
| `server/src/bootstrap/embeddedSelectedStartup.mjs` | Forwards `startUpgradeApplication`; refused with restore HTTP or one-shot restore |
| `server/src/bootstrap/selectedDeploymentLifecycle.mjs` | Normal mode composes the upgrade child under the application identity and settings |
| `server/src/bootstrap/embeddedSelectedRuntimeComposition.mjs` | The same for the drill composition |
| `server/src/scripts/embeddedIsolationDrill/selectedDeploymentLifecycleProbe.mjs` | Held scenario: synthetic 77, real upgrade child, re-run, normal HTTP |

## Decisions recorded

- **Exact reuse.** No selected-only exit code, hint or upgrade runtime. The
  selected application already runs `startApplication`, whose held branch
  comes before readiness, routing and normal admission, so the external schema
  mode is never consulted there.
- **Reader widened for held hints only.** `supervised-v1` selects supervised
  readiness and stays startup-only. A hand-set held hint on a separately managed
  external deployment routes to the upgrade server, whose own assessment exits
  79 when nothing holds. This is the exposure P0-6a accepted for startup mode,
  and saved settings still cannot carry the variable on either embedded path.
- **One optional key at the boundary.** The selected application still requires
  its exact constructed environment, plus at most the held hint with one of its
  two values.
- **Re-run inside the lease.** The re-run uses the same selection and adoption:
  no second journal read, verification or database start.
- **No maintenance change.** The selected maintenance child returned 77 since
  P0-6a. Its launcher, worker and the 78 rule are unchanged and now tested for 77.

## Spec corrections

- **Selected maintenance needed no code change.** The spec expected a held
  result to be mapped there. P0-6a's change to
  `runDatabaseSchemaMaintenance.mjs` already reached the selected worker, which
  returns the command's code unchanged.
- **The selected deployment is not activated.** No shipped entrypoint runs it.
  Only the embedded isolation drill does, so "identical behaviour" is
  established for the component, ahead of any production dispatcher.
- **The drill could not be run.** Building images was outside this unit. The
  held scenario is in the probe and must pass on the next drill run. On the
  drill's PostgreSQL 18 nothing produces a reason before P0-7, so its upgrade
  child exits ready without serving.

## Ownership

Source digests only. Analysis digests are unchanged, no review id or entry was
added, and the reviews list stays at its cap. The new test files need no entry.

| File | Review | Source digest |
| --- | --- | --- |
| `server/src/bootstrap/selectedDeploymentLifecycle.mjs` | `selected_deployment_lifecycle` | `c1b4e13f…` → `ca60e4927e014e1aa1385b78dc79f1d72a897e455eadba2fb6e1b87376202969` |
| `server/src/bootstrap/embeddedSelectedStartup.mjs` | `selected_deployment_lifecycle` | `5ce35625…` → `adeeed13e8f7e9b60a9fc124ccacb937d1008fa88249381cc4908b33bb09d37b` |
| `server/src/bootstrap/embeddedSelectedApplication.mjs` | `selected_runtime_configuration` | `3aa8ad13…` → `db4a909fe7fde472eaebd2b7af28d5fc984ad5e26714b2a730cb0b24b34b2dc5` |
| `server/src/bootstrap/embeddedSelectedRuntimeComposition.mjs` | `selected_runtime_configuration` | `94908c7b…` → `a27e9286823a28abe37fa95ec83c53817f48288f9c068e124aaea36bcd52f101` |
| `server/src/config/embeddedSchemaHandoff.mjs` | `supervised_schema_maintenance` | `6754256d…` → `7dc5b7412cdc75fb72a270f4fcb9d60cb5984c482e01400834fd462d29a1536c` |
| `server/src/scripts/embeddedIsolationDrill/selectedDeploymentLifecycleProbe.mjs` | `offline_migration_source` | `fa03104a…` → `1a9f1a448b92d1ee9ca26c0e3fb1e8496dd41088f7ea2c917f1d36350ef86734` |

Review text against the change:

- `selected_deployment_lifecycle` says normal mode runs schema first, restore
  HTTP starts no schema maintenance or normal workers, and the shared supervisor
  joins children without write replay. All still hold: schema still runs first,
  the upgrade child starts no normal workers, and restore HTTP composes neither
  maintenance nor an upgrade child. The one bounded re-run is P0-6a's recorded
  exception. The text is narrower than the behaviour and should mention the
  held upgrade child when the reviews are next revised.
- `selected_runtime_configuration` says the application environment is explicit
  while OS/SQL identity, executable and schema authority stay fixed. It holds.
  The one added key is a fixed routing hint with two exact values. Identity,
  executable, `cf_runtime` and external schema authority are unchanged, and the
  hint grants no schema authority.
- `supervised_schema_maintenance` says saved internal hints are rejected and
  external mode keeps its restricted-authority checks. Both hold. Saved hints
  are still rejected, and every normal start in external mode still passes
  those checks. The held branch never starts the normal runtime. A sentence on
  held hints in external mode is worth adding at the next revision.
- `offline_migration_source` still holds: the probe adds a synthetic exit code
  and real children, with no source mutation or production activation.
- `selected_maintenance_handoff` (files unchanged) still holds: only typed
  schema refusal maps to 78, and 77 passes through unchanged.

## Verification

Run on Windows with Node 24.18.1 on December 11, 2026. Integration tests used
the repository's Testcontainers PostgreSQL 18.

- New unit suite `embeddedSelectedStartupUpgrade.test.mjs` (42 tests):
  held starts the upgrade child inside the selection lease; ready leads to one
  re-run in the same selection and a normal start, in event order; a second
  hold is final and a second ready fails with `upgrade_rerun_exhausted`; exits
  1, 75, 78 and 79 unchanged; held without the upgrade composition still fails;
  a signalled child is never held; failed re-run, stop during re-run, ready
  racing a stop, failing upgrade child; invalid compositions before selection;
  lifecycle and runtime composition for normal and restore; launch environment
  and refused values; the boundary admits only the held hint; the launched
  environment reaches upgrade maintenance through `startApplication` with
  `supervisor` and `restart`; the held code from the selected worker, the
  launcher and across the launcher into the selected startup.
- Changed: `embeddedSupervisorUpgrade.test.mjs` (hint reader in external mode),
  `selectedMaintenance.test.mjs` (exit 77 preserved).
- Integration `selected-upgrade-maintenance` (2): held maintenance serves
  health 200 `maintenance`, the reason ids and the fence with the ledger at the
  legacy file; the hold clears, the coordinator exits 79, maintenance applies
  the held file once, and the normal start sees the full ledger. A second hold
  starts the final upgrade child (`restart`), whose ready exit ends the
  deployment with `upgrade_rerun_exhausted`, with the ledger unchanged.
- A mutation check confirmed the integration suite depends on the change: with
  the hint reader refusing external schema mode again, both cases fail.
- Integration `upgrade-maintenance-plumbing` (9) still passes; 11 tests across
  both suites.
- Targeted unit set (`embeddedSelected*`, `embeddedSupervisor*`,
  `startApplication*`, `upgrade*`, `runtimeAdmission`, restore and selected
  suites, `policyProductLanguageSurfaceScan`, `codeHealth`,
  `inventoryOwnershipGate`): 66 suites and 40,282 tests. Every failure was in
  files another unit had in progress in the same worktree, none in this unit's
  files.
- Full server unit suite: 1,984 suites; 66,140 tests passed, one skipped. The
  known `node24SecurityRuntime` "DNS rejects embedded NUL input" case failed,
  and so did the ownership gate, on the other unit's unrefreshed entries.
- Server lint, type check and `lint:knip:production`, `lint:docs`,
  `check-copyright`, `migration:check` and `git diff --check`, including the
  new files, passed. `lint:knip` and `inventory:ownership:check` reported only
  the other unit's in-progress files. This unit's six entries pass with
  unchanged analysis digests.
- The drill's held scenario was not run (no image build).

## Later: pre-update backup and restore

Added with the [pre-update backup restore](uuidv7-pre-contract-restore-outcome.md) on
December 13, 2026:

- The application layout provisions `/app/data/schema-upgrade-backups` (0700, owned by
  the application identity) beside `config`, `secrets`, `logs` and `backups`, and the
  selected configuration's reviewed `SCHEMA_UPGRADE_BACKUP_DIR` points there. Upgrade
  maintenance therefore takes, verifies and keeps pre-update backups in the selected
  deployment, as in the compatible image.
- **Known limit:** the selected deployment cannot restore such a backup from the web
  interface. The System card and the upgrade page show the fixed reason
  `schema_maintenance_external` (normal mode) or `role_cannot_replace_database`
  (`cf_runtime` is not a superuser, and the restore recreates schema `public` with its
  extensions). A request saved in normal mode would also never reach upgrade
  maintenance, because the separate maintenance child does not read it.
- **Follow-up:** a restore child under the database owner identity, inside the
  selection lease, that reads the 0700 folder through a handed-over descriptor and runs
  the same verified, one-transaction replay; the normal runtime's request then needs a
  route into that child. Until then the database administrator restores the kept
  backup with the PostgreSQL tools.
