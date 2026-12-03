# Retry refusal coverage and latency study

Measure the existing read-only assessment against a disposable PostgreSQL
database with Classifarr's migrations and indexes. The retained backups
reviewed for this study predate the refusal category. Synthetic data can
exercise coverage and latency at queue scale. It cannot measure how often
operators encounter these refusals. [Assessment design](retry-lineage-refusal-assessment-design.md)

## Study profiles

Seed 200,000 queue rows, the default retention cap in the current service.
Keep 80 matching synthetic refusals outside the highest 1,000 IDs and
measure three successive windows. The quiet window has no matching recent
refusals. The sparse window has 12. The burst has 180 and reaches the
100-row assessment limit. Label the fixture prevalence as known input.
Mix exact BIGINT references, missing proof, adjacent links, and owner
changes, with some request lists reaching the 256-row owner bound.
[Retention default](../../server/src/services/queueMaintenanceService.mjs)

Use the normal integration-container lifecycle and an ordinary client of
the actual assessment. Fixture setup writes only to that disposable
database. During each measurement, the reader uses its production
repeatable-read, read-only transaction and five-second cancellation
budget. Run sequentially with a first call and 20 timed repetitions per
profile. Check every returned coverage result and evidence counts against
the fixture. Record the first-call latency and the median, p95, and maximum
of the repetitions. A failed or cancelled sample fails the study. Refresh
planner statistics after each profile is prepared. Setup and analysis
warm caches, and the study has no competing workload.

The quiet profile only exercises queue selection. Distinguish the fraction
of recent matches actually assessed from the fraction of all seeded
retained refusals assessed. Initial `ORDER BY id` behavior inside the
text projection also needs a digit-boundary regression. If it sorts by the
display text, qualify the numeric column explicitly before limiting.

## Options and recommendation

| Option | Benefit | Cost |
| --- | --- | --- |
| Fixed synthetic profiles in the migrated test database | Repeatable coverage truth, real indexes, bounded local cost, and no operator data | Cannot estimate deployment prevalence, latency under contention, or cold-start behavior |
| Restore an approved current redacted snapshot | Shows the retained distribution in that snapshot | Requires approval, a newer schema, redaction review, and more setup |
| Query a running installation | Observes that deployment's current load and data | Competes with live work and needs separate operational approval |

Use the migrated disposable database, fixed profiles and actual assessment
first. Keep the report aggregate-only and preserve the existing admission
and recovery boundaries. Use the results to decide whether to study
representative read-only snapshots before exposing the diagnostic to
operators.

## Official guidance reviewed December 3, 2026

- PostgreSQL documents output-name precedence in `ORDER BY` and distinct
  numeric and text ordering. Keep the numeric column as the sort key.
  [PostgreSQL SELECT](https://www.postgresql.org/docs/18/sql-select.html)
- PostgreSQL documents how planner statistics affect plans and how
  `EXPLAIN ANALYZE` adds profiling overhead. Measure elapsed application
  time directly and state the cache and workload conditions.
  [ANALYZE](https://www.postgresql.org/docs/18/sql-analyze.html) ·
  [EXPLAIN](https://www.postgresql.org/docs/18/sql-explain.html)
- W3C provenance and data-quality guidance informs how the report names
  the synthetic population, measurement conditions, and coverage gaps.
  [W3C Data on the Web Best Practices](https://www.w3.org/TR/dwbp/)
