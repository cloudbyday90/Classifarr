# UUID value contract outcome

The server and client now each have a strict UUIDv7 record-ID codec and a
parser that classifies an input as UUIDv7, legacy decimal BIGINT or invalid.
Nothing calls them yet, so no route, response, Discord format or stored value
changed. See the [design](uuid-value-contract-design.md) and the
[program record](uuidv7-key-replacement-program-design.md).

## What shipped

| File | Change |
| --- | --- |
| `server/src/services/databaseUuidValues.mjs` | New: `canonicalDatabaseUuid`, `canonicalDatabaseUuidV7` |
| `server/src/services/databaseRecordIdentifiers.mjs` | New: `parseRecordIdentifier`, reusing `canonicalDatabaseBigintId` |
| `client/src/utils/databaseUuid.js` | New: the same UUID codec |
| `client/src/utils/recordIdentifier.js` | New: the same parser, reusing the client `canonicalDatabaseBigintId` |
| `server/src/__tests__/fixtures/recordIdentifierParityFixture.mjs` | New: 51 shared cases |

The shared cases cover lowercase, uppercase and mixed-case UUIDv7, and each
valid variant. They include version 4 and 8, the NCS, Microsoft and reserved
variants, nil and max, braces, `urn:uuid:`, unhyphenated hex, misplaced
hyphens and surrounding whitespace. Decimal cases cover 0, negatives, leading
zeros, signs, exponents, the largest safe number, 2^53+1 as text, BIGINT max
and max + 1, 20 digits and whitespace. Non-string values are included too.

No migration, schema, dependency, environment variable or ownership entry
changed. `databaseIntegerValues.mjs` and `databaseBigintId.js` are unchanged.

## Verification

Run on Windows with Node 24.18.1 on December 10, 2026. The repository pins
24.22.3, and the engine warning is expected.

- Server: `databaseUuidValues` and `databaseRecordIdentifiers` passed, 2
  suites and 107 tests. They check every case against all three accept modes,
  and the full version and variant grid. They check that no fixture or
  generated digit string is both kinds, and that the client codecs match.
- Client: `recordIdentifier.test.js` passed 53 tests, including the same
  parity check against the server modules.
- Source-scanning suites stayed green: server `codeHealth`,
  `packageMetadataImports` and `ollamaApplicationBoundary` (6 suites with the
  above, 38,977 tests). Client `codeHealth`, `csrfClientUsage` and
  `lintToolingContract` (4 files with the above, 3,578 tests).
- Server lint, server type check, client lint, client type check, both
  configured knip runs, `lint:docs`, `check-copyright`,
  `esm:check-static-imports` and `inventory:ownership:check` passed.

The configured knip runs pass without a new ignore entry. Default mode counts
the test imports. The production run checks dependencies only. A full
production run would list both server modules as unused files until the first
consumer arrives, as it does for 537 other files today.
