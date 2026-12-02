# Classifarr GHCR rehearsal isolation outcome

On December 2, 2026, the dedicated public rehearsal repository was created
with repository ID `1481208656` and default branch `main`. Its workflow only
accepts manual dispatch on that repository and branch. The separate writer
and read-only jobs have distinct package permissions. The workflow source
and scripts are mirrored as an inert fixture in Classifarr.
[Rehearsal repository](https://github.com/cloudbyday90/classifarr-release-rehearsal) ·
[Workflow source](https://github.com/cloudbyday90/classifarr-release-rehearsal/blob/main/.github/workflows/qualify-ghcr.yml) ·
[Isolation design](classifarr-ghcr-rehearsal-isolation-design.md)

| Hosted check | Observed result |
| --- | --- |
| First manual dispatch, attempt 1 | The production scope check stopped the writer before the fixture publication step. The reader was skipped. |
| Diagnostic dispatch, attempt 1 | GHCR issued an opaque token for both `push` and `pull,push` scope requests against the production package. The writer stopped before publication. The reader was skipped. |
| Provider settings | The available API refused the package listing with HTTP 403. The browser session did not provide access to the package grant settings. |

[First run](https://github.com/cloudbyday90/classifarr-release-rehearsal/actions/runs/46953618129) ·
[Diagnostic run](https://github.com/cloudbyday90/classifarr-release-rehearsal/actions/runs/46953953030)

The registry token protocol permits a token to carry fewer permissions than
the request. GHCR's token reply does not expose the effective scope to this
check. An issued token therefore leaves production write access unverified.
Both probes used read-only requests to the token service. Neither run
attempted a production write, published a fixture, verified a private
package read, or created an attestation or release.
[Distribution token authentication](https://distribution.github.io/distribution/spec/auth/token/) ·
[GitHub package grants](https://docs.github.com/en/packages/learn-github-packages/configuring-a-packages-access-control-and-visibility#ensuring-workflow-access-to-your-package)

Astra reviewed the permission boundary and recommended testing the registry
client's combined scope alongside the direct push scope. Six local tests
passed, covering fixed scope requests, opaque-token refusal, restricted
anonymous requests, and exact digest and tag readback. The tooling suite
passed 288 tests, with one Linux-only case skipped on Windows. The four
targeted release and security suites passed 75 tests. Draft PR #601 was the
only open PR, and its receipt contract is already on `main`. There were
zero open Dependabot PRs.
[Local regression tests](../../scripts/__tests__/ghcr-rehearsal-scope.test.mjs) ·
[Draft PR #601](https://github.com/cloudbyday90/Classifarr/pull/601)

The ingestion ownership gate still reports an unreviewed source entry for
`scripts/lib/releaseAliasPostgresStore.mjs`. The preceding commit's hosted
check and this batch's local run reported the same path and reason.
[Preceding ownership check](https://github.com/cloudbyday90/Classifarr/actions/runs/46946732135/job/143697040586)

The next check is an authoritative review of the production package's
repository inheritance and **Manage Actions access** for the dedicated
rehearsal repository. Use that evidence to qualify isolation before the
first private fixture write and independent reader run. A hosted copy
signing run follows only after the fixture's write and read are verified.
