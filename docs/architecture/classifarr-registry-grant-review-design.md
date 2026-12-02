# Classifarr registry grant review design

Official sources were reviewed December 2, 2026. GitHub package access
can come from package roles, repository inheritance, and Actions access.
A linked repository and a workflow's requested token permissions leave
effective package access unresolved. Docker Hub repository collaborators
can push. Personal token scopes apply across repositories the account
can access. Organization tokens can have repository-specific grants.
Tag or image deletion and whole-repository administration have distinct
permissions.
[GitHub package access](https://docs.github.com/en/packages/learn-github-packages/configuring-a-packages-access-control-and-visibility) ·
[GitHub package roles](https://docs.github.com/en/packages/learn-github-packages/about-permissions-for-github-packages) ·
[Docker repository access](https://docs.docker.com/docker-hub/repos/manage/access/) ·
[Docker token scopes](https://docs.docker.com/security/access-tokens/reference/)

| Approach | Benefit | Cost |
| --- | --- | --- |
| Review workflow and public repository metadata | Repeatable with existing read access. | Leaves provider roles and credential scopes unresolved. |
| Collect redacted provider-admin evidence and assess it offline | Preserves the source and gaps for every reviewed surface. | Requires an administrator with access to both providers and an independent mapping of credential use. |
| Test production writes or deletions | Could demonstrate one credential's access at one moment. | Changes production state and still cannot establish the complete inventory. |

Use the second approach and retain the metadata observations as context.
Keep these evidence surfaces distinct.

| Provider | Surface | Evidence needed |
| --- | --- | --- |
| Docker Hub | Repository access | Owner and collaborators for a personal repository, or effective organization roles and teams. |
| Docker Hub | Credential scopes | Active personal or organization token scopes and the repository access of each effective identity. |
| Docker Hub | Automation bindings | Provider and operator evidence linking credentials to builds, promotion, cleanup, and other users. |
| GHCR | Package access and repository inheritance | Direct package grants and owner authority, inheritance state, and inherited roles when enabled. |
| GHCR | Actions access | Package settings for Actions repositories, mapped to effective workflow permissions. |
| GHCR | Credential scopes and automation bindings | Other active package credentials, actors, workflows, and administrative paths. |

Use a redacted UUID per effective credential or access path within the review.
Keep the map to actual identities with the authorized reviewer. A role or
credential supported by several records should use the same review ID. If the
reviewer cannot verify absence or trace a credential to its users, mark the
surface partial. A complete empty surface requires evidence of absence.
Apply observations to the exact Classifarr registry repositories and source
revision. Unavailable or older-than-24-hour evidence keeps the review open.
The reviewed collector should derive write, delete, and grant-management
capabilities from provider settings and credential bindings.

The assessor accepts normalized observations and an independently supplied
publisher designation for each registry. It flags mutation authority outside
that designation, and flags delete or management access on the designated
publisher for review. It requires fresh complete evidence of both provider
write access and the matching credential-to-publisher binding. Docker Hub
requires repository access and the credential's write scope. GHCR accepts
verified Actions repository access and workflow permission, or a package
write grant with the matching credential scope. The latter grant can be
direct or inherited. Every qualifying link uses the same designation.
The report contains observation dates, surface statuses, and counts. W3C
PROV's concepts of primary source and attribution motivate retaining the
private provider observations and recording which reviewer interpreted
them. Source labels describe the required evidence. The reviewer must
verify provenance, exact credential bindings, and inventory completeness.
The disposition carries no cutover or publication authority.
[W3C PROV data model](https://www.w3.org/TR/prov-dm/)

The v1 input uses `schema`, `sourceRevision` and `observations`. Each
observation supplies the exact `repository`, `surface`, `source`,
`collectedAt` as UTC milliseconds, `coverage` as complete, partial or
unavailable, and `grants`. A grant contains only `identity` and
`capabilities`, drawn from read, write, delete and manage. The caller
supplies the expected revision, current time, and the designated UUID or
`null` for each publisher separately.
[Assessor and input names](../../scripts/lib/releaseRegistryGrantReview.mjs) ·
[Synthetic input and cases](../../scripts/__tests__/release-registry-grant-review.test.mjs)
