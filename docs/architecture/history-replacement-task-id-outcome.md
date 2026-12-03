# Exact Retry Task reference outcome

Before the change, History returned `9007199254740992` for two distinct
numeric Retry Task references. An unrelated outcome edit also changed the
stored `9007199254740993` reference to its adjacent value. The isolated
fixture included actual queue rows at both IDs and at the BIGINT maximum.
[Design and tradeoffs](history-replacement-task-id-design.md)

| Boundary | Verified result |
| --- | --- |
| Outcome edits | The current outcome, distinct history replacement ID, and task transition IDs kept their exact digits. Legacy task values through BIGINT maximum stayed JSONB numbers. |
| New writer input | Canonical task IDs and an explicit null retain their representation. Inexact or out-of-range IDs are refused before a transaction. |
| Administrator History reads | The list, detail, and timeline returned exact decimal strings for large valid numeric task references. Safe numbers, strings, and unrelated outcome content retained their type. |
| Vue Retry Task label | The adjacent IDs rendered distinctly, together with the safe and maximum controls. |

Astra reviewed the field-level compatibility, boundaries, and tests.
Fifty PostgreSQL integration checks, 103 focused server unit checks, and
60 Vue checks passed. The History projection refresh retained the same
ownership analysis classification.
[PostgreSQL replacement test](../../server/src/__tests__/integration/history-replacement-task-id.test.mjs) ·
[History API](../api/classification.md#get-apiclassificationhistory)

Draft [PR #601](https://github.com/cloudbyday90/Classifarr/pull/601) was the
only open PR. Its sole file remains the design at `99c7d2ab1`, and the
applicable same-target publisher test is on `main`. Forty-three Node and
three Python receipt checks passed locally. GitHub listed zero open
Dependabot PRs.

Next, qualify the locked retry-transfer path. It currently rejects legacy
large numeric task references after driver decoding. Verify exact comparison
with an independently claimed task, alongside the existing proof and item
checks. Test that a neighboring task, missing proof, or failed transfer
leaves request and webhook ownership intact.
[Retry transfer](../../server/src/services/classificationRetryLineageRepository.mjs)
