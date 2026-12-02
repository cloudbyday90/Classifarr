# Classifarr-to-Runbrace release receipt handoff

Status: phase 1 implementation baseline. This revision changes only the
design document. It does not change CI, release behavior, credentials,
schedules, or deployed collectors.

## Goal and non-goals

Replace the one-minute release-change watcher with publisher-timed records
that Runbrace can verify and consume once. Keep the independent four-hour
cumulative Docker Hub sampler. Pull counts are repository-wide activity:
they are not unique installs or counts for a specific version. If the original
measurement was not durably retained, report a gap rather than backfilling
from a later count. Do not make Classifarr releases depend on Runbrace
availability, add an inbound endpoint, or require S3 or a paid service.

## Scope of PR #601: phase 1 only

The original design treated the Classifarr handoff as one end-to-end feature.
The revised design makes Runbrace repository- and provider-agnostic.
Classifarr is the first producer of a custom observation; it is not a built-in
Runbrace source. Keep this PR limited to the **wire contract and shared
synthetic fixtures**. Runtime and deployment sections below are requirements
for later work, not permission to implement or enable them in this PR.

| Phase | Owner | Deliverable and exit criteria |
| --- | --- | --- |
| 1: Contract and fixtures (this PR) | Classifarr, reviewed against Runbrace | Versioned schema, byte/signature and stable identity rules, synthetic examples and offline verification. A second arbitrary synthetic publisher must validate without a Classifarr repo, account, endpoint, key, registry, or hard-coded name. No runtime or workflow changes. |
| 2: Generic source ingestion (separate Runbrace PR) | Runbrace | Configured source adapter, public GitHub release/tag reads, private read-only access, durable identity and cursor, and signed receipt verification against phase 1 fixtures. Test two unrelated repos by changing only configuration. No Classifarr publisher deployment. |
| 3: Producer wiring (Classifarr follow-up) | Classifarr | Disabled-by-default issuance at the existing promotion boundaries, complete registry-writer inventory, protected receipt storage and independent signing. No changes to the generic Runbrace reader. |
| 4: Shadow and cutover (separate approval) | Runbrace metrics adapter and operators | Disposable collector validation, dashboard and notifier parity, rollback, then separately approved schedule changes only for verified routes. |

### Phase 1 handoff to phase 2

- Separate the transport-independent receipt envelope from the typed
  observation payload. The envelope carries version, issuer, stable
  operation identity, phase, attempt, key ID, and predecessor reference.
  The Classifarr Docker Hub observation is one named payload type, not a
  required field set for every producer. A different publisher must be
  able to issue the same payload type. Add explicit version and payload
  compatibility rules; do not silently coerce unknown versions or types.
- Define canonical bytes, the identity derivation, hashes and signature
  inputs once; publish a deterministic fixture manifest with expected
  decisions. Include a valid chain for each synthetic publisher, no-op,
  missing outcome, verified transition with a lost sample, invalid
  signature, orphan, and exact/conflicting replay. Use fixture-only keys.
  A signed receipt may identify its own issuer and key ID, but it cannot
  choose which key the reader trusts or where the reader connects.
- Keep Git ref naming and provider access in the transport profile, not the
  generic envelope or core condition identity. The GitHub repository storing
  receipts may differ from the publisher repository named in a receipt.
  Scope operation identity and trust to the configured source and publisher
  so two repositories cannot deduplicate each other's events.
- If phase 1 hard-codes Classifarr, GitHub access, or Docker Hub fields in
  the generic envelope, refactor those assumptions out now. Preserve the signed-byte contract
  and rerun all fixtures after a refactor. If bytes or identity deliberately
  change before release, regenerate fixtures and explain the change here;
  after release, version the change instead of reinterpreting old receipts.

### Phase 2 configuration and behavior

- A Runbrace source has a stable source ID, provider/host, repository
  identity, stream mode, polling settings, and optional credential
  reference. Signed streams also set namespace, allowed publisher and
  payload types, protocol versions, and trust keys. Resolve a repository
  ID once and detect a name being retargeted to a different ID. Store
  credential references, not credential values, in source config.
- Start with GitHub releases and refs as standard read-only queries;
  public repos require no app or publisher changes. For selected private
  repos, use a read-only GitHub App installation with **Contents: Read**
  and short-lived installation tokens. Bind each credential to its
  configured GitHub host and installation. Use bounded polling, cursors
  and backoff; a denied source is not an empty source. GitHub facts are
  not publisher-signed Docker Hub observations.
- Verify opt-in signed receipt streams separately; normalize authenticated
  events into the same durable intake as other source adapters. Future
  providers implement read/normalize behavior, not Classifarr rules.
  Do not let source data select arbitrary URLs or credentials. Keep
  publishing/signing keys and Git write access out of Runbrace.

Reuse Runbrace's draft [normalization contracts](https://github.com/cloudbyday90/Runbrace/tree/main/docs/contracts/input)
and [identity contracts](https://github.com/cloudbyday90/Runbrace/tree/main/docs/contracts/identity)
as the starting point. Check the actual implementation before assuming
those public contracts already have a runtime. The source adapter returns
typed native observations. Shared intake owns registered source generation,
local UUIDv7 assignment, receipt time, and occurrence/delivery deduplication.

Exercise the same release reader against Classifarr and Dagu through config
alone. Define a first-poll baseline, replay/cursor behavior, and explicit tag
and native release metadata filters. Test that a beta-looking tag does not
override the API's prerelease flag and that a Helm chart release cannot be
mistaken for a Dagu engine release. A native release or tag observation
cannot reconstruct intermediate tag changes, timing, or pull counts.

### Deferred Classifarr wiring

Add producer hooks only after the phase 1 contract is accepted. Reuse
[the release-promotion workflow](../../.github/workflows/promote-published-release-image.yml)
and [promotion library](../../scripts/lib/releaseImagePromotion.mjs).
Inventory version-tag publication, automatic and manual alias promotion,
and automatic and manual cleanup in [CI](../../.github/workflows/ci.yml)
and the reusable workflow. Classify deletes, unrelated tags, external
writers, in-flight runs, and reruns. Keep receipt retention separate from
registry cleanup. A GitHub Release ID alone does not establish which
registry tags changed.

## Cross-phase protocol and failure handling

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

## Later-phase Runbrace intake and metrics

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

## Acceptance checklist by phase

- [ ] **Phase 1:** Cross-language fixtures pin the contract, signature bytes, hashes,
  phase ordering and version/key acceptance. Reject tamper, wrong subject
  or key, unsigned or expired input, invalid order and orphan states.
- [ ] **Phase 3:** Concurrent attempts, restart at each durable boundary, lost remote
  acknowledgement and winner readback prove at most one publisher
  effect. No-op, ambiguous write and missing original sample never add a
  fabricated count. Verified Hub evidence survives later GHCR failure.
- [ ] **Phase 2/4:** Read-only transport passes from the disposable collector runtime,
  without publisher credentials; timeouts, 403/429/5xx, ambiguous 404 and
  partial responses fail closed. Verify narrow immutable scope separately.
- [ ] **Phase 4:** The installed collector image copies the signed fixture into scratch
  SQLite exactly once across restart and lost acknowledgement, retaining
  exact observation timestamp, count and ID. Conflicts add zero rows;
  historical rows and the four-hour sampler are unchanged.
- [ ] **Phase 1:** CI discovers the contract tests automatically. Pull-request runs use
  local Git, scratch data and inert registry stubs, with no release or
  deployment credentials. Run lint, schema and cross-repository contract
  checks using the normal test entry points.
- [ ] **Phase 4:** Compare read-only shadow output with watcher data; verify all publisher
  routes and representative release, no-op, failure and gap cases. Compare
  existing dashboard queries and notifier conditions. Make missing evidence
  visible rather than hiding it behind a successful poll.
- [ ] **Phase 4:** Record the deployment baseline and rollback procedure. Switch off the
  minute watcher only for routes with independently verified coverage,
  after approval, shadow parity,
  and an operator-reviewed recovery drill. Restore the watcher if needed
  without deleting history, replaying old captures, or changing the
  four-hour baseline. The Dagu upgrade is a separate decision.

## Evidence from the earlier prototype

Offline staging passed all 14 signed collector tests in both normal and
optimized execution. A separate unsigned synthetic tag proved public HTTPS
readback and exact tag protection configuration, not signature verification
in the deployed environment. Neither test qualifies live receipt writes,
production signing or the collector runtime. The next useful test is one
signed synthetic receipt through a disposable copy of the installed
collector, twice across restart, without any live mounts or credentials.
