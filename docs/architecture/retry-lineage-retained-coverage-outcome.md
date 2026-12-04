# Retained retry refusal coverage outcome

December 3, 2026 Eastern. The offline report uses the same read-only,
repeatable-read transaction for the retained census, queue window and
evidence assessment. Its numeric totals describe the snapshot read by
the report. They carry no task IDs, media details, claims or proof contents.
[Design and tradeoffs](retry-lineage-retained-coverage-design.md)

## Isolated PostgreSQL qualification

| Synthetic profile | Retained refusals | Outside queue window | Beyond refusal cap in window | Assessed | Complete open evidence |
| --- | ---: | ---: | ---: | ---: | ---: |
| Quiet | 80 | 80 | 0 | 0 | 0 |
| Sparse | 92 | 80 | 0 | 12 | 6 |
| Burst | 260 | 80 | 80 | 100 | 51 |

The three coverage groups account for every retained refusal in each
profile. The full profile admitted 250,000 queue rows and rejected
250,001 before the evidence assessment. A concurrent queue insert and
owner edit left the first report internally consistent. The next report
saw both changes. Cancellation after the census returned no partial
report. Astra reviewed the totals, bounds, and privacy checks on both the
ordinary window and retained coverage output.

Sixty-three isolated PostgreSQL tests and the extended scale study passed
on PostgreSQL 18.6. The ordinary assessment kept its report shape.
[Integration coverage](../../server/src/__tests__/integration/retry-lineage-refusal-assessment.test.mjs) ·
[Scale study](retry-lineage-refusal-profile-outcome.md)

## Recommendation and next item

Use the offline report on an approved, current redacted snapshot that
preserves queue ordering and evidence relationships. No such snapshot was
identified. Available recovery backups lacked verified redaction
provenance, and the findings above come from synthetic data. The next
measurement needs a reviewed source before deciding whether to add a
Command Center view or change historical coverage.
[Current measurement plan](retry-lineage-current-coverage-design.md)
