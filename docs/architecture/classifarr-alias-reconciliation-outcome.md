# Classifarr alias reconciliation outcome

On December 2, 2026, Classifarr qualified an offline reconciliation service
for fully completed paired promotions. New opt-in Hub receipts bind their
signed attempt to the durable claim owner. A reconciler verifies that exact
owner's complete receipt, evidence of fencing and drain for both registries,
and both current aliases before recording a separate audited settlement.
[Design](classifarr-alias-reconciliation-design.md) ·
[Reconciliation service](../../scripts/lib/releaseAliasReconciliation.mjs)

| Control | Observed result |
| --- | --- |
| Writer interruption | A subprocess exited after both simulated alias mutations, before owner settlement. A separate SQLite registry retained the alias state and outstanding requests across process replacement. |
| Writer fencing and drain | An unfenced writer, a fence on only one registry, or a still-pending accepted request held the claim. A delayed dispatch under the old owner remained rejected on both registries after successor admission. |
| Partial or contradictory evidence | Pre-start claims, an unconfirmed result, a different signed attempt, failed authorization, a partial alias pair, and a moved alias after the pulls left the claim held. |
| Independent verification | The positive path checked both alias digests, both attested graphs, and digest-pinned pulls, then reread the pair. The tests issued zero registry mutation commands from reconciliation. |
| Audited settlement | The exact conditional update kept the signed Hub bytes and original operation identity. An ambiguous reply needed exact audit readback. A competing decision or a late original settlement could not overwrite the first audit. |

Astra's review identified that the synthetic registry originally accepted
the currently active owner at write time. The final fixture binds dispatch
to the owner acquired by that invocation and exercises stale dispatch
after a successor enters. The fixture's journal proves drain in the
synthetic provider only. The live registries and hosted workflow supplied
no drain evidence for this qualification.
[Regression suite](../../scripts/__tests__/release-alias-reconciliation.test.mjs)

All 39 focused publisher and reconciliation tests and 75 existing release
and security tests passed. The broader tooling suite passed 241 tests,
with one Linux-only case skipped on Windows. The signed v1 corpus passed
in normal and optimized Python modes. No alias scratch directories remained.

GitHub listed only draft PR #601. Its first phase is already on `main`.
The draft stayed open, and GitHub listed zero open Dependabot PRs.
[Draft PR #601](https://github.com/cloudbyday90/Classifarr/pull/601)

Public registry documentation supplied no authoritative writer-wide drain
signal. The local journal qualification tests how an exclusive gateway can
account for its own dispatches. Hosted credential custody, durable enrollment,
and provider resolution of ambiguous writes still require qualification.
[Registry dispatch journal outcome](classifarr-registry-dispatch-journal-outcome.md)
