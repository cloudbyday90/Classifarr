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

The recommended hosted follow-up uses a short-lived, normalized record of
the provider review for the exact rehearsal repository, ref, and authorized
actor. Validate the record before registry login and confirm publication
through a separate read-only job. Use a fixed disposable package for any
actual reader write-denial check. An empty upload initiation may start a
session if access is unexpected. Stop on that result before sending blob or
manifest bytes. Keep hosted signing as a separate qualification.
[GitHub Actions context](https://docs.github.com/en/actions/reference/workflows-and-actions/variables) ·
[OCI Distribution Specification](https://specs.opencontainers.org/distribution-spec/)
