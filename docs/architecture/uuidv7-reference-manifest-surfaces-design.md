# UUIDv7 reference manifest: text, JSON, cursors and surfaces

December 11, 2026. Unit P0-3b of the
[UUIDv7 key replacement program](uuidv7-key-replacement-program-design.md).
It builds on the [reference manifest](uuidv7-reference-manifest-design.md).

P0-3a listed every integer key, reference and integer column. It could not
find references that no constraint or integer type reveals:

- IDs stored as text;
- IDs inside JSON values;
- stored and transient cursors;
- IDs that leave the database, such as Discord controls, URLs, archives and
  event keys.

This unit adds those to the same manifest. It also adds:

- the catalog checks that fail when such a column appears unclassified;
- a helper that lists what is still unreviewed for a phase;
- a developer sampling report for JSON keys.

No schema, route or runtime behavior changes.

## Contract version

The contract stays `classifarr.reference-manifest.v1`. The four sections
are new required arrays on a format that has no released consumer: the
manifest and its readers exist only on the unmerged program branch. Bumping
the name would add a migration path for no reader. The first released
consumer fixes v1 as published.

## New sections

| Section | What it holds |
| --- | --- |
| `textIdColumns` | Every `text`, `character varying` or `character` column (or an array of them) whose name has an `id` or `ids` word, plus text columns under other names that embed an internal ID |
| `jsonColumns` | Every `json` and `jsonb` column, with its review state and declared ID paths |
| `cursors` | Every keyset position over an internal ID, stored or transient |
| `externalSurfaces` | Every place an internal ID leaves the database in a form that outlives the request: Discord controls and markers, the configuration archive, WebSocket rooms, REST paths, event keys and the gateway column |

### Text ID columns

The name rule is `(^|_)ids?($|_)`: `id`, `*_id`, `*_ids` and `*_id_*`. The
catalog test lists every text column that matches, so a new one fails until
it is classified. Each entry has a `class`:

| Class | Meaning | Extra fields |
| --- | --- | --- |
| `internal_ref` | Holds or embeds an internal integer ID | `target`, `encoding` (`decimal_text`, `embedded_text` or `uuid_text`), `format` for `embedded_text`, `role`, `immutable`, `phase` |
| `external` | An identifier owned by another system: Discord snowflakes, media server and provider item IDs, Overseerr request IDs | none |
| `symbolic` | A closed vocabulary such as `reason_id`, `status_id` or `purpose_id` | none |
| `token` | An application-generated opaque token, hash or ULID that is not a row ID | none |

Every entry lists `writers` and a `note`. Only `internal_ref` entries carry
the conversion fields; the structure check rejects them anywhere else. A
column without an ID-like name may still be listed when it embeds an ID,
such as an event key. The catalog check then only confirms that the column
still exists with the listed type.

### JSON columns

Each JSON column has `ids`:

- `none`: reviewed, and no value holds an internal ID.
- `opaque`: reviewed. The value is an external payload kept verbatim, such
  as a webhook body or a provider response. A `note` says why. The sampler
  skips it.
- `paths`: reviewed. Every ID-bearing path is listed.
- `unreviewed`: not reviewed yet. Known paths may already be listed.

A reviewed column lists its `writers`. An empty list needs a `note`. A
column may name a `mirrorOf` column whose value it copies verbatim. It then
inherits that column's paths for sampling and for `jsonPathsForTarget`.

A path entry carries:

- `path`: in a small dialect.
  - `$` is the value.
  - `.key` and `["key with dots"]` name a member.
  - `.*` matches any member and `[*]` any array element.
  - `..key` matches `key` at any depth.
- `target`: one column, or a list of columns when the value can name several
  tables.
- `encoding`: `number`, `decimal_text`, `number_or_text`, `embedded_text`
  (with a `format`) or `uuid_text`.
- `role`: `link`, `actor`, `evidence`, `diagnostic`, `idempotency_key` or
  `cursor`.
- `immutable`, and `evidenceScope` for immutable paths.
- Optional `writers`, `readers` and `note`.

`nonReferenceKeys` lists keys with ID-like names that are not internal IDs,
such as `$..tmdbId` or `$..requestId`. The sampler then stops reporting
them.

**Immutable evidence is path-scoped.** `evidenceScope` names the smallest
subtree that is evidence. It must contain the path. A path inside another
path's scope that is not immutable is an error. Scope matters because one
column can hold both kinds: `classification_history.metadata` has mutable
outcome links next to a frozen policy-review frame. The rehearsal harness
should hash `column #> scope` for each scope, not the whole column.

### Cursors

| Storage | Meaning | Field rules |
| --- | --- | --- |
| `column` | An integer cursor column | `reference` names a `cursor` reference with the same target and phase. Each of those references has exactly one entry |
| `text_column` | A position embedded in a text column | `column` names an `internal_ref` text ID column |
| `json_path` | A position inside a JSON value | `column` and `path` name a declared path with role `cursor` |
| `transient` | An API page cursor or an in-process scan that is never stored | none |

Every cursor lists its `ordering` and the `consumers` that depend on it.
That is where integer order matters, and UUIDv7 order differs from it.

### External surfaces

A surface carries:

- `kind`: one of these values:
  - `discord_custom_id`;
  - `discord_select_value`;
  - `discord_message_marker`;
  - `configuration_archive`;
  - `websocket_room`;
  - `rest_path`;
  - `event_key`;
  - `gateway_column`.
- `format` and `carries`: the shape, and the internal ID columns it embeds.
- `producers` and `parsers`.
- `legacyResolution`: how an old value resolves after conversion.
  - `legacy_id`: resolve the integer through the retained `legacy_id`.
  - `versioned_reader`: a frozen format that its own reader keeps parsing.
  - `none_historical`: old values are history only and are never resolved.
  - `ephemeral`: no old value outlives a restart or a page.
- `immutable`, `phase`, optional `storedIn` and a `note`.

`storedIn` points to `table.column` (an `internal_ref` text column) or
`table.column#$.path` (a declared JSON path). A `gateway_column` surface
names its gateway reference. A surface may be `review: "unreviewed"` while
its producers are not traced yet.

## Unreviewed entries block their phase

Three markers mean work is still open:

- a JSON column with `ids: "unreviewed"`;
- a reference with `writers: "unreviewed"`;
- a surface with `review: "unreviewed"`.

`unreviewedEntriesForPhase(manifest, phase)` lists them for one phase. A
phase cannot start while its list is non-empty. The helper matches the phase
exactly, because the program may reorder phases 3 to 6. Each phase clears
only its own entries.

The pilot, queue and History phases are complete: their lists are empty. The
unit test also checks every JSON column and reference on a table in those
domains, including references whose target converts later. A table's phase
is its key's phase, or else the earliest phase among its references.

## Catalog checks

`manifestSurfaceDiff.mjs` adds these findings to `diffReferenceManifest`:

| Code | When |
| --- | --- |
| `text_column_unclassified` | A text column with an ID-like name is not listed |
| `text_column_stale`, `text_column_type_mismatch` | A listed text column is gone, or its type changed |
| `json_column_unclassified` | A JSON column is not listed |
| `json_column_stale`, `json_column_type_mismatch` | A listed JSON column is gone, or its type changed |
| `target_unknown` | A text, path, cursor or surface target is not a catalog column |
| `cursor_stale`, `surface_stale` | A cursor column or `storedIn` column is gone |

The proposal adds skeleton `textIdColumns` and `jsonColumns` entries for
unclassified columns, with `"?"` placeholders. As before, nothing writes the
manifest.

## Coverage helpers

`manifestCoverage.mjs` offers read-only views:

- `unreviewedEntriesForPhase(manifest, phase)`: the phase entry check above.
- `jsonPathsForTarget(manifest, target)`: every declared path that may hold
  a value of `target`, with mirrored copies marked. The reconciler uses it
  to find JSON values to rewrite.
- `immutableEvidence(manifest)`: each immutable JSON scope and immutable text
  column, for the rehearsal harness to hash before and after.
- `manifestRepositoryPaths(manifest)`: every cited writer, reader, consumer,
  producer and parser, with where it is cited. The unit test checks each
  one is a real file.

## JSON key sampling report

`npm run db:reference-manifest:sample` is a developer tool. It is never part
of CI and never an in-app check. It reads the database named by the usual
`POSTGRES_*` variables:

- one `REPEATABLE READ READ ONLY` transaction;
- a 15 s statement timeout and a 1 s lock timeout;
- at most `--rows` values per column (default 200, capped at 2,000);
- a savepoint per column, so one timeout does not end the run.

For each JSON column except `opaque` ones, it reports two lists:

- **Undeclared keys.** Sampled keys named `id`, `*_id`, `*_ids`, `*Id` or
  `*Ids` that no declared path, `nonReferenceKeys` entry or mirrored path
  covers. Any of these makes the report exit 1.
- **Unseen paths.** Declared paths that no sampled value contains. Real data
  may simply not reach a rare path, so this list is for review only.

`--table` limits the run to named tables, and `--json` prints JSON. Table
and column names come from the validated manifest. They are checked against
the identifier pattern again before quoting, and the statement is a single
`SELECT ... LIMIT $1`.

## Modules

| Module | Purpose |
| --- | --- |
| `server/src/scripts/referenceManifest/manifestSchema.mjs` | zod schemas for the four sections and the name and type rules |
| `server/src/scripts/referenceManifest/manifestSurfaceRules.mjs` | File-only rules: duplicates, class fields, review kinds, mirrors, evidence scopes, cursor pairing, surface links |
| `server/src/scripts/referenceManifest/manifestSurfaceDiff.mjs` | Catalog findings and proposals for the four sections |
| `server/src/scripts/referenceManifest/jsonPaths.mjs` | Path parser, prefix and match tests, bounded key collection |
| `server/src/scripts/referenceManifest/manifestCoverage.mjs` | Read-only coverage helpers |
| `server/src/scripts/referenceManifest/jsonKeySampling.mjs` | Sampling core and its text output |
| `server/src/scripts/runReferenceManifestSampleReport.mjs` | Developer sampling report |

## Tests

- `referenceManifestFile.test.mjs` checks the checked-in file:
  - every cited repository path exists;
  - nothing is unreviewed for the pilot, queue and History phases or their
    tables;
  - the section counts and the class, review and storage splits;
  - the one-to-one pairing of column cursors with `cursor` references;
  - the immutable evidence and surfaces;
  - that the gateway surface is the source task column only.
- `referenceManifestSurfaces.test.mjs` covers a synthetic manifest:
  - each structure rule;
  - each catalog finding and proposal;
  - the coverage helpers, including the exact-phase match;
  - the path dialect;
  - the sampler with a fake client: savepoints, row cap, opaque skip and
    identifier rejection;
  - the report runner's read-only transaction and output.
- `reference-manifest.test.mjs` (integration) checks the suite database:
  - every JSON column and ID-like text column in the catalog is listed;
  - added `jsonb` and ID-like `text` columns are reported, inside a
    rolled-back transaction;
  - the sampler reads every listed column without error and flags an
    inserted undeclared key.

## Not in this unit

- Review of the remaining JSON columns, reference writers and REST surfaces
  for the internal-leaf, ingestion, intent and configuration phases. Each
  phase finishes its own list before it starts.
- The phase entry check that calls `unreviewedEntriesForPhase`. That lands
  with the first expand migration.
- The reconciler registry (P0-7) and rehearsal harness (P0-11) that consume
  `jsonPathsForTarget` and `immutableEvidence`.
