# Current retry refusal coverage measurement

The retained coverage report is qualified on disposable PostgreSQL.
A current observation is needed to learn whether the 1,000-row queue
window or 100-refusal limit leaves meaningful evidence unassessed.
[Offline qualification](retry-lineage-retained-coverage-outcome.md)

## Source and boundary

Use one operator-approved source. Prefer the local Classifarr instance
for a one-off aggregate measurement when it is authorized. Run the
reviewed report in its existing container against its local PostgreSQL
connection, with a one-connection pool and the report's five-second
read budget. Verify the installed database adapter, local connection
scope, and read-only repeatable-read mode. Capture only coverage counts,
evidence counts, and runtime and source provenance. The report rejects
an oversized or unavailable read without producing partial counts.

An approved current redacted copy is an alternative when the observation
must be repeatable or when work must stay off the running instance. The
copy must preserve queue rank, the refusal predicate, exact ID comparisons,
proof validity, and owner relationships. Record capture time, schema
revision, and redaction provenance privately. Current and historical
measurements describe their own retained data and cannot account for
purged or uncategorized refusals.

## Options and recommendation

| Option | Benefit | Cost |
| --- | --- | --- |
| One approved local aggregate read | Measures current coverage without creating a row-level copy | Uses a bounded share of database capacity and captures one point in time |
| Isolated replay of an approved redacted snapshot | Reproducible while keeping the measurement off the running database | Requires a suitable source and proof that redaction preserves the evidence checks |
| Reuse the synthetic study | Gives repeatable coverage and cancellation checks | Leaves prevalence and coverage in the application unknown |

Use the already qualified report, exact source verification, resource
bounds, and aggregate-only output. Keep the result scoped to the measured
instance. Evidence counts can support a coverage decision, with separate
design and authorization needed for a recovery action.

## Official guidance reviewed December 3, 2026

- PostgreSQL repeatable read keeps the census and evidence checks in one
  snapshot. Timeouts limit how long the measurement holds database resources.
  [Transaction isolation](https://www.postgresql.org/docs/18/transaction-iso.html) ·
  [Client timeout settings](https://www.postgresql.org/docs/18/runtime-config-client.html)
- W3C provenance and fitness-for-use guidance informs the scope and
  limitations of the published counts. NIST describes the residual linkage
  risk of de-identified data, which favors aggregates for this question.
  [W3C Data on the Web Best Practices](https://www.w3.org/TR/dwbp/) ·
  [NIST SP 800-188](https://csrc.nist.gov/pubs/sp/800/188/final)
