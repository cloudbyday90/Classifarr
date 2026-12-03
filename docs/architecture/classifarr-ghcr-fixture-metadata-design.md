# Classifarr GHCR fixture metadata verification design

GHCR verifies registry access and manifest bytes. GitHub's Packages API
reports the package ID, owner, visibility, and source repository when
available. The package settings supply the Actions grant. Use these as
separate observations. In W3C PROV terms, they describe different aspects
of the fixture and the publication activity.
[GitHub Packages metadata endpoint](https://docs.github.com/en/rest/packages/packages#get-a-package-for-the-authenticated-user) ·
[OCI Distribution Specification](https://specs.opencontainers.org/distribution-spec/) ·
[W3C PROV data model](https://www.w3.org/TR/prov-dm/)

| Approach | Benefit | Cost |
| --- | --- | --- |
| Review package settings manually before and after the run | Works with the same screen that displays Actions roles. | An operator must compare package identity and visibility at both points. |
| Check only the registry | Confirms access and verifies the exact manifest bytes. | The registry access probe cannot establish the GitHub package ID or source link. |
| Add two scoped GitHub metadata observations | Detects a changed package ID, public visibility, or a reported source link before a run passes. | Requires the signer job tokens to be able to read the documented metadata endpoint. |

Use the third approach alongside the existing settings review and registry
checks. Record the canonical provider ID with the reviewed fixture package.
Use one authenticated, bounded `GET` at `api.github.com` before the writer's
login and one from the independent reader before its upload-denial probe.
Require exact ID, owner and package identity, container type, and private
visibility. Reject a reported repository. GitHub permits an absent or null
repository field. Record these separately so an omitted field stays an
observation about the response. The settings review still supplies the
grant, inheritance, and source-link evidence. Denied or unavailable metadata
blocks the writer or stops the reader from claiming qualification. After a
reader failure, use the writer's existing manifest digest to inspect the
published version before any further write.
[GitHub REST API schema](https://github.com/github/rest-api-description/blob/main/descriptions/api.github.com/api.github.com.json) ·
[GitHub Actions package access](https://docs.github.com/en/packages/learn-github-packages/configuring-a-packages-access-control-and-visibility#ensuring-workflow-access-to-your-package)

Keep the historical observation and the signer disabled until current
provider settings establish the fixture-only `Write` grant and the absence
of signer access to production. Review the same settings after the first
hosted run. The two API observations bound what was seen during that run.
[Private fixture baseline](classifarr-ghcr-private-bootstrap-outcome.md)

## Package administrator handoff

1. Open the private fixture (package `17532693`) and choose **Package
   settings**. Confirm private visibility with no linked source or
   inherited access. Under **Manage Actions access**, add or confirm
   `cloudbyday90/classifarr-release-rehearsal` (repository `1481208656`) as
   the sole entry with **Write**. If settings differ from this expected
   scope, record the discrepancy before dispatch.
   [Private fixture](https://github.com/users/cloudbyday90/packages/container/package/classifarr-release-rehearsal-fixture-private-v1) ·
   [GitHub's package grant instructions](https://docs.github.com/en/packages/learn-github-packages/configuring-a-packages-access-control-and-visibility#github-actions-access-for-packages-scoped-to-personal-accounts)
2. Review the production settings separately. Confirm that access is
   inherited from `cloudbyday90/Classifarr` (repository `1118329568`) and
   that its **Admin** role is the sole Actions entry. Record that the
   rehearsal repository is absent from the list.
   [Production settings](https://github.com/users/cloudbyday90/packages/container/classifarr/settings)
3. Capture both settings observations with their UTC times. Record the
   freshly reviewed roles and exact private baseline digest against the
   signer workflow hash. Verify the signer tree and dispatch within the
   existing one-hour review window. Review both settings again before
   marking the rehearsal qualified.
   [Signer source verification](classifarr-ghcr-signer-source-design.md)
