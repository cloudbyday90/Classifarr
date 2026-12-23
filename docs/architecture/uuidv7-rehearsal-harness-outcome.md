# Rehearsal harness and 10x amplifier outcome

December 12, 2026, from source commit `af8076dfe` (branch `uuidv7-phase0`, uncommitted
changes on top). `npm run test:local:uuid-rehearsal` now rehearses the key replacement
migrations in its own disposable PostgreSQL 18 container, on the built-in synthetic set or a
custom-format dump file, amplified to ten copies by manifest-driven key-offset cloning. It
checks references, evidence bytes, restore to the previous release's pinned schema, the
per-file time budget and interrupted migrations, and keeps one receipt under
`.tmp/uuid-rehearsal/<run-id>/`. It was proven on synthetic data only; no real dump was
used. See the [design](uuidv7-rehearsal-harness-design.md) and the
[program record](uuidv7-key-replacement-program-design.md).

## What shipped

| File | Change |
| --- | --- |
| `package.json` | `test:local:uuid-rehearsal` |
| `server/src/scripts/runUuidRehearsal.mjs` | New: entry point; logging configured before the runtime loads; SIGINT and SIGTERM cleanup; writes the receipt; exit 0 passed, 1 failed or refused, 2 refused arguments |
| `server/src/scripts/uuidRehearsal/arguments.mjs` | New: arguments, live-target refusal, custom-format dump check |
| `server/src/scripts/uuidRehearsal/pipeline.mjs` | New: the whole run (reference, source, supplements, disk, amplify, digests, dump, migrate, verify, restore, interruption, checks) |
| `server/src/scripts/uuidRehearsal/rehearsalContainer.mjs` | New: the container, its admin pool, namespaced databases, dumps inside the container, `poolDbClient`, `connectTolerant` |
| `server/src/scripts/uuidRehearsal/catalogShape.mjs` | New: table shapes from `current.sql` or the live catalog |
| `server/src/scripts/uuidRehearsal/amplifierHints.mjs` | New: hints contract, schema and loader |
| `server/src/scripts/uuidRehearsal/amplifierPlan.mjs` | New: plan, groups, topological order, steps, overflow check |
| `server/src/scripts/uuidRehearsal/amplifier.mjs` | New: transforms, clone statements, the load |
| `server/src/scripts/uuidRehearsal/evidenceHashes.mjs` | New: immutable evidence columns and digests |
| `server/src/scripts/uuidRehearsal/verifier.mjs` | New: verification snapshots and comparison |
| `server/src/scripts/uuidRehearsal/syntheticFixtures.mjs` | New: synthetic installation and empty-surface supplements |
| `server/src/scripts/uuidRehearsal/migrationStep.mjs` | New: runner loop with gate and reconciler, evidence reader, filtered and in-memory migration views |
| `server/src/scripts/uuidRehearsal/interruption.mjs` | New: pending-file and gated-boundary drills |
| `server/src/scripts/uuidRehearsal/gatedFixtures.mjs` | New: test-only gated files read from memory |
| `server/src/scripts/uuidRehearsal/receipt.mjs` | New: receipt contract, schema and writer |
| `database/schema/reference-amplifier.json` | New: gap and per-table hints (68 not amplified, 34 with transforms) |
| `server/src/scripts/inventoryWriterCompatibility/ownershipReview.json` | Seven new sources attached to `maintenance_debt` |
| `server/src/__tests__/scripts/uuidRehearsal.test.mjs` | New unit suite |
| `server/src/__tests__/scripts/rehearsalCliIsolation.test.mjs` | The new entry point in the import isolation check |
| `server/src/__tests__/integration/uuid-rehearsal.test.mjs` | New integration test, synthetic at two copies |
| `README.md` | One sentence in the local drills paragraph |

No migration, no `current.sql` change, no change to the reference manifest or its format.

## Decisions recorded

- **Previous release = pinned snapshot plus replay.** The reference is
  `v0.48.4-beta`'s snapshot with the source's ledger replayed by the real runner, and the
  restored copy's catalog must equal it. For the synthetic source the ledger is every file
  before the key replacement files (343 files; 2 pending). This reuses the schema release
  replay's pinned target and its catalog normalization, and is the process-level check the
  program settled for Phase 0.
- **The synthetic source starts from the reference.** Seeding a copy of the reference keeps
  the source on the exact previous-release catalog; `source_matches_pinned_release` checks
  it.
- **Per-group steps, not one global offset.** Each table (or polymorphic group) shifts by
  its own largest issued key plus 1000, which keeps integer keys far from overflow; the
  plan refuses any column `k × step` would overflow.
- **Hints in a separate file.** `reference-amplifier.json` holds skips (category and
  reason) and unique transforms; the manifest format is untouched. A manifest table an
  older database lacks needs no plan; any other unknown name is an issue.
- **Fixtures and copies write as a protocol-aware ingestion writer.** The ingestion fence
  triggers are `ENABLE ALWAYS`, so `session_replication_role = replica` alone does not
  disable them; the load sets `classifarr.ingestion_protocol = 1`, as a current writer does.
- **Restore keeps extension versions.** The source's extensions are created at their
  recorded versions before `pg_restore`, so the restore cannot pick the image's default.
- **Evidence for the gate comes from the real pre-migration dump** (its size, SHA-256,
  creation time and TOC count), checked by the production evidence reader for the file and
  ledger the gate asks about. A later gated file after other pending files therefore sees
  evidence for its own ledger; a real upgrade would take a fresh dump there.
- **Interruption points are instrumented, not wall-clock only.** A runner client that kills
  its own session at a seeded point (before the SQL, during it, before the ledger row,
  before the commit) always interrupts; a pure timer would miss files that take a few
  milliseconds. The k = 10 run drew `during_sql` for a 4 ms file, which finished first and
  was interrupted before its ledger row, as designed.
- **Gated boundaries use an advisory lock wait.** Inserting `pg_advisory_xact_lock` at a
  boundary and terminating the session once `pg_locks` shows it waiting there kills it at
  exactly that boundary, with no timing guess.
- **Disk is measured inside the container and, on Docker Desktop, on the host volume
  holding the disk image;** the smaller counts, and an unmeasurable value refuses.
- **Ownership:** no new review (the file is at its 100-review cap); the new sources are
  attached to `maintenance_debt`, which already covers the other offline rehearsals.

## Measured numbers (synthetic only)

Windows 11, Docker Desktop, Node 24.18.1; container PostgreSQL 18.6, `pg_dump` 18.6,
pgvector 0.8.7 after the replay.

| | k = 2 (seed 7) | k = 10 (seed 1010) |
| --- | --- | --- |
| Rows, all tables, before → after amplification | 731 → 1,050 | 731 → 3,602 |
| Tables amplified / not (present before the key replacement files) | 138 / 67 | 138 / 67 |
| Source database | 23.8 MB | 23.8 MB |
| Amplified database | 24.4 MB | 27.5 MB |
| Pre-migration dump | 1.10 MB | 1.21 MB |
| Restored database | 24.0 MB | 27.1 MB |
| Amplify (load / vector index rebuild) | 0.56 s (46 ms / 5 ms) | 0.74 s (181 ms / 12 ms) |
| Migrate, 2 files | 16 ms (4 ms, 5 ms) | 17 ms (4 ms, 6 ms) |
| Restore | 1.9 s | 2.1 s |
| Pending-file interruption | 2.1 s (`before_sql`, `before_commit`) | 2.3 s (`during_sql` → `before_ledger`, `before_commit`) |
| Gated boundaries (5) | 5.5 s | 5.6 s |
| Whole run, container start included | 21.8 s | 23.2 s |

Both runs passed every check. 18 evidence columns (covering the 50 immutable entries; 6
surfaces are stored only outside the database) hashed equal before, after the migration
and after the restore. 239 references were checked with no constrained orphan; 54 JSON link
paths held 7,140 values at k = 10, all resolving; 37 sampled legacy keys each found one row.
Disk admission at k = 10 needed 476 MB (estimate 238 MB) with 834 GB free in the container
and 946 GB on the host volume. The integration test took 25.6 s. Every run removed its
container.

The synthetic set is small: 18 tables with rows are cloned, and the two pending files are
additive and take milliseconds, so these numbers prove the pipeline, not the budget. The
budget becomes meaningful on the real dump and with the first files that touch data.

## Tests and gates

| Command | Result |
| --- | --- |
| `node ./scripts/run-jest.mjs --no-coverage --testPathPatterns="uuidRehearsal\|rehearsalCliIsolation\|schemaReleaseReplay\|referenceManifest\|policyProductLanguageSurfaceScan\|inventoryWriterCompatibility\|migrations.test\|contractGate"` (in `server/`) | 10 suites, 242 tests passed |
| `node ./scripts/run-jest.mjs -c jest.integration.config.mjs --runInBand --testPathPatterns="uuid-rehearsal"` | 1 test passed (25.6 s) |
| `npm --prefix server run lint`, `typecheck`, `lint:knip`, `lint:knip:production` | Pass |
| `npm --prefix client run lint`, `npm run lint:docs`, `npm run inventory:ownership:check`, `npm run check-copyright`, `npm run migration:check`, `npm run test:tooling:migrations` | Pass |

## Deviations from the brief

- The restore check also compares the restored catalog with the source catalog
  (`restore_matches_source`), and the source with the reference before amplification, so a
  drifted dump is reported before the migration runs.
- A dump older than the pinned release gets no reference catalog; the two reference checks
  are skipped with that reason rather than failing.
- A dump source first needs four times the dump size free to restore, before the
  size-based admission.
- Interruption (a) runs on the restored copy, so it also shows that the restored copy
  migrates to the same catalog as the source.

## Follow-ups

- **Real dump run: done on December 23, 2026.** Timings, findings and the changes they led
  to are in the [Phase 0 outcome](uuidv7-phase-0-outcome.md#rehearsal-on-real-data).
- **Evidence order after a key swap:** digests order rows by the primary key. When a phase
  moves a table's primary key to `uid`, hash that table by its legacy key column instead,
  or the digest changes with no byte changed.
- **First real gated file:** run drill (b) against it as well as the test-only files.
- **CI lifecycle drill and readiness card:** `runUuidRehearsal` with `copies: 2` is the
  reusable entry; `migrateToCompletion` shows how to answer holds with a test registry.
- **Manifest gap (carried over):** `preContractDump/workRow.mjs` is not listed as a
  `schema_upgrade_work` writer in the reference manifest.
