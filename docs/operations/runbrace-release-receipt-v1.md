# Classifarr release receipt v1

Classifarr owns these wire bytes and synthetic conformance examples.
Runbrace can use them to qualify a read-only verifier ahead of an
integration decision. The contract covers a Docker Hub alias promotion
or version tag publication with an index and its two platform digests.
[Design and alternatives](../architecture/runbrace-release-receipt-contract-design.md)

## Wire bytes and trust

An envelope is canonical UTF-8 JSON with exactly `keyId`, `payload`, and
`signature`. Limit the envelope to 8,192 bytes. Use sorted property names,
compact separators, and the exact string and null values described here.
All names and non-null values use the restricted ASCII forms below, so
this subset has the same bytes as RFC 8785. Require exact byte equality
after parsing and re-encoding. Reject duplicate names, alternate escapes,
extra fields, unknown versions, and leading or trailing bytes.
[I-JSON](https://www.rfc-editor.org/rfc/rfc7493.html) ·
[JSON Canonicalization Scheme](https://www.rfc-editor.org/rfc/rfc8785.html)

The key ID is `sha256:` followed by the lowercase SHA-256 hex of the
DER SubjectPublicKeyInfo for an Ed25519 public key. The signature is
64 bytes encoded as canonical unpadded base64url. Verify pure Ed25519
over the ASCII bytes `classifarr.release-receipt.v1`, one zero byte, and
canonical JSON with `keyId` and `payload`. The verifier takes the expected
subject, Ed25519 public key, signing window, and reference time from its
caller. Require each `issuedAt` to fall in the inclusive key signing
window and at or before the reference time. A retired key may verify
historical receipts issued within its pinned window.
[Ed25519](https://www.rfc-editor.org/rfc/rfc8032.html) ·
[DER key encoding](https://www.rfc-editor.org/rfc/rfc8410.html) ·
[Base64url](https://www.rfc-editor.org/rfc/rfc4648.html)

## Required payload fields

Every phase has the following fields. An unsigned 64-bit decimal string
uses digits only and has no leading zeros except in `0` itself.

| Field | Value |
| --- | --- |
| `schema` | `classifarr.release-receipt.v1` |
| `phase` | `intent`, `write_started`, or `result` |
| `publisherRepository` | Lowercase GitHub `owner/repository`, each segment starts alphanumeric, then allows alphanumerics, `_`, `.`, and `-`, at most 100 characters per segment |
| `publisherRepositoryId`, `releaseId` | Positive unsigned 64-bit decimal strings |
| `sourceRevision` | Exact lowercase 40-character Git commit SHA |
| `operation` | `promote_alias` or `publish_version_tag` |
| `target` | `registry` is `docker.io`, `repository` is lowercase `namespace/name`, and `tag` is an ASCII tag of at most 128 characters |
| `requested` | `index`, `amd64`, and `arm64`, each a `sha256:` digest followed by 64 lowercase hex characters |
| `attemptId` | Canonical lowercase UUIDv4 for the individual attempt |
| `operationId` | SHA-256 digest of the operation identity described below |
| `issuedAt` | UTC timestamp with a four-digit year from `0001` to `9999` and exactly three fractional digits |
| `predecessor` | `null` in the intent, otherwise the `sha256:` digest of the previous full canonical envelope |

Each Docker Hub repository segment starts and ends alphanumeric and
allows lowercase letters, digits, underscores, periods and dashes in
between, at most 100 characters per segment. A tag starts with a letter,
digit or underscore, followed by ASCII letters, digits, underscores,
periods and dashes. A caller supplies the precise expected repository,
repository ID, release ID, operation, target, source revision and
requested digests from independent release evidence.

Compute the operation ID from the ASCII bytes
`classifarr.release-receipt.operation.v1`, one zero byte, and the
canonical object with `publisherRepositoryId`, `releaseId`, `operation`,
and `target`. The stable GitHub repository ID identifies the publisher
across retries. Source, requested digests, and attempt ID stay bound to
the signature and must agree across the whole sequence. Conflicting
attempts contend for the same operation ID.

| Phase | Extra fields |
| --- | --- |
| `intent` | None |
| `write_started` | `beforeDigest` is a SHA-256 digest or the literal `absent` after verified absence. `before` is an observation or `null`. |
| `result` | `outcome`, `reason`, `observedDigest`, and `after`. A `verified` or `unchanged` result uses the requested index as `observedDigest` and an observation or `null` for `after`. An `unconfirmed` result uses `null` for both fields. |

An observation contains exactly `count` and `observedAt`. Use an
unsigned 64-bit decimal string for the count and the same UTC format
as `issuedAt` for the observation. Order each observation between the
preceding and current phase timestamps, inclusive. A `verified` result
requires a digest change and `reason: null`. An `unchanged` result
requires equal digests and `reason: "no_digest_change"`. An
`unconfirmed` result requires `reason: "verification_unavailable"`.
Both observations are required to count an exact before/after transition.
Preserve a signed partial observation as evidence of a gap. Docker Hub's
counter describes repository activity across versions.
[Docker Hub repository information](https://docs.docker.com/reference/api/hub/latest/schemas/repository_info/)

For a verified transition, the conservative time window runs from
`write_started.issuedAt` through `result.issuedAt`. The publisher must
persist the start before mutation and confirm the new index and both
platform digests independently before issuing the result. The window
still applies when a count is missing. Observation times, publication
times, and collector arrival times do not establish the exact transition
instant. A later failure on GHCR does not change verified Docker Hub
evidence.

## Sequence results

The verifier accepts one ordered prefix of the three-phase sequence
for one attempt. It requires the same signing key and exact predecessor
links. It leaves a missing result after `write_started` in `unknown`.
The dispositions are `intent_only`, `unknown`, `unchanged`,
`measurement_gap`, and `measured_transition`. A rejected chain has no
disposition. The disposition conveys receipt evidence. Future publisher
and intake code must separately enforce write authority, settlement,
replay protection, and exact durability.

The [synthetic corpus](../../scripts/fixtures/runbrace-release-receipt-v1.json)
stores unpadded base64url of the original envelope bytes, fixed trust,
expected hashes, and sequence verdicts. Its key is for tests only.
