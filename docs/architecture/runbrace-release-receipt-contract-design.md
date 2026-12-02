# Runbrace release receipt contract design

PR #601 is an implementation plan for a Classifarr publisher and a
Runbrace consumer. The agreed first batch is the public versioned
contract, synthetic signed examples, and offline conformance tests in
Classifarr. Astra located the earlier signed collector and Git handoff
fixtures. Their saved results provide prototype evidence. The prototype
wire format and signing key are specific to the fixture.
[Draft PR #601](https://github.com/cloudbyday90/Classifarr/pull/601)

| Option | Benefit | Cost |
| --- | --- | --- |
| Qualify the wire contract and fixtures first | Establishes a shared test target ahead of publisher or consumer integration | Leaves deployment and transport qualifications for later |
| Start with publication hooks | Exercises the intended release boundary sooner | Couples the first rollout to unresolved wire, authority, and replay rules |
| Adopt the earlier prototype format | Reuses its offline cases and existing implementation | Carries fixture-specific subject, phase, and key assumptions into the public protocol |

Use a strict versioned JSON envelope and a bounded subset of canonical
UTF-8 JSON. Define permitted fields per phase and use decimal strings
for release IDs and repository counters. Reject noncanonical raw bytes,
including duplicate properties, and reject unsupported versions. Bind
the publisher, release, operation, target, attempt, and predecessor
hashes into the signed receipt. An operation remains stable across
retries while a separate attempt identifies the writer.
[I-JSON](https://www.rfc-editor.org/rfc/rfc7493.html) ·
[JSON Canonicalization Scheme](https://www.rfc-editor.org/rfc/rfc8785.html)

Use the draft's `intent`, `write_started`, and `result` phases. Freeze
the exact signature input, key ID, canonical bytes, hash, and phase
validation in the conformance fixtures. Use built-in Ed25519 with an
explicit versioned signing domain and an independently supplied fixture
trust root. Use the trusted test clock to validate claimed times. Keep
the missing result, unchanged digest, unknown transition, and missing
original count distinguishable. Docker Hub counts describe repository
activity across versions.
[Ed25519](https://www.rfc-editor.org/rfc/rfc8032.html) ·
[Node 24 crypto API](https://nodejs.org/download/release/v24.22.3/docs/api/crypto.html) ·
[Docker Hub count semantics](https://docs.docker.com/reference/api/hub/latest/schemas/repository_list_entry/)

Qualify alias promotion first for any live integration. The current
version-tag job pushes the image before the release job creates the GitHub
release. The version-tag fixture establishes wire conformance. A live
version-tag producer needs an approved way to obtain immutable release
and image identity before the mutation.
[Current CI workflow](../../.github/workflows/ci.yml)

Qualify expected wire bytes and rejection behavior in Node and a
disposable Python verifier before handing the fixtures to Runbrace.
Publisher and collector integration will use the existing release
verification boundary and require qualification of hosted create-only
enforcement and writer coverage.
[GitHub Git reference API](https://docs.github.com/en/rest/git/refs)

The signed sequence should preserve source, transition and observation
identity as separate provenance facts. Ground the later Runbrace
integration in those exact identities and the existing metrics writer.
[W3C PROV-DM](https://www.w3.org/TR/prov-dm/)

See the [v1 wire specification](../operations/runbrace-release-receipt-v1.md)
and [conformance outcome](runbrace-release-receipt-contract-outcome.md).
