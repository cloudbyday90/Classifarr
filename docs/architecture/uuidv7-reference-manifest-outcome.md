# UUIDv7 reference manifest outcome

The repository now has a hand-reviewed inventory of every integer key,
reference and integer column in `public`. A test fails when the migrated
catalog and the inventory disagree. Every entry is in the `legacy` state. No
schema, route, response or stored value changed. See the
[design](uuidv7-reference-manifest-design.md) and the
[program record](uuidv7-key-replacement-program-design.md).

## What shipped

| File | Change |
| --- | --- |
| `database/schema/reference-manifest.json` | New: the manifest, reviewed against `20261122_200000_widen_reclassification_history_links.sql` |
| `server/src/scripts/referenceManifest/manifestSchema.mjs` | New: zod schema, loader and file-only rules |
| `server/src/scripts/referenceManifest/catalogQueries.mjs` | New: read-only `pg_catalog` reader |
| `server/src/scripts/referenceManifest/manifestDiff.mjs` | New: diff, formatter and proposal |
| `server/src/scripts/runReferenceManifestReport.mjs` | New: developer report |
| `package.json` | New script `db:reference-manifest:report` |
| `server/src/__tests__/scripts/referenceManifestFile.test.mjs` | New: checks on the checked-in file |
| `server/src/__tests__/scripts/referenceManifestDiff.test.mjs` | New: diff, state shapes, reader and report on synthetic catalogs |
| `server/src/__tests__/integration/reference-manifest.test.mjs` | New: catalog agreement on the suite database |

No migration, dependency, environment variable or ownership entry changed.
The catalog reader passes literal SQL to `query`, so the ownership check
needs no entry for it.

## Inventory

The inventory comes from the suite template database (PostgreSQL 18 with
pgvector 0.8.7, `init.sql` plus all 343 migrations) on December 11, 2026.

| Measure | Count |
| --- | --- |
| Base tables in `public` | 205 |
| Tables with at least one integer column | 195 |
| Integer columns | 771 |
| Sequence-backed single-column primary keys (`keys`) | 114: 75 `integer` serial, 37 `bigint` serial, 2 `bigint` identity |
| Foreign key constraints | 165: 145 `fk`, 20 `shared_pk`; 4 between non-integer columns |
| `ON DELETE` | 114 cascade, 23 set null, 18 no action, 10 restrict |
| Unconstrained references | 74: 55 `loose`, 8 `cursor`, 5 `polymorphic`, 4 `loose_pk`, 2 `array` |
| `nonReferenceIntegers` | 421 columns |
| `sharedKeys` | 24: 19 integer constrained, 1 text constrained, 4 loose |
| `compositeKeys` | 9 |
| `existingUuidKeys` | 5 |

The columns add up: the 114 keys, 162 integer columns under constraints, 74
unconstrained references and 421 other columns make 771. The 165
constraints cover 166 columns, because one constraint spans 2. Four of those
columns are not integers.

These figures match the program specification: 114 keys, 165 constraints and
the same `ON DELETE` split. The specification's "771 columns in 205 tables"
counts every table. Ten tables have no integer column, so the columns sit in
195. The specification also counted 23 non-sequence integer primary keys, 16
constrained and 3 loose. The catalog has 19 constrained and 4 loose, which
also makes 23 (13 `integer`, 10 `bigint`). Two more `integer` keys are
singletons with no reference (`embedding_provider_availability.id`,
`pattern_analysis_config.id`). The 9 composite keys are the 6 with an
internal ID component that the specification names, plus 3 with a
non-reference integer component: two `dimensions` columns and one review
`ordinal`.

### Keys by phase and class

| Phase | Keys | | Class | Keys |
| --- | --- | --- | --- | --- |
| 1 | 4 | | A | 2 (`classification_history`, `task_queue`) |
| 2 | 30 | | B | 29 |
| 3 | 3 | | C | 40 |
| 4 | 12 | | D | 41 (legacy `drop`) |
| 5 | 3 | | E | 2 (`media_server_items`, `media_server_sync_status`) |
| 6 | 17 | | | |
| 7 | 45 | | | |

References by target phase: 4 in phase 2, 11 in phase 3, 38 in phase 4, 9
in phase 5, 28 in phase 6 and 149 in phase 7. Configuration roots carry
most references.

## Classification choices

**Class B.** Class B is exactly the tables the version 2.0 configuration
archive exports (`backupExportCatalog.mjs`). The specification listed
`classification_evidence`, `content_presets` and learning patterns as class
B, but the archive does not contain them. They are class C here.

**Conservative class C.** The program record does not classify individual
tables. Where a table matched neither a class D description (telemetry,
audit events, outbox, cleanup history, cache) nor another class, it was
given class C. Class C keeps `legacy_id`. That applies to:

- `app_notifications`, `backup_schedules`, `confidence_thresholds`,
  `custom_presets`, `source_library_policy_links` and `ssl_config`;
- `clarification_questions`, `classification_corrections`,
  `classification_evidence`, `media_requests` and `reclassification_batches`;
- `learned_corrections`, `learning_conflicts`, `learning_patterns`,
  `dismissed_patterns` and `library_profiles`;
- `media_server_collections`, which is phase 5 but not a protected
  ingestion relation;
- `webhook_log`, which is phase 3 because the queue and intake receipts
  reference it;
- `policy_authorized_outcome_source_event_receipts`,
  `policy_backup_restore_verifications`,
  `policy_identity_evidence_admissions`,
  `policy_library_rebuild_execution_gates`,
  `policy_migration_verification_runs` and
  `policy_native_intent_change_receipts`;
- `policy_authoring_proposals`.

`backup_schedules`, `custom_presets` and `source_library_policy_links` are
not referenced by any server source file. `jwt_secrets` and `refresh_tokens`
are class D, because their IDs never leave the server.

**Loose references that survive their target.** Every unconstrained
reference has `survivesTargetDeletion: true` except two. The value is a
lookup hint, provenance or a position, and nothing deletes it with its
target. The two exceptions are:

- `provider_credential_probes.config_id`: `AFTER DELETE` triggers on each
  config table remove the probe row.
- `ingestion_recovery_progress.source_id`: the row cascades with its library
  when the media server is deleted.

**References under generic names.** These columns do not end in `_id` but
are references: `policy_initial_intent_establishments.accepted_by` (to
users) and the constrained `*_by` actor columns. These have ID-like names
but generic meaning:

- `queue_identity_repair_receipts.source_id`: `webhook_log.id`.
- `ingestion_recovery_progress.source_id`: `media_server.id`.
- `libraries.arr_id`, `library_arr_mappings.arr_config_id` and
  `policy_intent_routing_targets.arr_config_id`: polymorphic over Radarr and
  Sonarr config, by `arr_type`.
- `web_search_provider_pacing.config_id`: polymorphic over web search
  provider and legacy Tavily config, by `source`.
- `provider_credential_probes.config_id`: polymorphic over OMDb, web search
  and Tavily config, by `source`.

**Integer columns that are not references.** These were checked and are not
references, despite their names:

- `reclassification_batches.paused_at_item` stores an `execution_order`.
- `library_observation_points.inventory_lower_bound` is a row count.
- Both `selection_offset` columns are rotation offsets.
- `webhook_log.request_id` is an Overseerr request ID.

**Cursors.** Eight cursors are keyset positions over integer order:

- `library_ingestion_state.backfill_after_id` and `backfill_through_id`;
- `inventory_credential_wakeups.after_item_id`;
- `library_observation_scan_progress.after_id`;
- `library_observation_sampling_state.last_library_id` and
  `ceiling_library_id`;
- `media_sync_warning_state.last_sync_id` and `last_warning_sync_id`.

The last two are also a monotonic guard. `library_ingestion_state.sync_status_id`
is a plain loose reference.

**Unsure.** `media_requests.arr_id` has no writer in `server/src`; its
`INSERT` omits it. In Overseerr context it is most likely the Arr-side item
ID, so it is classified as an external ID. Phase 4 should confirm this from
old installations' data before converting `media_requests`.

**Writers.** Writer paths are P0-3b scope. Only the pilot reference
`error_log.classification_id` (`server/src/utils/ragLogger.mjs`) and the
gateway `source_task_id` (`server/src/ollamaGateway/requestBindingRepository.mjs`)
list writers now. The other 238 references are `"unreviewed"`.

## Surprises

- **Four loose primary keys, not three.**
  `classification_correction_outcomes.correction_id` names
  `classification_corrections.id` without a constraint. Retry and CARSA
  cleanup delete corrections but keep the outcomes for 30 days.
- **The ledger is in the replacement set.** `schema_migrations.id` is one of
  the 114 serial keys. It is class D, phase 2. Converting it must be
  coordinated with the migration runner and the older-image guard, which
  read the ledger by file name.
- **Width mismatches.** `ingestion_recovery_progress.audit_id` is `integer`
  but references the `bigint` key `audit_log.id`.
  `library_profile_inventory_state.library_id` is `bigint` for an `integer`
  key.
- **A text shared key.** `discord_delivery_outbox.nonce` is its table's
  primary key. It also references the unique, non-key
  `discord_notification_deliveries.nonce`, and is the one constraint to a
  non-key unique column. The multi-column constraint
  `media_source_observations (library_id, media_server_id)` targets the
  unique pair on `media_source_capture_state`, which is also not that
  table's primary key.
- **Dangling targets.** CARSA cleanup nulls
  `policy_feedback_log.selected_library_id` before deleting libraries. It
  leaves the loose `top_suggestion_library_id` dangling, which the manifest
  allows.
- **No `user` actor type.** `policy_intent_migration_events.actor_id` holds a
  user ID under `actor_type = 'operator'`. The schema has no `user` actor
  type.
- **Profiles can collide.** `arr_profiles_cache` is unique on
  `(arr_type, profile_type, profile_id)` with no config ID, so profiles from
  two Radarr instances can collide. This is outside this program and is
  noted only.

## Verification

Run on Windows with Node 24.18.1 on December 11, 2026. The repository pins
24.22.3, and the engine warning is expected.

- Unit: `referenceManifestFile` and `referenceManifestDiff` passed, 2 suites
  and 30 tests. With `policyProductLanguageSurfaceScan`, `codeHealth` and
  `packageMetadataImports`, 5 suites and 38,881 tests passed.
- Integration: `reference-manifest` passed 4 tests against the suite
  database, including the proof that an added integer column is reported.
- Server lint, server type check, both configured knip runs, `lint:docs`,
  `inventory:ownership:check` and `git diff --check` passed.
