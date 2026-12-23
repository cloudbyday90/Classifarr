# Rebuild class and destructive-statement lint design

Unit P0-12b of the [UUIDv7 key replacement program](uuidv7-key-replacement-program-design.md).
Some tables hold only disposable or re-fetchable data, and nothing kept points at
their rows. For those, the program allows a named exception to migrating: a
**rebuild** empties the table and gives it a UUIDv7 key in place, in one migration
file and one release. This unit adds the gated `rebuild` runner class, the manifest
marker that makes a table eligible, the lint that confines a rebuild file to marked
tables, and a lint that refuses emptying or dropping a table in every other program
file. The [outcome](uuidv7-rebuild-class-outcome.md) records what shipped.

Date: 2026-12-12. Source commit: `cbd11b2540fe8b35bfa8ee5b00941db90332fc03`.

## Scope

- Runner class `rebuild`: gated, always requires the pre-contract backup (`dump`),
  never a reconcile domain, no precondition block.
- Manifest marker `"strategy": "rebuild"` on a key, with a validator that refuses it on
  any table something kept points at.
- Lint for rebuild files, and a destructive-statement lint for every other program file.
- The rehearsal verifier and gated-boundary interruption understand a rebuild; the CI
  lifecycle drill runs one.
- Not in scope: marking any packaged table, the post-rebuild refill job, and any change
  to the operator copy (it already says "an update that changes existing data").

## Settled decisions this design follows

From the user's decisions of 2026-12-12 ("Rebuild instead of migrate"):

| Decision | Where |
| --- | --- |
| Rebuild is a named exception with a strict rule: only data that is disposable or re-fetchable and that nothing kept points at (no receipts, History or evidence JSON links, Discord controls, archives, external surfaces that need old IDs) | Program record, "Program decisions"; `manifestRebuildRules.mjs` |
| Loss scope: the lossless and stated-loss tables, each confirmed by a reader and writer check when its phase starts; a wrong guess moves the table back to migrate | No packaged table is marked in this unit |
| `media_server_items` migrates | Program record |
| Pilot: migrate `error_log`, `task_queue_cleanup_history`; rebuild `rag_logs` and, since December 23, 2026, `app_log` (first settled as migrate; no code writes it) | Program record, Scope and Phasing |
| Same safety net as a contract: verified automatic backup, held instead of crashed, in-app restore built before the first rebuild ships | The class runs through the contract gate |
| A gated `rebuild` class requiring the backup; the lint allows emptying only marked tables; a new lint refuses emptying or dropping tables in any other program file | `migrationClass.mjs`, `scripts/migration-rules.mjs` |
| One release, no expand and contract split | The class needs no reconcile domain |
| Post-rebuild refill (collections, profiles, embeddings) is an automatic bounded background job with UI status, a new work kind | Follow-up with the first phase that needs it |

## What a rebuild is

One migration file, one transaction, one release:

```sql
-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0
-- classifarr-migration: class=rebuild domain=pilot_logs
TRUNCATE rag_logs;
ALTER TABLE rag_logs ALTER COLUMN id DROP DEFAULT;
ALTER TABLE rag_logs ALTER COLUMN id TYPE uuid USING NULL::uuid;
ALTER TABLE rag_logs ALTER COLUMN id SET DEFAULT uuidv7();
ALTER TABLE rag_logs ADD CONSTRAINT rag_logs_id_v7 CHECK (uuid_extract_version(id) = 7);
DROP SEQUENCE rag_logs_id_seq;
```

- Altering in place keeps the table's indexes, grants, comments and triggers. The primary
  key index is rebuilt by the type change.
- `bigint` has no cast to `uuid`, so the type change needs `USING`. `USING NULL::uuid`
  fails with a not-null violation on any row, so the retype can succeed only on the
  table the `TRUNCATE` emptied in the same transaction.
- The version check is the form the reference manifest's contracted shape already
  requires (`uuid_extract_version(<key>) = 7`, see
  [the manifest design](uuidv7-reference-manifest-design.md)). The manifest entry moves
  from `legacy` straight to `contracted` in the same commit, and the catalog diff test
  proves the shape: uuid primary key, `uuidv7()` default, version check, no `uid`
  column, and no `legacy_id` (a rebuilt key always drops the legacy value).
- Old IDs never resolve afterwards. That is acceptable only because the marker is
  refused on any table something kept points at.
- The file runs in milliseconds at any size (the table is empty), well inside the 30 s
  rehearsal budget and the 90 s production limit.

## Runner class

`server/src/config/migrationClass.mjs`:

- `MIGRATION_CLASSES` and `GATED_MIGRATION_CLASSES` gain `rebuild`. A rebuild header
  needs a `domain` (like every other gated class; the gate record and backup row carry
  it).
- `effectiveMigrationRequires` adds `dump` to a rebuild file whether or not its header
  lists it. A rebuild header that lists `reconcile:<domain>` is refused by the parser
  (`requires_reconcile_not_allowed`): a rebuild empties its tables, so no row waits for
  a uid. With no reconcile domain the lint's precondition-block rule does not apply.
- `requiresPreContractWork` is true for every rebuild file (its effective requirements
  are never empty), so the CI release ordering check (`findReleaseOrderViolation`)
  treats it as gated: it must sort before every ungated file new in the same release.

Every runtime path reads requirements through `readMigrationGates` and
`effectiveMigrationRequires`, so nothing else names a class. A search for class checks
found these places, all class-neutral once the two functions know `rebuild`:

| Place | Behaviour for a rebuild file |
| --- | --- |
| `config/migrations.mjs` `applyMigration`, `applyGatedMigration` | Refused without the gate (`contract_gate_required`); admitted, locked, applied and recorded through the gate like a contract |
| `services/contractGate.mjs` `admit`, `contractGateReasons`, `recordFailure` | Held for `dump_required` (or the other backup reasons) and the saved record only; no reconcile reasons; failures hold as `contract_attempt_failed` with the 60 s and 120 s retries, the three-attempt cap, administrator cancel and retry |
| `services/upgradeHoldAssessment.mjs` | The same reasons, so the upgrade page and the runner agree |
| `services/upgradeCoordinator.mjs`, `services/preContractDump/*` | Takes and verifies the backup for the held file and its ledger, as for a contract |
| `services/uuidReconcile/status.mjs` | No domain to report |
| Upgrade page (`client/src/views/UpgradeMaintenance.vue`, presentation utils) | Already generic: "an update that changes existing data"; the backup and apply steps show as for a contract, the prepare step has nothing to do |
| Readiness card | Unchanged: it checks whether any gated update could take its backup |
| Rehearsal tool | See below |

Operators never see the class name, so no copy changes.

## Manifest marker

A key may carry `"strategy": "rebuild"`. Absent means migrate. One literal value
(`z.literal('rebuild').optional()`) keeps a single way to say "migrate". The marker
records how the key is converted, so it stays after the rebuild applies (state
`contracted`), and the lint keeps accepting the shipped rebuild file.

`server/src/scripts/referenceManifest/manifestRebuildRules.mjs`, called from
`validateReferenceManifest`, refuses the marker when the table:

- is the target of any reference (`fk`, `shared_pk`, `loose`, `loose_pk`, `polymorphic`,
  `array`, `cursor`), a gateway reference, a stored cursor, an internal text ID column,
  or a declared JSON path of any role (`link`, `idempotency_key`, `evidence`,
  `diagnostic`, `cursor`, `actor`);
- has its IDs carried by an external surface (`carries`);
- holds immutable evidence: an immutable text ID column or JSON path on the table;
- has exposure A (durable outside the database), B (in configuration archives) or E
  (protected by tooling), from the program specification's classes. C (API, URL and
  client only) and D (internal only) may be rebuilt: an old ID in a bookmark or client
  store stops resolving, as its row is gone anyway.

A rebuilt key must have `legacy: "drop"` (the class D pairing rule becomes "class D and
rebuilt keys drop the legacy value") and state `legacy` or `contracted`; `expanded`,
`reconciled` and `retained` are refused. `rebuildBlockers(manifest, table)` returns the
reasons for one table, for phase-entry checks and reports.

A surface's `storedIn` (where a copy of its value is kept) is outbound and does not
block: a stored value that must never change is already an immutable column or path.
Tables that must be rebuilt together (a pair joined by a foreign key) are refused by the
inbound reference rule today; see Follow-ups.

## Lint for rebuild files

`lintProgramMigration(contents, { rebuildTables })` in `scripts/migration-rules.mjs`,
where `rebuildTables` comes from `rebuildTablesFromManifest` over the raw manifest JSON
(the lint runs before server dependencies exist, so it does not use the zod schema).
`npm run migration:check` reads `database/schema/reference-manifest.json`. Without the
map no table is marked, so a rebuild file fails.

A rebuild file may run only plain statements of a fixed list, so every table it touches
is visible to a text check: `TRUNCATE`, `ALTER TABLE`, `CREATE [UNIQUE] INDEX ... ON`,
`COMMENT ON TABLE | COLUMN | CONSTRAINT ... ON`, `ALTER SEQUENCE`, `DROP SEQUENCE` and
`SET LOCAL`. Anything else (`DELETE`, `UPDATE`, `INSERT`, `DROP TABLE`, `DO` blocks,
functions, `SELECT`, `CREATE TABLE`, `DROP INDEX`) is refused.

**Touch** means: a statement of the list names the table as its target (`TRUNCATE`
names each listed table, `ALTER TABLE` and `CREATE INDEX ... ON` and `COMMENT ON` name
one). `ALTER SEQUENCE` and `DROP SEQUENCE` touch a sequence. Names are compared after
removing `public.` and quotes; another schema never matches. Rules:

- every touched table is marked;
- every touched table is emptied by a `TRUNCATE` before any other statement names it;
- every touched sequence is a marked table's key sequence (the manifest's `sequence`);
- `CASCADE` is refused (it reaches tables the file does not name);
- at least one table is emptied;
- transaction control and `transaction_timeout` are refused, and timeouts may only be
  lowered with `SET LOCAL`, as for every program file.

A table named only inside a constraint definition (`REFERENCES`) is not touched.

## Destructive-statement lint

Every program-era file (at or after `UUID_PROGRAM_FIRST_MIGRATION`) of any class except
`rebuild`, and a file whose header does not parse, is refused when it contains:

- `TRUNCATE` as a statement;
- `DROP TABLE`;
- `DELETE FROM` without a `WHERE` at the statement's own parenthesis depth.

Before this unit an `additive` file could empty or drop a table ungated, with no backup,
and a failure would exit the container. Pre-program files are exempt and never edited;
the two existing program files pass.

How text is read: comments are removed with `stripSqlComments`; top-level single-quoted
literals are emptied (they are data, such as a `COMMENT ON` text); dollar-quoted bodies
are scanned whole, literals included, because a `DO` block runs at migration time and
`EXECUTE` runs its strings. `TRUNCATE` counts at the start of a statement, after `;`,
when it opens a string or dollar body, or after `BEGIN`, `THEN`, `ELSE`, `LOOP` or
`EXECUTE`, so trigger events (`BEFORE TRUNCATE`) and privileges (`GRANT TRUNCATE`) do
not match. `DELETE` counts only as `DELETE FROM`, so `ON DELETE CASCADE`, trigger events
and privileges do not match.

Limits, documented in the rule's comments and here:

- Dollar-quoted text is always code. A dollar-quoted literal used as data that contains
  these words is refused; use a single-quoted literal.
- A `RAISE` message inside a body that contains these words is refused; reword it.
- Dynamic SQL assembled from fragments (`'TRUN' || 'CATE'`) is not seen. Review catches it.
- A `DELETE` whose `WHERE` is always true (`WHERE true`) passes. The rule targets the
  accidental unbounded delete, not intent.
- A temporary work table is created with `ON COMMIT DROP`, not dropped with `DROP TABLE`.

## Rehearsal and drill

- **Verifier** (`uuidRehearsal/verifier.mjs`): each snapshot records the type and default
  of every manifest key column. `rebuiltTables(before, after, marked)` names the marked
  tables whose key went from an integer to `uuid` during the run. For those,
  `compareSnapshots` expects an empty table with a `uuidv7()` default instead of equal
  row counts, does not compare the table's own JSON path totals (they must be 0), and
  skips its legacy lookups. A key that changes type outside a rebuild is a finding (fail
  closed: legacy lookups after a contract are not verified yet). Evidence digests are
  unaffected: marked tables carry no immutable columns.
- **Pipeline**: reads the marked tables from the manifest and names any rebuilt table in
  the `references_after_migration` detail.
- **Gated-boundary interruption**: the test-only gated set gains a second probe table and
  a rebuild file of six statements after the contract. The rebuild is terminated at each
  of its seven boundaries from a copy with every earlier file applied; each attempt must
  hold as `contract_attempt_failed` with `connection_lost`, leave the ledger and catalog
  unchanged, and converge. The receipt's `interruption.gated` gains
  `rebuild: { file, statements, boundaries }`.
- **CI lifecycle drill** (`uuid-lifecycle-drill.test.mjs`): a test-only `bigserial` table
  with rows and an index, a test manifest that marks it (the packaged manifest plus the
  key, validated), and a rebuild file through the real runner and gate: held for
  `dump_required` only, a real backup taken and verified by the pre-contract backup
  driver, applied; then the table is empty, `id` is `uuid` with the `uuidv7()` default,
  the version check refuses a version 4 value, the sequence is gone, the index survives,
  a new row gets a UUIDv7 key, the gate row is complete, and the manifest's contracted
  shape holds in the catalog diff. The backup restores the 40 rows and the integer key
  into a second database equal to the pre-rebuild catalog. The interruption driver kills
  the rebuild once on a copy and it converges.

## Candidates (not marks)

The analysis behind the decision
(December 12, read-only) listed 34 of 114 tables as rebuild-eligible: 4 lossless (class A
there) and 30 with a stated loss (class B there). They are recorded here as candidates.
None is marked: each is confirmed by a reader and writer check when its phase starts.
The last column is the validator's verdict on the packaged manifest at the source commit.

| Table | Phase | Exposure | Stated loss (from the analysis) | Validator today |
| --- | --- | --- | --- | --- |
| `arr_profiles_cache` | 2 | D | None: Radarr and Sonarr profiles are fetched again | Eligible |
| `media_server_collections` | 5 | C | None: the next sync refills it | Eligible |
| `post_upgrade_tasks` | 2 | D | None: its service is unused | Eligible |
| `clarification_responses` | 4 | D | None: no code inserts into it | Eligible |
| `app_log`, `error_log`, `rag_logs`, `task_queue_cleanup_history` | 1 | D | Log history inside retention (30 days; 90 for errors); resolution notes on errors; "Error ID" links in old support reports | Eligible |
| `ai_usage_log`, `ai_usage_monthly`, `embedding_costs` | 2 | D | Spend history; the current month's budget counter restarts | Eligible |
| `web_search_provider_guardrail_events`, `_health_events`, `_route_decisions`, `_usage` | 2 | D | Diagnostics; `_usage` feeds quota-aware routing, so quota memory resets | Eligible |
| `rag_metrics`, `policy_overlap_metrics_snapshots`, `policy_learning_stats`, `backfill_runs` | 2 | D | Trend history | Eligible |
| `refresh_tokens`, `learning_rate_limits` | 2 | D | Everyone signs in again once; rate counters restart | Eligible |
| `enrichment_retry_queue` | 3 | D | Pending enrichment retries | Refused: three correlation text columns, three diagnostic JSON paths and the `correlation.enrichment-retry` surface point at it |
| `classification_embeddings` | 4 | D | Embeddings recomputed by the AI provider; weaker similarity search until then | Eligible |
| `content_analysis_log`, `embedding_errors`, `pattern_match_log` | 4 | D | Analysis and match logs | Eligible |
| `clarification_questions` | 4 | C | Batch and clarification history | Refused: `clarification_responses.question_id` (fk) |
| `reclassification_batches` | 4 | C | Batch history | Refused: `reclassification_batch_items.batch_id` (fk) and the `rest.reclassification-batch` surface |
| `reclassification_batch_items` | 4 | D | Batch history | Refused: the `rest.reclassification-batch` surface carries its IDs |
| `media_server_sync_status` | 5 | E | Sync history; three position columns in kept tables must be reset | Refused: exposure E, one loose and two cursor references, two cursors |
| `library_profiles`, `library_pattern_suggestions` | 7 | C | Profiles and suggestions recomputed | Eligible |
| `discovered_patterns` | 7 | C | Deprecated pattern history | Refused: `pattern_match_log.pattern_id` (fk) |
| `app_notifications` | 7 | C | Unread notifications | Eligible |

28 of the 34 pass the strict validator today. The analysis's groups that must be rebuilt
together (`pattern_match_log` with `discovered_patterns`, `clarification_responses` with
`clarification_questions`, the two reclassification batch tables) are refused by the
inbound reference rule. The pilot's `rag_logs` is eligible; its reader and writer check is
part of pilot entry.

## Risks

- **A wrong eligibility guess.** The validator proves only what the manifest declares.
  The per-table reader and writer check at phase entry is the protection; the marker is
  added only after it.
- **Text lint, not a parser.** The rebuild statement list keeps the touched set visible;
  the destructive rule's limits are listed above.
- **No refill yet.** A table that needs refilling (collections, profiles, embeddings)
  must not be rebuilt before the refill job exists.
- **Restore before shipping.** Without the in-app restore of the pre-contract backup a
  rebuild release has no way back inside the application. The restore must be built
  before the first rebuild ships, as for the pilot contract.

## Follow-ups

1. The post-rebuild refill job (new `schema_upgrade_work` kind, bounded background work
   with saved status, cancel and a status card) comes with the first phase that rebuilds
   a table needing it (collections, profiles, embeddings).
2. The pilot's `rag_logs` rebuild needs its reader and writer check at pilot start, then
   the marker, the rebuild file and the manifest state change in one commit.
3. If a phase wants to rebuild a group joined by a foreign key, extend the rule to allow
   inbound references whose source table is also marked and is emptied by the same file.
4. The rehearsal verifier refuses a key converted outside a rebuild; the pilot's first
   contract must teach it the contracted lookups (`legacy_id` or none for class D).
