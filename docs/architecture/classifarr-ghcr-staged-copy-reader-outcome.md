# Classifarr GHCR staged copy reader outcome

On December 3, 2026, local tests verified the staged copy reader's two-proof
rule. Both requests retrieve attestations from the pinned destination
registry and digest. The preserved build proof must retain its source name
and original build identity. The copy proof must identify the reviewed
signer, destination, original source, and same digest.
[Reader design](classifarr-ghcr-staged-copy-reader-design.md) ·
[Verifier](../../scripts/lib/registryLocalBundleVerification.mjs)

The tests refused missing proofs, a renamed original subject, swapped
signers, and mismatched runs or attempts. Missing or invalid build signer
and writer fields fail before contacting GHCR. A failed private fixture read blocks
registry login and proof verification. The reader's success result covers
the two attestations. The existing marker supplies the privacy preflight.
[Focused tests](../../scripts/__tests__/registry-local-bundle-verification.test.mjs)

All 49 focused verifier and GHCR tests and nine disposable registry-copy
cases passed. The tooling suite passed 317 tests and skipped one Linux-only
WASI case on Windows. The inactive workflow passed lint. The registry pair
and its volumes were removed. A read-only
ORAS check found the public demo's SLSA and SPDX bundle referrers through the
OCI 1.1 tag scheme. A request forcing the native Referrers API returned
unsupported. The demo was used for read-only evidence. Its image was not
copied. An initial public bundle regression failed at GitHub CLI verification.
The direct check and a complete rerun of all three public cases passed.
[Local registry cases](../../scripts/__tests__/release-staging-copy.integration.mjs) ·
[Public demo evidence](classifarr-registry-local-bundle-outcome.md)

The reviewed workflow template is outside `.github/workflows` and its
signer opt-in and checked-in admission are absent. The hosted signer, GHCR
packages, and release workflows were untouched. The local tests use
simulated signed verifier output for the paired proof and fixture keys for
the loopback copy. Authenticated retrieval of the two proofs from private
GHCR remains to be demonstrated. No image, attestation, or release was
published.
[Inactive workflow template](../../scripts/fixtures/ghcr-rehearsal/verify-ghcr-staged-copy.yml)

Next, qualify an owner-controlled scratch image and publish its genuine
build-time provenance from a separate source. Then refresh the destination
and production grant observations before designing the writer activation.
The writer must check the destination graph before signing the copy claim.
The synthetic attestation metadata from a public signer is a separate
disclosure decision from private package access.
Draft PR [#601](https://github.com/cloudbyday90/Classifarr/pull/601) was the
sole open PR. Its receipt contract is already on `main`. There were no open
Dependabot PRs.
