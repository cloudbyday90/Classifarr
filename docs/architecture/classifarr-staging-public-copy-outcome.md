# Classifarr staging-to-public copy outcome

On December 2, 2026, the local rehearsal used the attested ORAS 1.4.0 Windows
AMD64 archive and two disposable Distribution 3.1.2 registries on loopback.
GitHub verified the archive provenance against `oras-project/oras` and its
`v1.4.0` source tag. Its archive SHA-256 was
`c70d25e3463a161a5aeeddd9fe5ef882c811dde8115ab0883c0b87d3f0c50832`.
The Docker Official Image Linux AMD64 manifest digest was
`sha256:52b489ad8e6f40d1a676702e3ce398ec796ce38f08fbb786e1f324baa12d84b8`.
The integration test checks the exact extracted ORAS binary.
[ORAS release](https://github.com/oras-project/oras/releases/tag/v1.4.0) ·
[Docker Official Image tags](https://hub.docker.com/_/registry/tags)

The native Referrers API returned 404. The rehearsal explicitly used the
OCI 1.1 referrers-tag compatibility mode on each registry.
[OCI referrers compatibility](https://specs.opencontainers.org/distribution-spec/?v=v1.1.1)

- Copying without external referrers preserved the candidate index digest
  but left the version tag absent. A recursive retry preserved both
  platform manifests, configs, layers, embedded attestations, and the
  original external referrer. The destination's separately signed proof
  verified before the version tag was written.
- A complete replay verified the existing version without another copy or
  proof attachment. A conflicting version stayed on its original digest.
- Missing destination layer bytes, wrong embedded subjects or revisions,
  and a destination proof with the wrong name or signing key blocked the
  version tag. Astra reviewed the digest and signature checks and identified
  gaps in embedded revision validation and the local Docker endpoint guard.

Both publication and failure paths used synthetic content and fixture
signatures. The registry containers and their volumes were removed. The
verified tool and image remain available for repeat rehearsals. Native
referrers, provider authentication, real GitHub-signed bundles, concurrent
writers and hosted cutover remain outside this evidence.
[Design and tradeoffs](classifarr-staging-public-copy-design.md) ·
[Integration tests](../../scripts/__tests__/release-staging-copy.integration.mjs)

All seven staging-copy cases, five shared-store cases, and 75 release and
security workflow tests passed. The tooling suite passed 268 tests with
one Linux-only case skipped on Windows. The opt-in test uses the verified
binary at `.tmp/release-staged-copy-tools/oras-1.4.0/oras.exe` and the cached
registry image. It does not download tools or images itself.

Draft PR #601 was the only open PR. Its contract is already on `main` and
its draft diff contains the earlier design. No Dependabot PRs were open.
[Draft PR #601](https://github.com/cloudbyday90/Classifarr/pull/601)

The follow-up verified a real GitHub-signed bundle from a public GHCR demo.
Docker Hub and the Classifarr post-copy destination still need their own
registry-local evidence. The provider grant review and hosted writer
fencing remain open.
[Registry-local provenance outcome](classifarr-registry-local-bundle-outcome.md)
