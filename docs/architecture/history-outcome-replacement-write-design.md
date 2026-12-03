# Exact History replacement IDs during outcome edits

The outcome writer reads classification metadata, merges a patch, and saves
the resulting JSONB. The database driver decoded legacy numeric replacement
IDs as JavaScript numbers before that merge. An unrelated edit could save a
rounded ID permanently. PostgreSQL receipt reconciliation could then follow
the rounded link to an adjacent History row.
[History read repair](history-replacement-reference-outcome.md)

## Chosen design

Read the locked metadata as PostgreSQL text. Capture exact numeric source
tokens for `replacement_classification_id` in the current outcome and its
first, latest, and transition snapshots. Preserve them as JSON numbers when
serializing the write. Existing decimal strings also keep their representation.
This scopes the precision guarantee to replacement references owned by this
writer. The service returns valid large IDs as ordinary decimal strings.
Malformed numeric tokens can remain in historical storage without being
returned as an exact reference. Validate a newly supplied non-null reference
against the positive BIGINT contract before entering a transaction.
If decoding the stored JSON fails, the write refuses to replace the row.

Standalone calls use the existing database transaction helper and lock the
History row before reading. Calls with an existing transaction use its client
and leave commit or rollback to its owner. The same merge rules build the
outcome and transition history. Receipt reconciliation resolves the stored
reference through its existing PostgreSQL path.

## Options

| Option | Benefit | Cost |
| --- | --- | --- |
| Preserve exact stored numeric tokens under the row lock | Keeps legacy JSONB types and receipt targeting. Concurrent edits observe the latest committed row. | Uses the admitted Node runtime's source-token feature and serializes edits to one row. |
| Convert legacy numbers to strings whenever a row is edited | Simplifies serialization and preserves valid digits | Changes historical JSON types and requires more decisions for malformed values |
| Rewrite existing rows in a migration | Could standardize data across writers | Adds recovery and provenance decisions for values rounded before the migration |

Use the shared BIGINT validator for fresh references, source-token preservation
for historical numbers, and the existing transaction helper and reconciliation
rules. Verify adjacent successors, the BIGINT maximum in a separate transition,
caller rollback, and competing standalone edits.

## Standards reviewed December 2026

- PostgreSQL JSONB uses its numeric type for JSON numbers. ECMAScript exposes
  a primitive's parse source to the JSON reviver and can serialize a validated
  raw JSON primitive. Node 24.22.3 provides both features.
  [PostgreSQL JSON data types](https://www.postgresql.org/docs/18/datatype-json.html) ·
  [TC39 JSON source text access](https://tc39.es/proposal-json-parse-with-source/)
- PostgreSQL row locks serialize conflicting operations. At Read Committed,
  a waiting `SELECT FOR UPDATE` reads the latest committed version of that
  row when it resumes. [PostgreSQL explicit locking](https://www.postgresql.org/docs/18/explicit-locking.html) ·
  [Transaction isolation](https://www.postgresql.org/docs/18/transaction-iso.html)
- RFC 8259 describes the exact interoperable integer range for JSON numbers.
  W3C guidance on data quality and provenance supports distinguishing an
  exact recorded reference from any reconstruction of a historical intent.
  [JSON interoperability](https://www.rfc-editor.org/rfc/rfc8259.html) ·
  [W3C Data on the Web Best Practices](https://www.w3.org/TR/dwbp/)
