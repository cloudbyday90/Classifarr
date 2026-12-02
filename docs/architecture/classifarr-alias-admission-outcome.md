# Classifarr release alias admission outcome

On December 2, 2026, the opt-in promotion service acquired one durable
target claim after registry preflight and before the paired alias recheck.
The successful settlement linked the exact owner, operation, source,
candidate digest, and new signed Hub result hash. Both existing native
checks and the final paired digest recheck ran before settlement. The
local qualification used a disposable SQLite database and synthetic
registry commands. The hosted workflow has no configuration for this path.
[Design](classifarr-alias-admission-design.md) ·
[Admission module](../../scripts/lib/releaseAliasAdmission.mjs)

| Control | Observed result |
| --- | --- |
| Two release IDs with the same alias | An independent connection could not acquire the target while the original invocation held it. After settlement, a different operation could proceed. A delayed retry could not reacquire the previous operation. |
| Acquisition errors | Missing storage, an error before persistence, and mismatched readback authorized zero registry effects. An error before persistence left no claim. A committed but unconfirmed claim held across process replacement. |
| Process loss | Loss after the claim, Hub mutation, signed Hub result, or GHCR mutation kept the target held. Both repeat and newer invocations made zero registry writes or count reads. After committed settlement a successor could proceed. |
| Exact settlement | A lost reply succeeded only when readback matched the completed claim and result hash. An old owner could not settle the next active claim. A changed alias after the native pulls blocked settlement. |
| Receipt compatibility | A signed Hub result from a failed paired promotion remained available for read-only inspection. It could not authorize GHCR continuation. The v1 wire format is unchanged. |

The disposable store uses one partial unique index for active targets
and a separate unique operation ID retained after settlement. Its exact
conditional settlement update and terminal readback make the result
durable under the tested process interruptions. This verifies local
process replacement. A hosted store restoration or migration needs a
separately established, reconciled starting point.
[Regression suite](../../scripts/__tests__/docker-hub-alias-receipt.test.mjs) ·
[SQLite partial indexes](https://www.sqlite.org/partialindex.html)

The 31-case publisher suite and 75 existing release and security tests
passed. The broader tooling suite passed 233 tests with one Linux-only
case skipped on Windows. The signed v1 corpus passed in normal and
optimized Python modes. The tests left no alias scratch directories.

GitHub listed only draft PR #601. Its phase-one code is already on `main`.
The draft remained open, and there were zero open Dependabot PRs.
[Draft PR #601](https://github.com/cloudbyday90/Classifarr/pull/601)

Design reconciliation next. It needs positive evidence that a former
writer can no longer mutate either registry, plus independent current
registry evidence and an auditable settlement decision. Qualify that
decision in the same crash scenarios before wiring a shared store and a
dedicated writer into the release workflow.
