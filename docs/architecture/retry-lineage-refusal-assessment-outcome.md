# Retry refusal assessment outcome

December 3, 2026 Eastern. The private diagnostic returns one PostgreSQL
snapshot of retained `source_relationship` refusals. It checks at most
100 refusals within the 1,000 highest queue IDs and reports whether either
limit left rows out. Each owner read uses the worker's 256-row limit plus
one row to detect overflow. Coverage, timestamp and counts are the entire
report. [Design and tradeoffs](retry-lineage-refusal-assessment-design.md)

| Case | Result in isolated PostgreSQL |
| --- | --- |
| Exact reference at BIGINT maximum | Accepted the exact JSONB number and canonical decimal string. Refused the adjacent ID, decimal spelling and object as source-link matches. |
| Missing or changed evidence | Distinguished no proof, unsupported proof version, missing History, changed item identity, and changed owners. Missing History left both owner checks unavailable. |
| Stored completion | Counted agreement of the retained proof, source link, successor and any routing marker. Different successors or routing markers counted as conflicts. A missing successor left completion unavailable. |
| Size, consistency and cancellation | Verified the 1,000 and 100 row limits independently, the 256/257 owner boundary, a concurrent owner edit, and cancellation between reads with no partial result. |

All 60 isolated PostgreSQL tests passed across the assessment, retry worker,
and History replacement suites. Astra identified the missing-source owner
case during review. The regression verifies that empty database results in
that case are classified as unavailable. Server lint, type checks and both
dependency analysis modes passed. The ownership inventory passed with
the existing review manifest.
[PostgreSQL coverage](../../server/src/__tests__/integration/retry-lineage-refusal-assessment.test.mjs)

The results describe synthetic retained rows. Deployment prevalence,
latency under deployment load, and the original causes of saved refusals
remain unknown. Completion counts describe recorded links. Open evidence
counts describe agreement of the inspected fields at the snapshot time.

## Next recommended item

Measure sample coverage and latency on an approved, representative
read-only snapshot. Use those results to decide whether operators need a
bounded background assessment with saved status in Command Center and
whether a separately designed recovery action is warranted. A future
UUIDv7 rollout still needs a demonstrated cross-installation identity need.
[UUIDv7 readiness](classification-uuidv7-readiness-outcome.md)
