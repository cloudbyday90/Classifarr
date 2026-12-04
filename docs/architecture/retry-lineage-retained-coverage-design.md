# Retained retry refusal coverage

The existing assessment looks at the highest 1,000 queue IDs and examines
at most 100 matching refusals. A window with zero matches can coexist with
retained refusals elsewhere. An offline report needs a denominator from the
same snapshot as the evidence assessment.
[Coverage study](retry-lineage-refusal-profile-outcome.md)

## Measurement contract

Read up to 250,001 queue rows in the explicitly supplied isolated snapshot.
If the extra row is present, reject the report. Otherwise count the exact
retained population of failed classification tasks with both the lineage
refusal error and the saved `source_relationship` category. The 250,000-row
cap exceeds the current default retention cap of 200,000 and protects the
offline diagnostic on large extracts.

Run the existing evidence assessment in the same repeatable-read, read-only
transaction using its five-second budget. Partition the retained refusal
count into three exclusive groups. The first is assessed. The second is
inside the queue window but beyond the assessment limit. The third is
outside the queue window. Derive the latter two from the same predicate and
verify the counts before returning a result. The owner and completion counts
apply only to assessed rows. An unavailable, capped, or cancelled read
returns no partial report.

The report accepts a database adapter supplied by the developer. The
validation path uses the existing disposable PostgreSQL harness. A real-data
run needs an approved redacted copy in an explicitly isolated database. The
copy must preserve relative queue ordering, reference joins, proof structure,
and the distinctions that affect evidence validation. Capture time, schema,
and redaction provenance belong in a private accompanying record. Titles,
payloads, account details, raw IDs and proof contents stay out of the report.
Retained rows cannot reveal purged rows or earlier uncategorized refusals.

## Alternatives and recommendation

| Option | Benefit | Cost |
| --- | --- | --- |
| Bounded offline census and current window in one snapshot | Exact denominator for an admitted snapshot and consistent coverage gaps | Reads more rows than the existing diagnostic and needs a suitable source copy |
| Extend the deployed assessment | Makes a wider census visible to operators sooner | Adds table work to the deployed path before demand or latency is known |
| Review only recent matches | Uses the existing bounded query and evidence checks | Leaves the number outside the window unknown |

Use the bounded offline census, exact cohort, existing read-only transaction,
and aggregate-only result. Qualify it on disposable fixtures before applying
it to an approved redacted copy. Keep diagnosis independent of recovery.

## Official guidance reviewed December 3, 2026

- PostgreSQL repeatable-read mode provides a consistent snapshot across
  statements. A read-only transaction limits the database operations
  available to the report. [Transaction modes](https://www.postgresql.org/docs/18/sql-set-transaction.html)
- PostgreSQL warns that restoring archives can execute source-supplied SQL
  even during a partial restore. Review provenance and favor structured
  redacted data with a known schema for this diagnostic.
  [PostgreSQL restore](https://www.postgresql.org/docs/18/app-pgrestore.html)
- W3C guidance on data quality and provenance informs how coverage and
  omissions are recorded. NIST describes residual disclosure risk in
  de-identified datasets. Keep supporting records private and limit the
  report to aggregates. [W3C Data on the Web Best Practices](https://www.w3.org/TR/dwbp/) ·
  [NIST SP 800-188](https://csrc.nist.gov/pubs/sp/800/188/final)
