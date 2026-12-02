# Classifarr GHCR rehearsal isolation design

Official sources were reviewed December 2, 2026. GHCR grants Actions access
to a package through the workflow repository. A job's `packages` permission
sets what its token can do with that access. A hard-coded destination limits
the workflow code, while the provider still honors the token's effective
grants. New personal-account GHCR packages default to private. Public source
repositories can use GitHub artifact attestations on GitHub Free, Pro, and
Team, and those attestations can expose public transparency metadata.
[Package access and visibility](https://docs.github.com/en/packages/learn-github-packages/configuring-a-packages-access-control-and-visibility) ·
[GitHub Packages workflow authentication](https://docs.github.com/en/packages/managing-github-packages-using-github-actions-workflows/publishing-and-installing-a-package-with-github-actions) ·
[GitHub attestation availability](https://docs.github.com/en/actions/how-tos/secure-your-work/use-artifact-attestations/use-artifact-attestations) ·
[GitHub attestation visibility](https://docs.github.com/en/actions/concepts/security/artifact-attestations)

| Approach | Benefit | Cost |
| --- | --- | --- |
| Rehearse from the Classifarr workflow with a scratch tag | Uses the current infrastructure. | Shares the production package's writer and access boundary. |
| Rehearse in a dedicated public repository with a private fixture package | Gives the fixture a separate Actions repository identity and provider access boundary. | Adds two maintained GitHub resources. Public signing evidence must contain synthetic data. |
| Record provider grants without a write | Avoids fixture publication and supports review of administrative access. | Leaves the effective tag write and independent digest read untested. |

Use the dedicated repository and package. Keep the public source limited to
the reviewed rehearsal workflow, a synthetic fixture, and its checks. Run
only by manual dispatch on `main`. The writer requests `contents: read` and
`packages: write`. The separate reader requests `contents: read` and
`packages: read`. Each job uses its own short-lived workflow token. The
writer uses a run-and-attempt tag in its fixed GHCR package. The reader
independently fetches the same tag and digest and hashes the manifest bytes.
Neither job has OIDC or attestation write permission during grant qualification.
[GitHub workflow context](https://docs.github.com/en/actions/reference/workflows-and-actions/contexts) ·
[OCI Distribution Specification](https://specs.opencontainers.org/distribution-spec/)

Before publication, request both `push` and the client's `pull,push` scope
for the known production package through GHCR's token endpoint. Require
explicit provider denials.
If a token is issued or the endpoint is unavailable, the test stops before
writing the fixture. Confirm the same writer scope can be issued for the
fixture after the real write. The separate reader checks that its
combined-scope request and an anonymous pull-scope request are denied. Successful
writer and reader operations qualify those exact job tokens. A denial is an
observation about the tested scope and time. It does not inventory all
provider grants or other production identities. This follows W3C PROV's
distinction between an agent, its activity, and the observed evidence.
[Distribution token scope](https://distribution.github.io/distribution/spec/auth/token/) ·
[W3C PROV data model](https://www.w3.org/TR/prov-dm/)

Keep the package private and retain the synthetic run tag as evidence. The
next hosted batch can add GitHub OIDC signing after a verified staged copy.
Use the existing [versioned copy predicate](classifarr-staged-copy-attestation-v1.md)
and verify it from a fresh registry reader before considering any release use.
