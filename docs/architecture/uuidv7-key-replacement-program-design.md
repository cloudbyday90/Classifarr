# UUIDv7 primary-key replacement program

December 11, 2026. Program design record, source `main` at `24d43423d`. No
schema, API or runtime behavior changes with this record. Each unit below adds
its own design and outcome pair and links back here.

## Decision

Classifarr will replace every sequence-backed primary key with UUIDv7. That
covers 114 tables. Existing rows are backfilled, foreign keys and loose
references are rewritten, and BIGINT retires as the key. The motivation is
future-proofing. No current consumer needs a UUID. The change buys optionality:
new IDs can be generated without a central sequence. Restores cannot collide
on new rows. IDs travel as strings, which ends the JavaScript safe-integer
class of defect for new code. The main database will also use the same
identity format as the Ollama gateway.

## What this supersedes

The [preliminary assessment](classification-uuidv7-readiness-outcome.md)
(November 14) recommended finishing exact BIGINT first. It deferred any key
change until a concrete requirement existed. The December 3
[cross-installation outcome](classification-uuidv7-cross-installation-outcome.md)
found no consumer that resolves a History record outside its installation. It
concluded "Keep BIGINT as the current History identity". This record
supersedes both conclusions.

The user chose to proceed knowing that no consumer exists. The costs are
accepted: 16-byte keys in about 340 indexes, and a number-to-string change for
every ID in the API. Every migration and snapshot also changes ownership
digests. There will be a long period with two identifiers per row, and months
of work with no user-visible feature. The hybrid phasing limits the exposure.
Each completed phase is internally consistent, and expand on its own is
already the additive UUID the earlier records described.

These earlier findings still constrain the program:

- Immutable evidence is never rewritten: current-review frames v1 to v3,
  receipts, the Discord `v1` delivery marker, archived gateway catalogs and
  format 2.0 configuration archives. A resolved UUID is a lookup result, not
  upgraded proof.
- UUID order is never commit order, replacement authority or replay proof.
- The configuration backup omits History, the queue, embeddings and
  inventory. A configuration export and restore therefore proves nothing about
  a key migration. Full-data rehearsal is required.
- UUIDv7 does not fix scoring, replay, uncertain commits or same-media
  identity. Possessing an ID is never a capability
  ([RFC 9562](https://www.rfc-editor.org/rfc/rfc9562.html)).

## Catalog inventory

Live catalog of the local test instance on December 10 (PostgreSQL 18.7, 343
applied migrations), consistent with `database/schema/current.sql`. Row
counts come from one small instance and are not a sizing study.

| Measure | Value |
| --- | --- |
| Tables in `public` | 205 |
| Sequence-backed single-column PKs | 114: 75 `integer` serial, 37 `bigint` serial, 2 `bigint` identity |
| FK parents among them | 29; the other 85 are leaves |
| Foreign keys | 165, into 35 tables; graph depth 6, no cycles, 2 self-references |
| Most-referenced parents | `libraries` 41, `library_policies` 22, `users` 21, `classification_history` 14 |
| Unconstrained integer ID-named columns | 100; about 72 are internal loose references |
| Loose references used as a primary key | 3 (intake receipts, feedback sources, queue identity repair receipts) |
| Integer-typed columns | 771, all to be classified by the reference manifest |
| JSON/JSONB columns | 125 in 82 tables |
| Existing UUID primary keys | 5, application-generated version 4, not normalised |
| Gateway catalogs | 13 tables already `uuidv7()`; `request_binding.source_task_id` holds decimal task IDs |

## Program decisions

- **Scope.** All 114 keys. Release N ships expand and code conversion, and
  release N+1 ships the PK swap (contract). The committed scope is Phase 0 plus
  the Phase 1 pilot through contract and soak: migrate `error_log` and
  `task_queue_cleanup_history`; rebuild `rag_logs` and `app_log`. The program
  is then reassessed. (`app_log` moved from migrate to rebuild on December 23,
  2026: no code writes it, and it is empty on both instances checked.)
- **Rebuild instead of migrate (named exception, 2026-12-12).** A table may be
  rebuilt (emptied and given a UUIDv7 key in place) instead of migrated only under
  a strict rule: its data is disposable or re-fetchable, and nothing kept points at
  it (no receipts, History or evidence JSON links, Discord controls, archives, or
  external surfaces that need old IDs). The loss scope is the lossless and
  stated-loss tables of the
  [rebuild analysis](uuidv7-rebuild-class-design.md#candidates-not-marks), each
  confirmed by a reader and writer check when its phase starts; a wrong guess moves
  the table back to migrate. `media_server_items` migrates. A rebuild is one
  release, with no expand and contract split, and has the same safety net as a
  contract: an automatic verified backup, held instead of crashed, and the in-app
  restore built before the first rebuild ships. Refilling rebuilt data that needs
  it (collections, profiles, embeddings) is automatic bounded background work with
  UI status. Old IDs of a rebuilt table never resolve; it keeps no `legacy_id`.
- **Mechanism.** Expand and contract per domain. The application writes both
  IDs and no synchronisation triggers are used. Each table's own `uid` is
  added nullable and then gets `DEFAULT uuidv7()`, because a volatile default
  in `ADD COLUMN` rewrites the table.
- **PostgreSQL.** 18 or newer is required. Below 18, the upgrade is refused
  with a visible UI diagnostic. There is no upper bound and no advance-notice
  release. The release notes carry the requirement.
- **Legacy resolution.** Externally exposed tables keep a nullable
  `legacy_id BIGINT` with a partial unique index. It is never minted for new
  rows. Old Discord messages resolve through it. Removal is reviewed two major
  releases after the last contract. Immutable evidence uses versioned readers.
- **API shape.** During transition a sibling `uid` field sits next to the
  legacy `id`. At conversion, `id` becomes the UUID and `legacy_id` carries the
  decimal.
- **Ordering.** Ordering stays `created_at` plus `id`. Keyset cursors become
  timestamp plus UUID.
- **Gateway.** Only `source_task_id` is in scope. It is declared, not diffed,
  in the reference manifest.
- **No exact-BIGINT fix-before.** Residual BIGINT findings from the December
  10 History and queue consumer sweep are absorbed into each domain's phase.

### Phase 0 decisions

- **Upgrade maintenance mode.** Pre-contract work runs with HTTP up and
  `/health` returning 200 `maintenance`. Normal features stay off. The UI shows
  backup and reconcile progress with cancel and retry, reusing the restore-mode
  client mechanism. Only held contract outcomes enter this mode in Phase 0.
  Other migration failures exit as they do today.
- **Ready to applied.** The supervisor re-runs maintenance once in-process,
  then starts the application. This reverses "Docker owns restart policy" for
  this case only. The contract runs automatically once its preconditions pass,
  with admin cancel and retry.
- **Time limits.** The rehearsal budget is 30 s per file on the 10x copy, and
  CI fails above it. Production hard-limits each file at 90 s through
  `transaction_timeout`. The health start period is unchanged. Heavy backfills
  run as bounded background work with UI progress.
- **Pre-contract dump.** The dump is automatic, from the application or
  maintenance mode. It is verified by TOC list, full read-through and SHA-256.
  The contract refuses without a verified dump for that contract. Dumps are
  stored unencrypted as 0600 files in a 0700 directory beside the data
  directory. At most two are kept. The older becomes deletable once its
  contract has soaked 14 days; otherwise the upgrade holds and offers an admin
  delete. Cheap readiness checks run automatically, and a full dry run is an
  admin action.
- **No `pg_dump`.** Installs that cannot run it hold in maintenance mode with
  an explanation. An administrator may attest in the UI to their own backup.
  The attestation is valid for one contract and recorded in the log.
- **Restore.** In-app restore of the pre-contract dump is designed and built in Phase 0 (P0-12c).
  It must be built before the pilot contract release ships.
- **Older images.** The runner gains the in-process older-image guard. The
  reconciler covers background backfill, non-main writers and verification.
- **Reconciler.** `_uid` reconciliation runs in bounded batches through the
  scheduler admission gate only, with cancellation and saved status in the
  UI. An admin pause persists and holds the contract. No table is enrolled in
  Phase 0; tests create their own relation. Unresolved loose references block
  the contract per reference, as the manifest declares.
- **Reference manifest.** The manifest fails closed: every integer column must
  be classified. JSONB paths must be complete for the pilot, History and the
  queue. Other columns are marked `unreviewed`, which blocks their own phase.
  The undeclared-key sampling report is a developer tool only.
- **Runner rules.** Each new migration declares its class in an in-file header
  comment.
- **Backfill constructor.** Built in Phase 0. Order is (creation millisecond,
  legacy ID). Ordinal overflow raises an error, and future timestamps are
  clamped.
- **Rehearsal.** The 10x copy comes from manifest-driven key-offset cloning.
  The representative copy is the local instance plus synthetic Discord,
  witness and lineage rows, with that limitation stated. The previous-image
  restore rehearsal is process-level in Phase 0 and image-level from Phase 1.
  The published-upgrade drill with the real pilot contract gates release N+1.
- **Ownership.** Migrations reuse `explicit_schema_maintenance_boundary`. One
  new review ID is freed by merging two existing reviews. The 100-review cap
  stays.
- **ID codecs.** Record IDs are strict UUIDv7
  ([value contract](uuid-value-contract-design.md)).

## Phasing

| Phase | Scope |
| --- | --- |
| 0 | Foundations; no table converted |
| 1 | Pilot: migrate `error_log`, `task_queue_cleanup_history`; rebuild `rag_logs`, `app_log`; through contract and soak |
| 2 | Remaining internal-only leaves |
| 3 | Queue, including gateway `source_task_id` |
| 4 | Classification History, Discord marker `v2`, frame `v4` |
| 5 | Ingestion relations and keyset cursors |
| 6 | Policy intent cluster |
| 7 | Configuration roots and archive format 3.0 |
| 8 | Closure: sequences and transition fields removed |

Every phase enters with a reviewed manifest for its tables and a code sweep
for their consumers. It exits through a full-data rehearsal on the
representative and 10x copies, a skip-release upgrade, an interrupted
migration that converges, and fresh-install catalog parity. Phases 3 to 6 may
be reordered. Phase 7 is the last conversion.

## Conflicts with the current code

| | Conflict | Phase 0 resolution |
| --- | --- | --- |
| C1 | A refusing contract crash-loops. The shipped image runs migrations in a maintenance child, and any failure exits the container (`embeddedSupervisor.mjs`). Every compose file restarts it, and no HTTP server starts. An unapplied packaged file is also fatal (`schema_maintenance_incomplete`, `schema_maintenance_required`). | A held runner outcome and upgrade maintenance mode (P0-6). The supervisor re-runs maintenance once when work is ready. |
| C2 | The dump must be recent, but release N cannot know when N+1 starts. | The N+1 image takes the dump in upgrade mode before the first gated file (P0-8). Contract files sort before every other new file, so the previous image plus the dump is a real restore target (P0-9); CI checks the order against the newest release tag (P0-12). |
| C3 | `assertKnownMigrations` already refuses a newer ledger, by exit and restart loop, on the supervised and external paths. Only the bare in-process runner lacks it. | P0-4 adds the guard to `MigrationRunner`. The rollback floor is `v0.49.0-beta`, the first tag whose source checks the ledger in the maintenance child (`1e068cfae`, `1af470402`). Images through `v0.48.4-beta` cannot be retrofitted. The published images were not inspected. |
| C4 | There is no per-file time limit. The maintenance session sets a 10-minute statement timeout, which bounds statements, not files. Only 5 of 343 files set timeouts. | The runner sets `transaction_timeout` (PostgreSQL 17+) per file from one budget, and a lint rejects raising it (P0-4). A file cannot lower `transaction_timeout`: PostgreSQL ignores a change once the timer is armed, and `0` disables it, so the lint rejects any setting of it in a file. A timeout in a gated file becomes held, not exit (P0-9). A backfill that will not fit hands off to the reconciler, so `NOT NULL` moves to the contract file. |

Smaller mismatches recorded by the Phase 0 spec:

- `DATABASE_URL` in `.env.example` is never read, so P0-5 checks the server
  version, not the deployment type.
- Unraid and Synology compose files use a 60 s health start period.
- The integration template is not built by the application runner, so runner
  rules get their own suite.
- `postUpgradeService` has no progress, cancel or UI and is not used.

## Risks

1. Upgrade mode is a third runtime mode across eight pinned bootstrap files.
   A defect there affects every start. The held path stays unreachable until a
   regime file exists, and the existing drills must stay green.
2. Installations can stall in upgrade mode, for example on a full disk.
   Every reason has plain copy and an action, and the readiness card warns a
   release earlier.
3. A missed loose reference or JSONB path. The manifest proves
   classification, not completeness of paths.
4. Rehearsal evidence rests on one small instance. The 90 s limit and
   held-not-crashed contracts are the real protection on slow storage.
5. Images published before `v0.49.0-beta` would start on a contracted schema.
6. `transaction_timeout` inside the maintenance lease was designed from
   documentation and precedent. P0-4's integration test now proves it on
   PostgreSQL 18: the file is terminated with `25P04`, rolled back with the
   ledger unchanged, and the next run converges.
7. The in-process guard interrupts developers who share one database across
   branches.

## Phase 0 units

| # | Unit | Depends on |
| --- | --- | --- |
| P0-1 | This program record | |
| P0-2 | [UUID value contract](uuid-value-contract-design.md): server and client codecs ([outcome](uuid-value-contract-outcome.md)) | P0-1 |
| P0-3a | [Reference manifest](uuidv7-reference-manifest-design.md): keys, foreign keys, integer columns, catalog diff test ([outcome](uuidv7-reference-manifest-outcome.md)) | P0-1 |
| P0-3b | [Reference manifest surfaces](uuidv7-reference-manifest-surfaces-design.md): ID-like text columns, JSONB paths, cursors, external surfaces, writers ([outcome](uuidv7-reference-manifest-surfaces-outcome.md)) | P0-3a |
| P0-4 | [Migration-runner rules](uuidv7-migration-runner-rules-design.md): classes, time bound, lint, in-process older-image guard ([outcome](uuidv7-migration-runner-rules-outcome.md)) | P0-1 |
| P0-5 | [PostgreSQL admission check](uuidv7-postgres-admission-design.md): server version reader, runner and readiness refusal below 18, normal-mode UI diagnostic ([outcome](uuidv7-postgres-admission-outcome.md)) | P0-4 |
| P0-6a | [Upgrade maintenance plumbing](uuidv7-upgrade-maintenance-plumbing-design.md): held outcome, exit, supervisor and startup plumbing, minimal upgrade maintenance server ([outcome](uuidv7-upgrade-maintenance-plumbing-outcome.md)) | P0-4, P0-5 |
| P0-6b | [Upgrade maintenance view](uuidv7-upgrade-maintenance-view-design.md): coordinator that re-checks the hold and requests the ready exit, administrator status route, client router guard and upgrade page ([outcome](uuidv7-upgrade-maintenance-view-outcome.md)) | P0-6a |
| P0-6c | [Selected deployment upgrade maintenance](uuidv7-selected-deployment-upgrade-design.md): the selected startup composes the upgrade child, held hints accepted in external schema mode, one maintenance re-run inside the selection lease ([outcome](uuidv7-selected-deployment-upgrade-outcome.md)) | P0-6a |
| P0-7 | [Upgrade work state and reconciler](uuidv7-reconciler-design.md): `schema_upgrade_work` with persisted backfill ceiling, keyset position and revision; bounded `_uid` reconciler (empty registry) on the scheduler and in the upgrade coordinator; `reconcile_incomplete` and `reconcile_paused` holds; replay-safe pause and resume ([outcome](uuidv7-reconciler-outcome.md)) | P0-3a, P0-6b |
| P0-8 | [Pre-contract dump](uuidv7-pre-contract-dump-design.md): automatic verified `pg_dump` in upgrade maintenance before a `requires=dump` gated file (TOC table-data count, read-through, SHA-256, manifest last); `isDumpValidForContract` bound to held file, ledger digest and 60-minute freshness; keep two with 14-day soak and administrator delete-oldest; disk admission and time bound; replay-safe cancel, retry and attestation stored in `schema_upgrade_work`; six closed hold reasons and the upgrade page backup section ([outcome](uuidv7-pre-contract-dump-outcome.md)) | P0-6b, P0-7 |
| P0-9 | [Contract gate](uuidv7-contract-gate-design.md): runner re-checks reconcile state, dump evidence and the saved gate record before each gated file (contract files always require their domain and a dump); SQLSTATE CF001 precondition grammar holds with reference id and count and re-opens reconcile work; other failures hold with a saved diagnostic, 60 s/120 s retries, three-attempt cap, replay-safe admin cancel and retry; `contract_gate` row in `schema_upgrade_work`; upgrade page apply step; [pre-contract restore design](uuidv7-pre-contract-restore-design.md), to be built before the pilot contract release ([outcome](uuidv7-contract-gate-outcome.md)) | P0-6b to P0-8 |
| P0-10 | [Backfill UUIDv7 constructor](uuidv7-backfill-constructor-design.md): deterministic SQL function, clamp and caller patterns, first program migration ([outcome](uuidv7-backfill-constructor-outcome.md)) | P0-4, P0-5 |
| P0-11 | [Rehearsal harness](uuidv7-rehearsal-harness-design.md): developer tool in its own PostgreSQL 18 container (dump file or synthetic source, never a live target); manifest-driven key-offset 10x amplifier with hints in `reference-amplifier.json`; immutable evidence digests; real runner, contract gate and reconciler to completion; 30 s per-file budget at 10 copies; pre-migration dump restored and compared with the pinned previous release; interruption per pending file and at every gated statement boundary; receipt under `.tmp/uuid-rehearsal/`; small end-to-end run in CI ([outcome](uuidv7-rehearsal-harness-outcome.md)) | P0-3b, P0-9, P0-10 |
| P0-12 | [Upgrade readiness](uuidv7-upgrade-readiness-design.md): CI lifecycle drill on test-only tables through the real runner, gate, reconciler, backup and restore, including a one-shot skip-release upgrade and interruptions; gated-first ordering checked in CI against the newest release tag (no runtime hold, so skipped releases still upgrade); System page readiness card with scheduled read-only checks, one Command Center alert on blockers, and an administrator backup rehearsal that is verified and deleted; `upgrade_readiness` kind in `schema_upgrade_work` ([outcome](uuidv7-upgrade-readiness-outcome.md)) | P0-9, P0-11 |
| P0-12b | [Rebuild class](uuidv7-rebuild-class-design.md): gated `rebuild` runner class (one release; always requires the verified dump, no reconcile domain or precondition block) through the contract gate; `strategy: rebuild` manifest marker, refused on any table something points at, with no packaged table marked; rebuild-file lint (only TRUNCATE, ALTER and index/comment/sequence statements on marked tables) and a destructive-statement lint for every other program file (no TRUNCATE, DROP TABLE or unfiltered DELETE); rebuild boundaries in the rehearsal tool and the CI drill ([outcome](uuidv7-rebuild-class-outcome.md)) | P0-9, P0-11, P0-12 |
| P0-12c | [In-app pre-contract restore](uuidv7-pre-contract-restore-design.md): administrator request on the System page with typed short-id confirmation and restart (exit 84); startup holds with `restore_requested` before applying anything; upgrade maintenance re-verifies the kept backup, then replaces the database in one psql transaction (drop and recreate `public` with its owner and access list, then the backup's SQL), with progress, cancel and roll back on any failure; backup records re-written and the gate cancelled afterwards; release map generated from tags in CI; `pre_contract_restore` kind in `schema_upgrade_work`; selected deployment keeps backups but refuses restore (follow-up) ([outcome](uuidv7-pre-contract-restore-outcome.md)) | P0-9, P0-12, P0-12b |
| P0-13 | [Phase 0 outcome and pilot entry check](uuidv7-phase-0-outcome.md): rehearsal on a real copy at ten copies with a scan for unlisted ID fields, drills and the in-app restore on a built image, pass or fail pilot entry list | all |

## Legacy Discord clarification controls

The History and queue consumer sweep listed the legacy `clarify` and
`ai_clarify_` audits as open with no outcome record. Those audits were the
next items of the
[completed-buttons outcome](discord-completed-buttons-bigint-outcome.md#next-recommended-item)
and the
[pending-question cleanup outcome](pending-question-cleanup-history-ids-outcome.md#next-uuidv7-readiness-item).
Both controls were retired on November 23, 2026; see the
[generic clarification](discord-generic-clarification-retirement-outcome.md)
and [index-only clarification](discord-indexed-clarification-retirement-outcome.md)
outcomes. The dispatcher now answers either action family with one fixed private
reply and parses no ID
([handler](../../server/src/services/discordInteractionHandler.mjs), lines
46 to 50). This record closes both audit items. The controls need no UUID
work, and old messages keep their buttons and receive the reply.
