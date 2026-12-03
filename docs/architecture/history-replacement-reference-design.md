# Exact History replacement reference reads

Older outcome metadata can store `replacement_classification_id` as a
PostgreSQL JSONB number. An exact value can be present in storage and still
round when the driver parses the History response. The History view uses
the selected row's metadata to show a replacement label.
[Timeline identity outcome](history-timeline-event-id-outcome.md)

## Contract

Restore the decimal representation of a legacy numeric replacement ID when
the value is a canonical positive PostgreSQL BIGINT above JavaScript's safe
range. JSONB text extraction supplies the digits. Check the type, decimal
form, and bounds before using those digits. Existing strings, safe numbers,
malformed values, nulls, and missing fields retain their current behavior.

Apply the projection to History list and detail metadata and to each
timeline event's own outcome. Carry only the exact replacement text beside
selected row metadata, then use it to replace the field in the authorized
response. Convert event outcomes inside the list query before driver
decoding. The display communicates the saved reference. Routing and receipt
resolution continue to use their existing checks. The repair makes no
database writes and cannot recover a value already rounded in storage.

## Options

| Option | Benefit | Cost |
| --- | --- | --- |
| Convert the single stored field on reads | Preserves valid legacy digits, safe representations and surrounding metadata | Covers only the named response field |
| Require a verified lineage proof to display the value | Can establish that a replacement belongs to the source | Removes historical labels lacking a proof and adds a database dependency to display |
| Change or rewrite stored outcome metadata | Can address write durability | Requires an independent ownership and recovery analysis |

Use PostgreSQL text extraction, canonical range checks, a field-level
response projection, the existing administrator gate, and the current Vue
text label. Test adjacent and maximum IDs, safe and current strings,
malformed and absent values, differing event links, and unchanged stored
JSON. Astra reviewed the distinction between display and receipt authority.

## Standards reviewed December 2026

- PostgreSQL stores JSONB numbers using its numeric type and offers text
  path extraction. The Node driver decodes JSONB with `JSON.parse`.
  Extracting the field in the query preserves its stored digits.
  [PostgreSQL JSON data types](https://www.postgresql.org/docs/18/datatype-json.html) ·
  [PostgreSQL JSON functions](https://www.postgresql.org/docs/18/functions-json.html) ·
  [node-postgres types](https://node-postgres.com/features/types)
- JSON numbers above the interoperable integer range can lose precision.
  Represent such identifiers as decimal strings. W3C guidance on structural
  metadata and data quality supports documenting the representation and its
  provenance limits. [RFC 8259](https://www.rfc-editor.org/rfc/rfc8259.html) ·
  [W3C Data on the Web Best Practices](https://www.w3.org/TR/dwbp/)
