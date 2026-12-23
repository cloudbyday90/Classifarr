# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Archived changelogs: [December 2026 v0.49.7 Development](docs/changelog/CHANGELOG-2026-12-pre-release-0.49.7.md) | [December 2026 v0.49.6 Development](docs/changelog/CHANGELOG-2026-12-pre-release-0.49.6.md) | [November 2026 v0.49.4 Release](docs/changelog/CHANGELOG-2026-11-release-0.49.4.md) | [November 2026 v0.49.5 Development](docs/changelog/CHANGELOG-2026-11-pre-release-0.49.5.md) | [November 2026 v0.49.4 Development](docs/changelog/CHANGELOG-2026-11-pre-release-0.49.4.md) | [October 2026 v0.49.1–v0.49.2 Releases](docs/changelog/CHANGELOG-2026-10-releases-0.49.1-through-0.49.2.md) | [October 2026 v0.49.3 Release](docs/changelog/CHANGELOG-2026-10-release-0.49.3.md) | [October 2026 v0.49.3 Development](docs/changelog/CHANGELOG-2026-10-pre-release-0.49.3.md) | [October 2026 v0.49.2 Development](docs/changelog/CHANGELOG-2026-10-pre-release-0.49.2.md) | [October 2026 through v0.49.0](docs/changelog/CHANGELOG-2026-10-releases-through-0.49.0.md) | [October 2026 v0.49.1 Development](docs/changelog/CHANGELOG-2026-10-pre-release-0.49.1.md) | [October 2026 Pre-release Details](docs/changelog/CHANGELOG-2026-10-pre-release.md) | [August 2026 Release Details](docs/changelog/CHANGELOG-2026-08-releases.md) | [August 2026 Pre-release Details](docs/changelog/CHANGELOG-2026-08-pre-release.md) | [June 2026](docs/changelog/CHANGELOG-2026-06.md) | [May 2026 Late](docs/changelog/CHANGELOG-2026-05-late.md) | [May 2026 Early](docs/changelog/CHANGELOG-2026-05-early.md) | [April 2026](docs/changelog/CHANGELOG-2026-04.md) | [March 2026](docs/changelog/CHANGELOG-2026-03.md)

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

## [v0.49.7-beta] - 2026-12-20

[Original development record](docs/changelog/CHANGELOG-2026-12-pre-release-0.49.7.md) preserved on 2026-12-20.

**TL;DR** — Upgrades repair waiting History rows. History now shows where each retry led,
and the Command Center reports both daily checks. Three legacy prompt routes return
HTTP 410. A zero slow-query threshold disables warnings.

### Changed

- **Database upgrade** — Back up appdata, the database and encryption keys before upgrading.
  Four startup migrations link tasks to History, retire the waiting status and save counts
  for automatic re-runs and result checks. Stop older writers before applying the new constraints.
- **History** — The Status column and record details show the reason, retry task or replacement
  record. Only final results say “Final Outcome”. The [API](docs/api/classification.md) exposes
  the same status and manual retry options.
- **Needs Attention** — The count matches the list of unanswered decisions and scheduled retries
  of any age. The panel shows when each daily check ran and how many items it handled or deferred.
- **Slow-query warnings** — Warnings identify the scheduled task, queue task type or HTTP route
  pattern without request values. Set `POSTGRES_SLOW_QUERY_THRESHOLD_MS` to `0` to disable warnings
  instead of logging every query. Non-integer values keep the 500 ms default.
- **Server dependencies** — Update Helmet, express-rate-limit and js-yaml. Application and restore
  headers, request limits and responses stay the same. Lint enforces the named rate limiter import.
- **Test tooling** — Server and client tests stop hung Node process trees after 60 seconds
  and report diagnostics. Update Knip and Node types.
- **Release checks** — Update CodeQL actions for analysis and Trivy uploads. The release guide
  adds schema stability checks and per-release publication decisions.

### Removed

- **Legacy prompts** — `GET /api/prompts/pending`, `GET /api/prompts/batch` and
  `POST /api/prompts/:id/respond` return `410 Gone` after authorization. The POST still requires
  an administrator. Use the Command Center or the [pending classification API](docs/api/classification.md#pending-classification-answers).
  Authenticated `GET /api/prompts/:id` remains available.

### Fixed

- **Waiting History rows** — Upgrade preserves every `pending` row, records the repair and marks
  matching notifications read. It links a newer record or active task where possible. Otherwise,
  the row becomes failed and offers manual **Retry Classification** without automatic recovery.
- **Unanswered decisions** — The daily job retries eligible week-old decisions once per item,
  counting retries by earlier versions. It links the task, avoids duplicates and clears the notification.
- **Retry results** — History links the saved record even after a late failure. Queue cleanup updates
  History before discarding evidence. A bounded daily check catches older retries using exact matches
  only. History distinguishes a task that saved nothing from a result it can no longer link.
- **Failed retries** — Failure, cancellation or dismissal without a result reopens the row for
  manual retry. Reviving the queue task restores its link.
- **Metadata refill** — Read each page once and check active tasks in one pass, preserving item
  selection while avoiding repeated library scans.

### Security

- **Version parsing** — Update semver to 7.8.6 in both workspaces and 6.3.2 in the remaining
  server tooling that uses 6.x for GHSA-rfgr-cjwv-66j6.
- **Client build** — Pin Vite 8.3.7 for GHSA-p4f5-76q4-ffq7.

## [v0.49.6-beta] - 2026-12-13

Development entries were consolidated on 2026-12-13. The
[complete original record](docs/changelog/CHANGELOG-2026-12-pre-release-0.49.6.md)
preserves per-change entries, intermediate rehearsals and dependency reviews.

**TL;DR** — Scheduled tasks no longer exhaust the database pool at five-minute
boundaries, enrichment retries proceed between minute ticks, and errors raised
after a lock scope closes reach the Logs view with fixed cause IDs. Queue,
History, Discord, backup and policy-lifecycle paths keep exact BIGINT IDs above
the JavaScript safe-integer limit. Server HTTP, WebSocket and development
dependencies receive security updates. No database migration is added.
Release-publisher and registry custody work remains rehearsal only; production
publishing is unchanged.

### Added

- **Release publisher and receipt rehearsals** — Qualify, locally and offline,
  a proposed single release publisher: signed receipt v1 checks and a
  provider-neutral v2 format with shared Node and Python fixtures, synthetic
  hosted receipt storage, durable paired Docker Hub and GHCR alias admission,
  dispatch journal, authenticated manifest transport and reconciliation,
  PostgreSQL custody with fenced standby promotion, read-only legacy cutover,
  provider-export and archived-receipt assessments, and a paused-by-default
  single-target publisher with repository-scoped enrollment and a draft request
  schema. The design remains proposed and disabled by default. See the
  [cutover plan](docs/architecture/classifarr-single-publisher-cutover.md) and
  [release evidence baseline](docs/operations/release-promotion-evidence.md).
- **OCI registry custody rehearsals** — Disposable Distribution, PostgreSQL and
  SQLite fixtures exercise a credential gateway that forwards an alias PUT only
  with fresh admission authority, an exact local projection and a one-shot
  permit. Writer crash, lost acknowledgement, one-sided restore, rollback,
  observer and supervisor loss, gateway replacement, coordinator restart,
  credential rotation, custody pause, permit withdrawal, overlapping and
  disconnected PUTs, and referrer and compatibility index writes keep
  unresolved writes held without replay. The rehearsals run from local
  scripts; CI runs offline checks.
- **Registry provenance and GHCR rehearsals** — Verify registry-local
  GitHub-signed provenance bundles, including both Docker Hub hostnames,
  destination-bound staged-copy attestations, exact copies between local
  registries and an offline grant review. A separate private rehearsal
  repository published one synthetic image to an unlinked private GHCR fixture
  under a fixture-only grant; read-only jobs verified readback and upload
  denial. The production package, its grants and image promotion are unchanged.

### Changed

- **Server dependencies and tooling** — js-yaml 5.5.1 rejects content after a
  same-line document end marker and quotes ambiguous keys and date-like strings
  when dumping. Root axios 1.22.0 reads proxy settings itself; proxy and
  `NO_PROXY` routing were verified and the `follow-redirects` pin is kept.
  ESLint 10.16.0, eslint-plugin-n 18.6.0, Knip 6.53.0 (new `globster`
  dependency reviewed), globals 17.15.0 and Node 24 types pass lint and analysis.
- **CI and workflow supply chain** — Every workflow uses `actions/setup-node`
  7.2.0 and all four CodeQL Action pins use 4.39.5, with exact revisions
  asserted by workflow contract checks. Copyright Compliance verifies its two
  locked actions' owner and repository identities and no longer persists
  checkout credentials. The Trivy lockfile pilot is recorded; hosted adoption
  still needs repository and owner checks. Source ownership review covers the
  isolated alias custody store.
- **Retry refusal assessment** — A bounded, read-only, aggregate-only snapshot
  counts exact source links, retained proofs, ownership and completion evidence
  against an exact retained denominator, with samples ordered numerically. It
  was profiled on disposable PostgreSQL and run once on the approved local
  instance. Retry behavior is unchanged.
- **Regression coverage and developer notes** — PostgreSQL tests cover restores
  with colliding History IDs, repeated initial-establishment restores,
  observed-evidence markers and queue evidence fingerprints. The bulk-intent
  fixture follows the real clock, so it no longer fails once its seed date
  leaves the rollback window. History ID consumers, the working server Jest
  runner, December artifact cleanup and the v0.49.5-beta outcome are documented.

### Fixed

- **Scheduler database contention** — Scheduled tasks start through a bounded
  admission gate sized from the database pool, so tasks holding advisory-lock
  connections can no longer exhaust the pool at five-minute boundaries and stall
  other tasks, the queue worker and web requests for about 16 seconds. A task
  that cannot start within 15 seconds skips that tick with a logged reason.
  Failure logs carry fixed cause IDs instead of raw driver text. Pool size,
  timeouts and retries are unchanged.
- **Enrichment retry wake-ups** — Follow-up wake-ups requested during the retry
  pass now run outside its released lock context, so backlogs, provider-wait
  hints and maintenance continuations proceed between minute ticks. The
  repeated `Error processing enrichment retry queue` entry is gone, and
  scheduler shutdown cancels a pending wake-up.
- **Error log persistence** — Errors and warnings raised after an advisory-lock
  scope closes, or after its connection is lost, appear in the Logs view
  instead of only on stderr. RAG log write failures carry a fixed cause ID such
  as `database_lock_scope_closed` or `database_connection`, without driver
  text, SQL or stacks. `Library comparison incident persistence deferred` is
  saved as a warning with its step and cause, at most hourly per step and
  cause; a lost lock connection there is still reported by the scheduled task
  failure. The stderr fallback remains for real database outages, and
  lock-ownership checks are unchanged.
- **Native-intent reconciliation failures** — A pass without a database
  connection, including a loss without a driver error, is a transient failure
  with a fixed cause. Control state saves again, so failures reach the circuit
  breaker and emergency stop. The ten-minute pass now runs at minutes 3, 13,
  23, 33, 43 and 53, away from the shared five-minute task burst.
- **Native-intent change receipt cleanup** — Cleanup selects expired receipts
  by the earlier of its own 30-day cutoff and the database clock's. An
  application clock running ahead of an external database can no longer select
  a receipt the database still protects and roll back the whole cleanup. The
  30-day window and the database guard are unchanged.
- **Exact queue task IDs** — Task actions, decision witnesses, queued-evaluation
  reports, identity checks and repair, metadata-failure diagnostics, intake and
  historic refresh receipts, and retry ownership transfer keep exact BIGINT task
  IDs and refuse invalid selectors.
- **Exact History IDs** — History detail and profile reads reject malformed or
  out-of-range IDs with 400 and send `no-store`. Timeline events, replacement
  references, Retry Task IDs, locked outcome edits, Discord delivery and
  pending answers, request-import outcomes, manual corrections, pgvector recall
  audits and web-search provider records keep exact IDs. Safe IDs remain
  numbers; larger IDs are decimal strings. The
  [History API](docs/api/classification.md) documents the administrator
  requirement, `data` key and 200-item limit.
- **Exact policy lifecycle IDs** — Native-intent reversion and rollback, initial
  establishment, library rebuild snapshots, gates, events, runs and intents,
  bulk policy reads, retention, policy-change observations, change receipts and
  the integrity report keep exact BIGINT IDs and verify saved links before
  commit or replay. Purpose reports count lifecycle changes only with saved proof.
- **Rollback and backup provenance** — Establishment reversion and rollback
  readiness require the exact saved receipt and creation event, and report
  maintenance review when restored evidence is missing or belongs to other
  policy or library IDs. Retention attributes expired snapshots to their
  verified creation event, and conversion rollback records the exact snapshot
  ID. Configuration restore rejects inexact History IDs and ambiguous
  references before writing, and keeps exact references and redaction
  provenance when IDs are remapped.

### Security

- **Server HTTP transport** — undici 8.14.1 addresses high-severity advisories
  including GHSA-fgj4-8x8v-fqhm, GHSA-5p8q-mfqp-v63m and GHSA-v75p-g438-v7rr.
  Redirect and cache composition, header, TLS identity and content-encoding
  guards are unchanged.
- **Server WebSocket transport** — Engine.IO 6.6.13, ws 8.23.1 and Socket.IO
  adapter 2.5.9 address GHSA-v775-f652-7rv6 and GHSA-37g9-w4hg-h9qr. Socket.IO
  stays at 4.8.4, and the Discord gateway shares the patched ws.
- **Development dependency advisories** — Both workspaces resolve cross-spawn
  7.1.2, glob 14.0.7 and minimatch 11.0.10 (GHSA-ghv9-86vm-4v8m,
  GHSA-qxr8-q827-836c, GHSA-3924-r96c-gp9w). Server development protobufjs
  7.6.6 addresses GHSA-vr58-973w-rrxh and GHSA-85hq-9rm8-3w8q; its install
  script stays denied.

## [v0.49.5-beta] - 2026-11-24

[Full development record](docs/changelog/CHANGELOG-2026-11-pre-release-0.49.5.md) preserved on 2026-11-24.

**TL;DR** — Pending reviews now use the current policy evidence, retries
preserve verified request links, and History IDs remain exact across supported
workflows. The suggestion dashboard loads bounded pages and checks uncertain
review outcomes. The production image uses the patched runtime and excludes npm.

### Added

- **Suggestion APIs** — Add an authenticated list page and bounded proposal read,
  plus administrator-only saved feedback pages. Manual analysis offers an opt-in
  summary for up to 24 policies with explicit continuation and per-policy
  outcomes. See the [API guide](docs/api/suggestions.md).
- **Release evidence** — Native arm64 rehearsals exercise scheduled recovery.
  Release publication and image promotion require fresh signed v4 evidence from
  both architectures, including scheduled recovery on the tested arm64 child.
  The read-only verifier checks the tagged attempt and live registry digests.
  See the [release verifier](docs/architecture/published-release-verifier-outcome.md).

### Changed

- **Policy Tuning Suggestions** — Browse one page at a time, filter all statuses,
  and open proposals and authorized evidence on demand. Apply and Reject submit
  once. After an uncertain response, Check status reads the saved outcome.
- **Policy purpose and ranking** — Preserve explicit identity and compatibility,
  saved review settings, and exact receipt recovery. Require supported positive
  declarations on fresh writes and count only genuinely matched, bound rules
  as native intent support. Corrected evidence can change ranking.
- **AI purpose and verification** — Category-neutral prompts distinguish
  observed data from declared policy. Local adjudication may receive bounded
  declared terms from the current evaluation. Other providers receive fixed
  aggregates. Verification advice and context use fresh proof; unresolved and
  unavailable suggestions stay neutral when proof is absent. Scoring, provider
  accounting, routing and learning authority retain their existing gates.
- **Upgrade and restore** — Five existing startup migrations add retry lineage
  proof and refusal fields and widen History links for intake receipts, routing
  checks and reclassification. Back up appdata, database and encryption keys,
  and stop older writers sharing the database before upgrading.
- **Tooling and CI** — Update Vue, Vite, Tailwind/PostCSS, JSDOM, Playwright,
  Vitest, ESLint, Knip, Testcontainers, Supertest and root documentation tools.
  Use native npm patches for Vue compiler diagnostics and strict lock installs.
  Restore dependency-free synthetic replay, isolate compiler-generated watcher
  files and Playwright JSON, and gate pgvector browser contracts in Chromium.
- **Capacity and UUIDv7 groundwork** — Measure suggestion analysis and inventory
  corpus reads in isolated PostgreSQL. Preserve current query limits and
  deadlines. Inventory UUIDv7 readiness without changing the identifier scheme.

### Deprecated

- **Legacy suggestion detail** — Existing authenticated detail keeps its
  response during a support window of at least 90 days from the first public
  release with the new reads and migration notice. The response uses
  `Cache-Control: no-store` and an explicit field list. No removal date is set.

### Removed

- **Legacy clarification submission** — The authenticated HTTP write responds
  with 410 and Command Center guidance. Old generic and index-only Discord
  buttons respond privately with that guidance. Current fingerprinted
  pending answers and completed correction controls remain supported.

### Fixed

- **Command Center pending reviews** — Use row-bound current evidence when an
  adopted or non-adopted RAG result is retained, including eligible automatic
  holds. Adopted select still requires explicit choice. Clear inherited
  verification/advice for new candidates. Invalid references, destination
  changes or lost handoff proof keep review safe and retryable. Distinguish
  unavailable reads from an empty queue and expose a read refresh.
- **Exact History IDs** — Preserve BIGINT links through intake and original
  snapshots, routing, retry and historic refresh, reclassification, answer and
  learning receipts, cleanup, diagnostic logs and evidence collectors. Preserve
  safe IDs as numbers where supported and larger IDs as decimal strings.
  Keep saved replay checks, provider/library limits and the separate safe limit
  on the legacy completed Discord selector.
- **Discord decisions** — Bind fingerprinted pending and completed verification
  and correction controls to the saved notification and offered actions.
  Preserve exact BIGINT IDs in supported buttons and correction flows.
  Completed and pending controls retain separate authority.
- **Retry and notification integrity** — Capture current lineage when queuing,
  transfer verified request and webhook links atomically with the replacement,
  and recover committed results without repeating provider writes. Queue
  details show missing proof and when a saved local replacement has unverified
  routing. Malformed notification metadata no longer blocks valid cleanup.
- **Scheduled and diagnostic work** — Keep policy-library evidence loads
  compatible with the History schema. Attribute source-pair failures to their
  stage and distinguish a verified size or feature limit from an unavailable
  operation. Preserve cancellation, cooldown, and publication boundaries.

### Security

- **Review and analysis permissions** — Require administrators on prompt
  responses, suggestion Apply/Reject and manual analysis. Restrict manual
  analysis to one in-flight request per API process, and preserve authenticated
  reads, exact actor/target checks, saved receipts and existing write authority.
- **Production stack** — Ship Node 24.22.3 with bundled Undici 7.30.2 on Alpine
  3.24.4 and signed system zlib 1.4-r0. Keep npm/npx out of shipped layers.
  Source, builders and CI use npm/npx 12.2.2 with bundled ip-address 10.7.5.
  The historical npm 12.2.1 exception is retired for this release.
- **Dependency and workflow safeguards** — Update server HTTP, rate limiting,
  Discord and dotenv dependencies and scoped client test transport. Keep known
  builder-only advisory findings visible. Pin GitHub Actions and OSV Scanner,
  and retire the expired server-only deepmerge exception without weakening scans.
