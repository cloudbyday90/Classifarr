# Pre-contract dump outcome

Before a gated migration that declares `requires=dump` is applied, upgrade maintenance
now takes a full database dump on its own, verifies it, writes a manifest last, and
holds the update until a verified dump for exactly that file and ledger, made in the
last 60 minutes, exists. Administrators see the progress on the upgrade page and can
cancel, retry, delete the oldest kept backup, or, where Classifarr cannot run the
tools, confirm a backup taken by other means. No packaged migration declares
`requires=dump` yet, so nothing runs in this release. See the
[design](uuidv7-pre-contract-dump-design.md) and the
[program record](uuidv7-key-replacement-program-design.md).

## What shipped

| File | Change |
| --- | --- |
| `server/src/services/postgresToolChild.mjs` | New: the repair backup's bounded tool child, extracted; additive `requireOutput`, `classifyStderr`, `failure` and `spawnCode` |
| `server/src/services/ingestionRepairBackup.mjs` | Uses and re-exports the extracted child as `runRepairBackupChild` |
| `server/src/services/preContractDump/reasons.mjs` | New: the closed backup reasons, retry budget and backoff, hold mapping |
| `server/src/services/preContractDump/storage.mjs` | New: the private backup directory, name grammar, atomic JSON, free space |
| `server/src/services/preContractDump/manifest.mjs` | New: manifest and attestation schemas, ledger digest, `isDumpValidForContract`, `isAttestationValidForContract`, `readPreContractEvidence` |
| `server/src/services/preContractDump/diskAdmission.mjs` | New: space needed and the time bound |
| `server/src/services/preContractDump/retention.mjs` | New: keep two, soak 14 days, the administrator's oldest |
| `server/src/services/preContractDump/readiness.mjs` | New: tool probe, connection check, catalog read, combined readiness |
| `server/src/services/preContractDump/dump.mjs`, `verify.mjs`, `job.mjs` | New: `pg_dump` to a partial file, verification, one verified dump with the manifest last |
| `server/src/services/preContractDump/workRow.mjs` | New: the `pre_contract_dump` row, compare-and-set changes, progress, soak read |
| `server/src/services/preContractDump/attestation.mjs` | New: the typed confirmation and the attestation saved in the row |
| `server/src/services/preContractDump/driver.mjs` | New: the automatic backup, actions, steps and status |
| `server/src/config/upgradeMaintenanceContract.mjs` | Six hold reasons and their copy |
| `server/src/services/upgradeHoldAssessment.mjs` | Backup target, row read inside the read-only transaction, evidence read after it |
| `server/src/services/upgradeCoordinator.mjs` | Runs the backup inside the check when only backup reasons hold; steps, `lastError`, `backup`, actions; `backupActions` |
| `server/src/services/uuidReconcile/status.mjs` | The reconcile work list reads only reconcile kinds |
| `server/src/routes/upgrade.mjs`, `upgradeBackupActions.mjs` | The four backup routes and their body parser |
| `server/src/config/rateLimits.mjs` | `upgradeBackupActionLimiterConfig`, 10 a minute |
| `server/src/bootstrap/upgradeRuntime.mjs` | Passes the backup actions to the upgrade router |
| `client/src/api/upgradeApi.js` | `runUpgradeBackupAction` |
| `client/src/utils/upgradeBackupPresentation.js` | New: backup reason copy, byte and time formatting, states, action messages |
| `client/src/components/system/UpgradeBackupPanel.vue` | New: progress, location, cancel and retry, two-step delete, attestation form |
| `client/src/views/UpgradeMaintenance.vue` | The backup section; unavailable actions keep their explanation |
| `client/src/utils/upgradeMaintenancePresentation.js` | The six reasons' copy; backup action labels and explanations |
| `docs/api/system.md`, `docs/migrations.md`, `RELEASE_NOTES.md` | Routes, status fields and reasons; operator notes |

## Decisions recorded

- **Explicit `requires=dump` only.** The target is the next pending gated file whose
  header lists `dump`; a contract without it takes no backup. Whether every contract
  must declare it is left to the contract runner.
- **The row holds the attestation.** The backup directory is often what cannot be
  created where an attestation is needed, and logs are off the database in upgrade
  maintenance, so the row is the durable record and the container log the audit.
- **Precondition failures re-evaluate themselves.** Unavailable tools, storage, disk
  space and retention are checked at every check and clear on their own; refreshed
  byte counts keep the revision, so administrator actions are not invalidated.
- **No automatic retry for timeouts or a full disk during the run**, so a backup that
  cannot fit or finish does not loop every few minutes.
- **A cancel that wins against completion removes the finished files**, so a
  cancelled backup is never evidence.
- **Soak by the ledger's `applied_at`**: 14 days of wall time since the contract was
  applied, measured by the database clock, stands in for "normal runtime ran 14 days".
- **The verification time bound applies to each tool run**, not to the whole sequence.
- **The reconcile work list ignores the backup row.** The earlier design assumed it;
  the query now filters by kind.

## Tests

| Suite | Covers |
| --- | --- |
| `postgresToolChild.test.mjs` | Same function as the repair backup; spawn shape, every rejection, classified stderr, safe sink code, cancel joins the child |
| `preContractDumpEvidence.test.mjs` | Ledger digest, the validity matrix, attestation binding and row round trip, evidence reading, retention matrix, disk and time math, hold mapping |
| `preContractDumpJob.test.mjs` | Storage grammar and private checks, atomic JSON, `pg_dump` arguments and environment, timeout, ENOSPC, missing tool, cancellation and partial cleanup, verification failures, manifest last |
| `preContractDumpReadiness.test.mjs` | Tool probe, connection rules, catalog read, combined verdict |
| `preContractDumpDriver.test.mjs` | No target no run, no packaged `requires=dump`, success, live progress, preconditions, space refresh without revision, retention and delete-oldest, backoff and retry budget, no retry for timeout and full disk, interrupted rows, mirrored evidence, cancel and replay, cancel racing completion, stop, attestation |
| `upgradeCoordinator.test.mjs`, `uuidReconcileStatus.test.mjs`, `upgradeMaintenancePlumbing.test.mjs` | Backup inside the check and only when backup reasons alone hold; status shape; assessment target and reasons |
| `upgradeBackupRoutes.test.mjs` | Bodies, answers, authentication, API keys, sign-in gate, limiter, CSRF |
| `upgradeMaintenanceCopy.test.mjs` | Client copy equals the server's hold copy; client backup copy covers exactly the saved reasons |
| `integration/pre-contract-dump.test.mjs` | Linux only: real `pg_dump` and `pg_restore` in a PostgreSQL 18 container on the full current schema, as a role with the runtime grants; TOC count equals base tables; restore; a role missing `SELECT` is `role_cannot_read_all_tables` |
| `integration/uuid-reconcile.test.mjs` | The restricted runtime role creates and changes the backup row; the assessment holds with `dump_required` and `dump_unavailable` |
| Client `UpgradeMaintenance.test.js`, `upgradeBackupPresentation.test.js`, `upgradeApi.test.js` | The backup section, two-step delete, typed attestation, error copy, API bodies |

The real-tool integration tests skip on Windows, where the bind mount at the same path
and a numeric container user are not available.

## Notes for later units

- **Contract runner:** before applying a `requires=dump` file, read the evidence with
  `readPreContractEvidence({ storage, identity, attestation: attestationFromWorkRow(row) })`
  in the maintenance process and refuse unless `status` is `valid`. The identity is the
  file name and `computeLedgerDigest` of the ledger at that moment.
- **Selected deployment:** `/app/data` is root-owned and the application identity
  writes only its config, secrets, logs and backups, so the backup directory cannot be
  created and the backup reports `storage_unavailable` until the layout provides an
  app-owned `schema-upgrade-backups` folder. A maintenance child running as the
  database identity cannot read the 0700 directory either.
- **Update (review corrections, December 23, 2026):** the 60 minutes count from the end of the
  backup (`completedAt`, a new required manifest field; no released version wrote a manifest
  without it). The collation version warning no longer fails a backup. An administrator can
  confirm their own backup after a timeout or exhausted retries too. A restore stops a backup
  that is still checking its preconditions. The standard image passes
  `SCHEMA_UPGRADE_BACKUP_DIR` to its maintenance worker. See the
  [design](uuidv7-pre-contract-dump-design.md).
- **Readiness card:** `checkPreContractDumpReadiness` runs every cheap check without
  taking a backup.
- **Update (pre-update backup restore):** the layout now provisions an app-owned
  `/app/data/schema-upgrade-backups` (0700, application identity) and the selected
  configuration sets `SCHEMA_UPGRADE_BACKUP_DIR` to it, so the selected deployment
  takes and keeps its backups. Restoring one from the web interface stays refused there
  (`schema_maintenance_external`, and `role_cannot_replace_database` for `cf_runtime`);
  see the [restore outcome](uuidv7-pre-contract-restore-outcome.md).
