# Pre-contract restore design

Status: built, with recorded deviations; see the [outcome](uuidv7-pre-contract-restore-outcome.md).
The restore step below (3) was replaced: `pg_restore --clean` cannot drop a backup's index that
a contract's foreign key depends on, so the restore drops and recreates the `public` schema and
replays the backup through `psql --single-transaction`. The selected deployment still cannot
restore (see Selected deployment).

Part of unit P0-9 of the [UUIDv7 key replacement program](uuidv7-key-replacement-program-design.md),
beside the [contract gate](uuidv7-contract-gate-design.md). The
[pre-contract dump](uuidv7-pre-contract-dump-design.md) leaves a verified `pg_dump` of the
database as it was right before the first gated file of a release. This design describes
how an administrator restores that dump from the web interface when a contract release
must be undone, and how Classifarr tells them which image to run afterwards.

## Why the dump is a restore target

Gated files sort before every other new file of their release (program decision C2), so
when the dump is taken the ledger holds exactly the previous release's packaged set. The
manifest records that ledger (`ledgerCount`, `ledgerDigest`), the gated file it preceded
(`heldBefore`), and the revision of the image that took it (`buildRevision`). Restoring the
dump and running the previous image gives a database that image fully recognises: the
older-image guard (`assertKnownMigrations`) passes because the ledger holds no file it
does not package.

The release rule "gated files sort first among a release's new files" must be enforced by
the migration check before the pilot contract ships (see Tests); today it is a convention.

## Where the action lives

- **Upgrade maintenance mode.** The upgrade page gains a "Restore the backup taken before
  this update" section whenever a valid pre-contract dump for the held file exists, and
  after a contract was applied while a dump for it is kept. It is the same page and the same
  sign-in as the backup and apply actions.
- **Normal mode.** The upgrade readiness card (P0-12) shows, for a contract applied in the
  last 14 days whose dump is kept, a "Restore the pre-update backup" entry. It does not
  restore in normal mode: it records a restore request in `schema_upgrade_work`
  (kind `pre_contract_restore`, key the dump id) and asks the administrator to confirm a
  restart into upgrade maintenance. The supervisor routes a start with an open restore
  request into upgrade maintenance before normal bootstrap, where the restore runs.
- Restore is never offered for an attestation (there is no dump) and never from the CLI as
  an operator workflow. A developer test entry may exist.

## Confirmation

Restoring replaces every row written since the dump. The confirmation step shows:

- when the dump was made, its size, and the update it preceded (`heldBefore`);
- what is lost: everything changed after that time, including any work done since the
  update was applied;
- the image to run afterwards (below);
- a typed confirmation: the administrator types the dump's short id (the first 8
  characters of `dumpId`) and selects Restore. The request carries the work key and
  revision, as every upgrade action does, so a stale or replayed request changes nothing.

The confirming administrator's account and the dump id are written to the container log
and saved in the restore record.

## The restore itself

1. **Admission.** The restore runs in the upgrade maintenance process, which already holds
   advisory lock 2024 exclusively. It also takes the restore admission lock exclusively on
   the pinned session that issues the restore, as the existing restore mode does, so no
   normal instance can start and no other restore can run. The reconcile worker and the
   backup driver are stopped and joined first; the coordinator refuses every other action
   while a restore is running.
2. **Verification before writing.** The manifest is re-read and `isDumpValidForContract`
   is checked with the dump's own identity (not the freshness window, which applies to
   admission of a contract, but every other check: schema, both verifications, byte length
   and SHA-256 re-computed by streaming). `pg_restore --list` must succeed again.
3. **Restore.** `pg_restore --clean --if-exists --single-transaction --no-owner
   --no-privileges --exit-on-error` through the bounded tool child (`postgresToolChild.mjs`):
   no shell, explicit environment, any stderr stops it, SIGKILL on cancel or timeout. A
   single transaction means a failure leaves the database as it was. Grants are re-applied
   afterwards by the same step the schema maintenance uses for the runtime role.
4. **Time bound.** `max(10 min, size / 1 MiB/s)` capped at 120 min, with the dump's
   `databaseBytes` as size; statement and lock limits for the session are lifted only for
   the tool's own connection, and the bound is enforced by the child's timer.
5. **After.** The ledger is read and compared with the manifest's `ledgerDigest`. On a
   match the restore record is `complete` and the page says so.

Cancellation is offered until `pg_restore` starts its transaction and then becomes
"Stop and roll back", which kills the child; the single transaction rolls back.

## Afterwards: stay in upgrade maintenance

After a restore the running image is newer than the database again, and its contract would
be held immediately by the same gate. The process therefore stays in upgrade maintenance
and shows:

- "The database is back to how it was before `<heldBefore>`. Run the previous Classifarr
  image to continue." with the image to run: the release whose packaged migration set has
  `ledgerCount` files ending before `heldBefore`. The page shows the dump's `buildRevision`
  (the image that took it) and the expected previous release label from a small table of
  release labels and last packaged migration, shipped with each image.
- a cancelled gate record for `heldBefore` (status `cancelled`,
  `operator_confirmation_required`), so if the administrator keeps the newer image, the
  contract is not applied again until they select Retry.

The restore record, the gate record and the backup rows live in tables the dump restores
too. They are therefore re-written after the restore commits, from the values held in
memory, in a short bounded transaction; a failure there is shown and does not undo the
restore.

## Selected deployment

The selected deployment runs maintenance children under a lease. The restore runs in the
upgrade maintenance process inside that lease; the child that may run `pg_restore` needs
read access to the 0700 backup directory, which the current layout does not give the
database identity (see the dump outcome). The restore cannot be offered there until the
layout provides an application-owned `schema-upgrade-backups` folder readable by the
process that restores; until then the page explains this and shows where the dump is.

## Failure handling

| Failure | Result |
| --- | --- |
| Manifest invalid, hash or length mismatch, list fails | Not restored; page shows the reason; the dump is marked unusable |
| Tool missing or not runnable | Not restored; the same readiness reasons as the backup |
| `pg_restore` error, timeout, cancel | Rolled back by the single transaction; database unchanged; Retry offered |
| Connection lost during restore | Unknown until re-read: the ledger digest decides; if it equals the dump's the restore is complete, otherwise the database is unchanged |
| Re-writing the records fails | Restore stands; the page asks the administrator to retry the record step |

## Audit

- Container log: request, confirmation (account, dump id), start, finish or failure.
- `schema_upgrade_work` row of kind `pre_contract_restore` with status, revision and a
  fixed reason id, re-written after the restore. The kind needs a migration that adds it to
  the table's kind check and a reference manifest entry for its writer.
- The migration diagnostic is not used; the restore is not a migration.

## Tests to build with it

- Unit: request and confirmation contract, revision compare-and-set, verification before
  writing, tool arguments and environment, time bound, cancel before and during the
  transaction, record re-write after restore.
- Integration (Linux, real tools): dump, apply a test contract, restore, ledger equals the
  dump's; a failing restore leaves the database unchanged; the previous image's packaged
  set passes `assertKnownMigrations` on the restored ledger.
- Migration check: a gated file must sort before every other file added in the same
  release.
- CI lifecycle drill (P0-12): previous image, upgrade with a dump, contract applied,
  in-app restore, previous image starts normally.
- Client: the section, the typed confirmation, messages, the post-restore guidance.
