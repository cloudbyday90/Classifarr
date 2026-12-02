# Classifarr GHCR production grant review design

Official sources reviewed December 2, 2026 describe two routes for Actions
access to a GHCR package. GitHub can grant access through the package's
linked repository when inheritance is enabled. Administrators can also
grant an Actions role to a repository in the package settings. GHCR package
visibility governs who can pull. A public package can be read anonymously.
The job token's requested `packages` permission applies alongside the
provider's package grant.
[GitHub package access and visibility](https://docs.github.com/en/packages/learn-github-packages/configuring-a-packages-access-control-and-visibility) ·
[GitHub package workflow authentication](https://docs.github.com/en/packages/managing-github-packages-using-github-actions-workflows/publishing-and-installing-a-package-with-github-actions)

| Approach | Benefit | Cost |
| --- | --- | --- |
| Inspect the production package settings with an administrator session | Shows the linked repository, inheritance switch, and listed Actions repositories and roles. | Captures a point in time and requires package settings access. |
| Request registry tokens for production scopes | Can be performed without sending a write to production. | GHCR can issue an opaque token without exposing the granted subset. |
| Exercise the writer and reader on a dedicated synthetic package | Can test a scoped write, independent digest readback, and a denied reader upload. | Requires a hosted fixture and an independently established production grant boundary. |

Use the administrator settings for the production observation. Check the
exact package, verified source repository, inheritance switch, and complete
Actions access list in the same review. Bind the linked and excluded
repositories to their GitHub IDs. Record the observation date and provider
source with the result. W3C PROV's distinction between attribution and the
underlying activity supports retaining that provenance separately from a
future runtime write result.
[Registry token scope](https://distribution.github.io/distribution/spec/auth/token/) ·
[W3C PROV data model](https://www.w3.org/TR/prov-dm/)

The hosted rehearsal records the provider observation with its original
timestamp, the exact repository IDs, the reviewing account, and the
workflow file's SHA-256. The writer accepts it for one hour and checks it
immediately before the writer's registry login. This bounds the time between the
observation and use. A maintainer must refresh the evidence before a later
dispatch. Both jobs require the dedicated repository, its `main` workflow
revision, the maintainer, and a GitHub-hosted runner.

The first run's synthetic package was public. Require a separately
provisioned private package and a fresh package settings observation for
its exact identity. Before publishing a new version, authenticate a read
of its pinned existing digest and verify anonymous pull denial against that
digest. A missing or public package blocks the write. GitHub documents that
a package made public cannot be returned to private visibility. A separate
private target preserves the isolation goal but requires a verified baseline
and new scoped access evidence.
[GitHub package visibility](https://docs.github.com/en/packages/learn-github-packages/configuring-a-packages-access-control-and-visibility#configuring-visibility-of-packages-for-your-personal-account)

The separate reader hashes the manifest bytes by digest and same-run tag.
It accepts OCI image manifest and Docker schema 2 media types when the bytes
and response digest header both match.
If GHCR issues an opaque `pull,push` bearer token, the reader uses that same
token for a successful exact manifest read and an empty upload initiation
on the synthetic package. The denial test accepts a structured scope or
authorization refusal. An unexpected upload session fails the test. A
validated same-origin session can be cancelled without sending blob or
manifest bytes. A fresh anonymous pull must fail. Keep hosted signing as a
separate qualification.
[GitHub Actions context](https://docs.github.com/en/actions/reference/workflows-and-actions/variables) ·
[OCI Distribution Specification](https://specs.opencontainers.org/distribution-spec/) ·
[Docker schema 2 manifest](https://distribution.github.io/distribution/spec/manifest-v2-2/)
