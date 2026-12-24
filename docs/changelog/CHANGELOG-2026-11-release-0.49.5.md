# Changelog Archive: November 2026 v0.49.5 Release

> Preserved verbatim from revision `cb89ea1439de7b7bed8b31b480107064f0f71472` on
> 2026-12-23. Historical relative links are interpreted from the repository root.

[Root changelog](../../CHANGELOG.md) | [Release outcome](../architecture/release-0.49.5-beta-outcome.md)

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
