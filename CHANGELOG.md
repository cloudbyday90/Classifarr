# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Archived changelogs: [November 2026 v0.49.5 Development](docs/changelog/CHANGELOG-2026-11-pre-release-0.49.5.md) | [November 2026 v0.49.4 Development](docs/changelog/CHANGELOG-2026-11-pre-release-0.49.4.md) | [October 2026 v0.49.1–v0.49.2 Releases](docs/changelog/CHANGELOG-2026-10-releases-0.49.1-through-0.49.2.md) | [October 2026 v0.49.3 Release](docs/changelog/CHANGELOG-2026-10-release-0.49.3.md) | [October 2026 v0.49.3 Development](docs/changelog/CHANGELOG-2026-10-pre-release-0.49.3.md) | [October 2026 v0.49.2 Development](docs/changelog/CHANGELOG-2026-10-pre-release-0.49.2.md) | [October 2026 through v0.49.0](docs/changelog/CHANGELOG-2026-10-releases-through-0.49.0.md) | [October 2026 v0.49.1 Development](docs/changelog/CHANGELOG-2026-10-pre-release-0.49.1.md) | [October 2026 Pre-release Details](docs/changelog/CHANGELOG-2026-10-pre-release.md) | [August 2026 Release Details](docs/changelog/CHANGELOG-2026-08-releases.md) | [August 2026 Pre-release Details](docs/changelog/CHANGELOG-2026-08-pre-release.md) | [June 2026](docs/changelog/CHANGELOG-2026-06.md) | [May 2026 Late](docs/changelog/CHANGELOG-2026-05-late.md) | [May 2026 Early](docs/changelog/CHANGELOG-2026-05-early.md) | [April 2026](docs/changelog/CHANGELOG-2026-04.md) | [March 2026](docs/changelog/CHANGELOG-2026-03.md)

## [Unreleased]

### Added

- **Restore the backup taken before an update** — When an update has changed
  existing data, an administrator can restore the verified backup taken just
  before it, from the System page. They type the backup's short ID to confirm
  and restart; Classifarr then starts in upgrade maintenance and applies nothing
  until the restore is done or cancelled. The backup is checked again before
  anything is written, and the whole database is replaced in one transaction
  with progress and cancel; any failure leaves the database as it was and
  offers a retry. Afterwards the update stays held until an administrator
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
  seconds fails the run. It never connects to a running installation, and the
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
  by typing a fixed phrase. Adds `POST /api/upgrade/backup/cancel`, `retry`,
  `delete-oldest` and `attest` (administrator access sessions only, no API keys,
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
- **OCI gateway replacement with an unresolved alias write** — Replace the
  gateway after a lost reply. Verify exact readback, refuse replay with the
  fresh writer, and retain the unresolved job with one total upstream PUT.
- **OCI lost reply after alias acceptance rehearsal** — Disconnect the caller
  after Distribution accepts the PUT. Verify exact readback and refuse replay
  through the same gateway with one total upstream write.
- **OCI client disconnect rehearsal** — Disconnect an alias PUT before dispatch.
  Verify that the gateway observes the close and the original permit still
  allows one exact retry.
- **Overlapping OCI alias writes rehearsal** — Send two identical PUTs under
  one permit. Verify that Distribution records one write and that the alias
  returns the exact manifest bytes.
- **OCI alias permit withdrawal rehearsal** — Withdraw the exact alias permit after
  authority and projection verification. Verify zero upstream write attempts
  while custody stays unpaused and one exact write under a fresh permit in a
  separate control.
- **OCI publisher custody pause rehearsal** — Pause custody after an eligible
  alias PUT verifies its authority and projection. Verify refusal before
  forwarding and one exact write with the same credential and permit after unpause.
- **OCI writer credential rotation rehearsal** — Rotate the protected gateway
  writer after authority and projection verification. Verify the retired
  request receives a Bearer challenge and only the replacement reaches the registry.
- **OCI alias PUT race rehearsal** — Pause a genuine alias PUT after its
  PostgreSQL lookup, change the local projection, and verify the gateway
  refuses it before forwarding. Bind authority-backed permits to the enrolled job.
- **OCI authority-backed gateway rehearsal** — Require a fresh PostgreSQL
  admission and exact SQLite projection before forwarding. Verify that
  authority loss and an older or conflicting projection preserve the write hold.
- **OCI admission authority rehearsal** — Commit one exact signed admission in
  isolated PostgreSQL and verify that its SQLite projection can be rebuilt
  after a lost reply, primary restart, or older local restore.
- **OCI custody evidence inventory rehearsal** — Compare a pending admission,
  the committed pair after observer loss, and a matching older restore with a
  read-only verifier. Verify that the independent records still require a hold.
- **OCI custody observer loss rehearsal** — Kill the receipt observer before
  insertion and after commit. Verify that an empty journal keeps the gateway
  held and that a saved receipt permits exact checkpoint recovery without
  another registry write.
- **OCI custody completion recovery rehearsal** — Save a signed admission
  receipt before checkpoint finalization and kill the controller. Verify that
  exactly one fresh controller can finalize with matching custody evidence.
- **OCI custody freshness checkpoint rehearsal** — Persist a pending checkpoint
  outside the publisher SQLite pair before the covered admission. Refuse
  forwarding after a lost update or restore to two matching older copies.
- **OCI one-sided custody restore rehearsal** — Restore an older publisher
  primary and witness one at a time. Verify the running gateway refuses both
  mismatches and resumes reads when the committed pair is restored.
- **OCI custody commit acknowledgement rehearsal** — Kill the writer after
  alias admission commits and before it reports success. Verify exact replay
  preserves the single queued job and the existing registry write hold.
- **OCI custody rollback rehearsal** — Crash a writer after SQLite spills
  uncommitted pages to both custody files. Verify the read-only gateway blocks
  forwarding until the writable owner restores both copies, while the original
  unacknowledged registry write stays held.
- **OCI protected supervisor rehearsal** — Run the credential gateway against
  authenticated Distribution with read-only custody. Recover gateway ownership
  from its signed exit journal while keeping an unacknowledged index PUT held.
- **OCI supervisor exit journal rehearsal** — Qualify separate Linux identities
  for the supervisor, gateway and coordinator. Verify recovery from the exact
  exit proof after the supervisor dies before handoff. Preserve exact numeric
  generations and Boolean checkpoints in the local custody encoding.
- **OCI exit observer loss rehearsal** — Verify that a clean gateway exit
  leaves ownership and an unacknowledged registry write held when the observer
  dies before it saves the signed proof.
- **OCI predecessor exit evidence rehearsal** — Record the exact gateway's
  clean exit through an independently enrolled observer. Allow a fresh
  coordinator to retire that owner while preserving holds on unacknowledged
  registry writes.
- **OCI coordinator restart rehearsal** — Persist writer generations and
  ownership in a separately witnessed authority. Reject old grants and retain
  the ownership hold after an unverified predecessor exit.
- **OCI gateway replacement rehearsal** — Verify current authorization and
  original journal custody before reopening writer admission. Consume each
  live permit once and keep an unresolved write blocked across replacement.
- **OCI writer credential rotation rehearsal** — Verify that a revoked writer
  and a read-only recovery identity cannot change the protected registry.
  Keep promotion blocked if an already forwarded write loses its acknowledgement.
- **Durable OCI compatibility index acknowledgements** — Reserve the single
  PUT before sending it and persist its confirmed reply after the worker exits.
  Restarted recovery trusts the committed evidence. Unknown results keep
  promotion blocked.
- **OCI compatibility index reconciliation rehearsal** — Verify the original
  writer stopped and its request completed, then record independent index and
  proof readback before releasing a local hold. The rehearsal issues no retry PUT.
- **OCI referrer publication rehearsal** — Verify native attestation discovery
  and separately journal compatibility index writes. An unconfirmed index
  write keeps alias promotion held after restart.
- **Single-target registry and artifact custody rehearsal** — Verify exact
  writes against two disposable Distribution registries. Retain verified
  staged bytes across restart and hold effects whose replies are lost.
- **Single-target publisher rehearsal** — Bind each signed request to one
  enrolled repository and save one receipt after exact registry readback.
  Hold ambiguous writes across restart.
- **Publisher enrollment contract** — Document versioned requests and two
  repository enrollments. Verify that a mismatched caller, destination, source
  revision, or artifact digest creates no publication record.
- **Archived receipt and PostgreSQL journal rehearsal** — Pair sealed GitHub
  receipts with a stopped disposable writer's exact journal and keep the alias
  held while a verified claim remains open.
- **Local release publisher handoff** — Rehearse one paused-by-default queue
  for version images, attestations, and `latest` with signed intake, verified
  registry outcomes, and stale-restore detection.
- **Archived provider receipt fixture** — Verify the five sealed synthetic
  receipts through a read-only GitHub observer after the writer freeze.
- **Read-only provider receipt export rehearsal** — Verify a sealed namespace
  through bounded tag pages, exact annotated refs, and original signatures.
- **Read-only release receipt cutover assessment** — Compare the legacy journal
  and signed receipts to one stopped writer's snapshots and report alias holds.
- **PostgreSQL release receipt custody rehearsal** — Exercise bounded legacy
  evidence import, a shared v1/v2 gate, and a fenced standby promotion locally.
- **Offline release receipt custody** — Rehearse one durable alias gate for
  v1 and v2 receipts with signed evidence, restart checks, and a legacy fence.
- **Offline release receipt v2** — Define a provider-neutral signed format,
  a version-aware verifier, and shared Node and Python conformance fixtures.
- **GHCR staged copy verification** — Qualify reading the preserved build
  and destination copy proofs from the same pinned registry digest locally.
- **GHCR fixture upload denial** — Verify manifest reads and an explicit
  upload denial for a read-only Actions job on the existing private fixture.
- **GHCR fixture metadata verification** — Check the reviewed package ID,
  private visibility, and reported source link in the writer and reader.
  Document the package administrator's grant review before rehearsal.
- **GHCR signer source verification** — Compare the disabled signer's
  complete GitHub tree with an exact reviewed Classifarr commit.
- **Private GHCR rehearsal baseline** — Seed a synthetic fixture from a
  private repository and verify its exact digest with a read-only job.
- **GHCR fixture privacy guard** — Require verified private visibility and
  exact baseline readback before an isolated rehearsal writes a manifest.
- **GHCR production grant review** — Record the production package's
  inheritance and Actions repository access for the isolated rehearsal.
- **Isolated GHCR rehearsal** — Add separate writer and reader checks and
  stop fixture publication when GHCR leaves production scope unverified.
- **Staged copy attestation** — Bind the original repository and copied
  digest to a destination claim while preserving the original build proof.
- **Docker Hub provenance rehearsal** — Verify registry-local bundles for
  both signed Docker Hub hostnames and reject a hostname mismatch.
- **Registry-local provenance rehearsal** — Verify a real GitHub-signed
  OCI bundle with exact repository, digest, signer, and run identity.
- **Release staging copy rehearsal** — Verify exact OCI content, embedded
  attestations, referrers, and distinct destination evidence on local registries.
- **Release registry grant review** — Assess redacted provider grants and
  publisher bindings offline before planning a credential cutover.
- **Release alias failover qualification** — Verify synchronous standby
  readback, safe promotion, and scoped PostgreSQL writer and observer roles.
- **Release alias PostgreSQL store** — Qualify atomic journal enrollment,
  cross-connection fencing, and crash recovery on disposable PostgreSQL.
- **Release alias manifest transport** — Qualify authenticated, journaled
  manifest writes on loopback HTTPS and document public registry custody.
- **Release alias dispatch journal** — Qualify durable per-registry reservations,
  exact manifest acknowledgements, and fenced drain evidence locally.
- **Release alias reconciliation** — Qualify evidence-bound settlement for
  fully completed paired promotions, with a separate durable audit entry.
- **Release alias admission** — Qualify a durable claim across the paired
  Docker Hub and GHCR aliases, with exact settlement and no automatic takeover.
- **Hosted receipt storage** — Add a synthetic GitHub store adapter and
  verify exact receipt bytes and protected reference behavior.
- **Docker Hub alias evidence** — Qualify an opt-in promotion publisher
  with durable claims, exact readback, and no replay of uncertain writes.
- **Release promotion receipts** — Define a versioned, signed wire format
  and add synthetic Node and Python checks for exact stage and observation
  evidence.

### Changed

- **Migration runner rules** — Starting the server directly now refuses a
  database whose migration ledger lists files this build does not have, as the
  Docker and maintenance paths already do, and the log says how to recover.
  New migration files declare their class on line 2 and run under a per-file
  limit (5 s lock wait, 90 s per statement and per file).
  `npm run migration:check` lints these rules, and each applied migration logs
  its duration.
- **Server analysis tooling** — Update knip to `6.53.0` and globals to
  `17.15.0`, and review knip's new `globster` dependency.
- **Server YAML parsing** — Update js-yaml to `5.5.1`, which rejects content
  after a document end marker on the same line and quotes ambiguous keys and
  date-like strings when dumping.
- **Root HTTP client** — Update root axios to `1.22.0`, which moves proxy
  environment lookup into axios. Verify proxy and `NO_PROXY` routing and keep
  the reviewed `follow-redirects` pin.
- **Workflow Node setup** — Update every `actions/setup-node` pin to `7.2.0`
  and advance the exact revision asserted by the workflow contract checks.
- **Retry refusal measurement** — Verify current retained coverage on the
  approved local instance with a bounded, aggregate-only read.
- **Offline retry refusal coverage** — Add an exact retained denominator
  and report both sample limits against the same read-only snapshot.
- **Retry refusal assessment study** — Measure sample coverage and read latency
  on three disposable PostgreSQL profiles at the default queue row cap.
- **Retry refusal assessment** — Qualify a bounded, read-only snapshot that
  counts exact source links, retained proofs, ownership and completion evidence.
- **Release receipt verification** — Test signed publisher isolation when
  two repositories use the same release ID and registry target. Verify
  adjacent publisher IDs, reject numeric identifiers before signing, and
  verify that v1 refuses unknown versions, other signature domains,
  escaped duplicate fields, and invalid UTF-8.
- **History provenance verification** — Exercise configuration export and
  merge restore across two PostgreSQL databases with colliding History IDs.
  Document where current consumers resolve those IDs.
- **GHCR fixture rehearsal** — Record the reviewed package grants and the
  hosted writer result. A separate read-only job verified the existing image
  by tag and digest after the original reader stopped on a source link.
- **Trivy workflow dependency review** — Record the transitive lockfile
  pilot and the repository and owner checks needed for hosted adoption.
- **Copyright Compliance** — Lock the workflow's two pinned actions and
  verify their reviewed GitHub owner and repository identities in CI.
- **Workflow dependency review** — Document the Copyright Compliance lockfile
  pilot, including reproducible generation and repository identity checks.
- **Server tooling** — Update ESLint to `10.16.0` and Knip to `6.49.0`,
  and record the verified ESLint version for ingestion ownership review.
- **Code scanning** — Update all four CodeQL Action pins to `4.39.5` and
  advance the exact revision asserted by the workflow tests.
- **Server development tooling** — Update Node 24 type declarations,
  `eslint-plugin-n`, and Knip after verifying lint and dependency analysis.
- **Initial establishment restore verification** — PostgreSQL tests check
  exact restored links and preserved manifests for routed and unrouted
  policies across repeated configuration restores.
- **Queue evidence verification** — PostgreSQL regression coverage verifies
  that exact task IDs and attempts stay bound through question reduction.
- **Observed-evidence backup verification** — PostgreSQL regression coverage
  checks historical retention markers, remapped owners, and redaction after
  configuration restore.

### Fixed

- **Scheduler database contention** — Scheduled tasks now start through a
  bounded admission gate sized from the database pool, so tasks that hold an
  advisory-lock connection can no longer exhaust the pool at five-minute
  boundaries and stall other tasks, the queue worker and web requests for
  about 16 seconds. A task that cannot start within 15 seconds skips that tick
  with a logged reason and runs at its next one. Scheduled-task failure logs
  carry a fixed cause ID instead of raw driver text. Pool size, timeouts and
  retries are unchanged.
- **Enrichment retry wake-ups** — Follow-up wake-ups requested during the
  scheduled retry pass now run instead of failing against the pass's already
  released advisory-lock context, so retry backlogs, provider-wait hints and
  maintenance continuations proceed between minute ticks rather than one batch
  per minute. The repeated `Error processing enrichment retry queue` log entry
  is gone, and scheduler shutdown cancels a pending wake-up. Lock-ownership
  checks are unchanged.
- **Error log persistence** — Errors and warnings raised after a database
  advisory-lock scope has closed, or after its lock connection was lost, are
  now saved to the error log and appear in the Logs view instead of being
  dropped with only a generic stderr notice. Lock-ownership checks for all
  other database work are unchanged, and the stderr fallback remains for real
  database outages. The RAG logger's three fallback warnings (`Failed to log
  second-pass stage event`, `Failed to log RAG error` and `Failed to log RAG
  operation`) and `Failed to persist rag loop stage logs` now carry a fixed
  cause ID, such as `database_lock_scope_closed` or `database_connection`,
  under Additional Data, so a refused RAG log write names its cause. No driver
  text, SQL or stack is stored. A checked-out connection lost without a driver
  error now reports `database_connection` instead of `unclassified` in these
  rows and in scheduler and native-intent failure logs, and native-intent
  reconciliation counts it as a transient database failure, like other
  connection losses. When the library comparison incident ledger cannot be
  read or updated, `Library comparison incident persistence deferred` is now
  saved as a warning in the Logs view with the failed step and a fixed cause
  ID, instead of appearing only in the container log. It repeats at most once
  an hour per step and cause; a lost lock connection is still reported by the
  scheduled task failure instead.
- **Native-intent reconciliation failures** — Record a pass that cannot get
  a database connection as a transient failure with a fixed cause in the log
  and bug report. Save control state again so failures reach the circuit
  breaker and emergency stop and resume work. Run at minutes 3, 13, 23, 33,
  43 and 53, away from the shared five-minute task burst.
- **Retry refusal sample order** — Select the highest queue IDs numerically
  across digit boundaries before returning exact decimal text.
- **Retry ownership transfer** — Verify the exact saved task ID against
  the active worker claim, including legacy numeric IDs through BIGINT maximum.
- **History Retry Task IDs** — Preserve exact legacy task IDs in outcome
  edits and display them in History through the BIGINT maximum.
- **History outcome edits** — Preserve exact stored replacement IDs and
  transition references when updating an outcome. Lock standalone edits
  through the same transaction boundary.
- **History replacement references** — Preserve exact legacy numeric
  replacement IDs in History list, detail, and timeline responses.
- **History timeline event IDs** — Preserve exact BIGINT IDs in timeline
  events while keeping safe IDs numeric.
- **History detail and profiles** — Validate exact History IDs before lookup
  and prevent caching of administrator detail and profile responses.
- **Discord delivery identity** — Reject inexact History IDs before delivery
  and include the largest valid History ID on the first review page.
- **Backup evidence provenance** — Reject inexact source History IDs before
  configuration restore. Preserve exact BIGINT references across backup and
  restore, even when the destination has no matching History row.
- **GHCR rehearsal linking** — Omit repository-linking image metadata so
  the synthetic writer follows the unlinked package policy.
- **GHCR fixture grants** — Require an explicit fixture-only Write grant
  for the rehearsal repository before qualifying its writer and reader.
- **GHCR rehearsal target** — Bind the writer and reader to the same reviewed
  private package while keeping the signer repository fixed.
- **Inventory ownership CI** — Record the exact review of the isolated
  PostgreSQL alias custody store.
- **Initial establishment rollback readiness** — Report maintenance review
  when a restored snapshot lacks verified evidence or its saved manifest
  belongs to different policy or library IDs.
- **Initial establishment reversion** — Require the exact saved receipt and
  creation event before reverting a snapshot or replaying its result.
- **Initial establishment rollback provenance** — Retention attributes
  expired snapshots to their verified creation event. Backup restore
  rejects ambiguous establishment references before writing.
- **Conversion rollback provenance** — Post-upgrade conversion and native
  intent reconciliation record the exact rollback snapshot ID. Backup
  restore preserves its verified link for later redaction.
- **Rollback snapshot restore** — Fresh redaction retains verified
  creation-event provenance when configuration restore remaps rebuild
  snapshot IDs.
- **Queue decision evidence** — The witness endpoint and queued evaluation
  report preserve exact History IDs above the JavaScript safe-integer limit.
- **Queue task actions** — Retry, dismiss, cancel, and manual classification
  target exact BIGINT task IDs and refuse invalid task selectors.
- **Queued evaluation** — Decision witnesses and sweep reports preserve large
  queue task IDs, and polling requires evidence tied to the submitted task.
- **Queue identity repair** — Metadata checks, repair commands, and selected
  backfill preserve exact BIGINT task IDs and readiness cursors.
- **Classification diagnostics** — Metadata-failure details, bug reports, and
  exports retain exact queue task IDs above JavaScript's safe-integer limit.
- **Historic route-safety refresh** — Retry receipts bind exact BIGINT queue
  task IDs so valid retries can commit and reconcile at large IDs.
- **Classification intake** — Lifecycle receipts retain exact BIGINT queue
  task IDs for private reporting after queue cleanup.
- **Request-import outcomes** — Terminal queue results retain exact BIGINT
  History references in their event keys and outcome summaries.
- **Discord pending-answer intake** — Derived event keys preserve exact
  History IDs and complete native fingerprints within the existing limit.
- **Manual corrections** — Correction outcomes, evidence, and receipts stay
  bound to the selected History row for exact BIGINT IDs.
- **pgvector recall audit** — Target exact BIGINT History IDs and reject
  malformed or conflicting selectors before querying embeddings.
- **Web-search provider diagnostics** — Keep large health-event and route
  decision IDs exact so distinct records retain their own row identity.
- **Native-intent reversion** — Bind new reconciliation holds to the exact
  rollback event for their policy and preserve large event IDs during reentry.
- **Native-intent rollback snapshots** — Restore the requested snapshot and
  its intended authority with exact BIGINT IDs in replay and audit records.
- **Initial native intent establishment** — Preserve exact BIGINT receipt
  IDs in establishment, replay, and readiness, and read the declared rules
  for the saved intent.
- **Library rebuild rollback evidence** — Carry exact snapshot IDs through
  cutover and removal readiness, and refuse ambiguous historical
  numeric audit references.
- **Library rebuild execution evidence** — Preserve exact gate IDs through
  replacement and removal readiness, and verify the gate acknowledgement
  before replacement commits.
- **Library rebuild replacement events** — Keep event IDs exact through
  replacement and removal readiness, and verify the saved event link
  before replacement commits.
- **Library rebuild capture events** — Preserve exact event IDs in capture
  and replay receipts, and verify the saved event link before committing.
- **Library rebuild verification runs** — Keep exact receipt IDs from claim
  through removal readiness and require capture evidence before using a
  large pending verification link.
- **Native policy loading** — Load rules, templates, validation, routing,
  and evidence for exact BIGINT intent IDs in the policy engine's bulk read.
- **Library rebuild replacement intents** — Keep generated intent IDs
  exact through dependent writes, replay, and removal readiness.
- **Library rebuild original intents** — Preserve exact intent IDs
  from acceptance through verification, capture, and removal readiness.
- **Rollback snapshot retention** — Preserve exact BIGINT snapshot, intent,
  and source event IDs, and keep redacting expired payloads when capture
  provenance is unavailable.
- **Observed-evidence retention** — Preserve exact BIGINT snapshot, intent,
  and establishment IDs and verify the saved marker before redaction commits.
- **Policy-change outcome observation** — Accept exact BIGINT source receipts
  and verify the private receipt link before saving an observation.
- **Native intent change receipts** — Preserve exact receipt, target intent,
  and migration event IDs, and require stored evidence to replay large links.
- **Active-intent integrity report** — Preserve exact BIGINT intent IDs in
  duplicate findings and block repair candidates when identity evidence is incomplete.
- **Policy-purpose lifecycle reports** — Require saved attempt proof before
  counting native changes with large intent or migration event IDs.
- **Policy-purpose rebuild receipts** — Verify saved capture and replacement
  evidence before counting a library rebuild with large linked IDs.
- **Policy-purpose establishment receipts** — Count an initial establishment
  only when its revision-one intent and saved migration event agree.

### Security

- **Server HTTP transport** — Update undici to `8.14.1` to address the
  high-severity advisories published with it, including GHSA-fgj4-8x8v-fqhm,
  GHSA-5p8q-mfqp-v63m and GHSA-v75p-g438-v7rr. Verify that the redirect and
  cache composition guard, header handling, TLS identity checks and
  content-encoding refusal are unchanged.
- **Protocol buffer decoding** — Update the server's development protobufjs
  to `7.6.6` to address GHSA-vr58-973w-rrxh and GHSA-85hq-9rm8-3w8q, keeping
  its install script denied.
- **Glob matcher cache** — Update minimatch to `11.0.10` in both workspaces
  to address GHSA-3924-r96c-gp9w. Verify that an inherited options key no
  longer changes later matches.
- **Development dependency security** — Update `cross-spawn` and `glob` in
  both workspaces to address published security advisories. Verify ordinary
  Windows process arguments and file matching through the installed consumers.
- **Server WebSocket dependencies** — Update Engine.IO, ws, and the
  Socket.IO adapter to address the December 2026 transport advisories.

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

## [v0.49.4-beta] - 2026-11-02

**TL;DR:** Clearer movie/TV purpose evidence, explicit History assessments and
compact automatic evaluation summaries make classification disagreements easier
to investigate. Database-failure handling, bounded background reads, capture
ownership and logging are hardened. These changes do not establish an accuracy
rate or retroactively turn current media placements into confirmed labels.

Development entries were consolidated on 2026-11-02. The
[complete original record](docs/changelog/CHANGELOG-2026-11-pre-release-0.49.4.md)
preserves intermediate implementation details, decisions and dependency reviews.

### Added

- **Automatic evaluation visibility** — Independent provider-free evidence-gap
  and destination-review jobs save bounded aggregates in existing administrator
  Evaluation progress. Missing, empty, deferred, failed and stale states remain
  distinct; protected status reads never trigger work. Routine use needs no CLI
  command or extra dashboard.
- **History assessment** — Eligible completed automated decisions can be assessed
  against their preserved original destination through an actor-bound,
  ten-minute administrator reference and one atomic feedback receipt. Exact
  replay recovery preserves statistics semantics without moving media,
  reclassifying, creating rules or granting additional learning authority.
- **Prospective evidence** — Freeze typed ranking identity, successful explicit
  choices and the retained complete live policy pool, including matched purpose
  proof. Immutable classification/event binding, conflict checks and holdouts
  preserve separate confirmation/change cohorts and explicit legacy gaps.
- **Private developer diagnostics** — Optional bounded aggregate, disagreement
  and policy-context modes retain separate original/policy/experimental meanings.
  Whole-window validation precedes the 50-case / 1-MiB display cap; titles, raw
  contracts, actor identifiers and credentials remain excluded.
- **Development housekeeping** — A discoverable maintenance skill inventories
  local growth and removes only verified stale Classifarr artifacts while
  protecting recovery assets, current evidence, worktrees and other projects.

### Changed

- **Upgrade and retention** — Eight startup migrations add prospective evidence,
  review references, aggregate checkpoints and private capture claims. Back up
  database/appdata/encryption keys and stop older shared-database writers before
  upgrading. Thirty-day evidence payloads expire without refilling tombstones;
  portable exports omit diagnostics, restores clear transient checkpoints and
  invalidate claims, and History deletion cascades applicable child evidence.
- **Runtime dependencies** — Root/client Axios is 1.21.0 and server dotenv is
  18.0.9, preserving authentication, CSRF, cancellation, environment precedence
  and explicit no-replay behavior. Node 24.22.1 and npm 12.2.1 remain pinned.
- **Build and analysis tooling** — Client Vite 8.3.5/PostCSS 8.5.32 and both ESLint
  10.14.0 graphs have real-tool controls; updated Vue/server lint plugins and
  Knip preserve rule policy. Retain vue-tsc 3.3.13 after five 3.3.14 regressions.
  Ownership parser review preserves bindings, classifications and unresolved debt.
- **CI publication controls** — Docker Login 4.7.0 and CodeQL 4.39.1 use full SHA
  pins, retaining workflow permissions, event restrictions, promotion provenance
  and failure checks.

### Fixed

- **Purpose authority and explanations** — Shared provenance checks and v2
  evidence cards distinguish declared, inferred, mixed and unknown purpose.
  Declared specialized support requires genuine bound declared-rule matches;
  inferred rules keep ranking/comparison roles. Saved policies, numeric scores,
  thresholds and legacy statistics are not silently rewritten.
- **Refresh storage failures** — Database-proven disk-full failures retain safe
  incident diagnostics, preserve completed database caches and delay heavy work
  for one hour. Bounded readiness warnings distinguish genuine database evidence
  from provider errors or local cancellation. Holds are process-local; no file
  deletion, restart or proven storage recovery is implied.
- **Background read lifecycle** — Three-second readiness/workload budgets cover
  pool wait and result acceptance, with bounded cancellation cleanup and fixed
  admission slots held through actual acquisition settlement. Preserve fresh
  reservation checks and existing provider limits; cooperative stop does not
  promise immediate SQL/provider termination or whole-worker shutdown.
- **Capture durability** — Acknowledged owner claims guard reservations,
  checkpoints, publication, rotation and finalization. Cleanup remains admitted,
  valid longer cooldowns and charged attempts survive, and uncertain commits are
  not replayed or refunded. Serialized maintenance protects time-sensitive
  pruning; permanent stop is rechecked after outer maintenance settles.
- **Publication regression protection** — Real PostgreSQL tests verify healthy
  capture/evaluator exclusion through queued writes, rollback and delayed/lost
  acknowledgements. Runtime progression SQL stays unchanged because the shared
  admission boundary prevents the hypothesized healthy-worker interleaving.
- **Logging resilience** — Logging-only bounded data projection preserves safe
  context, redaction and record identity without invoking accessors or hooks.
  Persistence failure emits fixed text at most once a minute while every normal
  INSERT is still attempted. Native stack/record limits remain separate.

### Security

- **HTTP parser patches** — body-parser 2.4.0 and qs 6.16.1 address decoder-crash
  and coercion defects, retaining normal/restore HTTP limits, CSRF and maintenance
  restrictions. Zstandard support is available on the pinned Node runtime.
- **Redirect credentials** — Both root/client follow-redirects copies are exactly
  1.16.2, fixing cross-realm custom-header filtering across origins while retaining
  legitimate same-origin and Axios behavior.
- **Request counting and lint parser** — express-rate-limit 8.7.2 fixes upstream
  cross-window un-counting without changing application policy. Markdownlint's
  scoped RE2JS 2.8.7 override patches lookbehind-scanning work; the inspected lint
  path did not enable that vulnerable condition.
- **Tooling traversal patches** — Pair exact glob 14.0.3/minimatch 11.0.4
  overrides in server/client, with cancellation, bounded expansion and real
  consumer controls. Repair integration setup through supported parent deletion
  while preserving immutable evidence guards and release gates.
- **Advisory triage and residual risk** — Keep full development audits visible.
  A server-local deepmerge OSV entry expires November 9 and cites the official
  rejected CVE; it does not claim remediation. The maintainer explicitly accepts
  npm's separately bundled moderate ip-address finding for v0.49.4-beta only,
  conditional on all other fresh gates. Verified remediation is required before
  later releases; workspace overrides do not patch npm.
