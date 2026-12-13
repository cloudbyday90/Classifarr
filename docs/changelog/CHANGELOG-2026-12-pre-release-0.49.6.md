# Changelog Archive: December 2026 v0.49.6 Development

> Original Unreleased record preserved verbatim from revision
> `e5cdf11c38e62152979d96c6e9849b9a756bd0ea` on 2026-12-13. The root changelog
> consolidates current system outcomes for release review. Intermediate
> observations and approvals below are historical, not new authority.

[Root changelog](../../CHANGELOG.md) | [Release notes](../../RELEASE_NOTES.md)

## [Unreleased]

### Added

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
