# UUIDv7 reference manifest: text, JSON, cursors and surfaces outcome

The reference manifest now lists every text column with an ID-like name,
every JSON column, every cursor over an internal ID and every external
surface that carries one. A test fails when a new JSON column or ID-like text
column appears unclassified. The pilot, queue and History phases have no
unreviewed entries. No schema, route, response or stored value changed. See
the [design](uuidv7-reference-manifest-surfaces-design.md), the
[integer manifest outcome](uuidv7-reference-manifest-outcome.md) and the
[program record](uuidv7-key-replacement-program-design.md).

## What shipped

| File | Change |
| --- | --- |
| `database/schema/reference-manifest.json` | Four new sections, plus writers for 68 references (2 before) |
| `server/src/scripts/referenceManifest/manifestSchema.mjs` | Schemas for the new sections and the name and type rules; repository paths may now be in `client/src`, `scripts` and `database` |
| `server/src/scripts/referenceManifest/manifestSurfaceRules.mjs` | New: file-only rules for the four sections |
| `server/src/scripts/referenceManifest/manifestSurfaceDiff.mjs` | New: catalog findings and proposals for the four sections |
| `server/src/scripts/referenceManifest/manifestDiff.mjs` | Calls the new findings and proposals |
| `server/src/scripts/referenceManifest/jsonPaths.mjs` | New: JSON path dialect |
| `server/src/scripts/referenceManifest/manifestCoverage.mjs` | New: unreviewed-per-phase, paths-for-target, immutable evidence and cited paths |
| `server/src/scripts/referenceManifest/jsonKeySampling.mjs` | New: bounded JSON key sampling |
| `server/src/scripts/runReferenceManifestSampleReport.mjs` | New: developer sampling report |
| `package.json` | New script `db:reference-manifest:sample` |
| `server/src/__tests__/scripts/referenceManifestFile.test.mjs` | Checks for the new sections and every cited path |
| `server/src/__tests__/scripts/referenceManifestDiff.test.mjs` | Synthetic manifest gains the empty new sections |
| `server/src/__tests__/scripts/referenceManifestSurfaces.test.mjs` | New: rules, findings, helpers, dialect, sampler and report |
| `server/src/__tests__/integration/reference-manifest.test.mjs` | Catalog coverage, new-column probes and a sampler run |

No migration, dependency, environment variable or ownership entry changed.
The sampler passes its `SELECT` to `query` as a template literal, so the
ownership check needs no entry for it.

## Inventory

The inventory uses the same suite template as the integer manifest
(`20261122_200000_widen_reclassification_history_links.sql`).

| Measure | Count |
| --- | --- |
| Text columns matching the name rule | 101 in 62 tables (97 `text` or `character varying`, 4 `character(64)`); no text array matches |
| `textIdColumns` | 105: the 101 plus 4 that embed IDs under other names |
| By class | 64 `symbolic`, 18 `external`, 9 `token`, 14 `internal_ref` |
| `jsonColumns` | 125 in 82 tables, all `jsonb` |
| By review | 37 `none`, 21 `paths`, 2 `opaque`, 65 `unreviewed` |
| Declared JSON paths | 237: 228 on reviewed columns, 9 on unreviewed columns |
| Path encodings | 152 `number`, 56 `number_or_text`, 22 `embedded_text`, 7 `decimal_text` |
| Path roles | 129 `diagnostic`, 54 `link`, 52 `evidence`, 2 `idempotency_key` |
| `nonReferenceKeys` | 179 |
| Immutable evidence | 36 paths in 14 scopes, plus 7 text columns |
| `cursors` | 16: 8 `column`, 2 `text_column`, 6 `transient` |
| `externalSurfaces` | 16: 13 reviewed, 3 unreviewed REST groups |
| References with writers | 68 of 239: 63 with paths, 5 empty with a note |

### Review state by phase

| Phase | JSON columns | Unreviewed JSON | Unreviewed reference writers | Unreviewed surfaces |
| --- | --- | --- | --- | --- |
| 1 pilot | 11 | 0 | 0 | 0 |
| 2 internal leaves | 36 | 14 | 4 | 0 |
| 3 queue | 12 | 0 | 0 | 0 |
| 4 History | 15 | 0 | 0 | 0 |
| 5 ingestion | 5 | 5 | 8 | 1 |
| 6 intents | 9 | 9 | 27 | 1 |
| 7 configuration | 37 | 37 | 132 | 1 |

A JSON column takes its table's phase: the key's phase, or else the
earliest phase among the table's references.

**Complete:** the pilot logs, the queue and History domains. Every JSON
column and reference on their tables is reviewed, including the 10
references on queue and History tables whose targets convert later, such as
`queue_identity_repair_receipts.actor_id`.

**Unreviewed:** the internal leaves, ingestion, intents and configuration.
Four unreviewed columns already carry known History or queue paths, so
`jsonPathsForTarget` finds them now:

- `app_notifications.data`;
- `policy_authorized_outcome_evaluation_snapshots.decision_context`;
- `policy_feedback_log.item_metadata`;
- `learning_patterns.pattern_data`.

## Judgement calls

**`character(n)` counts as text.** The name rule covers `character` as well
as `text` and `character varying`. That adds the four `character(64)` review
corpus `capture_id` and `snapshot_id` columns. They are SHA-256 tokens, not
row IDs.

**Text columns under other names.** Four columns are listed although their
names do not match, because each embeds an internal ID:

- `classification_history.pending_reason` embeds the queue task ID of a
  stale handoff;
- `policy_authorized_outcome_evaluation_snapshots.event_key` is
  `runtime_resolution:<History ID>:<fingerprint>`;
- `policy_purpose_outcome_supplements.event_key` is
  `feedback_review:<History ID>`;
- `reclassification_move_operations.resource_key` embeds the Radarr or
  Sonarr config ID.

The two event keys are immutable idempotency evidence.

**Polymorphic text.** `source_event_id` columns name up to five tables,
chosen by an event kind prefix. They are listed with every possible target.
`web_search_provider_*.correlation_id` embeds the enrichment retry ID as
`enrichment-retry:<id>`; values without the prefix are UUIDs.

**`provider_id` is symbolic.** It names a provider kind from a fixed set,
not another system's identifier.

**Opaque payloads.** `webhook_log.payload` (the raw Overseerr body) and
`web_search_provider_cache.response` are opaque. Only external identity is
read from them.

**Generic keys in diagnostics.** `error_log.metadata` declares `$..id`,
`$..itemId` and similar any-depth paths. The target depends on the call
site, so they list several targets and role `diagnostic`. Request context
`$.path`, `$.url` and `$.params.*` embed route IDs.

**Path-level immutability.** `classification_history.metadata` mixes
mutable outcome links with frozen evidence:

- the current policy review frame;
- the destination decision;
- four `runtime_question_answer` receipts.

Each frozen part has its own `evidenceScope`, so the whole column is not
frozen. `reclassification_move_operations.plan` `$.originalLibraryId` is not
immutable. It is an input to a hash, but the plan belongs to an in-flight
operation, not to evidence.

**Mirrors.** `policy_feedback_log.item_metadata` and
`learning_patterns.pattern_data` copy `classification_history.metadata`
verbatim and are marked `mirrorOf`.

**Empty writers.** Five references have no writer in the repository:

- `clarification_responses.classification_id` and `question_id`;
- `embedding_errors.classification_id`;
- `media_requests.routed_to_library_id`;
- `webhook_log.webhook_config_id`.

Each has an empty list and a note.

**Surfaces.**

- Discord completed controls, the policy-question answer button and the
  library select resolve old messages through `legacy_id`.
- The v1 receipt marker, configuration archive 2.0 and the gateway column
  are frozen formats with their own readers.
- The `task:<id>` WebSocket room is ephemeral.
- The gateway appears only as `source_task_id`.

## Hash-derived ID dependencies

These values hash an internal ID or a JSON value that holds one. A rewrite
changes the hash, so each needs a decision in its phase design:

- the queue decision witness fingerprint;
- `task_queue.payload` `taskFingerprint`;
- the OMDb lookup checkpoint source;
- the reclassification plan `classificationRevision`, which hashes the
  History ID, `library_id` and the whole metadata, and `mappingRevision`;
- adjudication record keys and the `qualityTarget` and `source:` cohort
  keys;
- `manual_routing_intent.libraryFingerprint`;
- `queue_identity_repair_receipts.repaired_version` and `source_version`,
  which hash the task ID and `xmin`.

In-flight reclassification moves must drain before the History cutover.

## Differences from the sweep and the program specification

- **101 ID-like text columns, not 97.** The specification counted `text` and
  `character varying` only.
- **More JSON carriers.** `app_notifications.data`,
  `policy_authorized_outcome_evaluation_snapshots.decision_context` and
  `policy_feedback_log.item_metadata` carry History IDs, and the sweep did
  not list them. `classification_intake_receipts.decision_context` is
  confirmed.
- **History metadata.** The sweep's metadata paths are all confirmed. There
  are many more: the repeated `outcome_path` copies, `runtime_question_answer`
  and `pending_decision_lifecycle`.
- **Pilot logs.** `error_log.metadata` `taskId` is the queue task ID and
  `itemId` is `media_server_items.id`. The sweep was unsure of both.
- **A class D key in a URL.** `reclassification_batch_items.id` is class D,
  but it appears in the batch item skip and retry paths.
- **A hard-coded bound.** `libraryObservationScanSql` compares against the
  `int4` maximum 2147483647.
- **Decimal readers.** `app_notifications` readers match a decimal pattern
  and cast to `bigint`. The client's `requireQueueTaskId` and the Discord
  custom ID parser (41 characters at most) reject a UUID today.
- **Event key formats.** The specification did not list
  `classification_correction:<id>` or the outbox `:after:<outbox id>` and
  high-water event keys.

## Verification

Run on Windows with Node 24.18.1 on December 11, 2026. The repository pins
24.22.3, and the engine warning is expected.

- Unit: `referenceManifestFile`, `referenceManifestDiff` and
  `referenceManifestSurfaces` passed, 3 suites and 57 tests. With
  `policyProductLanguageSurfaceScan` and `codeHealth`, 5 suites and 38,925
  tests passed.
- Integration: `reference-manifest` passed 7 tests against the suite
  database. They cover the new-column probes and a sampler run over all 125
  JSON columns.
- Server lint, server type check, both configured knip runs, `lint:docs`,
  `inventory:ownership:check`, `check-copyright` and `git diff --check`
  passed.
