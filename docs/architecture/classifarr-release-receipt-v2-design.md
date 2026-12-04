# Provider-neutral release receipt v2 design

V2 is an offline wire and verification contract. Its operation hash
identifies a v2 logical operation. Connecting it to v1 journal admission
requires separate evidence that the two operation identities are equivalent.
[Release evidence compatibility decision](../operations/release-promotion-evidence.md)

## Wire contract

An envelope contains exactly `issuer`, `keyId`, `payload` and `signature`,
encoded as canonical UTF-8 JSON with a maximum of 8,192 bytes. The schema
is `classifarr.release-receipt.v2` in the signed payload. Use the RFC 8785
subset of objects, strings and null. Member names come from a fixed schema.
The reader refuses invalid UTF-8, unknown fields, alternate escapes or
spacing, and duplicate decoded names by requiring the original bytes to
equal the canonical re-encoding of the validated record.

`publisher` contains `instance` and `repositoryId`. The `instance`,
`issuer` and `purpose` labels start with a lowercase ASCII letter and
may contain lowercase letters, digits, underscores and hyphens up to
64 characters. Label assignment comes from trusted enrollment. The
repository ID, release ID and source revision are opaque strings of
1–256 UTF-8 bytes. Preserve case, spacing, leading zeros and Unicode
composition. Reject numeric wire IDs, controls, unpaired surrogates and
Unicode noncharacters. Provider display names have no role in identity.
If an upstream provider sends a numeric token, its adapter must extract
the original decimal digits losslessly before parsing or reject the token.
An ID string reconstructed from a floating-point value is ineligible.

`target` contains `authority`, `repository` and `tag`. The authority is
lowercase DNS labels with a final label that starts with a letter, with
an optional canonical nondefault port from 1–65535. Omit port 443.
Schemes, paths, credentials, IP literals, and trailing dots are outside
this profile. The repository follows the OCI Distribution name
grammar and fits in 255 ASCII bytes. The tag follows the OCI syntax and
is case-sensitive. Different canonical authorities remain distinct until
an independently reviewed custody mapping proves equivalence.

Each payload binds the publisher, `releaseId`, `purpose`, `sourceRevision`,
`operation`, `target`, and `requested` digests. The current artifact profile
requires SHA-256 digests for `index`, `amd64`, and `arm64`. The operation
is `promote_alias` or `publish_version_tag`. Its hash covers the canonical
object with `publisher`, `releaseId`, `operation`, and `target`, prefixed
with `classifarr.release-receipt.operation.v2` and a zero byte. The attempt,
purpose, source revision and digests are signed evidence outside that key.

V2 carries the existing `intent`, `write_started` and `result` phase fields
and transition semantics. Each phase has `schema`, `phase`, `attemptId`,
`operationId`, `issuedAt` and `predecessor` in addition to the binding.
An attempt is a canonical lowercase UUIDv4. Times are exact UTC timestamps
with milliseconds. The first predecessor is null. Later predecessors are
SHA-256 of the previous full canonical envelope. `write_started` records
`beforeDigest` and `before`. `result` records `outcome`, `reason`,
`observedDigest` and `after`. Observation counts remain bounded uint64
decimal strings, with an observation timestamp. An incomplete prefix or
measurement gap carries the existing evidence meaning.
[V1 phase and observation contract](../operations/classifarr-release-receipt-v1.md)

Sign pure Ed25519 over `classifarr.release-receipt.v2`, a zero byte, and
the canonical object containing `issuer`, `keyId` and `payload`. `keyId`
is the SHA-256 fingerprint of the DER SubjectPublicKeyInfo. The signature
is a canonical unpadded base64url encoding of 64 bytes. Every phase must
match a caller-pinned expected binding and enrolled issuer, public key,
instance, repository, target, purpose and inclusive issuance window.
The reference time is caller supplied. A receipt cannot enroll itself.

## Version handling and tradeoffs

The offline reader selects one verifier from the first envelope's schema.
Each phase must satisfy that verifier. Unknown and mixed versions fail.
The original v1 wire codec and golden corpus are retained. The sequence
checks use the same phase timing and outcome rules for both versions.

| Option | Benefit | Cost |
| --- | --- | --- |
| Separate version with a closed canonical JSON subset | Preserves v1 and checks exact Unicode identity in two runtimes | Adds a second codec and excludes unreviewed target and field shapes |
| Extend v1 in place | Reuses one schema identifier | Changes signed bytes and the interpretation of existing keys and operations |
| Adopt a general serialization and registry name resolver | Covers more input forms | Adds normalization and dependency decisions before custody equivalence is settled |

Use a closed RFC 8785 profile, independent enrollment, one-way schema
selection, and pinned cross-runtime vectors. Qualify exact operation
identity and refused scopes offline before designing a shared journal.

## Official guidance reviewed December 4, 2026

- [RFC 8785 JSON Canonicalization](https://www.rfc-editor.org/rfc/rfc8785.html) ·
  [RFC 7493 I-JSON](https://www.rfc-editor.org/rfc/rfc7493.html)
- [RFC 8032 Ed25519](https://www.rfc-editor.org/info/rfc8032/) ·
  [RFC 8410 key encoding](https://www.rfc-editor.org/rfc/rfc8410.html) ·
  [RFC 4648 base64url](https://www.rfc-editor.org/rfc/rfc4648.html) ·
  [OCI Distribution Specification](https://github.com/opencontainers/distribution-spec/blob/main/spec.md)
- [RFC 3986 URI syntax and normalization](https://www.rfc-editor.org/info/rfc3986/) ·
  [W3C version and provenance guidance](https://www.w3.org/TR/dwbp/)
