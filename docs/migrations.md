# Database migrations

Classifarr applies pending migrations during normal startup. Separately managed
database deployments can use the explicit maintenance command below. The bundled
Docker image requires startup maintenance; unchanged valid saved Compose/Unraid
configurations use that default without adding a new environment variable.

## Implementation

| Component | Location |
| --- | --- |
| Migration runner | `server/src/config/migrations.mjs` |
| Guarded maintenance | `server/src/services/databaseSchemaMaintenance.mjs` |
| Migration files | `database/migrations/` |
| Fresh schema snapshot | `database/schema/current.sql` |
| Applied history | `schema_migrations` |

Each migration and its ledger entry commit in one transaction. Files use the
repository's numeric/timestamp ordering. Fresh databases start from the schema
snapshot, then apply pending migrations. Do not add service-level runtime DDL as
a substitute for a reviewed migration.

Every path that runs migrations, including a bare `node src/index.mjs` start,
refuses a database whose ledger lists a file this build does not package
(`schema_version_not_supported`). The log explains that a newer build or another
branch applied it. Developers who switch branches against one database should
give each branch its own database rather than delete ledger rows.

Files sorting after `UUID_PROGRAM_FIRST_MIGRATION`
(`server/src/config/migrationClass.mjs`) follow the
[migration runner rules](architecture/uuidv7-migration-runner-rules-design.md):
a class header on line 2, a per-file time bound (`lock_timeout` 5 s,
`statement_timeout` and `transaction_timeout` 90 s), and lint checks in
`npm run migration:check`. Each committed file reports its duration.

The header names one class:

| Class | Applied | Purpose |
| --- | --- | --- |
| `additive` | Directly | New objects and other changes that keep existing data |
| `expand` | Directly | Adds key columns beside the legacy ones; never drops or renames a column |
| `contract` | Through the gate, after preparation and a verified backup | Swaps keys once existing records are prepared |
| `tighten` | Through the gate, with what its header lists | Tightens constraints |
| `rebuild` | Through the gate, after a verified backup | Empties a table whose data is disposable and gives it a UUIDv7 key in place, in one release |

Only a `rebuild` file may empty a table, and only tables the reference manifest
(`database/schema/reference-manifest.json`) marks `"strategy": "rebuild"`. Such a
file runs only `TRUNCATE`, `ALTER TABLE`, `CREATE INDEX`, `COMMENT ON`,
`ALTER SEQUENCE`, `DROP SEQUENCE` and `SET LOCAL` statements, empties each table it
touches before altering it, and never uses `CASCADE`. Every other file in these
rules is refused when it contains `TRUNCATE`, `DROP TABLE` or a `DELETE FROM`
without a `WHERE` clause, including inside `DO` blocks and function bodies.
Comments and single-quoted text are ignored. See the
[rebuild class design](architecture/uuidv7-rebuild-class-design.md) for the
eligibility rule and the lint's limits.

Those files need PostgreSQL 18 or newer. Before the first of them, the runner
reads the connected server's version once. Below 18 it applies nothing from that
file on, writes nothing for the check, and refuses with
`postgres_version_unsupported`; older pending files still apply. On a fresh
database it refuses before the schema snapshot, because the snapshot includes
those files. Schema readiness refuses the same way whenever such a file is
packaged. See the
[PostgreSQL admission design](architecture/uuidv7-postgres-admission-design.md).

## Creating a migration

Use the repository generator and review its output:

```sh
npm run migration:create -- my_change
```

Keep each migration focused. Never edit an already-applied file. Explicitly define
replay safety: `IF NOT EXISTS` alone does not verify an existing object's definition,
and not every migration is safe to run twice. Test upgrades and fresh installs on
isolated databases. Update the authoritative schema snapshot using the repository
schema tools and document behavior changes under Unreleased.

**Order within a release.** A file that needs prepared records or a backup before
it applies (a `contract` or `rebuild` file, or a `tighten` file that lists `requires=`) must
sort before every other file new in the same release. Otherwise an earlier file
would be applied first and the backup could no longer be restored by the previous
version. `npm run migration:check` compares the migration files with the newest
earlier `v*` release tag and fails when a file without those needs sorts before
one with them. Without the history or tags (a shallow clone) it prints that the
check was skipped; CI fetches the full history so the check runs there.

This rule is enforced only in CI, against the newest release tag. There is no
startup hold for it: the running application cannot see release boundaries, and
an installation that skips a release must still upgrade in one run. Its pending
files then include the skipped release's files, which may sort before a later
contract file, and the update applies them in order and holds before the contract
for preparation and its backup as usual.

## Diagnose a failed update

Startup logs name the file with `Failed to apply <filename>` and its error. A
missing ledger record alone cannot distinguish never-run from failed work.
If startup fails before HTTP is available, inspect container logs; the dashboard
cannot load. Preserve a backup and fix the reported cause before retrying.

Read-only history inspection:

```sql
SELECT filename, applied_at FROM schema_migrations ORDER BY applied_at;
```

Do not insert success records, delete migration history, or blindly rerun an
applied non-idempotent migration to clear a warning. An applied record with
missing/changed objects needs a reviewed repair, not a fabricated ledger entry.

## Separately managed migrations

Only the installation's database administrator should run this operation using
that installation's maintenance credentials, after backing up and stopping **all**
application runtimes connected to that database. From `server/` (or `/app` in the
image's maintenance environment):

```sh
node src/scripts/runDatabaseSchemaMaintenance.mjs --apply
```

The command acquires the maintenance lock, checks restore readiness, and applies
pending files. A busy result is exit 75. A held result is exit 77: an update
cannot be applied yet, and nothing from that update on was applied. The printed
result names the reason. A restore-verification refusal is exit 78 and is not
permission to bypass the restore guard. Keep workers stopped on failure and
inspect maintenance logs. Do not grant the web process elevated credentials.

## Upgrade maintenance mode

Some updates can only be applied once a condition is met, for example a
PostgreSQL server of version 18 or newer. When such an update is held, Classifarr
applies every update before it, applies nothing from it on, and starts in
upgrade maintenance mode instead of normal operation:

- The web server stays reachable. `/health` returns HTTP 200 with
  `status: maintenance`, so the container health check passes and the container
  is not restarted.
- Normal features, background work, Discord and webhooks stay off. Only sign-in
  is available, and only when the database already has an administrator.
- Every page opens the upgrade maintenance page. It explains why the update is
  waiting, one line per reason. After an administrator signs in, it also shows
  the server's PostgreSQL version where that is the reason, the steps this
  update may need (prepare existing records, back up the database, verify the
  backup, apply the update) with their saved status, the last problem, and
  what happens when the hold clears. The backup actions (Cancel backup, Retry,
  Delete oldest upgrade backup, and confirming a backup taken by other means)
  the apply actions (Cancel applying the update, Retry the update) and the
  restore of the backup taken before the update are offered when they apply; otherwise they are shown unavailable with an
  explanation. The page refreshes every 10 seconds. If the database has no
  administrator yet, the page says that sign-in is unavailable until the update
  is applied.
- The container log names the reason with fixed guidance. A held update is not
  a migration failure and does not ask you to open an issue.

Classifarr checks every 30 seconds whether the update is still held, so a hold
that clears while it runs, such as an external PostgreSQL server upgraded
underneath it, needs no restart. Each check is read-only.

Upgrade maintenance mode cannot be selected with `CLASSIFARR_RUNTIME_MODE`, and
restore mode takes precedence over it. When the reason clears, the application
exits with code 79. In the Docker image, maintenance then runs once more and
normal operation starts; any further exit is left to the container's restart
policy. Outside the image, start Classifarr again. With separately managed
migrations, run the maintenance operation above first, as for any release.

Other migration failures are unchanged: the container exits and no web server
starts. The exception is an update that changes existing data: when it does not
complete, it is rolled back and held, as described below.

### Database backup before an update

An update that changes existing data in a way that cannot simply be undone is
marked as needing a backup. Before such an update is applied, Classifarr backs up
the whole database on its own, while it waits in upgrade maintenance mode, and
verifies the backup: it reads back the backup's table of contents, checks that
every table is in it, reads the whole backup once and records its checksum. The
update continues only with a verified backup made for exactly this update and
finished in the last 60 minutes. No backup is taken when no such update is waiting.

- **Where:** in the `schema-upgrade-backups` folder inside Classifarr's data folder
  (`/app/data/schema-upgrade-backups` in the container). The folder and files are
  readable only by Classifarr's user. Backups are not encrypted, so treat the
  folder like the database itself. To keep them elsewhere, set
  `SCHEMA_UPGRADE_BACKUP_DIR` in the container's environment to a full path on a
  mapped volume, for example `/backups/schema-upgrade-backups`. Classifarr creates
  that last folder itself; the folder above it must exist and be writable by
  Classifarr's user. A folder that already exists must belong to that user and be
  private to it. Backups already kept in the old folder are not moved.
- **Progress:** the upgrade page shows the bytes written, the time taken and the
  time limit while the backup runs, then the verification.
- **Disk space:** a backup starts only when the free space is at least the
  database size times 1.2 plus 1 GiB. Otherwise the page shows how much is needed
  and how much is free, and the backup starts on its own once enough space is free.
- **Time limit:** between 10 and 60 minutes depending on the database size. A
  backup that takes longer is stopped and its partial file is removed; an
  administrator can select Retry, or confirm a backup taken by other means.
- **Failures:** a failed backup or verification is retried automatically up to
  three times, after 1, 2 and 4 minutes. After that, and after a cancel, a full
  disk or a timeout, the update waits until an administrator selects Retry. When
  the retries are used up or the time limit was reached, an administrator can
  instead confirm a backup taken by other means, as below. A warning from
  PostgreSQL that the database's collation version changed, common after the
  database server moved to another system, does not fail a backup.
- **Cancel:** Cancel backup stops the backup at once and removes the partial file.
  The update stays held until an administrator selects Retry.
- **How many are kept:** at most two. When two are kept, the oldest is removed
  automatically once its update was applied at least 14 days ago. Before that, the
  page offers Delete oldest upgrade backup. Deleting it means the database can no
  longer be restored to how it was before that earlier update. A backup for the
  update that is about to run is never deleted.
- **When Classifarr cannot back up:** for example without the backup tools, with
  an encrypted database connection, when the database account cannot read every
  table, when the backup folder cannot be created, or when the backup keeps failing
  or takes too long. The page names the cause. Fix it (Classifarr then checks again
  on its own, or after Retry), or an administrator can confirm on
  the page that a current backup of this database was taken by other means, by
  typing the confirmation phrase shown. The confirmation applies to this update
  only, expires after 60 minutes, and is recorded with the administrator's account
  and the time.

### Applying an update that changes existing data

An update that changes existing data, for example by replacing record keys, is
applied only when everything it depends on is in place. Before each attempt
Classifarr checks again, by itself, that:

- the existing records this update needs are prepared and verified, and no
  administrator paused that preparation;
- a verified backup made for exactly this update and the current database, finished
  in the last 60 minutes, exists in the backup folder, or an administrator confirmed a
  backup taken by other means for this update (a saved backup status alone is not
  enough);
- no administrator cancelled applying the update, and it is not waiting for Retry.

Otherwise the update stays held, nothing from it on is applied, and the upgrade
page says why. The same check applies however the update starts: at container
start, after the hold clears, or when maintenance is run separately.

An update that empties a table of disposable data, such as old log entries, and
gives it new record keys has no records to prepare and no final check: it waits
only for its verified backup and the administrator actions above. The rows it
removes come back only by restoring that backup. A failed attempt is rolled back
and held exactly as described below.

The update is applied in one step. Its first part is a final check of the records
it changes. If that check finds records that still need preparation, for example
rows a writer added after the preparation finished, the update is rolled back,
held, and the page names what was found and how many. Classifarr then prepares
those records again and tries the update once that is done.

If an attempt does not finish for another reason, such as its time limit, a lock
held by other database activity, a lost connection or a database error, it is
rolled back so the database is unchanged, and the update is held instead of the
container stopping. The page shows the reason and the database error code, and the
saved migration report has the details. Classifarr tries again after 1 minute, then
after 2 minutes. After the third failed attempt it stops trying on its own and the
page offers Retry the update. An administrator can also select Cancel applying the
update while it waits; it then stays held until Retry. Both actions name the state
the page showed, so a stale or repeated click changes nothing, and the
administrator's account is written to the container log.

For the bundled database, `CLASSIFARR_SCHEMA_MAINTENANCE` must be omitted (the
default) or `startup`. The staged `external` mode is for separately maintained
non-embedded runtimes, not a general workaround for Docker startup failures.

### Upgrade readiness

In normal operation the System page shows an **Upgrade readiness** card to
administrators. Classifarr checks, five minutes after it starts and then every six
hours, whether a future update that needs a backup could take one and apply:

- the PostgreSQL server is version 18 or newer;
- the backup tools are present and not older than the server;
- the database account can read every table (from the database catalog only);
- the backup folder has the free space a backup would need (the database size
  times 1.2 plus 1 GiB);
- the existing records are prepared, per area ("Nothing to prepare" when no update
  needs it);
- when the last upgrade backup was taken, for reference.

The checks are cheap and read no table data. The result is saved and shown with
the time it was checked. While the PostgreSQL version, the backup tools, table
access or free space would hold a future update, Command Center shows one alert
that links to the System page; the other rows are for reference only.

**Rehearse upgrade backup now** takes a full backup and verifies it exactly as an
update would, then deletes it. It runs only when an administrator asks, with the
same time limit as a real backup, and can be cancelled; the card shows its progress
and result. It is never kept, never counts toward the two kept upgrade backups and
is never accepted as the backup for an update. It does not start while a restore or
schema maintenance holds the database, and neither can start while it runs.

### Restoring the backup taken before an update

The backup Classifarr keeps before an update that changes existing data can be
restored from the web interface, for example when the update has to be undone.
Restoring replaces everything in the database with the backup: every change made
after the backup was taken, including work done since the update was applied, is
lost and cannot be undone.

- **From the System page:** while a kept backup belongs to an update applied in the
  last 14 days, administrators see a **Restore the pre-update backup**
  card. It shows when each backup was taken, its size, the update it preceded, what
  is lost and which Classifarr release matches the restored database. Selecting
  **Restore this backup** asks the administrator to type the backup's short id (8
  characters, shown on the card); that saves a restore request. **Restart Classifarr
  to restore** then asks once more and restarts Classifarr. Nothing is restored while
  Classifarr runs normally.
- **In upgrade maintenance mode:** a saved request holds every start with the reason
  that an administrator asked for a restore, and the restore runs on its own. The
  upgrade page also offers **Restore this backup** directly, with the same typed short
  id, for the backup taken before the update that is waiting and for backups of
  updates already applied.
- **What happens:** Classifarr checks the backup again (its description, size,
  checksum and table list), then replaces the database in one transaction. The page
  shows the progress and the time limit (10 minutes or more, by database size, at
  most 2 hours). Until the restore starts replacing the database, **Cancel restore**
  stops it; afterwards **Stop and roll back** stops it and leaves the database as it
  was. A restore that fails, times out or is interrupted is rolled back the same way;
  the page names the cause and the restore can be started again. While it runs,
  sign-in waits until it finishes.
- **Disk space:** the current data stays on disk until the restore is complete, so
  the restore needs free space of about the database size times 1.2 plus 1 GiB on
  the disk that holds the database. With the bundled database Classifarr checks this
  and, when there is too little, shows both numbers and does not start. It cannot
  see the disk of an external database server; the page then says how much to have
  free there.
- **While a backup is being prepared or taken:** starting a restore stops it first.
- **Afterwards:** the database is back to how it was before the update. The update
  is saved as cancelled, so the running version does not apply it again until an
  administrator selects Retry the update. To keep the restored database, start the
  Classifarr release the page names; it starts normally. The restore records (who
  asked, which backup, and how it ended) are saved again after the restore; if that
  fails, the page offers **Save the restore records again**.

Classifarr restores only with a database account that may replace the whole
database (a superuser, as in the bundled database and the default image), and only
when the database holds nothing outside Classifarr's own area. Otherwise the card
and the page name the cause and offer no restore. Installations whose database
updates are applied by a separate maintenance process, with a separate restricted
runtime account, cannot restore from the web interface yet. The database
administrator can restore a kept backup with the PostgreSQL tools. A separately
managed installation (`CLASSIFARR_SCHEMA_MAINTENANCE=external`) has no kept backup:
Classifarr does not take one there, so an update that needs a backup cannot be
applied yet. No released update needs one so far.

## Library import diagnostics

Command Center identifies the exact compatibility migration, its recorded state,
the connection protocol and named missing/changed/disabled import triggers. Reads
do not run repairs. For disabled, otherwise matching safeguards, open the library
and choose **Check repair options**. A confirmed repair creates and verifies a
private database archive, briefly excludes import writes with database locks,
enables only verified safeguards and records an atomic audit. No broader web
credentials or Compose/template edits are introduced. Missing or changed
definitions still require a reviewed software repair.

See the [repair procedure and limits](architecture/ingestion-safeguard-repair-outcome.md)
for backup retention, specific refusals and the authorized maintenance CLI.

These checks do not reconstruct a historical migration failure or diagnose
arbitrary host mounts. See the
[guidance design](architecture/command-center-recovery-guidance-design.md).
