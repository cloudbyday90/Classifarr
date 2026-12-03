# Exact Retry Task references in History

The outcome writer and History read model preserve exact replacement
classification IDs. The adjacent `replacement_task_id` refers to a
different BIGINT domain, the queue task. Legacy outcomes can store that
reference as a JSONB number. The Node driver can round it on an ordinary
read, and an unrelated edit can then persist the rounded value.
[Previous writer outcome](history-outcome-replacement-write-outcome.md)

## Contract

Use an explicit allowlist for the replacement classification ID and Retry
Task ID. Preserve exact numeric tokens independently in the current outcome
and its transition snapshots. Validate a newly supplied task reference
using the positive PostgreSQL BIGINT limit before entering the write
transaction. Both replacement fields can coexist in the same object.

Project valid legacy numeric task IDs above JavaScript's safe range as
strings in History list and detail metadata and in each timeline event's
outcome. Retain exact stored numeric types on writes, and safe numeric and
existing string forms in responses. History's Retry Task label can render
either form directly. The label refers to the saved identifier and can
outlive retention of its queue row.

The retry-transfer path also consumes this reference under a row lock.
Its claimed task and proof admit ownership changes. Qualifying a change
there needs an independent regression with adjacent task claims and proof
that a refusal leaves request and webhook ownership intact.

## Options

| Option | Benefit | Cost |
| --- | --- | --- |
| Reuse the scoped writer and read-model boundaries | Preserves both reference types and fixes immediate History display and storage loss | Leaves existing retry-transfer admission rules in force |
| Widen transfer admission in the same batch | Could restore support for valid legacy references during transfer | Expands the batch from read and representation changes to write authority |
| Rewrite legacy metadata in bulk | Could standardize stored types | Requires separate recovery evidence for missing or previously rounded references |

Use exact source tokens under the existing row lock, a canonical new-ID
validator, and a text projection before HTTP JSON decoding. Verify adjacent
tasks, the BIGINT maximum, the independent replacement classification field,
and the Vue label. A value rounded before storage requires independent
evidence to reconstruct.

## Standards reviewed December 2026

- PostgreSQL can extract JSONB path values as text. TC39's JSON source
  access preserves the original numeric token for a controlled write.
  [PostgreSQL JSON functions](https://www.postgresql.org/docs/18/functions-json.html) ·
  [TC39 JSON source text access](https://tc39.es/proposal-json-parse-with-source/)
- RFC 8259 and I-JSON describe the exact interoperable integer range.
  W3C recommends documenting data structure and provenance, which applies
  here to the saved-reference field and its two wire types.
  [JSON interoperability](https://www.rfc-editor.org/rfc/rfc8259.html) ·
  [I-JSON](https://www.rfc-editor.org/rfc/rfc7493.html) ·
  [W3C Data on the Web Best Practices](https://www.w3.org/TR/dwbp/)
