# Classifarr Docker Hub bundle outcome

On December 2, 2026, GitHub CLI 2.95.0 verified registry-local provenance
for two existing public Docker Hub images. Docker Hub tag metadata supplied
the pinned digests. The publishers' public workflows and completed run
attempts supplied the independent signing policies. The rehearsal used
digest-only reads and ran no images.

| Identity | Screenly Anthias | Stalwart |
| --- | --- | --- |
| Signed subject name | `docker.io/screenly/anthias-server` | `index.docker.io/stalwartlabs/stalwart` |
| Subject digest | `sha256:8c16cb69d1eedec04fce43815f9dbeb204d12c70d5840938e7a6a9663b0f5f10` | `sha256:7e81ee9912eb3b45eee2e5b75c3c85b316162fdb88257c22a891506d19e4ffa2` |
| Source repository ID | `5169716` | `610292163` |
| Source and signer revision | `3a48f1ff91ecb10c0742cca3a503fd24654c4ac0` | `9944df8083af24022c64d586dd6ac949781ad6e2` |
| Source and signer ref | `refs/heads/master` | `refs/tags/v1.2.2` |
| Run and attempt | `46847658426` and `1` | `46368934775` and `1` |

[Screenly Hub tag](https://hub.docker.com/v2/repositories/screenly/anthias-server/tags/3a48f1f-arm64) ·
[Screenly run](https://github.com/Screenly/Anthias/actions/runs/46847658426/attempts/1) ·
[Screenly pinned workflow](https://github.com/Screenly/Anthias/blob/3a48f1ff91ecb10c0742cca3a503fd24654c4ac0/.github/workflows/docker-build.yaml)

[Stalwart Hub tag](https://hub.docker.com/v2/repositories/stalwartlabs/stalwart/tags/v1.2.2) ·
[Stalwart run](https://github.com/stalwartlabs/stalwart/actions/runs/46368934775/attempts/1) ·
[Stalwart pinned workflow](https://github.com/stalwartlabs/stalwart/blob/9944df8083af24022c64d586dd6ac949781ad6e2/.github/workflows/ci.yml)

GitHub CLI also verified the Stalwart bundle when the request used
`docker.io/stalwartlabs/stalwart`. The signed subject retained the original
`index.docker.io` name. The Classifarr verifier rejected the mismatch after
the CLI succeeded. Astra independently verified the Screenly positive and an
older Screenly manifest with no registry-local attestation, then reviewed the
hostname allowlist and exact-name test.
[Historical Screenly Hub tag](https://hub.docker.com/v2/repositories/screenly/anthias-server/tags/3d029f0-pi4) ·
[Design and tradeoffs](classifarr-docker-hub-bundle-design.md)

All three Docker Hub cases and all three GHCR regression cases passed. The
local tooling suite passed 277 tests, including nine focused verifier cases.
One Linux-only case was skipped on Windows. The four targeted release and
security suites passed 75 tests. Maintainers can repeat the Docker Hub checks
with `npm run test:local:registry-oci-bundle:docker-hub` and an authenticated
GitHub CLI.
[Docker Hub integration cases](../../scripts/__tests__/registry-local-docker-hub-bundle.integration.mjs)

Draft PR #601 was the only open PR. Its contract is already on `main`.
There were zero open Dependabot PRs. This rehearsal published no images,
attestations, or Classifarr release.
[Draft PR #601](https://github.com/cloudbyday90/Classifarr/pull/601)

Next, qualify a staged Classifarr copy to an isolated destination. Verify the
copied digest and graph, create destination-named evidence with a scoped
signer, and read it back from that repository. The two public test images
establish Docker Hub delivery for their pinned subjects. A Classifarr copy
and its hosted permissions require separate evidence.
