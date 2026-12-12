# Contract gate outcome

The migration runner now applies a gated file (class `contract` or `tighten`) only after it
checks, itself and right before the file runs, that the required domains are reconciled,
that a verified pre-contract backup or an attestation exists for exactly that file and
ledger, and that the saved gate record does not hold it. A failed attempt rolls back and
holds the upgrade instead of exiting the container: a `CF001` precondition failure re-opens
the domain's reconcile work and retries once it is verified again; any other failure is
retried after 1 and 2 minutes and then waits for an administrator's Retry. Administrators
see the apply step on the upgrade page and can cancel or retry it. No packaged migration is
gated, so nothing changes for the shipped set. See the
[design](uuidv7-contract-gate-design.md), the
[pre-contract restore design](uuidv7-pre-contract-restore-design.md) (design only, to be
built before the pilot contract release) and the
[program record](uuidv7-key-replacement-program-design.md).

## What shipped

| File | Change |
| --- | --- |
| `server/src/config/migrationClass.mjs` | `effectiveMigrationRequires`, `migrationReconcileDomains`, `readMigrationGates`, the precondition checks, prefix and `parseContractPreconditionMessage` |
| `server/src/services/contractGateRecord.mjs` | New: the `contract_gate` record, attempt cap and backoff, failure kinds, presentation, Cancel and Retry with revision compare-and-set |
| `server/src/services/contractGate.mjs` | New: `contractGateReasons`, `classifyContractFailure`, `createContractGate` (`admit`, `lockForApply`, `markApplied`, `recordFailure`), disk evidence reader |
| `server/src/config/migrations.mjs` | `contractGate` option, `readGates`, `applyGatedMigration`, `holdForContractGate`; `applyMigration` refuses a gated file without an admission |
| `server/src/services/uuidReconcile/status.mjs` | `reopenDomainReconcileWork` |
| `server/src/services/upgradeHoldAssessment.mjs` | Uses `readMigrationGates` and `contractGateReasons`; returns the record as `gate` |
| `server/src/services/databaseSchemaMaintenance.mjs` | A held result after the session was lost returns without postflight |
| `server/src/services/migrationDiagnostics.mjs` | A held result after a failed attempt is saved as failed |
| `server/src/services/upgradeCoordinator.mjs` | The `apply` step, `apply` status, `cancel_apply` and `retry_apply`, `applyActions` |
| `server/src/routes/upgrade.mjs`, `upgradeApplyActions.mjs` | The two apply routes and their body parser |
| `server/src/config/rateLimits.mjs` | `upgradeApplyActionLimiterConfig`, 10 a minute |
| `server/src/bootstrap/upgradeRuntime.mjs` | Passes the apply actions to the upgrade router |
| `scripts/migration-rules.mjs` | Precondition block required by effective requirements; `CF001` reserved for gated files; message grammar |
| `scripts/__tests__/fixtures/migrations/contract-precondition-*.sql` | New: the documented passing block and a failing one |
| `database/schema/reference-manifest.json` | `contractGateRecord.mjs` and `status.mjs` as writers of `schema_upgrade_work` columns |
| `client/src/api/upgradeApi.js` | `runUpgradeApplyAction` |
| `client/src/utils/upgradeApplyPresentation.js` | New: failure and check copy, the apply description, action messages |
| `client/src/components/system/UpgradeApplyPanel.vue` | New: state, failure, precondition line, error code, attempts, Cancel and Retry |
| `client/src/views/UpgradeMaintenance.vue`, `client/src/utils/upgradeMaintenancePresentation.js` | The "Applying the update" section; action labels and explanations |
| `docs/api/system.md`, `docs/migrations.md`, `RELEASE_NOTES.md` | The `apply` object and routes; operator notes |

No migration, no `current.sql` change, no packaged gated file.

## Decisions recorded

- **One requirements reading.** A contract file requires `reconcile:<its domain>` and `dump`
  whatever its header lists; the runner, the assessment and the lint read this through
  `effectiveMigrationRequires`.
- **The lint keys the precondition block on reconciled data.** Every contract file needs the
  block, and so does a `tighten` file that requires a reconcile domain, because only `CF001`
  lets a failed final check re-open the reconcile work instead of counting an attempt.
- **Persistent attempt cap.** The ready exit re-runs maintenance once per supervisor start,
  and Docker restarts the container; without a saved count a failing file would loop. Three
  attempts per record, with 60 s and 120 s waits by the database clock, then Retry.
- **A precondition failure waits for reconciliation, not for time.** It neither backs off
  nor is capped while the reconciler can still fix the data; it counts as an attempt, so a
  file that keeps finding rows still stops after three.
- **The attempt is counted before the file runs** and committed, so a killed process still
  counts. A `running` record seen by upgrade maintenance (which holds lock 2024
  exclusively) is an interrupted attempt.
- **Cancel means "do not apply automatically"** and is offered only while the update waits;
  it cannot stop an attempt already inside its transaction, but a Cancel that commits first
  makes that attempt stop at `lockForApply`.
- **Gate evaluation failures exit.** A missing work table is a packaging defect, and an
  admit transaction that cannot run is reported as a failed migration (exit 1), so the gate
  never fails open.
- **A lost maintenance session returns held.** `transaction_timeout` terminates the session;
  postflight on it would turn a held result into an exit.
- **No integration coverage for the selected deployment.** Its re-run goes through
  `runDatabaseSchemaMaintenance` with the default gate, covered by unit tests only.

## Tests

| Suite | Covers |
| --- | --- |
| `contractGate.test.mjs` | Effective requirements, no shipped gated file, message grammar, failure mapping, record holds and backoff, interrupted attempts, action availability, apply status, the reasons matrix, `admit` (met, defaults, stale, ledger changed, attestation valid or old or unparseable or for another contract or row incomplete, row alone not evidence, pause, record holds, tighten, table missing), `lockForApply`, `markApplied`, `recordFailure` with reconcile re-open |
| `migrations.test.mjs` | The runner: held outcome and thrown form, admitted file, `CF001`, other failures, unsaved failure, Cancel race, admit error, ungated failure, gated `applyMigration` refused, the packaged set never reaches the gate |
| `uuidReconcileStatus.test.mjs` | Contract defaults in the assessment, the gate record's hold, `reopenDomainReconcileWork` |
| `databaseSchemaMaintenance.test.mjs`, `migrationDiagnostics.test.mjs` | Held after a lost session; a held failure saved as failed, a hold alone saves nothing |
| `upgradeCoordinator.test.mjs`, `upgradeMaintenancePlumbing.test.mjs` | Status shape, apply step and actions, Cancel and Retry outcomes and logging, refused when ready or stopped |
| `upgradeApplyRoutes.test.mjs` | Bodies, answers, authentication, API keys, sign-in gate, limiter, CSRF |
| `upgradeMaintenanceCopy.test.mjs` | Client failure and check copy cover exactly the server's kinds and checks |
| `scripts/__tests__/check-migrations.test.mjs` | Block required by effective requirements (contract and `tighten`), reserved code, grammar, both fixtures |
| `integration/contract-gate.test.mjs` | PostgreSQL 18 throwaway database with test-only files: held until reconciled, then backed up, then applied with the file after it; a racing writer raises `CF001` and re-opens the domain; statement timeout with saved diagnostic, cap, Retry and Cancel compare-and-set; lock timeout; stale backup; ledger changed; ungated failure exits; maintenance-session `transaction_timeout` counted as interrupted |
| Client `UpgradeMaintenance.test.js`, `upgradeApplyPresentation.test.js`, `upgradeApi.test.js` | The apply section, buttons and messages, copy, API bodies |

The integration suite runs on Windows and Linux (it needs no bind mount or tool binaries).

## Notes for later units

- **Rehearsal harness (P0-11):** `createMigrationRunner({ contractGate })` accepts any gate;
  `createContractGate({ registry, readEvidence, now, backoffMs })` takes the test registry,
  an evidence reader (the integration test's memory storage), the evidence clock and short
  waits. `schemaReleaseReplay.mjs` and `libraryProfileUpgradeRehearsal.mjs` use the default
  gate, so replaying onto an older ledger past a gated file holds unless the harness
  supplies evidence.
- **Readiness card and drill (P0-12):** the card can call `contractGateReasons` with the
  same inputs to say whether the next gated file would be admitted. On the selected
  deployment the maintenance child cannot read the 0700 backup directory, so the backup
  path depends on a layout that gives the application identity that folder; the
  attestation path works through the row. The CI drill should cover held, `CF001`, Retry
  and the restore described in the restore design.
- **Pilot contract file:** write the precondition block from the fixture, one check per
  manifest reference, orphans only where the reference does not survive target deletion.
- **Manifest gap:** `preContractDump/workRow.mjs` is not listed as a `schema_upgrade_work`
  writer in the reference manifest (from the backup unit).
