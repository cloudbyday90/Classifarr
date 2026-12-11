# UUID value contract

December 11, 2026. Unit P0-2 of the
[UUIDv7 key replacement program](uuidv7-key-replacement-program-design.md).
The server and the client each get one definition of an admitted UUID. They
also get one definition of a record ID that may be either the legacy decimal
or the new UUIDv7 during the transition. No consumer moves to these modules in
Phase 0.

## Contract

`canonicalDatabaseUuid(value)` accepts strings in the hyphenated 8-4-4-4-12
form only, in any letter case, and returns lowercase text. It refuses:

- braces, `urn:uuid:` and unhyphenated hex, all of which PostgreSQL's `uuid`
  input accepts;
- surrounding whitespace;
- the nil and max UUIDs;
- every non-string value.

`canonicalDatabaseUuidV7(value)` adds version nibble `7` and the RFC 9562
variant `10xx` (`8`, `9`, `a` or `b`). This is the record-ID contract. The
`uuidv7()` default, the Phase 0 backfill constructor and the
`uuid_extract_version(...) = 7` checks the program adds all produce it.

`parseRecordIdentifier(value, { accept })` takes a required `accept` of
`'uuid'`, `'legacy'` or `'either'`. It returns a frozen
`{ kind: 'uuid', value }` or `{ kind: 'legacy', value }` with canonical text,
or `null`. A missing or unknown `accept` throws, because it is a programming
error. Legacy values go through the existing `canonicalDatabaseBigintId`
unchanged, so a JavaScript number can only be legacy.

The two kinds are disjoint by construction, and a test checks it.
Canonical decimal text matches `^[1-9][0-9]{0,18}$`: no hyphen and at most 19
characters. Canonical UUID text has 36 characters with four hyphens.

No timestamp-extraction helper is exported. Reading time out of a v7 ID
invites using it as ordering authority, which the program forbids.
Generation stays in PostgreSQL (`DEFAULT uuidv7()`, or `SELECT uuidv7()` where
an ID must be allocated before binding). The modules have no dependency on the
`uuid` package or on Node's UUID generators.

## Modules

| Side | Module | Exports |
| --- | --- | --- |
| Server | `server/src/services/databaseUuidValues.mjs` | `canonicalDatabaseUuid`, `canonicalDatabaseUuidV7` |
| Server | `server/src/services/databaseRecordIdentifiers.mjs` | `parseRecordIdentifier` |
| Client | `client/src/utils/databaseUuid.js` | Same as the server UUID module |
| Client | `client/src/utils/recordIdentifier.js` | Same as the server record-ID module |

The repository has no shared code directory. As in the service health
summary and purpose evaluation contracts, a parity test imports the other side
by relative path. One fixture table,
`server/src/__tests__/fixtures/recordIdentifierParityFixture.mjs`, drives the
server Jest suites and the client Vitest suite. Each runner checks both
codecs against the table and against each other.

## Decisions

- **Strict version 7.** Every key the program creates is version 7 by default
  and by constraint. A version 4 value presented as a record ID is a defect or
  a different ID domain. The five existing version 4 primary keys keep their
  own validators and are not normalised.
- **Case-insensitive input, lowercase output.** Input in any case is
  accepted and lowercased, matching PostgreSQL's `uuid` output. Comparison
  and storage always see one spelling.
- **Response shape.** During transition a sibling `uid` sits next to the
  legacy `id`; at conversion `id` becomes the UUID and `legacy_id` carries the
  decimal. The formatter for that shape lands with the first route that
  returns it, in Phase 1.

## Not in this unit

- `databaseIntegerValues.mjs` and `client/src/utils/databaseBigintId.js` are
  unchanged and remain the legacy half.
- Existing importers of the BIGINT helpers, private decimal validators and
  inline UUID regular expressions are not touched. Typed per-domain codecs,
  such as History and queue task IDs, are built on these modules when their
  phase starts.
- The integration assertion that `uuidv7()::text` and the backfill
  constructor's output both pass `canonicalDatabaseUuidV7` lands with P0-10.
- No API documentation changes until a route accepts a UUID.
