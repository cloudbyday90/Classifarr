# Changelog Archive: December 2026 v0.50.0 Development

> Original Unreleased entries from `cb89ea1439de7b7bed8b31b480107064f0f71472`
> preserved on 2026-12-23 before consolidation for release review.

[Root changelog](../../CHANGELOG.md) | [Changelog review](../architecture/release-0.50.0-beta-changelog-review.md)

## [Unreleased]

### Added

- **Restore the backup taken before an update** — When an update has changed
  existing data, an administrator can restore the verified backup taken just
  before it, from the System page. They type the backup's short ID to confirm
  and restart; Classifarr then starts in upgrade maintenance and applies nothing
  until the restore is done or cancelled. The backup is checked again before
  anything is written, and the whole database is replaced in one transaction
  with progress and cancel; any failure leaves the database as it was and
  offers a retry. It does not start when the bundled database's disk has too
  little free space, and shows both numbers. Afterwards the update stays held until an administrator
  retries it. Adds `GET /api/system/upgrade-restore`, `POST
  /api/system/upgrade-restore/request`, `restart` and `cancel` (administrator
  access sessions only, no API keys, CSRF, `no-store`) and
  `/api/upgrade/restore/start`, `cancel` and `retry-records` in upgrade
  maintenance, saved as a new `pre_contract_restore` kind in
  `schema_upgrade_work`. Images now carry a table of which release each
  database version belongs to, generated from release tags in CI. The selected
  deployment now keeps these backups too, but cannot restore them yet.
- **Rebuild migrations for disposable tables** — A database update can now
  rebuild a table whose data is disposable or comes back on its own, and that
  nothing kept points at: it empties the table and gives it a UUIDv7 key in
  one step, instead of copying every row to a new key. Such an update gets the
  same protection as one that changes existing data: a verified backup first,
  held in upgrade maintenance instead of stopping the container, with retry
  and cancel. The reference manifest marks which tables may be rebuilt and
  refuses the mark on any table something points at; no table is marked yet.
  The migration check now refuses a rebuild that touches an unmarked table,
  and refuses emptying or dropping a table (`TRUNCATE`, `DROP TABLE`, or
  `DELETE` without `WHERE`) in any other new migration.
- **Upgrade readiness** — The System page shows administrators an Upgrade
  readiness card. Five minutes after start and then every six hours,
  Classifarr checks with cheap, read-only checks that a future update could
  take its backup and apply: PostgreSQL 18 or newer, backup tools present and
  not older than the server, read access to every table, free space for the
  backup and the preparation of existing records, with the last upgrade
  backup's time for reference. Command Center shows one alert while any of the
  first four would hold an update. **Rehearse upgrade backup now** takes and
  verifies a full backup as an update would, with progress and cancel, then
  deletes it; it never counts as an upgrade backup. Adds
  `GET /api/system/upgrade-readiness` and `POST
  /api/system/upgrade-readiness/rehearsal/start` and `cancel` (administrator
  access sessions only, no API keys, CSRF, `no-store`), saved as a new
  `upgrade_readiness` kind in `schema_upgrade_work`. The migration check now
  fails when a file that needs a backup or prepared records sorts after another
  file new since the last release tag, and CI's build job fetches full history
  for it. A database test drills the whole update path on a test-only table,
  including an upgrade that skips a release.
- **UUIDv7 rehearsal tool** — Add a developer tool,
  `npm run test:local:uuid-rehearsal`, that rehearses a database update in its
  own disposable PostgreSQL container, on synthetic data or a custom-format
  dump file. It copies the data up to ten times with every declared reference
  kept consistent, checks that protected records do not change by a byte, takes
  and restores a backup, interrupts migrations to check that they recover, and
  writes a local receipt with per-file timings. At ten copies a file over 30
  seconds, or a preparation step over 1 second, fails the run. It never connects to a running installation, and the
  database test job runs a small version of it.
- **Checked apply for updates that change existing data** — Such an update is
  now applied only after Classifarr checks again, right before each attempt,
  that the records it changes are prepared and that a verified backup made for
  it exists. An attempt that does not finish is rolled back and held in upgrade
  maintenance instead of stopping the container. The upgrade page shows the
  apply step with the reason, the database error code and how many records
  still need preparing. Classifarr prepares them again and retries; other
  failures are retried after 1 and 2 minutes, then wait for Retry.
  Administrators can also cancel applying the update. Adds
  `POST /api/upgrade/apply/cancel` and `retry` (administrator access sessions
  only, no API keys, CSRF, 10 requests a minute, each naming the item and the
  revision shown) and an `apply` object in `GET /api/upgrade/status`. No
  release contains such an update yet.
- **Database backup before an upgrade** — When a future database update needs
  it, upgrade maintenance first takes a full database backup on its own,
  verifies that it can be read back completely, and keeps the update held until
  a verified backup made in the last hour exists. The upgrade page shows the
  progress, where backups are kept (`schema-upgrade-backups` in the data folder,
  not encrypted, at most two), the disk space needed and the time limit.
  Administrators can cancel, retry, delete the oldest kept backup, or, where
  Classifarr cannot run the backup tools, confirm a backup taken by other means
  by typing a fixed phrase, also after a backup reached its time limit or kept
  failing. The hour counts from when the backup finished, and
  `SCHEMA_UPGRADE_BACKUP_DIR` moves the folder. Adds
  `POST /api/upgrade/backup/cancel`, `retry`, `delete-oldest` and `attest` (administrator access sessions only, no API keys,
  CSRF, 10 requests a minute, each naming the item and the revision shown) and a
  `backup` object in `GET /api/upgrade/status`. No update requires a backup yet.
- **Upgrade preparation work** — Classifarr can prepare existing records for a
  database update in small background batches (every 30 seconds, at most 20
  batches of 500 rows within 5 seconds, never during a restore or schema
  maintenance). Progress is saved in a new `schema_upgrade_work` table and
  resumes after a restart. Upgrade maintenance runs the same batches and keeps
  an update that needs this work held until it is verified complete.
  Administrators can pause and resume each item on the System page and the
  upgrade page; a paused item holds the update with its own reason, and
  Command Center shows one alert while any item has failed. Adds
  `GET /api/system/upgrade-work` and pause and resume actions under
  `/api/system/upgrade-work` and `/api/upgrade/work` (administrator access
  sessions only, no API keys, CSRF, each naming the item and the revision
  shown). No table is enrolled yet.
- **Upgrade maintenance on the selected deployment** — The internal selected
  deployment now starts upgrade maintenance mode on a held database update,
  the same way the Docker image does, instead of failing. When the hold
  clears, maintenance runs once more and normal operation starts.
- **Upgrade maintenance page** — In upgrade maintenance mode every page opens
  `/upgrade`, which explains in plain language why a database update is
  waiting. Signed in as an administrator, it also shows the steps the update
  may need with their saved status, the last problem, and what happens when
  the hold clears. Classifarr re-checks the hold every 30 seconds with a
  read-only check and continues on its own once nothing holds the update.
  Adds `GET /api/upgrade/status` for administrator access sessions only (no
  API keys, `no-store`, 20 requests a minute).
- **Upgrade maintenance mode** — Start in upgrade maintenance mode instead of
  exiting when a database update cannot be applied yet, such as on a
  PostgreSQL server older than 18. Updates before the held one still apply.
  Health reports `maintenance` with HTTP 200, only sign-in and setup status
  are served, and background work, Discord and webhooks stay off. Held
  maintenance exits with code 77; when the hold clears the application exits
  with 79 and the Docker image runs maintenance once more before a normal
  start. Restore mode takes precedence, and `CLASSIFARR_RUNTIME_MODE` cannot
  select upgrade mode.
- **UUIDv7 backfill constructor** — Add a deterministic database function
  that builds UUIDv7 keys for existing rows, ordered by creation millisecond
  and then by legacy ID, so every value sorts below keys generated after the
  upgrade. It is the first database update that requires PostgreSQL 18.
- **PostgreSQL 18 minimum** — When the connected PostgreSQL server is older
  than 18, System Information shows a warning, Command Center shows one alert
  linking to it, and `GET /api/system/status` reports it in a new `postgres`
  object. Database updates that need PostgreSQL 18 are not applied below it;
  none ships yet. Remove the unread `DATABASE_URL` line from `.env.example`.
- **UUIDv7 reference manifest surfaces** — Extend the reference manifest to
  ID-like text columns, JSON paths, cursors and external surfaces such as
  Discord controls, archives and event keys, and record the writers for queue
  and History references. A catalog test fails on a new JSON or ID-like text
  column until it is classified, a helper lists what each conversion step
  still has to review, and a read-only developer report samples JSON keys.
  Nothing is converted yet.
- **UUIDv7 reference manifest** — Add a hand-reviewed inventory of every
  sequence-backed key, foreign key, loose reference and integer column. A
  catalog test fails on anything unclassified, stale or in the wrong shape, and
  a read-only developer report proposes changes. Nothing is converted yet.
- **UUID record identifier codecs** — Add matching server and client codecs
  for strict UUIDv7 record IDs and a parser that tells them apart from legacy
  decimal IDs, with a shared parity test. Nothing uses them yet.
- **UUIDv7 key replacement program record** — Record the decision to replace
  every sequence-backed primary key with UUIDv7, the decisions and phasing,
  and the foundation work plan. It supersedes the earlier keep-BIGINT recommendation.

### Changed

- **Migration runner rules** — Starting the server directly now refuses a
  database whose migration ledger lists files this build does not have, as the
  Docker and maintenance paths already do, and the log says how to recover.
  New migration files declare their class on line 2 and run under a per-file
  limit (5 s lock wait, 90 s per statement and per file).
  `npm run migration:check` lints these rules, and each applied migration logs
  its duration.
- **Automatic comparison** — The first run after upgrading re-evaluates the current
  sample and restarts its pass through the titles, as a library change already does.
  Saved AI answers and earlier history remain. An active quality study ends and must
  be started again.
- **Code scanning** — Update the OSV scanner action to `2.8.0`.
- **Development tooling** — Update TypeScript to `7.1.2` in the root and server
  workspaces, and ESLint, Knip and testcontainers in the server. Update vue-tsc
  to `3.4.3` in the client and remove the local compiler patch it replaces.
  Automatic client dependency updates work again.

### Fixed

- **Responsiveness** — Automatic comparison runs no longer hold up the application
  for a second or more on large libraries. Requests and queued tasks continue while
  a run prepares and re-checks its data.
- **Upgrade validation** — The published-upgrade check no longer fails when it runs
  across a scheduled library sync. Timeouts now report library and task counts.

### Security

- **Web client requests** — Update `axios` to `1.22.0` for GHSA-26pv-57r2-4g6r.
  The advisory needs a base address of only `/`; the client uses `/api`.
- **Client tooling** — Update `postcss-selector-parser` to `7.1.8` for
  GHSA-67xj-gfww-g738. Only development tooling uses it; the built client is
  unaffected.
