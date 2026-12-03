# Classifarr GHCR fixture metadata verification outcome

On December 2, 2026, the earlier private bootstrap readback log confirmed
that the documented authenticated package endpoint had returned package
`17532693`, owned by `cloudbyday90`, with private visibility and one image
version. Its projection recorded `sourceRepositoryId: null`. That projection
did not distinguish an explicit null repository from a response that omitted
the field. The new metadata check records that distinction.
[Bootstrap readback](https://github.com/cloudbyday90/classifarr-ghcr-fixture-bootstrap/actions/runs/46985292888) ·
[Metadata verification design](classifarr-ghcr-fixture-metadata-design.md)

Local tests exercised the writer preflight and independent reader. Both
refused a reported source link. Tests also covered mismatched IDs, owner,
package name, type and visibility, an HTTP denial, a malformed response,
and a response over the size limit. The existing digest checks remain part
of both paths. The reader checks GitHub metadata before its upload-denial
probe. The source verifier now includes the metadata module in the expected
signer tree.
[Regression tests](../../scripts/__tests__/ghcr-rehearsal-scope.test.mjs)

The updated signer was synchronized directly to `main` at
`24f8921b4a7dd7276009e93653357ffc38524091`. GitHub confirmed tree
`4eeec005b70a654913d0db5fa91cacfa34992fce` and that the signer workflow
remained manually disabled. The historical grant record continues to fail
preflight. The new code has been tested locally. The signer job token still
needs live verification against this endpoint after the grant review.
[Signer revision](https://github.com/cloudbyday90/classifarr-release-rehearsal/commit/24f8921b4a7dd7276009e93653357ffc38524091)

There was no documented grant operation in the GitHub connector or package
REST API. The available CLI credential returned HTTP `403` for package
metadata, and the authenticated browser connection failed to initialize.
The fixture's Actions role and the production exclusion are still pending
review. No signer workflow was dispatched and no image was published.
[GitHub Actions package access](https://docs.github.com/en/packages/learn-github-packages/configuring-a-packages-access-control-and-visibility#ensuring-workflow-access-to-your-package)

Draft PR #601 was the sole open PR. Its receipt contract is already on
`main`. There were no open Dependabot PRs.
[Draft PR #601](https://github.com/cloudbyday90/Classifarr/pull/601)

The next step is the exact fixture-only `Write` grant and fresh settings
observations for both packages. Record fixture package ID `17532693` in the
fresh review after confirming the grant. Then verify the signer source and
run the writer and the separate read-only job.
