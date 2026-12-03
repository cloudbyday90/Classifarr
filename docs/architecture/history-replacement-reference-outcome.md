# Exact History replacement reference outcome

An authenticated PostgreSQL rehearsal reproduced the loss in the existing
History API. PostgreSQL stored adjacent numeric JSONB replacement IDs
exactly, but the list, detail, and timeline responses returned the same ID for
both. The BIGINT maximum also rounded. Safe numbers and exact strings
provided comparison cases.
[Design and tradeoffs](history-replacement-reference-design.md)

| Boundary | Verified result |
| --- | --- |
| Selected row and separate timeline events | The list and detail retained the adjacent IDs as distinct strings. Each event retained its own reference. |
| Types and metadata | The BIGINT maximum remained exact. Safe numbers and existing strings retained their type. Malformed, missing, and null values followed the previous response behavior, with neighboring metadata intact. |
| Storage and response | The stored JSONB matched before and after the reads. The internal text column was absent from HTTP responses. The administrator path retained its cache policy. |
| Vue label | The display showed the exact adjacent values, the maximum, and a safe numeric reference. |

Astra reviewed the typed SQL check, the row and event projections, and the
distinction between a stored display reference and routing authority.
Twenty-five PostgreSQL integration checks, 105 server unit checks and
56 client checks passed.
[PostgreSQL integration regression](../../server/src/__tests__/integration/history-replacement-reference.test.mjs) ·
[History list API](../api/classification.md#get-apiclassificationhistory)

Draft [PR #601](https://github.com/cloudbyday90/Classifarr/pull/601) was the
only open pull request. Its implemented receipt contract is already on
`main` and passed 42 Node plus three Python checks. GitHub listed zero
open Dependabot pull requests.

Next, qualify the outcome writer with an unrelated edit on a row carrying
a legacy numeric replacement ID. It reads and rewrites the metadata object,
so check the saved digits, outcome history, and receipt reconciliation
against adjacent IDs. The read repair preserves the digits currently stored.
[Classification outcome writer](../../server/src/services/classificationOutcomeService.mjs) ·
[Writer verification](history-outcome-replacement-write-outcome.md)
