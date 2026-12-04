# Retry refusal coverage and latency outcome

December 3, 2026 Eastern. The study used PostgreSQL 18.6 with the Classifarr
migrations and Node v24.22.3. Each profile contained 200,000 synthetic queue
rows, with 80 refusals below the highest 1,000 IDs. The assessment ran
unchanged apart from the numeric-order repair described below.
[Design and tradeoffs](retry-lineage-refusal-profile-design.md)

| Profile | Retained refusals | In highest 1,000 IDs | Assessed | Retained coverage | Complete open evidence |
| --- | ---: | ---: | ---: | ---: | ---: |
| Quiet | 80 | 0 | 0 | 0% | 0 |
| Sparse | 92 | 12 | 12 | 13.0% | 6 |
| Burst | 260 | 180 | 100 | 38.5% | 51 |

The sparse profile covered every recent refusal while the burst covered
55.6% of recent refusals. The quiet profile still had 80 retained refusals
outside the window. An empty recent result therefore supports only a
statement about the sampled window.

| Profile | First call | Median of 20 repeats | p95 | Max |
| --- | ---: | ---: | ---: | ---: |
| Quiet | 10.03 ms | 4.57 ms | 5.69 ms | 6.44 ms |
| Sparse | 10.22 ms | 7.39 ms | 8.89 ms | 9.23 ms |
| Burst | 31.95 ms | 29.25 ms | 32.51 ms | 33.63 ms |

Timings cover the read-only transaction and application aggregation.
Each profile's first call followed fixture preparation and statistics
collection. The repeated calls used one pool, with no competing work. The
quiet profile skipped the evidence query. These results describe this
synthetic fixture with 180 source histories and its chosen owner fanout.
Deployment prevalence, cold latency, and latency under contention remain
unmeasured. Astra verified the expected counts and percentile calculation.

## Numeric ordering repair

The new PostgreSQL regression reproduced an existing defect before the
fix. A capped sample of 102 matching refusals threw out `1000` and `1001`
in favor of `900` and `901` because `ORDER BY id` referred to the projected
text. Qualifying `refusals.id` restored the numeric order. The projection
continues returning exact strings. [PostgreSQL SELECT](https://www.postgresql.org/docs/18/sql-select.html)

The optional development study uses the existing integration test runner
from `server/` and creates and removes its own disposable database.

```powershell
node ./scripts/run-jest.mjs -c jest.integration.config.mjs --runInBand --no-coverage '--testMatch=**/retry-lineage-refusal-profile.study.mjs'
```

## Next recommended item

Keep the assessment caps and current behavior. Use an approved current
redacted snapshot to measure how often the two limits hide refusals that
operators would need to see. Consider a selective historical index or a
background Command Center assessment only if that evidence shows a
coverage need. Recorded current evidence still grants no recovery authority.

The follow-up qualified the exact retained denominator and the two coverage
gaps in one read-only snapshot. A current redacted dataset remains needed
for a deployment-shaped measurement.
[Retained coverage outcome](retry-lineage-retained-coverage-outcome.md)
