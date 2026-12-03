# Exact History detail and profile reads

The two administrator History reads passed path parameters directly to
PostgreSQL. The database could reject malformed values as conversion errors
or accept alternate spellings of a valid ID. The Vue profile panel declared
the ID as a number even though large History IDs already arrive as strings.
The profile read also lacked the detail read's explicit cache policy.
[History identity assessment](classification-uuidv7-cross-installation-outcome.md)

## Contract

- Require a canonical positive PostgreSQL BIGINT in both existing paths,
  from `1` through `9223372036854775807`. Bind the validated decimal string to
  the existing parameterized queries. Both the detail row and its corrections
  use the same ID.
- Return the existing validation-error format with HTTP 400 for invalid IDs.
  Return HTTP 404 for a valid missing row, and for a profile read when the
  row has no saved snapshot. Keep the administrator gate before these checks.
- Apply `Cache-Control: no-store` to both reads, including their route-level
  error responses. Keep the detail payload, correction ordering, and saved
  profile payload. Safe detail IDs stay numeric and large IDs stay exact
  decimal strings.
- Validate the profile adapter's input with the existing client History ID
  helper before building a URL. Let the Vue prop accept numbers and strings.

## Alternatives

| Option | Benefit | Cost |
| --- | --- | --- |
| Canonical admission using the shared validator | Rejects malformed input before SQL while preserving exact numeric identity and the current API | Formerly accepted spellings with signs, spaces, or leading zeroes receive 400 |
| Accept and normalize PostgreSQL's alternate decimal spellings | Preserves callers that relied on implicit database parsing | Leaves multiple spellings for one ID and diverges from current History write routes |
| Change the public identifier format | Could support a future portable lookup | Requires a resolver, API compatibility, and recovery work for a consumer that has yet to be established |

Use the existing validation helpers, parameterized lookup, administrator
authorization, explicit cache directive, and safe-number or exact-string
response convention. Verify the contract with adjacent large IDs, the BIGINT
maximum, an ordinary numeric ID, missing records and snapshots, malformed
inputs, and real administrator and member credentials. Verify the Vue prop
and adapter separately.

## Standards reviewed December 2026

- HTTP distinguishes a malformed request from an absent resource. The
  response `no-store` directive instructs caches to avoid retaining the
  response. [HTTP semantics](https://www.rfc-editor.org/rfc/rfc9110.html) ·
  [HTTP caching](https://www.rfc-editor.org/rfc/rfc9111.html)
- RFC 8259 defines the exact interoperable integer range for common JSON
  number implementations. Use decimal strings for larger IDs.
  [JSON interoperability](https://www.rfc-editor.org/rfc/rfc8259.html)
- W3C recommends stable identifiers for data served on the Web. Continue
  resolving the two routes on their own installation. Vue supports declaring
  both accepted runtime prop types.
  [W3C Data on the Web Best Practices](https://www.w3.org/TR/dwbp/) ·
  [Vue prop validation](https://vuejs.org/guide/components/props.html)
