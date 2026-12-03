# Read-only assessment of retry lineage refusals

A retry worker can stop with a saved `source_relationship` category. The
category describes a previous attempt. The exact-ID repair makes a valid
legacy BIGINT comparison possible, but the task, source, proof, and owners
may have changed since that refusal. Assess their current agreement before
designing any recovery. [Exact ID repair](retry-lineage-exact-task-id-outcome.md)

## Snapshot and limits

In a read-only repeatable-read transaction, inspect at most 1,000 queue
rows by descending primary key. Use one additional row to detect an older
part of the queue. Within that window, count failed classification tasks
with both the exact saved error and the `source_relationship` category.
Assess the first 100 matches in the same order. Counts describe the sampled
retained rows. Queue cleanup can remove a task and its proof, and older
versions could record a refusal without a category. Queue ID gives a
deterministic order without implying the time of the refusal.

Read proofs by exact queue primary key and sources by the proof's native
History ID. Compare the saved task ID as canonical decimal text. Reuse
the worker's item and owner validation, and read at most 257 indexed rows
per owner table per assessed task. The extra owner row detects overflow.
Track proof, source link, item, each owner set, and completion separately.
The complete open evidence count requires all open-transfer evidence to
agree. A recorded completion requires the paired proof marker, the exact
successor in the source, the retained successor row, and agreement with
any routing marker. Missing or conflicting evidence remains distinguishable.

Reuse the production cancellation adapter with a five-second budget and
return fixed counts, limits and a snapshot timestamp. Keep row IDs, media
details, evidence, claim tokens, and raw errors out of the report. When the
read is cancelled or fails, discard the assessment. No routine schedule,
provider I/O, or queue admission follows from running it. A current match
cannot establish that rounding caused the historical refusal or that a
new attempt may move owners or call a provider.

## Options and recommendation

| Option | Benefit | Cost |
| --- | --- | --- |
| Bounded aggregate snapshot | Measures retained evidence with consistent reads, minimal output and limited work | Older and purged records and earlier uncategorized failures are outside the counts |
| Count saved reasons alone | Uses only the queue table | Cannot tell whether current source, proof and ownership agree |
| Scan and retain every candidate | Gives detailed inspection of the remaining rows | Increases I/O and privacy exposure and still cannot recover missing evidence |

Use the bounded snapshot, exact typed identifiers, worker evidence
validation, and aggregate-only output. Qualify it in disposable PostgreSQL
before considering deployment-shaped measurement or an operator view.

## Official guidance reviewed December 3, 2026

- PostgreSQL documents a consistent repeatable-read snapshot and the
  read-only transaction mode. The fixed ordering makes the limited sample
  reproducible within that snapshot. [Transaction modes](https://www.postgresql.org/docs/18/sql-set-transaction.html) ·
  [SELECT and LIMIT](https://www.postgresql.org/docs/18/sql-select.html)
- PostgreSQL distinguishes per-statement timeouts from transaction
  duration. Reuse the existing Classifarr adapter so cancellation spans
  both reads. [PostgreSQL timeout settings](https://www.postgresql.org/docs/18/runtime-config-client.html)
- W3C guidance on provenance and data quality informed the sample coverage
  and timestamp. OWASP logging guidance informed the exclusion of tokens
  and sensitive details from diagnostic output. [W3C Data on the Web Best Practices](https://www.w3.org/TR/dwbp/) ·
  [OWASP Logging Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html)
