# Classifarr GHCR unlinked fixture outcome

On December 2, 2026, Astra identified a mismatch between the private
package preflight and the synthetic build. The preflight required an
unlinked fixture, but Buildx explicitly added the image source label GitHub
documents for linking a package to a repository. The corrected workflow
omits that label and disables Buildx-generated Git labels.
[GitHub package linking](https://docs.github.com/en/packages/learn-github-packages/connecting-a-repository-to-a-package) ·
[Design](classifarr-ghcr-unlinked-fixture-design.md)

Two local Buildx 0.39.0 builds exported Docker archives from the same scratch
fixture. The former build command produced the signer repository URL in the
image config. The corrected build had no source label. The root filesystem
layer digest matched between archives. Local tests also exercise the
workflow's explicit label settings. Neither archive was loaded into the
image store or pushed to a registry.
[Regression tests](../../scripts/__tests__/ghcr-rehearsal-scope.test.mjs)

The corrected workflow was synchronized to signer `main` at
`f1416520cf241062a9ca8a78575565c7f7f42275`. GitHub returned tree
`be597febdb2fa3784a2aa7aed548585295791d0e` and reported the workflow still
manually disabled. The historical grant record still blocks preflight. A
fresh anonymous GHCR request for pull scope on the private fixture received a
structured HTTP `401` denial. Fixture Write access and production exclusion
still require authenticated settings evidence. The package API credential
was refused, and the desktop browser could not initialize.
[Signer revision](https://github.com/cloudbyday90/classifarr-release-rehearsal/commit/f1416520cf241062a9ca8a78575565c7f7f42275) ·
[Verified private baseline](classifarr-ghcr-private-bootstrap-outcome.md)

Draft PR #601 remained the only open PR. Its receipt contract is already on
`main`. There were no open Dependabot PRs.
[Draft PR #601](https://github.com/cloudbyday90/Classifarr/pull/601)

The next hosted step remains the exact package-only Write grant and fresh
settings review. Once the grant and production exclusion are confirmed,
qualify the writer and the independent reader, then verify that GHCR kept
the package private and unlinked after publication.
