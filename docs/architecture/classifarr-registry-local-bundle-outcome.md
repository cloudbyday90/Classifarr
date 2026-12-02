# Classifarr registry-local bundle outcome

On December 2, 2026, GitHub CLI 2.95.0 retrieved a real build provenance
bundle from the public Nirmata demonstration package in GHCR. The package
metadata supplied the image digest, and GitHub's repository and Actions
metadata supplied the independent signing policy. The fixture was already
published and no image was run or published for this qualification.
[Public demo package](https://github.com/nirmata/demo-attestations-kyverno/pkgs/container/demo-github-attestations-sbom) ·
[Verified workflow attempt](https://github.com/nirmata/demo-attestations-kyverno/actions/runs/31570029854/attempts/1) ·
[Pinned signing workflow](https://github.com/nirmata/demo-attestations-kyverno/blob/0e8abfbdd1957da261975bfbcf09f8f4a7000f7d/.github/workflows/reusable-build-attest.yml)

| Identity | Verified value |
| --- | --- |
| Registry repository | `ghcr.io/nirmata/demo-github-attestations-sbom` |
| Index digest | `sha256:3292db0c9bef1d9d2ba67f0b6e9e2ad99a3be79ce4205f78d2bc7eb86df95638` |
| GitHub source repository ID | `1160238415` |
| Source and signer revision | `0e8abfbdd1957da261975bfbcf09f8f4a7000f7d` |
| Source and signer ref | `refs/heads/main` |
| Runner | GitHub-hosted |
| Run and attempt | `31570029854` and `1` |

The CLI used OCI retrieval, an explicit GitHub Actions issuer, SLSA v1,
and the reusable workflow identity. The verifier checked the exact name
and digest in the same signed subject and the expected repository, complete
signer URI, and run in its certificate. Astra identified that GitHub CLI
2.95.0 checks the signer workflow as a prefix. The verifier's exact URI
check rejects similarly named workflows even at the same signer revision.
The same package's independently present unattested
image failed registry-local verification. A mismatched source revision
also failed. Local cases covered malformed output, wrong subjects and run
identity, multi-subject output, and absence of fallback.
[GitHub CLI 2.95.0 signer policy](https://github.com/cli/cli/blob/v2.95.0/pkg/cmd/attestation/verify/policy.go) ·
[Verification design and tradeoffs](classifarr-registry-local-bundle-design.md) ·
[Live read-only cases](../../scripts/__tests__/registry-local-bundle.integration.mjs)

The local tooling suite passed 275 tests, including the seven new verifier
cases. One Linux-only test was skipped on Windows. The four targeted release
and security suites passed 75 tests. The live checks are available to
maintainers through `npm run test:local:registry-oci-bundle` with GitHub CLI
and Docker Buildx installed. Buildx checks the unattested digest's manifest
without running the image.

This evidence applies to the pinned public GHCR demo. It does not qualify
registry-local delivery on Docker Hub or prove a real bundle survives a
Classifarr staging copy. Hosted promotion behavior remains unchanged.
Draft PR #601 was the only open PR. Its contract is already on `main`, and
there were zero open Dependabot PRs.
[Draft PR #601](https://github.com/cloudbyday90/Classifarr/pull/601)

The Docker Hub follow-up qualified registry-local delivery and exact signed
names for two public upstream images. A destination-named GitHub bundle
after a staged Classifarr copy is the next qualification. The provider grant
review and hosted writer fencing are separate requirements for a cutover.
[Docker Hub provenance outcome](classifarr-docker-hub-bundle-outcome.md)
