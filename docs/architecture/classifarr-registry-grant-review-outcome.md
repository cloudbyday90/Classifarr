# Classifarr registry grant review outcome

On December 2, 2026, the live grant review remained open for both registry
repositories. Available read-only observations established the following.

| Surface | Observed | Still required |
| --- | --- | --- |
| Docker Hub repository | The provider returned the exact public repository. | Provider settings for effective repository access and current credential scopes. |
| GitHub Actions | The source repository defaults to a read-only workflow token. The publishing and pull secret references exist. Checked-in publishing jobs request package write access explicitly. | Effective package access for those jobs and evidence linking the Docker Hub secrets to their scoped credentials. |
| GitHub repository collaborators | The repository API returned effective source repository roles. | Package inheritance state before treating repository roles as package grants. |
| GHCR package API | The package metadata request returned HTTP 403 because the session lacks `read:packages`. | Package access, repository inheritance, Actions grants and additional active package credentials. |

The available browser session did not expose provider settings.
The observed metadata does not establish current write or delete grants.
The workflow inventory still places the build, promotion and cleanup paths in
the custody review. No provider settings or registry state were changed.
[Docker Hub repository metadata](https://docs.docker.com/reference/api/hub/latest/operations/GetRepository/) ·
[GitHub Actions settings](https://docs.github.com/en/rest/actions/permissions) ·
[GitHub secret metadata](https://docs.github.com/en/rest/actions/secrets) ·
[GitHub Packages API](https://docs.github.com/en/rest/packages/packages) ·
[Writer paths](classifarr-release-registry-custody-design.md)

The offline assessor validated the evidence shape and exact target and
revision. Synthetic cases exercised fresh coverage, missing and stale
observations, excess grants, and separate provider and custody links for the
same designated publisher. Astra reviewed the distinction between provider
grants and custody. Aggregate reports omit credential references and
review identity IDs. The assessor carries no publication authority.
[Design and evidence contract](classifarr-registry-grant-review-design.md) ·
[Regression suite](../../scripts/__tests__/release-registry-grant-review.test.mjs)

All eight grant-review tests and 75 release and security workflow tests
passed. The tooling suite passed 268 tests with one Linux-only case skipped
on Windows. Markdown, copyright, and workflow checks passed.

Draft PR #601 was the only open PR. Its receipt contract is already on
`main`. The draft diff contains the earlier design, and there were zero open
Dependabot PRs.
[Draft PR #601](https://github.com/cloudbyday90/Classifarr/pull/601)

The staging-to-public copy follow-up qualified digest and attestation
preservation on disposable local registries. The live review still needs
redacted provider-admin evidence and exact credential bindings. Keep live
cutover pending that evidence and hosted database fencing qualification.
[Staging-to-public copy outcome](classifarr-staging-public-copy-outcome.md)
