# Classifarr GHCR private bootstrap design

GitHub documents two distinct behaviors. A workflow that creates a package
with `GITHUB_TOKEN` can inherit the workflow repository's visibility.
Linking a repository to an existing package governs access separately. The
workflow rule is consistent with the public fixture seen in the first
rehearsal. That run did not expose GitHub's internal creation decision.
[GitHub Actions package creation](https://docs.github.com/en/packages/managing-github-packages-using-github-actions-workflows/publishing-and-installing-a-package-with-github-actions) ·
[GitHub package access and visibility](https://docs.github.com/en/packages/learn-github-packages/configuring-a-packages-access-control-and-visibility)

| Approach | Benefit | Cost |
| --- | --- | --- |
| Use an existing private fixture | Avoids an initial push and uses an established private package. | The reviewed account had no suitable package. |
| Seed from a separate private repository | Uses a short-lived job token and avoids granting the public signer access while establishing the baseline. | Adds a private repository and requires provider readback after creation. |
| Use an authorized organization with private-only package creation | Adds an organization-level control on initial visibility. | Requires an approved organization and separate permissions review. |

Use the private repository and publish a single synthetic marker to the
fixed GHCR test package. The seed job uses `packages: write`, a manually
dispatched `main` workflow, and a run-tagged image. An independent job
with `packages: read` must verify the registry's manifest header and the
hash of the bytes, then verify anonymous denial. Check the package's
visibility and version count independently through the Packages API.
W3C PROV distinguishes the publication, the published artifact, and the
later observation. Keep the run and attempt for each in the evidence.
[OCI Distribution Specification](https://specs.opencontainers.org/distribution-spec/) ·
[GitHub Packages REST API](https://docs.github.com/en/rest/packages/packages) ·
[W3C PROV data model](https://www.w3.org/TR/prov-dm/)

If a seed job completes and its verifier fails, disable the seed workflow.
Recover against the existing tag in a separate read-only job. Compare the
recovered digest with the writer's recorded digest when available. Preserve
the distinction between the digest observed at recovery and the digest
reported by the writer. Future seed runs also print the exact synthetic
digest in the job log.

For hosted qualification, review the fixture's explicit Actions access and
grant the dedicated signer repository `Write` on this package only. The
fixture remains unlinked and without inherited access. A fresh review must
show the exact package and a single signer `Write` grant. The signer will use
separate jobs with `packages: write` and `packages: read`. GitHub warns that
forks of a public repository may gain access to private packages granted to
the repository, so the fixture contains synthetic content only. Confirm
production access separately and verify the deployed workflow and helper
files before re-enabling the signer.
[Workflow access to packages](https://docs.github.com/en/packages/learn-github-packages/configuring-a-packages-access-control-and-visibility#ensuring-workflow-access-to-your-package)
