# Classifarr GHCR production grant review outcome

On December 2, 2026, the authenticated GitHub package settings page showed
the following for `ghcr.io/cloudbyday90/classifarr`.

| Observed setting | Result |
| --- | --- |
| Visibility | Public |
| Verified repository source | `cloudbyday90/Classifarr`, GitHub repository ID `1118329568` |
| Inherit access from source repository | Enabled |
| Manage Actions access | One repository, `cloudbyday90/Classifarr`, with the Admin role |
| Dedicated rehearsal repository | `cloudbyday90/classifarr-release-rehearsal`, ID `1481208656`, absent from the Actions access list |

[Production package](https://github.com/cloudbyday90/Classifarr/pkgs/container/classifarr) ·
[Package settings](https://github.com/users/cloudbyday90/packages/container/classifarr/settings) ·
[Dedicated rehearsal repository](https://github.com/cloudbyday90/classifarr-release-rehearsal)

The linked repository and Actions list establish the observed production
package boundary for the rehearsal's repository-issued job token. They do
not inventory personal credentials or establish future grants. The REST
package metadata endpoint still returned HTTP 403 in the CLI session. The
authenticated settings page supplied the missing provider evidence. No
settings were changed.
[GitHub package access and visibility](https://docs.github.com/en/packages/learn-github-packages/configuring-a-packages-access-control-and-visibility) ·
[Review design](classifarr-ghcr-production-grant-design.md)

Draft PR #601 was the only open PR. Its receipt contract is already on
`main`, and the draft contains the earlier design. There were zero open
Dependabot PRs.
[Draft PR #601](https://github.com/cloudbyday90/Classifarr/pull/601)

The hosted follow-up bound the reviewed grant to the dedicated workflow.
The synthetic write succeeded, but the provider created a public package.
The new preflight requires an existing private baseline before any further
publication.
[Private fixture outcome](classifarr-ghcr-private-fixture-outcome.md)
