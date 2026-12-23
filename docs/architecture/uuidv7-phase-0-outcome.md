# UUIDv7 Phase 0 outcome and pilot entry check

December 23, 2026. Unit P0-13 of the
[UUIDv7 key replacement program](uuidv7-key-replacement-program-design.md), on branch
`uuidv7-phase0`.

Phase 0 is built and tested. No table is converted yet. The migration files, the safety
steps around them and the way back were tried on a copy of a real installation at ten times
its size and on a built image, and every check
passed. The pilot may be developed now. Its first
release waits for the open rows of the [entry list](#pilot-entry-list), above all seven
clean days of the Phase 0 release on the production instance.

## Decisions for this unit

- No trial conversion on real data in Phase 0. The pilot does the first one.
- `app_log` is rebuilt empty together with `rag_logs`. No code writes it, and it is empty on
  both instances. `error_log` and `task_queue_cleanup_history` are migrated.
- Phase 0 is its own release, and the first that requires PostgreSQL 18.
- The scan for unlisted ID fields fails a rehearsal for the pilot, the queue and History
  (phases 1, 3 and 4). For later phases it only reports. It names fields, never values.

## Rehearsal on real data

The source was a dump of the local instance (v0.49.7, PostgreSQL 18.7, 7,819 History
records). It never left the computer and was deleted after each run. Nine constraint names
that only that database has, left from an earlier development build, were first renamed in a
throwaway container to match the release.

| | Run `20261223T132819Z-1512c881` |
| --- | --- |
| Source database | 250.7 MB |
| Ten copies | 1.70 GB, 792,613 rows |
| Backup of the ten copies | 523 MB in 91 s |
| The two migration files | 15 ms and 12 ms (budget 30 s each) |
| Restore into an empty database | 77 s |
| Whole run | 5 min 28 s |
| Connections opened again | None |

All 14 checks passed. References resolve, 18 evidence columns hash the same after the
migration and after the restore, and the restored copy equals the previous release. Both
migration files were interrupted and recovered, and so was each of the 12 statement
boundaries of the test-only gated files. The scan read 39,568 JSON values in 123 columns.

This shows that the machinery holds at that size. It does not time a key replacement: both
files only add things. The pilot's own files get their first timing in the pilot's rehearsal.
The ten copies also repeat one installation's data and add no variety.

### What the real data found

| Finding | Correction |
| --- | --- |
| 26 History metadata paths holding IDs were not in the reference manifest, and 14 more ID-like names were not listed as something else; `error_log.metadata` lacked four | Added. History now lists 162 paths and 49 names that are not references |
| The scan treated a list and its members as different paths, and hid the application's own dotted attribute names | Both corrected, with tests |
| The harness's own vector index build ran out of shared memory at ten copies | The harness builds without parallel workers. Rehearsed migrations keep the server's defaults |
| Two runs stopped late on a connection that got no answer | Such a connection is opened again. The passing run did not need it, so only unit tests have exercised it ([details](uuidv7-rehearsal-harness-design.md#connections-that-get-no-answer)) |

## Drills on a built image

All on one image built from this branch, with disposable volumes.

| Drill | Result |
| --- | --- |
| Isolation: standard, custom and Unraid user IDs | Passed. The first attempt failed because the drill expected one health read per start; the application has made two since October 12 (also on `main`). The drill was corrected |
| Restore recovery | Passed |
| Shutdown, four cases | Passed; stops took 3.4 to 17.8 s and data was kept |
| Queue recovery, orderly and killed | Passed |
| In-app restore of the backup taken before a gated update | Passed; the restore took 21.8 s |

CI runs the published-upgrade, shutdown and queue recovery drills on every pull request. It
does not run the isolation and restore recovery drills, so those two need a local run before
each release that changes startup.

### In-app restore

The image applied a test-only gated update: it took its backup, emptied and re-keyed
`rag_logs`, and started. An administrator then asked for the restore in the application.
A wrong confirmation was refused. After the restart the database was restored: every seeded row matched, 99 of 100 vector
searches found their own row (98 before the update), and the release from before the update
started on it.

- **Shared memory.** A default container has 64 MB of `/dev/shm`. With parallel index
  workers the restore used 63.3 MB of it at 16,000 embeddings. It succeeded, but with
  almost nothing to spare, and running out fails the whole restore. The restore now builds
  indexes without parallel workers and used 3.0 MB. The build took about as long (19.8 to
  20.5 s against 19.6 to 23.4 s on random vectors) and search accuracy did not differ.
- **Sessions.** The confirmed restart ends every session that is not "remember me", as any
  restart does. The page then says a backup is being restored and asks for a sign-in
  afterwards.

## Review of startup, the contract gate, and backup and restore

Done on December 23 before the merge. Nothing found can happen in the Phase 0 release, which
packages no gated file. Three defects were corrected, each with a test that failed before:

| Defect | Correction |
| --- | --- |
| A restore committed half a backup if Classifarr died while it ran: `psql --single-transaction` takes any end of input as success | The pipeline writes `BEGIN` itself, and `COMMIT` only after pg_restore exited cleanly ([details](uuidv7-pre-contract-restore-outcome.md#the-pipeline)) |
| After a skipped release, the hold check waited for a later domain that only the next update could prepare, so that update's backup never started | Only the next update holds ([details](uuidv7-reconciler-design.md)) |
| Opening a cancelled or completed restore request again did not check for another open one | Every opening checks, one at a time |

These were found by reading and are still open. They must be corrected before the first
release with a gated file (row 10 of the entry list):

1. The restore does not check free disk space before it writes.
2. Anything pg_dump writes to stderr fails the backup, and `dump_failed` offers no
   attestation. A collation version warning, reproduced on PostgreSQL 18, does this on every try.
3. The 60-minute freshness window starts when the backup starts, so a very slow one can be
   stale when it finishes and be taken again.
4. A restore started while a backup is still checking its preconditions waits for the whole
   backup and cannot be cancelled meanwhile.
5. `SCHEMA_UPGRADE_BACKUP_DIR` does not reach the standard image's maintenance child, which
   then looks for the backup in the default folder and restarts without end. The setting is
   not in the operator documentation.
6. The reconciler's whole-table statements run under a 5 second limit, which a large table may
   not meet.

A suspected race on the maintenance lock at startup did not occur in 120 attempts.

## Sizes on the production instance

Read only, on December 23: 299 MB in total; `error_log` 90 rows,
`task_queue_cleanup_history` 220, `rag_logs` 7, `app_log` none. The pilot's tables are small
on both instances, so its files are not expected to come near the 30 s budget.

## Pilot entry list

| # | Requirement | State |
| --- | --- | --- |
| 1 | Every Phase 0 unit has an outcome record | Pass |
| 2 | The pilot's four tables are fully classified, and nothing blocks rebuilding `rag_logs` and `app_log` | Pass |
| 3 | No unlisted ID field in the pilot, queue or History columns of a real copy | Pass |
| 4 | A real copy at ten times its size passes every rehearsal check | Pass |
| 5 | The drills above pass on a built image | Pass |
| 6 | The in-app restore works on a built image | Pass |
| 7 | Full tests and checks pass on the branch, and CI passes on its pull request | Pass |
| 8 | Phase 0 is released on its own, with the PostgreSQL 18 requirement in the notes | Open |
| 9 | Seven days on the production instance without a failed start, an unexpected upgrade hold or a new error from the upgrade checks, with no blocker on the readiness card | Open |
| 10 | The six open review findings above are corrected | Open |

Rows 1 to 6 allow pilot development. Rows 8 to 10 are still needed before the pilot's first
release.

### Work the pilot starts with

1. Check again that nothing reads or writes `rag_logs` and `app_log` in a way that needs old
   rows or IDs. Then mark them, add the rebuild file and change the manifest state in one
   commit.
2. Write one precondition check for each manifest reference in each contract file.
3. Order evidence digests by the legacy key for a table whose key changed. They follow the
   primary key today, so a digest would change with no byte changed.
4. Teach the rehearsal's lookup check about contracted tables.
5. Run the statement-by-statement interruption drill on the first real gated file.
6. Rehearse on a fresh real copy at ten times its size, and repeat the in-app restore on the
   image.

## Known limits

- With `CLASSIFARR_SCHEMA_MAINTENANCE=external` Classifarr takes no backup, so a gated update
  cannot be applied there.
- The selected deployment takes backups but cannot restore them in the application
  ([details](uuidv7-pre-contract-restore-outcome.md#selected-deployment-known-limit)).
- Rehearsal evidence comes from one small installation.
- Later phases must classify these fields before they start. Counts are unlisted ID-like
  fields in the real copy:

| Column | Phase | Fields |
| --- | --- | --- |
| `audit_log.metadata` | 2 | 6 |
| `automatic_destination_evaluation.report` | 2 | 1 |
| `policy_overlap_metrics_snapshots.top_overlap_pairs` | 2 | 2 |
| `source_identity_evidence_replay_observations.observation` | 2 | 1 |
| `media_server_items.inventory_tmdb_recovery` | 5 | 3 |
| `media_server_items.metadata` | 5 | 12 |
| `media_sync_warning_state.summary` | 5 | 1 |
| `policy_intent_migration_events.metadata` | 6 | 4 |
| `policy_intent_rollback_snapshots.snapshot_payload` | 6 | 5 |
| `source_catalog_mappings.documents` and `.scope` | 7 | 1 each |

`library_profiles.keyword_distribution` and `studio_distribution` use numbers as member
names and need a look in their phase too.

## Verification

On Windows with Node 24 and Docker Desktop, December 23, 2026:

- Server unit tests: 2,014 suites, 67,695 passed, 3 skipped. One test fails on this computer
  only, as before: `node24SecurityRuntime`, "DNS rejects embedded NUL input".
- Integration tests: 397 suites run, 5,092 passed, 3 skipped. `source-pair-publication-admission`
  failed once because a new connection was reset before any statement ran, the same symptom
  the rehearsal had, and then passed twice alone.
- Client tests: 510 files, 8,198 passed, 2 skipped.
- Server lint, type check, `lint:knip`, `lint:docs`, `migration:check`,
  `test:tooling:migrations`, `inventory:ownership:check`, the product language and naming
  checks, the dependency and npm flag checks, and `check-copyright` pass.

After the review corrections, the same day:

- Server unit tests: 2,014 suites, 67,706 passed, 3 skipped, with the same one local failure.
- Integration tests: 397 suites run, all 5,096 tests passed, 3 skipped. Nine suites failed in the
  full run and passed when run again. Eight had connections to Docker reset or time out. In
  the lifecycle drill, one deliberate interruption arrived after the update had finished.
- Client tests and the checks above pass as before. The in-app restore was not repeated on a
  built image; its integration suite runs the same pipeline with the real tools.
