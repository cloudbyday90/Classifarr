# Classifarr GHCR private fixture rehearsal outcome

On December 2, 2026, run `46968035854` attempt `1` validated the fresh
production grant observation and published one synthetic marker image to
the dedicated rehearsal package. GitHub displayed the package as **Public**.
The workflow's first publication had relied on GitHub's documented private
default for a new personal-account package. Package settings and an
anonymous registry read both showed public visibility for this run.
[Rehearsal run](https://github.com/cloudbyday90/classifarr-release-rehearsal/actions/runs/46968035854) ·
[Synthetic package](https://github.com/cloudbyday90/classifarr-release-rehearsal/pkgs/container/classifarr-release-rehearsal) ·
[GitHub package visibility](https://docs.github.com/en/packages/learn-github-packages/configuring-a-packages-access-control-and-visibility#configuring-visibility-of-packages-for-your-personal-account)

| Evidence | Observed result |
| --- | --- |
| Dedicated workflow revision | `980dd74f9a93e182dae06db3ae485ddbdd53774a` |
| Synthetic fixture tag | `run-46968035854-1` |
| Writer digest, registry header, and independently hashed bytes | `sha256:243e0c5b6398f64967508ae53425abefc68f80390d751d689d3a3fec0227ab6e` |
| Returned manifest type | `application/vnd.docker.distribution.manifest.v2+json` |
| Fresh reader | Received HTTP 200 and stopped at the OCI-only media-type check. The reader did not reach the upload-denial probe. |
| Anonymous behavior | The registry returned the same manifest bytes by digest and tag. |

The private rehearsal did not pass. The affected package holds the synthetic
marker only. The logged-in package settings confirmed Public and GitHub's
documented visibility rule prevents converting this package to Private.
The dedicated workflow was disabled after the run. The production package
settings were inspected read-only. No attestation or release was created.
[Fixture package settings](https://github.com/users/cloudbyday90/packages/container/classifarr-release-rehearsal/settings) ·
[Production grant review](classifarr-ghcr-production-grant-outcome.md)

Astra reviewed the containment and the revised preflight. It now requires
recent settings evidence for a private, existing fixture and verifies its
exact baseline digest through authenticated readback and anonymous denial
before any write. The reader handles exact OCI or Docker schema 2 manifest
bytes and can test upload denial only on the fixed synthetic package. Local
tests cover public and missing baselines, opaque tokens, exact digest and
tag reads, and validated cancellation of an unexpected empty upload.
The local dry run rejected the saved public observation before credential
setup. The tooling suite passed 292 tests, with one Linux-only skip on
Windows. The four targeted release and security suites passed 75 tests.
[Dedicated workflow update](https://github.com/cloudbyday90/classifarr-release-rehearsal/commit/618fd09fc74849f96126c1526234226ddce2f36d) ·
[Revised design](classifarr-ghcr-production-grant-design.md) ·
[Regression tests](../../scripts/__tests__/ghcr-rehearsal-scope.test.mjs)

Draft PR #601 was the only open PR. Its contract is already on `main`, and
there were zero open Dependabot PRs.
[Draft PR #601](https://github.com/cloudbyday90/Classifarr/pull/601)

The next step is a distinct, already-private synthetic target with verified
visibility and a baseline digest. Qualify the hosted writer and the
restricted reader against that target before adding copy signing.
