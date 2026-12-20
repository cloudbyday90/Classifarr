# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Archived changelogs: [December 2026 v0.49.6 Development](docs/changelog/CHANGELOG-2026-12-pre-release-0.49.6.md) | [November 2026 v0.49.4 Release](docs/changelog/CHANGELOG-2026-11-release-0.49.4.md) | [November 2026 v0.49.5 Development](docs/changelog/CHANGELOG-2026-11-pre-release-0.49.5.md) | [November 2026 v0.49.4 Development](docs/changelog/CHANGELOG-2026-11-pre-release-0.49.4.md) | [October 2026 v0.49.1–v0.49.2 Releases](docs/changelog/CHANGELOG-2026-10-releases-0.49.1-through-0.49.2.md) | [October 2026 v0.49.3 Release](docs/changelog/CHANGELOG-2026-10-release-0.49.3.md) | [October 2026 v0.49.3 Development](docs/changelog/CHANGELOG-2026-10-pre-release-0.49.3.md) | [October 2026 v0.49.2 Development](docs/changelog/CHANGELOG-2026-10-pre-release-0.49.2.md) | [October 2026 through v0.49.0](docs/changelog/CHANGELOG-2026-10-releases-through-0.49.0.md) | [October 2026 v0.49.1 Development](docs/changelog/CHANGELOG-2026-10-pre-release-0.49.1.md) | [October 2026 Pre-release Details](docs/changelog/CHANGELOG-2026-10-pre-release.md) | [August 2026 Release Details](docs/changelog/CHANGELOG-2026-08-releases.md) | [August 2026 Pre-release Details](docs/changelog/CHANGELOG-2026-08-pre-release.md) | [June 2026](docs/changelog/CHANGELOG-2026-06.md) | [May 2026 Late](docs/changelog/CHANGELOG-2026-05-late.md) | [May 2026 Early](docs/changelog/CHANGELOG-2026-05-early.md) | [April 2026](docs/changelog/CHANGELOG-2026-04.md) | [March 2026](docs/changelog/CHANGELOG-2026-03.md)

## [Unreleased]

### Changed

- **Code scanning** — Update all four CodeQL Action pins to `4.39.7` and
  advance the exact revision asserted by the workflow tests.
- **Server dependencies** — Update helmet to `9.0.0`, express-rate-limit to
  `8.7.6` and js-yaml to `5.6.0`. Verify that the application and restore
  security headers are unchanged in every header configuration.
- **Server tooling** — Update `@types/node` to `24.19.5` and Knip to `6.55.0`.
- **Rate limiting** — Use express-rate-limit's named `rateLimit` export, which
  removes its default-export deprecation warning. Lint rejects the default
  export, including a dynamic import. Limits and responses are unchanged.
- **Test reliability** — Server and client tests that start a separate Node
  process share one helper. It ends a stuck process and every process it
  started after a fixed 60 seconds, and reports the command, elapsed time and
  end of the error output. Tests no longer fail when a busy machine starts
  processes slowly. A check rejects new tests that start Node directly.
- **History status** — History shows a Status column. The record detail shows
  the status, its reason and links to the retry task or the newer record. The
  detail heading reads "Final Outcome" only for a final result.
- **Slow-query warnings** — Each warning names the operation that ran the
  query: the scheduled task, the queue task type or the API route pattern. It
  never includes query values, addresses or query strings. Setting
  `POSTGRES_SLOW_QUERY_THRESHOLD_MS` to `0` now turns the warnings off, as
  documented, instead of logging every query. A value that is not a whole
  number keeps the `500` ms default.
- **Needs Attention** — The count matches the list, with no seven-day limit.
  The panel shows the last automatic re-run of waiting decisions: when it ran
  and how many decisions it re-ran, skipped or could not re-run.

### Removed

- **Prompt queue endpoints** — `GET /api/prompts/pending`,
  `GET /api/prompts/batch` and `POST /api/prompts/:id/respond` return `410`
  with directions to the Command Center. `GET /api/prompts/:id` is unchanged.

### Fixed

- **Slow queue refill** — The scheduled search for items that still need
  metadata took two to four seconds every few minutes on libraries of a few
  thousand items, because the database compared every item with every item on
  the page. It now reads each page once and checks queued work in a single
  pass, so its cost grows with the page, not with the page times the library.
  The items it finds are unchanged.
- **Records stuck waiting** — On upgrade, every History row that earlier
  versions left waiting is repaired, and the waiting status is retired. A row
  with a newer record for the same item is marked as replaced by it. A row
  whose task is still running links to that task. A row whose task ended, or
  whose outcome is unknown, becomes failed with a manual Retry Classification
  action. Rows are never deleted, each repair is noted on the row, and their
  unread notifications are marked read.
- **Retried records that never showed their result** — When a classification
  task started from a History row finishes, the row now links to the record
  the task saved and shows "Replaced by newer record". A task that finishes
  without saving a record shows "Re-run found nothing to record". A task that
  saved a record and then failed links to that record. Before tasks are removed
  from the queue, including by the automatic cleanup, their History rows are
  updated. A daily check updates any row left over, including rows from earlier
  versions, using only exact evidence; a row with no evidence left shows
  "Re-run finished; result not linked". The Command Center shows the check's
  last result.
- **Stale decisions** — The daily re-run of unanswered decisions no longer
  leaves a History row in `pending`. It uses the classification retry path: the
  original row becomes reclassified with a link to its new task, a duplicate
  live task is not created, and its in-app notification is removed. Each item
  is re-run automatically at most once, including items re-run by earlier
  versions.
- **Retry tasks that end without a result** — When a classification task
  started from a History row fails for good, is cancelled or is dismissed, the
  row is reopened as failed with a Retry Classification action. Retrying the
  task from the queue restores the original link. A new task column records
  which History row each retry task came from.

### Security

- **Version parsing** — Update every semver copy in both workspaces to address
  GHSA-rfgr-cjwv-66j6: `7.8.6` for jsonwebtoken and the development tooling,
  and `6.3.2` for the server's remaining 6.x tooling copy.
- **Client build tooling** — Update the exact Vite pin to `8.3.7` to address
  GHSA-p4f5-76q4-ffq7. Verify the production build, production policy route
  assets and client tests.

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
