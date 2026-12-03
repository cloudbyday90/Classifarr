# Exact History timeline event IDs

The History list projects related events into PostgreSQL JSONB. The driver
preserves large IDs returned as BIGINT columns, but the event IDs inside
JSONB reach JavaScript as numbers. Adjacent values above the safe integer
range can decode to the same value. Vue uses each event ID as its timeline
key, so the same rounding can give two events one key.
[History identity review](classification-uuidv7-cross-installation-outcome.md#consumer-review) ·
[node-postgres type handling](https://node-postgres.com/features/types)

## Contract

Serialize the nested ID as a JSON number inside JavaScript's safe integer
range and as an exact decimal string outside it. Apply the choice when the
list query creates each event object. PostgreSQL still uses the original
BIGINT for chronology tie-breaks and the final outcome comparison. The
existing API adapter and Vue key can consume both representations directly.
The administrator check, cache policy, event metadata, filters, and
pagination retain their current contracts.

Verify a real PostgreSQL list response with the safe boundary, adjacent
large events, and the BIGINT maximum. Use one selected media identity so the
same timeline includes the events, and check ordering, count, final marker,
and saved outcome. Verify that the Vue renderer reuses the correct nodes when
the adjacent events reorder. Keep metadata already stored as JSON on its own
writer contract.

## Options

| Option | Benefit | Cost |
| --- | --- | --- |
| Choose the JSON type during SQL projection | Preserves exact IDs and the existing numeric type for safe events | Consumers need to accept numbers or decimal strings, as they do for the top-level ID |
| Serialize every event ID as a string | Gives consumers a single wire type | Changes the type of existing safe IDs |
| Replace the database driver's JSON parser | Could apply an exact-number policy to all nested values | Changes unrelated payloads and the representation of values that are quantities |

Use an explicit JSONB conversion during projection, keep PostgreSQL's
ordering and final-outcome logic, retain exact primitive Vue keys, and document
the wire types. Astra reviewed this scope alongside the local History
identity and its existing consumers.

## Standards reviewed December 2026

- RFC 8259 identifies the integer interval that implementations using
  IEEE 754 double precision can agree on. Larger identifiers travel as
  decimal strings. [JSON interoperability](https://www.rfc-editor.org/rfc/rfc8259.html)
- PostgreSQL's JSON construction functions preserve the JSON type of
  projected values. An explicit aggregate `ORDER BY` controls event order.
  [PostgreSQL JSON functions](https://www.postgresql.org/docs/18/functions-json.html) ·
  [PostgreSQL aggregate functions](https://www.postgresql.org/docs/18/functions-aggregate.html)
- Vue uses unique primitive list keys to preserve node identity. W3C's Data
  on the Web Best Practices recommends describing the structure and types of
  published data, which informs the API's ID documentation.
  [Vue list identity](https://vuejs.org/guide/essentials/list.html#maintaining-state-with-key) ·
  [W3C Data on the Web Best Practices](https://www.w3.org/TR/dwbp/)
