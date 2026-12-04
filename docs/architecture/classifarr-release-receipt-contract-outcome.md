# Classifarr release receipt contract outcome

On December 2, 2026, GitHub listed only draft PR #601. During the batch,
the draft advanced from `d07254f94e84e15bf49b0b38bb39dea0ecaf0693` to
`822002ea47ca1672bdc74f3999e2007aed712ce1`, which scopes the design to
Classifarr's own release evidence. The implementation qualified the
contract on Classifarr `main`. The draft remains open. GitHub listed
zero open Dependabot PRs.
[Draft PR #601](https://github.com/cloudbyday90/Classifarr/pull/601) ·
[Design](classifarr-release-receipt-contract-design.md)

The corpus pins 36 sequences of original envelopes and bounded rejection inputs. Node
and the independent Python/OpenSSL verifier check the same bytes.
An alternate publisher and target validate without changes to the
wire format or verifier. The expected identities include adjacent counts
above JavaScript's safe integer range and the unsigned 64-bit maximum
as an exact release ID. Both readers require the pinned Ed25519 key,
the canonical signed subject, a single attempt, and exact predecessor
hashes. They distinguish missing observations and unknown results from
a confirmed digest change. Repeating verification returns the same
operation ID, hashes, and disposition. The corpus file has SHA-256
`6d3f5b3626612010c83cd8232ca5b55f06504e82a033169e91a1cfed7459a49e`.
[Wire contract](../operations/classifarr-release-receipt-v1.md) ·
[Synthetic corpus](../../scripts/fixtures/classifarr-release-receipt-v1.json)

The existing tooling gate runs the Node tests. Local qualification ran
the same corpus in Python 3.14.5 and OpenSSL 4.1.0, with and without
Python optimization. Python uses OpenSSL for signature verification and
temporary files for synthetic inputs.
[Node conformance suite](../../scripts/__tests__/classifarr-release-receipt.test.mjs) ·
[Python conformance suite](../../scripts/__tests__/classifarr-release-receipt-conformance.py) ·
[OpenSSL Ed25519 verification](https://docs.openssl.org/4.0/man1/openssl-pkeyutl/)

The alias publisher follow-up inventories the registry writers and qualifies
winning claims, process interruption, lost acknowledgements, and partial
registry failure with inert stubs. The existing version-tag job pushes before
GitHub creates the release. Its live writer needs a separate design for the
pre-write release and image identity.
[Alias publisher design](classifarr-alias-publisher-design.md) ·
[Current CI workflow](../../.github/workflows/ci.yml)

## December 3 review of the advanced draft

The only open PR advanced to `99c7d2ab1fe1f16bdc2e0572c044f713a06247f9`.
Its change is the design and acceptance matrix. Astra compared it with
the implemented v1 contract. The new offline Node case verifies two signed
chains with the same release ID and registry target. The publishers have
distinct operation IDs. Wrong publisher binding, wrong target, and the wrong
key are refused. Exact replay returns the same evidence.
[PR #601](https://github.com/cloudbyday90/Classifarr/pull/601) ·
[Node conformance suite](../../scripts/__tests__/classifarr-release-receipt.test.mjs)

Forty-three Node tests and three Python conformance tests passed. The new
same-target case uses a synthetic key in Node. The shared golden corpus
continues to qualify both verifiers. Provider or instance scope and a
provider-scoped golden corpus need a separately agreed wire version and
journal compatibility plan. GitHub listed zero open Dependabot PRs.

The draft subsequently advanced to `781c0c5f3c8305c5a9359135c042074414d4475e`.
Local v1 coverage now uses adjacent publisher IDs that collapse to the
same JavaScript number, and checks that numeric repository and release
IDs are rejected before signing. These narrow tests qualify the applicable
requirements with v1's pinned binding and existing canonical bytes.
General opaque IDs and provider-, target-, and purpose-scoped issuer trust
need a separate wire compatibility decision.
[PR #601](https://github.com/cloudbyday90/Classifarr/pull/601) ·
[JSON Canonicalization Scheme](https://www.rfc-editor.org/rfc/rfc8785.html)

At `ce0bbab20dacbdbeeea7715b5b8388202824d55d`, the draft explicitly keeps v1
and defers a provider-neutral format until its journal and write custody
are designed. A new local test proves the v1 reader refuses an unknown
schema and a valid Ed25519 signature over an alternate format's bytes.
Replaying the v1 control returns its original verdict and hashes. The
test uses an ephemeral key and a synthetic domain. Forty-five Node tests
and three Python conformance tests passed using the original v1 corpus.
[PR #601](https://github.com/cloudbyday90/Classifarr/pull/601) ·
[Ed25519](https://www.rfc-editor.org/rfc/rfc8032.html)

At `ae98c91e7cdb9e26f0f87aac724200cf8484cdbe`, the draft specifies the
order of the future offline work. The provider-neutral contract and
vectors come before mapping journal admission across versions. The
existing v1 readers now have independent Node and Python tests for
escaped duplicate member names and invalid UTF-8. The original signed
intent retains its pinned hash. All 46 Node tests and four Python tests
passed with the original shared corpus. A dual-version reader and shared
write custody still require their own compatibility design and fixtures.
[PR #601](https://github.com/cloudbyday90/Classifarr/pull/601) ·
[JSON Canonicalization Scheme](https://www.rfc-editor.org/rfc/rfc8785.html)
