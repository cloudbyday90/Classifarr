# Current retry refusal coverage outcome

December 3, 2026 Eastern. The source review found no approved current
redacted retry snapshot. The newer recovery backup has no verified
redaction provenance. Astra reviewed the minimum evidence fields and
confirmed that a redacted replay needs to preserve queue rank, joins, and
the distinctions used by the proof checks.
[Measurement design](retry-lineage-current-coverage-design.md)

The local Classifarr container was healthy and configured for a local
database host. The source preflight matched the installed transaction
adapter and its required helpers to repository source. It loaded the
report modules without opening a database connection.

## Approved local measurement

The operator approved the aggregate read on the running local instance.
The report completed at 8:49 p.m. Eastern on December 3, 2026 on
PostgreSQL 18.7. It verified read-only repeatable-read mode and used one
connection with a five-second budget. The call took 193.62 ms, including
connection and transaction setup. Only aggregate results left the container.

| Coverage measure | Count |
| --- | ---: |
| Retained queue rows | 1,065 |
| Queue rows in the assessment window | 1,000 |
| Retained matching refusals | 0 |
| Matching refusals outside the queue window | 0 |
| Matching refusals beyond the assessment cap | 0 |
| Refusals assessed | 0 |

The census included the 65 queue rows outside the window. With no
matching refusals, the report skipped the proof and owner reads. The
result describes the retained, explicitly categorized cohort on this
installation at one instant. Other deployments, purged rows, and older
uncategorized failures are outside its coverage. The synthetic study
continues to qualify the populated evidence path and both caps.
[Offline qualification](retry-lineage-retained-coverage-outcome.md)

## Recommendation and next item

Keep the current window and refusal cap. This measurement found no local
coverage gap to justify wider Command Center history. Revisit the limit
if an operator reports missing refusals or a representative snapshot
shows a meaningful gap. The merged receipt design calls for an offline
provider-neutral schema and golden fixtures as the next implementation
step. [Release receipt design](../operations/release-promotion-evidence.md)

The December 3 PR review found draft
[#601](https://github.com/cloudbyday90/Classifarr/pull/601) at `ae98c91e`.
Its applicable v1 changes were already on main. The 46 Node and four
Python conformance tests passed in that review. GitHub listed zero open
Dependabot PRs. The draft was subsequently merged in `65f1710fd`.
