# Classifarr release promotion evidence

PR #601 is the contract-and-fixtures slice of Classifarr's own release
evidence refactor. It does not add an integration with an external
collector. The current diff is documentation; the fixtures and runtime
are not implemented by this document.

## Why change the design?

The original draft treated publication evidence and a separate
monitoring system as one feature. They are independent. Classifarr owns
what its publisher did and observed. It must be possible to build, test
and operate this feature without installing a second project,
configuring a reader, or deploying a polling job. Any downstream use of
published facts is outside this PR and is not an acceptance condition.

A GitHub release or current Docker Hub alias does not establish when a
past promotion occurred or how many repository-wide pulls were observed
at the time. Record evidence at the publishing boundary. Pull counts
measure repository activity, not unique installations or version
adoption. A later counter reading cannot replace a missing original.

## Phase 1: contract and synthetic fixtures (this PR)

- Define a versioned, strict receipt schema with intent, write-started
  and result phases. Separate the common envelope from the typed registry
  observation. Define applicable fields and outcomes by phase.
- Derive a stable operation identity from publisher repository, immutable
  release identity and logical operation/target. Bind source revision,
  desired index/platform digests and publishing attempt in the signed
  record, not in the operation key. If two attempts disagree on the
  target digest, they still contend for one operation.
- Separate schema validity from evidence authenticity. Unsigned documents may
  exercise structure but cannot qualify as verified evidence. Pin the v1
  canonical UTF-8 serialization, digest, predecessor linkage, signature
  domain, algorithm, key ID and version rules. Use independently configured
  trust keyed by issuer and key ID, never a receipt-supplied key or token.
  The independent trust entry must constrain each issuer/key to the publisher
  instance and immutable repository ID, the allowed registry target tuples,
  and the applicable purpose. Check that scope for every phase before
  accepting a verified result; a known key signing for another repository
  or target is not sufficient. Start with fixture-only signing keys; no
  real issuer or secrets in phase 1.
- Model the publisher identity as a provider or instance scope plus an
  immutable repository ID. Treat owner/name and URLs as display or transport
  metadata, not identity. Model the target as registry authority, image
  repository and alias, separate from the publisher identity. Derive the
  operation key from the canonical tuple of publisher, immutable release,
  logical operation kind and target. A rerun, new attempt ID, or competing
  desired digest does not create a second operation. Repository or registry
  data is supplied to one validator, not built into it. Repository and
  release IDs are bounded opaque JSON strings. Preserve their exact values
  from the provider boundary; do not trim, normalize, or coerce them to
  numbers. If a provider sends a numeric ID token, its adapter must extract
  it losslessly before floating-point parsing, or reject it. Numeric IDs
  are invalid on the receipt wire.
- Use [RFC 8785 JCS](https://www.rfc-editor.org/rfc/rfc8785.html) for the
  canonical signed JSON payload. Document the versioned signature input
  and hash boundaries explicitly. Reject duplicate decoded member names,
  invalid UTF-8, and signed payload bytes that differ from canonical
  serialization; do not silently rewrite bytes to make a signature fit.
  Pin expected canonical UTF-8 bytes and digests in golden vectors and
  verify against those expectations in independent runtimes. A sorted
  object passed to a generic JSON serializer is not the wire contract.
- Record independently observed before/after digests, counts and UTC
  times where available; distinguish write, verification and observation
  times. Use a bounded window when an exact transition time is unknown.
- Use offline fixtures for one verified change, unchanged digest, a
  started write with unknown result, a verified transition with the
  original count missing, conflicting attempts, replay, tampering,
  wrong issuer/key, and an orphaned or mismatched predecessor. A verified
  Docker Hub result remains distinct from a later GHCR failure. Also cover
  Hub alias/graph verification followed by a failed native pull and a
  same-digest rerun: preserve any durable original Hub observation; zero
  additional alias writes and zero new change samples. Distinguish GHCR
  never acquiring write custody (eligible for normal forward-only recovery)
  from an uncertain GHCR write-started outcome (no blind retry).
- Phase 1 is done when the schema and fixture manifest are reviewable,
  offline verification passes and changing synthetic repository identity
  requires no schema or validator code changes. Exercise two synthetic
  repositories with the same local release identifier and target, and reject
  cross-repository substitution, including a valid signature from a real
  fixture key used outside its enrolled publisher or target scope. Include
  adjacent opaque IDs above JavaScript's safe integer range, numeric wire
  refusal, duplicate-member refusal, and canonical byte/digest vectors. Also assert that the same operation is idempotent only for exact
  authenticated replay, not conflicting bytes. If the current slice
  assumes a downstream reader or hard-codes one repository, refactor
  that assumption before landing. Document any intentional pre-release
  byte/identity change and regenerate the fixtures.

No publisher hook, credential, public receipt, GitHub ruleset, workflow
trigger, or production schedule changes belong in phase 1.

## Phase 2: Classifarr publisher wiring (follow-up)

Reuse the existing [promotion workflow](../../.github/workflows/promote-published-release-image.yml)
and [promotion implementation](../../scripts/lib/releaseImagePromotion.mjs).
Add observation at the existing pre-write and verified alias/graph
boundaries behind a disabled flag. Capture the original observation at the
verified alias/graph boundary before the existing deliberate native pull
when feasible. Keep the later pull and overall workflow status independent.
Retain existing verification and do
not add an image pull just to measure counts. Before rollout, inventory
actual Docker Hub writers: version-tag publishing, automatic and manual
promotion, automatic and manual cleanup, reruns and external writers.
Classify unrelated tags/deletes separately. Workflow concurrency alone
does not establish coverage.

Select durable Classifarr-owned evidence storage before enabling. A
hosted runner's local filesystem is not durable across worker loss;
workflow artifacts alone do not establish a write-ahead claim. Protected
create-only Git refs are a candidate, not a phase 1 dependency. If used,
verify scoped create permission, update/delete protection, trigger
exclusions, reader/writer separation, and exact-byte readback. Do not
broaden PR CI permissions. Review the destination and fields before
publishing any real evidence; never include credentials or private
infrastructure details. Do not add a paid service or inbound endpoint.

Persist intent and a winning write-start marker before mutating the alias.
An exact readback may settle a lost acknowledgment; conflicting bytes or
an uncertain result must not replay the registry write. A no-op has no
sample, an unknown outcome stays unresolved, and a verified change with
no durable count is a gap. Keep confirmed Docker Hub observations when
GHCR later fails without masking the original failure. Document the
explicit recovery path; it must not reconstruct a historical count.

Prove concurrent claims, interruption at every durable boundary, lost
acknowledgments, and partial registry failure with inert registry fixtures
before requesting separately approved live activation. Rollback disables
future issuance without rewriting prior evidence or replaying uncertain
operations. Classifarr release checks, runtime and deployed monitoring
remain unchanged by this draft.
