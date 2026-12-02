# Classifarr-to-Runbrace release receipt handoff

Status: proposed implementation baseline. This PR is documentation only. It
does not change CI, release behavior, credentials, schedules, or deployed
collectors.

## Goal and non-goals

Replace the one-minute release-change watcher with publisher-timed records
that Runbrace can verify and consume once. Keep the independent four-hour
cumulative Docker Hub sampler. Pull counts are repository-wide activity:
they are not unique installs or counts for a specific version. If the original
measurement was not durably retained, report a gap rather than backfilling
from a later count. Do not make Classifarr releases depend on Runbrace
availability, add an inbound endpoint, or require S3 or a paid service.

## Ownership and build order

| Owner | Deliverable |
| --- | --- |
| Classifarr | Versioned public wire contract and synthetic signed fixtures |
| Classifarr | Observation hooks, writer coverage, signing, and create-only publisher |
| Runbrace | Generic outbound receipt reader, verification, and durable intake |
| Metrics adapter | Existing collector integration, SQLite history and dashboard parity |
| Operators | Hosted-boundary qualification, shadow run, cutover and rollback |

1. Land the contract and cross-repository golden fixtures before enabling a
   producer or consumer. Use a fixture-only Ed25519 key. Include positive,
   missing, ambiguous, and rejected examples. Never ship a live signing key.
2. Wire the producer behind a disabled flag in
   [the release-promotion workflow](../../.github/workflows/promote-published-release-image.yml)
   and [promotion library](../../scripts/lib/releaseImagePromotion.mjs).
   Inventory every Docker Hub write path first. Start with version-tag
   publication, automatic and manual alias promotion, and automatic and
   manual cleanup in [CI](../../.github/workflows/ci.yml) and its reusable
   workflow. Keep registry cleanup separate from receipt retention. Classify
   deletes and unrelated tags explicitly. Identify any
   external writers and in-flight or re-run jobs. A GitHub Release ID alone
   does not establish which registry tags changed.
3. Implement the Runbrace reader and test it against the same fixtures.
   Keep all Classifarr-specific metric mapping in an adapter, not in generic
   Runbrace scheduling or receipt verification.
4. Qualify hosted test refs and disposable collector parity, then shadow the
   live watcher without inserting into the live metrics store. Cutover
   requires a separate approval; do not bundle it with this PR.

## Protocol and failure handling

Use deterministic, versioned Git references as the durable handoff, not
workflow artifacts or a hosted runner's temporary filesystem. Use a
dedicated evidence repository for production if approved, to keep receipt
credentials away from the product repository. Initially use only synthetic
test refs. The ref names and object contents must be safe to disclose if
public. Do not publish real receipts to a public repo without reviewing the
exact fields and approving that destination. Keep the allowlist disabled
until configured explicitly.

The contract defines three linked phases: intent, write started, and result.
The operation ID is deterministic across retries and derived from the
immutable release ID, publisher repository and logical operation/target,
not from a requested digest, source revision or runner attempt. Bind those
values inside the signed record so conflicting digests contend for the
same claim. A separately bound attempt ID identifies the winning writer.
Persist intent and the exact write-started record before the side effect.
Only the attempt that won creation and confirmed readback may write. On a
lost acknowledgement, read the exact ref back; only equal bytes settle
success. A different object or uncertain result stays held. No force update,
delete, lease takeover, or blind promotion replay. Do not block emergency
manual release recovery: use an explicit, audited break-glass procedure that
records the observability gap and does not manufacture a receipt. A later
intentional correction needs a separately authorized operation identity,
not a retry with a new key.

The contract must nail down:

- Schema version, exact UTF-8 canonical bytes, content hash, domain-separated
  Ed25519 signature, key ID, pinned trust roots and rotation rules.
- Release, source revision, registry/repository and alias, requested index
  and platform digests, previous digest, operation and attempt IDs, phase,
  previous record hash, observed before/after counts and UTC instants,
  outcome and reason. Bind only the fields applicable to each phase. Do not
  include tokens, internal hostnames, local file paths, or unreviewed logs.
- Observe immediately before the Docker Hub mutation and at the first
  point the new alias is independently verified. Instrument the existing
  pre-write and alias/graph verification boundaries; keep the native pull
  check and its final recheck intact. Add no extra image pull for sampling.
  Existing verification pulls may contribute to the cumulative counter.
  Use a bounded transition window when an exact transition time is unknown.
  Keep measurement times distinct from artifact publication and collector arrival times. Preserve
  verified Docker Hub evidence if GHCR later fails; keep the overall release
  workflow's original failure visible. An unchanged digest yields no
  release sample.
- A verified transition with no durable original count is a gap. A missing
  outcome after write started is unknown, not a no-op. Runbrace must neither
  resample on retry nor enqueue a new operation when the first one is
  uncertain. No cross-system atomicity is claimed.

The publisher must be narrowly authenticated and permitted to create
only the intended evidence refs in practice. Prove the effective permissions,
including the caller and reusable workflow (both currently use read-only repository
contents access in the promotion path), and block updates/deletes.
Prefer a dedicated publisher identity scoped to the evidence repo; do not
grant broad write permissions to pull-request CI or the collector. If GitHub
permissions and repository rules cannot enforce the desired boundary, keep
the gate closed rather than weakening it. Verify the effective rule,
bypass actors, and collisions with release or cleanup trigger patterns.
Operator signing/key rotation, retention and restore of the evidence store
need a documented runbook. Do not use artifacts as the source of truth.

## Runbrace intake and metrics

Use a bounded outbound HTTPS Git reader with an allowlist of hosts, repo,
namespace and protocol version. Pin exact ref targets and verify signatures,
canonical bytes, subject and predecessor hashes before admitting anything.
Test a clean reader with no publisher credentials. Denied, rate-limited,
redirected, partial or ambiguous reads stay held; a 404 is absence only if
expected visibility is established and no downstream orphan exists.
Do not treat an unsigned transport fixture as a valid receipt.

Map an authenticated observation to the original deterministic request,
keeping its ID, payload and deadline across restarts. Write the sample and
completion evidence atomically where possible; otherwise use persistent
reconciliation and hold uncertain outcomes. Only the existing collector
writer owns the metrics database. Exact replay returns the prior settlement,
changed bytes for a settled identity stay held, and a different count at the
same sample timestamp must not replace history. The arrival time is not the
observation time. Use bounded retry and persist progress; suppress repeated
alerts on unchanged holds. If a fallback check is needed for out-of-band
changes, use slower bounded reconciliation (15 minutes is the initial test
setting). It identifies discrepancies, not intermediate measurements.

## Acceptance checklist

- [ ] Cross-language fixtures pin the contract, signature bytes, hashes,
  phase ordering and version/key acceptance. Reject tamper, wrong subject
  or key, unsigned or expired input, invalid order and orphan states.
- [ ] Concurrent attempts, restart at each durable boundary, lost remote
  acknowledgement and winner readback prove at most one publisher
  effect. No-op, ambiguous write and missing original sample never add a
  fabricated count. Verified Hub evidence survives later GHCR failure.
- [ ] Read-only transport passes from the disposable collector runtime,
  without publisher credentials; timeouts, 403/429/5xx, ambiguous 404 and
  partial responses fail closed. Verify narrow immutable scope separately.
- [ ] The installed collector image copies the signed fixture into scratch
  SQLite exactly once across restart and lost acknowledgement, retaining
  exact observation timestamp, count and ID. Conflicts add zero rows;
  historical rows and the four-hour sampler are unchanged.
- [ ] CI discovers the contract tests automatically. Pull-request runs use
  local Git, scratch data and inert registry stubs, with no release or
  deployment credentials. Run lint, schema and cross-repository contract
  checks using the normal test entry points.
- [ ] Compare read-only shadow output with watcher data; verify all publisher
  routes and representative release, no-op, failure and gap cases. Compare
  existing dashboard queries and notifier conditions. Make missing evidence
  visible rather than hiding it behind a successful poll.
- [ ] Record the deployment baseline and rollback procedure. Switch off the
  minute watcher only for routes with independently verified coverage,
  after approval, shadow parity,
  and an operator-reviewed recovery drill. Restore the watcher if needed
  without deleting history, replaying old captures, or changing the
  four-hour baseline. The Dagu upgrade is a separate decision.

## Evidence at proposal time

Offline staging passed all 14 signed collector tests in both normal and
optimized execution. A separate unsigned synthetic tag proved public HTTPS
readback and exact tag protection configuration, not signature verification
in the deployed environment. Neither test qualifies live receipt writes,
production signing or the collector runtime. The next useful test is one
signed synthetic receipt through a disposable copy of the installed
collector, twice across restart, without any live mounts or credentials.
