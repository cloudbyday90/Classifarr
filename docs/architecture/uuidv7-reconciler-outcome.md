# Upgrade work state and reconciler outcome

Classifarr now saves the state of upgrade preparation work in
`schema_upgrade_work` and has a bounded background reconciler that fills and
verifies the `uid` columns a later expand file adds. The normal runtime runs it
every 30 seconds through the scheduler. Upgrade maintenance runs the same batch
function before each hold check, and holds a gated update with
`reconcile_incomplete` or `reconcile_paused`. Administrators can pause and
resume each item in both modes. The registry is empty, so nothing runs against
a table yet. See the [design](uuidv7-reconciler-design.md) and the
[program record](uuidv7-key-replacement-program-design.md).

## What shipped

| File | Change |
| --- | --- |
| `database/migrations/20261222_120100_add_schema_upgrade_work.sql` | New, `class=additive`: the work table, its checks and comments |
| `database/schema/current.sql` | Regenerated in a throwaway PostgreSQL 18 container |
| `database/schema/reference-manifest.json` | Snapshot migration; five counters as non-reference integers; `reason_id` symbolic; `resume_after` opaque JSON |
| `server/src/services/uuidReconcile/registry.mjs` | New: enrolment validation, identifier quoting, empty production registry |
| `server/src/services/uuidReconcile/batch.mjs` | New: one fenced, bounded batch; fill, verify, sweeps; failure accounting |
| `server/src/services/uuidReconcile/worker.mjs` | New: one bounded tick, error reasons, the upgrade driver |
| `server/src/services/uuidReconcile/status.mjs` | New: work list, reconcile step, domain state, action parsing, pause and resume |
| `server/src/services/uuidReconcileScheduler.mjs` | New: the 30 s scheduler task |
| `server/src/services/scheduler.mjs` | Registers the task; `resetState` stops the worker |
| `server/src/config/database.mjs` | Advisory lock `UUID_RECONCILE: 2030` |
| `server/src/config/upgradeMaintenanceContract.mjs` | Hold reason `reconcile_paused` and its copy |
| `server/src/services/upgradeHoldAssessment.mjs` | Reads saved work when the next pending file is gated and requires `reconcile:<domain>` |
| `server/src/services/upgradeCoordinator.mjs` | Runs a reconciler tick, then reads work, then assesses; reconcile step, work list, pause and resume |
| `server/src/routes/upgrade.mjs`, `upgradeWorkActions.mjs` | `POST /api/upgrade/work/pause` and `/resume`; shared administrator guard and action handler |
| `server/src/routes/systemRouteUpgradeWork.mjs`, `systemRouteShared.mjs` | `GET /api/system/upgrade-work`, `POST .../pause` and `.../resume` |
| `server/src/bootstrap/upgradeRuntime.mjs` | Passes the coordinator's actions to the upgrade router |
| `server/src/config/rateLimits.mjs` | `upgradeWorkActionLimiterConfig`, 10 a minute |
| `client/src/api/systemHealthApi.js`, `client/src/api/upgradeApi.js` | Work read, pause and resume in both modes |
| `client/src/utils/upgradeWorkPresentation.js` | New: labels, status, reason copy, action errors |
| `client/src/components/system/UpgradeWorkList.vue`, `UpgradePreparationCard.vue` | New: the item list and the System card |
| `client/src/views/System.vue`, `UpgradeMaintenance.vue` | The card; the "Preparing existing records" section |
| `client/src/composables/useCommandCenterData.js` | One alert while any item has failed |
| `client/src/utils/upgradeMaintenancePresentation.js` | `reconcile_paused` copy |
| `docs/api/system.md` | The new routes, the work reasons, the extended upgrade status |

## Decisions recorded

- **Ceiling as a typed column.** `backfill_ceiling` is required exactly for
  `key_backfill` by a check constraint, and only the expand file writes it. A
  key backfill without its row reports `backfill_ceiling_missing` instead of
  inventing a ceiling.
- **Position in the database.** Batch SQL reads ceiling and position from the
  locked work row, so no timestamp is truncated in JavaScript.
- **Revision and last fill.** `revision` gives actions a compare-and-set.
  `last_fill_at` lets the table refuse `complete` unless verification started
  after the last fill.
- **Late rows.** Verification reopens a new sweep from the start; own-uid
  sweeps after the first number from 2^31.
- **References wait for their target.** A reference does not walk while an
  enrolled backfill of its target is still filling, paused or failed.
- **Pause has its own hold reason.** `reconcile_paused` joins the closed set, so
  a paused domain says why it is held.
- **No work for an empty registry.** The scheduler task has no lock key and
  returns before touching the database; the upgrade driver does the same.
- **Exclusive fence in upgrade maintenance.** The process already holds lock
  2024 exclusively, and every path in passed the restore gate.
- **Fail closed.** A gate naming a domain with no enrolments never passes; a
  test requires every packaged gate to name an enrolled domain.
- **Not yet user-visible.** The card, page section and alert appear only once
  work exists, so `RELEASE_NOTES.md` and the operator guides are unchanged.

## UI copy

| Place | Copy |
| --- | --- |
| System card heading | Upgrade preparation |
| System card text | Classifarr prepares existing records in small batches in the background, so a later update can apply without a long wait. A paused item holds that update until it is resumed. |
| Upgrade page section | Preparing existing records: "Classifarr prepares existing records in small batches. A paused item holds the update until it is resumed." |
| Item labels | New record keys for `<table>`; Links from `<table>.<column>` |
| Item progress | `<done> of <total> records checked`; `<n> records link to a missing record` |
| Statuses | Not started, Running, Paused, Done, Failed, Cancelled |
| Buttons | Pause, Resume (labelled with the item) |
| After an action | Paused. / Paused. The update stays held until this is resumed. / Resumed. Classifarr continues on its next run. / Resumed. / Nothing changed: the work was already in that state. |
| Refused action | This work changed since it was shown. The list is refreshed; try again if it still applies. / This work no longer exists. The list is refreshed. / Administrator access is required to change upgrade preparation. / Too many changes in a short time. Wait a minute and try again. / The change could not be saved. Try again. |
| Command Center alert | Upgrade preparation has stopped on an error. A later update stays held until it completes. (View System) |
| Hold reason `reconcile_paused` | An administrator paused the preparation of existing records. The update stays held until an administrator resumes it. |

Work reason copy:

| Reason | Copy |
| --- | --- |
| `database_busy` | The database was busy, so the last batch was rolled back. Classifarr tries again automatically. |
| `batch_timeout` | The last batch took too long and was rolled back. Classifarr tries again automatically. |
| `database_unavailable` | The database connection was lost during the last batch. Classifarr tries again automatically. |
| `uid_conflict` | The last batch produced a duplicate key and was rolled back. Classifarr tries again automatically. |
| `batch_failed` | The last batch did not complete and was rolled back. Classifarr tries again automatically. |
| `backfill_ceiling_missing` | This work was not set up by its database update. Applying that update again sets it up. |
| `unresolved_references` | Some records link to records that no longer exist. The update stays held until they are resolved. |
| `paused_by_administrator` | An administrator paused this work. |

## Spec corrections

- **No `FOR UPDATE SKIP LOCKED` for `fill_own_uid`.** Skipping locked rows
  breaks the dense ordinal. Batches lock in (millisecond, legacy id) order and
  carry the ordinal from the saved position.
- **The ceiling had no field.** The spec's table had no place for the expand
  file's ceiling; `backfill_ceiling` adds it.
- **No revision or last fill time.** Replay-safe actions and "verified after
  the last fill" each needed a column.
- **The first program migration.** The constructor file is the first program
  migration; this file is the second.
- **Registry shape.** Enrolments also need `domain`, `createdAt` and
  `survivesTargetDeletion`.
- **The assessment needed the work.** The spec named `reconcile_incomplete`
  without saying how the assessment reads it; it now reads saved work inside
  its read-only transaction, only when the next pending file is gated and requires it.
- **Closed reason set.** `reconcile_paused` was added for a saved pause.

## Ownership

- New migration: `explicit_schema_maintenance_boundary`, like the constructor.
- `database/schema/current.sql` (review `evaluation_workload_controls`) and
  `server/src/config/database.mjs` (`comparison_scoped_database_query`): source
  digests refreshed; analysis digests unchanged.
- `server/src/services/uuidReconcile/batch.mjs`: new entry under
  `shared_writer_debt`. Its relation names come from the registry, so the
  inventory sees `UPDATE:__dynamic__`. The reconciler takes no ingestion
  ownership, so the unresolved shared-writer classification is the honest one.
  Enrolling a table changes data in `registry.mjs`, not this file's analysis;
  each enrolment needs its own review against the protected relations.
- No new review id; the review count stays at 100.

## Verification

Run on Windows with Node 24.18.1 on December 11, 2026.

- New server unit suites: `uuidReconcileRegistry` (23), `uuidReconcileBatch`
  (26), `uuidReconcileWorker` (29), `uuidReconcileStatus` (36),
  `upgradeWorkRoutes` (22). Changed: `upgradeCoordinator` (16),
  `upgradeRuntime` (13), `referenceManifestFile`, `upgradeMaintenancePlumbing`.
- Targeted unit set with `policyProductLanguageSurfaceScan`, `codeHealth`,
  `inventoryOwnershipGate`, scheduler and manifest suites: 31 suites, 39,559
  tests passed.
- Full server unit suite: 1,989 suites; 66,364 tests passed, one skipped. The
  only failure is the known `node24SecurityRuntime` "DNS rejects embedded NUL
  input" case.
- Integration `uuid-reconcile` (10): one-statement ordinals and clamps over
  bounded batches; reference copy with NULL sources; a concurrent writer's rows
  ahead of and behind the position; a deleted target blocking, then completing
  when the reference survives deletion; pause across a restart with stale and
  repeated requests; lock session loss mid-batch rolling back; fifth failure;
  runtime lock and restore gate deferral; the upgrade coordinator driving
  batches until the hold clears; every statement as a restricted runtime role.
- Integration `selected-upgrade-maintenance`, `upgrade-maintenance-plumbing`,
  `backfill-uuidv7-constructor`, `migration-runner-rules`, `migration-system`
  and `reference-manifest`: 6 suites, 71 tests passed.
- `npm run test:local:schema-release-replay`: 123 files replayed onto the
  pinned release schema, 345 in total, catalog match.
- Snapshot drift: the new `current.sql` loaded fresh into a throwaway
  PostgreSQL 18 container and dumped again through `DUMP_CONTAINER`: up to
  date.
- Client: full suite 499 files and 7,941 tests passed. New:
  `UpgradePreparationCard.test.js` (5), `utils/upgradeWorkPresentation.test.js`
  (8); `UpgradeMaintenance.test.js` +4, `api/upgradeApi.test.js` +1,
  `api/systemHealthApi.test.js` +1, `composables/useCommandCenterData.test.js`
  +1, and the Command Center suites' API stubs. Client lint, type check and
  build passed.
- Server lint, type check, both knip runs, `lint:docs`,
  `inventory:ownership:check`, `check-copyright`, `migration:check`,
  `test:tooling:migrations` (14) and `git diff --check` passed.
