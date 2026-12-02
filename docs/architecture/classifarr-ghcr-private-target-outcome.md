# Classifarr GHCR private target outcome

On December 2, 2026, the authenticated personal package inventory showed
three packages: Classifarr, its image embedder, and the public synthetic
bootstrap fixture. No private synthetic target or baseline digest was
available for qualification in that inventory. The REST inventory request
was refused because the available CLI token lacked `read:packages`. The
dedicated workflow was still manually disabled when checked.
[Personal package inventory](https://github.com/cloudbyday90?tab=packages) ·
[GitHub Packages REST API](https://docs.github.com/en/rest/packages/packages) ·
[Bootstrap outcome](classifarr-ghcr-private-fixture-outcome.md)

Astra reviewed the separation of signer and destination. The local template
uses the exact package from the reviewed observation after a private baseline
check. Synthetic tests exercised the real CLI and registry adapter, including
writer output, reader package mismatch, production and public package
refusal, and cancellation restricted to the selected package. The saved
public observation continues to block admission. Hosted qualification is
pending a provider-verified private fixture.
[Private target design](classifarr-ghcr-private-target-design.md) ·
[Regression tests](../../scripts/__tests__/ghcr-rehearsal-scope.test.mjs)

The existing CI ownership gate flagged the isolated alias custody PostgreSQL
store as the only unreviewed source. Astra confirmed that the statically
interpolated table name resolves to `release_alias_custody.dispatch_claim`
and that the store is called only from qualification tests. The review now
records the exact source and analysis digests under separate coordination.
The manifest's 100-review limit stays in place. The superseded queue pressure
review had no referring entries and remains in Git history. The gate still
reports `productionCompatible: false` for the wider inventory.
[Previous CI failure](https://github.com/cloudbyday90/Classifarr/actions/runs/46946732135/job/143697040586) ·
[Ownership review](../../server/src/scripts/inventoryWriterCompatibility/ownershipReview.json)

Local validation passed 294 tooling tests, with one Linux-only case skipped
on Windows, and 132 targeted Jest tests. All eight disposable PostgreSQL
store and failover tests passed. The ownership check found zero failures and
performed no database or provider activity. The workflow and Markdown lint
checks passed.

Draft PR #601 was the sole open PR and its receipt contract is already on
`main`. There were no open Dependabot PRs.
[Draft PR #601](https://github.com/cloudbyday90/Classifarr/pull/601)
