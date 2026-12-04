# Read-only release receipt cutover assessment

The local rehearsal inventories the legacy PostgreSQL dispatch journal and the
original signed envelopes in a separate SQLite receipt store. Both sources
belong to one supervised synthetic writer run. The writer records an exact
fingerprint of each committed source, and the controller independently observes
its clean exit before issuing an in-process checkpoint to a fresh observer.
[PostgreSQL custody outcome](classifarr-release-receipt-postgres-custody-outcome.md)

## Collection and assessment

- Pin the same fixture run ID in both stores. Take both fingerprints after
  the writer's final commits. Frame each hash with its source kind and run ID.
  Include the ordered journal bytes and claim fields, and every ordered receipt
  slot and envelope hash. Pass the fingerprints privately from the supervised
  fixture. The report receives these expected values independently of its reads.
- Use a dedicated read-only PostgreSQL observer, a `REPEATABLE READ READ ONLY`
  transaction, and a read-only SQLite transaction. Require the synthetic
  PostgreSQL writer's login to be disabled and its sessions to have ended.
  Enumerate both stores independently, including receipt groups with no claim.
  Read at most 1,000 claims and 3,000 receipt rows, checking one extra row for
  overflow. Check byte lengths before transferring variable-length records.
- Check each fingerprint against the stopped writer's observation. Verify
  each receipt with the existing v1 signature and ordered-chain verifier.
  Check the signed phase and operation against the storage slot. Use the
  existing custody planner to compare owner, source, digest, and terminal hash.
- Report each enrolled alias as accounted for, held, or affected by unattributed
  evidence. A verified but open dispatch still holds its alias. A verified
  receipt without a claim holds its own alias. Unassignable evidence holds all
  aliases in the report. A wrong run, changed snapshot, exceeded bound, or
  failed read gives an unavailable assessment. Keep envelopes, journal entries,
  fingerprints, and writer identifiers inside the fixture.

The fixture models a trusted controller, a paused writer, and sole ownership
of two disposable stores. The fingerprints detect drift within that boundary.
A PostgreSQL snapshot gives a consistent view of PostgreSQL alone. Extending
the result to a hosted receipt store requires proof that its export covers the
whole namespace after every writer stopped.

## Options and recommendation

| Option | Benefit | Cost |
| --- | --- | --- |
| Two bounded reads checked against independent source fingerprints | Detects drift and omitted receipt groups while preserving the signed bytes | Requires a verified stop and two complete source reads |
| Look up receipts only for known claims | Fewer reads and simpler collection | Misses signed receipts that have no corresponding claim |
| Import before comparing both inventories | Gives an immediate view of candidate rows | Makes a write the first step in diagnosing missing evidence |

Use the bounded, read-only comparison first. Save a redacted aggregate in
the rehearsal results and keep the existing publisher and migration paths
outside this qualification.

## Official guidance reviewed December 4, 2026

- PostgreSQL defines a repeatable-read snapshot and enforces transaction-level
  read-only access. [Transaction isolation](https://www.postgresql.org/docs/18/transaction-iso.html) ·
  [Transaction access mode](https://www.postgresql.org/docs/18/sql-set-transaction.html)
- SQLite read transactions keep a stable view of committed rows in their own
  database. [SQLite transaction semantics](https://www.sqlite.org/lang_transaction.html)
- W3C recommends preserving provenance and disclosing limitations that affect
  reuse. The assessment retains the signed proof separately from the summary.
  [W3C Data on the Web Best Practices](https://www.w3.org/TR/dwbp/)
