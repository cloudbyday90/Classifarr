# Changelog Archive: November 2026 v0.49.4 Release

> Preserved verbatim from revision `e5cdf11c38e62152979d96c6e9849b9a756bd0ea` on
> 2026-12-13. Historical relative links are interpreted from the repository root.

[Root changelog](../../CHANGELOG.md) | [Release outcome](../architecture/release-0.49.4-beta-outcome.md)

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
