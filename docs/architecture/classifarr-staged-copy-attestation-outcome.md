# Classifarr staged copy attestation outcome

On December 2, 2026, the local staged-copy rehearsal used the pinned ORAS
binary and two disposable loopback OCI registries. It preserved the original
build fixture and the exact AMD64 and ARM64 index graph. Once the destination
readback passed, a distinct Ed25519 fixture key signed the copy statement.
The verifier read it from the destination and checked the original repository,
destination repository, and identical SHA-256 before accepting the synthetic
version tag.
[Versioned attestation design](classifarr-staged-copy-attestation-v1.md) ·
[Tool and registry evidence](classifarr-staging-public-copy-outcome.md)

An absent referrer or missing layer stopped signing. Copy statements signed
by the original builder key or naming the wrong source or destination
stopped version publication. A lost acknowledgement after attachment left
the version absent. A retry verified the saved proof and completed with one
signing operation. Astra identified the signing-order gap in the first
fixture, which pre-generated the signature. The final fixture generates the
signature inside the post-readback step.
[Loopback integration cases](../../scripts/__tests__/release-staging-copy.integration.mjs)

The registry-local bundle verifier requests the fixed copy predicate and
requires the source, destination, digest, and copying workflow identity in
one verified entry. The copy verifier cases use synthetic GitHub CLI output.
Separate live regressions reran existing public GHCR and Docker Hub build
attestations to check build compatibility.
[Verifier regressions](../../scripts/__tests__/registry-local-bundle-verification.test.mjs) ·
[Docker Hub evidence](classifarr-docker-hub-bundle-outcome.md)

Nine disposable-registry cases, six live read-only build-bundle cases,
and 75 targeted release and security tests passed. The tooling suite passed
282 tests, including all 14 focused verifier cases. One Linux-only case was
skipped on Windows. The rehearsal removed its containers and volumes.

The available session received HTTP 403 when listing GHCR packages because
it lacks package-read scope. The repository evidence identifies the
production package and release environments. An isolated hosted destination
and scoped package writer are still unverified. All new copy signatures in
this batch use fixture keys. No hosted package, release, or signing run was
created. Draft PR #601 was the only open PR, and its receipt contract is
already on `main`. There were zero open Dependabot PRs.
[GitHub package access](https://docs.github.com/en/packages/learn-github-packages/configuring-a-packages-access-control-and-visibility) ·
[Draft PR #601](https://github.com/cloudbyday90/Classifarr/pull/601)

The hosted follow-up created a dedicated rehearsal repository. GHCR's
opaque token responses left production write isolation unverified, so the
rehearsal stopped before writing a package. Provider grant evidence is the
next check before qualifying a hosted copy and signer.
[GHCR rehearsal isolation outcome](classifarr-ghcr-rehearsal-isolation-outcome.md)

The private fixture and read-only job were subsequently qualified for
basic registry access. Destination retrieval of the original-named build
proof and the destination-named copy proof has local regression coverage.
[Staged copy reader outcome](classifarr-ghcr-staged-copy-reader-outcome.md)
