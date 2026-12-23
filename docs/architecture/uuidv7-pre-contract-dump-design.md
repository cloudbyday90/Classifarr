# Pre-contract dump design

Unit P0-8 of the [UUIDv7 key replacement program](uuidv7-key-replacement-program-design.md).
Before a gated migration that declares `requires=dump` is applied, Classifarr takes a
full, verified database dump on its own, inside upgrade maintenance mode, and shows the
progress and every decision an administrator has to make on the upgrade page. The
[outcome](uuidv7-pre-contract-dump-outcome.md) records what shipped.

## Scope

- Automatic dump from upgrade maintenance; verification; manifest and validity
  function; retention; disk admission; time bound; cancellation and retry; an
  administrator attestation where the tools cannot run.
- Status in `GET /api/upgrade/status`, four backup routes, and the upgrade page.
- Cheap readiness checks for the later upgrade readiness card (P0-12).
- Not in scope: the contract runner's own check (P0-9 calls the validity function),
  restore tooling, encryption, off-host copies, and a dump from the normal runtime.

## Settled decisions this design follows

| Decision | Where |
| --- | --- |
| Dump runs only when the next pending file is gated and declares `requires=dump` | `pendingDumpGate` in `upgradeHoldAssessment.mjs` |
| Verified by `pg_restore --list` (TOC parses, one `TABLE DATA` per base table counted before the dump), a full read-through to `/dev/null`, and a streamed SHA-256 | `verify.mjs` |
| `isDumpValidForContract` checks manifest, both verifications, file length, ledger digest, held file and a freshness window of 60 minutes from when the backup was complete | `manifest.mjs` |
| 0600 files in a 0700 directory, unencrypted, atomic writes with fsync and directory fsync on Linux; manifest last; manifest authoritative, row mirrors | `storage.mjs`, `job.mjs`, `workRow.mjs` |
| At most two dumps; the third only after the oldest's contract was applied 14 days ago; otherwise `storage_full` with an administrator delete | `retention.mjs`, `driver.mjs` |
| Free space at least `pg_database_size × 1.2 + 1 GiB` | `diskAdmission.mjs` |
| Time bound `max(10 min, size / 2 MiB/s)` capped at 60 min, SIGKILL, partial removed | `diskAdmission.mjs`, `postgresToolChild.mjs`, `dump.mjs` |
| Cancel aborts, deletes the partial, records cancelled; transient failures retried three times with backoff | `driver.mjs` |
| Actions use the replay contract (work key and revision) | `workRow.mjs`, `routes/upgradeBackupActions.mjs` |
| An attestation bound to one contract, where the dump cannot run, timed out or used up its retries | `reasons.mjs`, `attestation.mjs` |

## The tool child

`services/postgresToolChild.mjs` is the ingestion repair backup's bounded child,
extracted unchanged: no shell, only the given environment, any stderr stops the child,
SIGKILL on cancel, time limit, output limit or sink failure, and the call joins the
child before it settles. `ingestionRepairBackup.mjs` re-exports it as
`runRepairBackupChild` (the same function, pinned by a test). Additive options:
`requireOutput: false` for tools that write a file and print nothing, and
`classifyStderr`, which keeps only a fixed class (`no_space`) of the first stderr chunk,
never its text. Rejections now carry `failure` (`cancelled`, `timeout`, `stderr`,
`output_limit`, `sink`, `spawn`, `exit`, `empty`) and `spawnCode`.

**One accepted warning.** `stderrFilter` lets a caller accept named output; only the dump
uses it, with `services/postgresToolWarnings.mjs`. PostgreSQL 18 prints a three-line warning
at every connection to a database whose recorded collation version differs from the operating
system's, and `client_min_messages` does not silence it (reproduced with the real tools). The
filter accepts exactly those three lines, each matched whole. Any other text, an unfinished
line at the end or a line over 1,024 characters still stops the child as `stderr`. The dump
itself is unaffected by the mismatch and is verified as always.

## Commands and environment

```text
/usr/bin/pg_dump --format=custom --no-password --lock-wait-timeout=5000 --file=<dir>/<id>.dump.partial
/usr/bin/pg_restore --list <dir>/<id>.dump
/usr/bin/pg_restore --file=/dev/null <dir>/<id>.dump
```

The environment is built from the pool's connection options and nothing inherited:
`PATH=/usr/bin:/bin`, `LANG=C`, `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`,
`PGPASSWORD` when set, `PGAPPNAME=classifarr-pre-contract-backup`, `PGSSLMODE=disable`,
`PGCONNECT_TIMEOUT=5`. A pool with TLS options or a connection string is
`connection_unsupported`. The dump runs as the application's database role; its read
access is checked first (below). The custom format is compressed, so embeddings still
dominate the size; the disk admission assumes no compression.

## Storage

`resolvePreContractDumpRoot(env)` returns `SCHEMA_UPGRADE_BACKUP_DIR` when set, else
`/app/data/schema-upgrade-backups`, beside `/app/data/backups` and the PostgreSQL data
directory in the host-mounted appdata (the same derivation as `BACKUP_DIR` and
`LOG_DIR`). The standard image starts its maintenance worker with a fixed environment, so
`embeddedCompatibleStartupMaintenance.mjs` passes this one setting on; without it the worker
would look in the default folder, never find the backup and hold every start again. `prepare()` creates only the directory itself (mode 0700, never parents),
then refuses a symlink, a path that resolves elsewhere, another owner or any group or
other permission bits (`storage_unavailable`). Files are created with
`O_EXCL | O_NOFOLLOW` and mode 0600. Names follow one grammar,
`pcd-YYYYMMDDTHHMMSSZ-<8 hex>` plus `.dump`, `.dump.partial`, `.manifest.json` or
`.manifest.json.partial`; nothing else in the directory is read, listed or removed.
Owner and mode checks are skipped on Windows, where the dump never runs.

## One verified dump

1. `<id>.dump.partial` is created exclusively, `pg_dump` writes into it, the file is
   fsynced and renamed to `<id>.dump`, then the directory is fsynced. Progress is the
   partial file's size, read once a second.
2. `pg_restore --list` must report `Format: CUSTOM` and a TOC entry count, and its
   `TABLE DATA` entries must equal the base-table count read from the catalog before
   the dump (ordinary tables outside system schemas, excluding extension members).
3. `pg_restore --file=/dev/null` decompresses and emits every object.
4. SHA-256 and the byte length are computed by streaming the file; the length must
   equal the file's size.
5. The manifest is written last, atomically (`.partial`, fsync, rename, directory
   fsync). Until it exists the dump is not evidence.

Any failure removes every file of that attempt. Each tool run has the dump's time
limit and the cancellation signal.

## Manifest

```json
{
  "contract": "classifarr.pre-contract-dump.v1",
  "dumpId": "pcd-20261211T120000Z-0a1b2c3d",
  "createdAt": "2026-12-11T12:00:00.000Z",
  "completedAt": "2026-12-11T12:04:10.000Z",
  "bytes": 48213404,
  "sha256": "<64 hex>",
  "serverVersionNum": 180007,
  "pgDumpVersion": "18.7",
  "databaseBytes": 61210624,
  "ledgerCount": 412,
  "ledgerDigest": "<64 hex>",
  "heldBefore": "20270101_000000_example_contract.sql",
  "buildRevision": "<40 hex or unknown>",
  "tableDataEntries": 143,
  "verification": { "list": "ok", "readThrough": "ok" }
}
```

`completedAt` is taken after both verifications, when the manifest is written, and may not be
earlier than `createdAt`. `ledgerDigest` is the SHA-256 of `classifarr.schema-ledger.v1\n` followed by the applied
migration file names sorted by code unit and joined with newlines, so it never depends
on a database collation.

## Validity

`isDumpValidForContract({ manifest, file, identity, now, freshnessMs })` returns
`{ valid, reason }`. Inputs: the parsed manifest JSON, `{ bytes }` from a stat of the
dump file (or null), the contract identity `{ heldBefore, ledgerDigest }`, the clock and
the freshness window (60 minutes). Reasons in order: `manifest_invalid`, `unverified`,
`file_missing`, `length_mismatch`, `ledger_changed`, `different_contract`,
`created_in_future` (more than 5 minutes ahead), `stale`. The age counts from `completedAt`:
a dump and its verification may take longer than the window itself. An attestation's age
counts from when it was given. The hash is not recomputed;
it was verified when the dump was written. `readPreContractEvidence` evaluates every
manifest in the directory, plus an attestation (below), and reports `valid`, `stale` or
`none` with the newest valid evidence, never throwing.

## The work row

`schema_upgrade_work` row of kind `pre_contract_dump`, keyed by the gated file name. It
mirrors the dump for the page and explains a hold; the manifest decides. `resume_after`
holds only known fields (ledger digest and count, phase, failed phase, next attempt,
dump id, byte counts, time limit, evidence kind, attestation fields), well under the
table's 2 KiB bound. A row saved for another ledger is reset. Every status change is a
compare-and-set under a row lock in a bounded transaction (5 s statement, 3 s lock) and
bumps `revision`; progress saves within one status keep it, so a page that shows a
revision can still act while byte counts refresh.

## Hold reasons

The closed hold set gains `dump_unavailable`, `dump_space_insufficient`,
`dump_storage_full`, `dump_timeout`, `dump_failed` and `dump_cancelled`, next to the
existing `dump_required`, `dump_unverified` and `dump_stale`. `dumpHoldReason` maps
evidence and row to exactly one: valid evidence never holds; a cancelled row is
`dump_cancelled`; a failed row maps by its reason; a pending row after a failed
verification is `dump_unverified`; otherwise `dump_stale` when only stale evidence
exists, else `dump_required`. The assessment reads the row inside its read-only
transaction and the directory after it commits.

## Coordinator integration

Each 30-second check: reconciler tick, assessment, then, when the assessment names a
dump target and every current reason is a dump reason, the driver's `runIfDue` inside
the same single-flight check, followed by a second assessment. The update becomes
ready as soon as the verified dump clears the last reason. While a dump runs no other
check starts; the status route reads the driver's live state.

`runIfDue`:

1. Ensure the row for this identity. Valid evidence: mirror it into the row if needed
   and stop. Cancelled or paused: wait for an administrator. Failed with a
   non-precondition reason: wait for Retry. Pending with a future `nextAttemptAt`: wait.
   Running without a job in this process: record `dump_interrupted`.
2. Preconditions, re-evaluated at every check: storage, tools, connection, catalog
   (read access, tool major ≥ server major), retention, disk space. A failure saves
   `failed` with that reason once; later checks with the same reason refresh the byte
   counts without a new revision; a cleared condition starts the dump.
3. Remove stray partial files and dumps without a manifest; delete soaked dumps the
   retention plan names.
4. Compare-and-set to `running`, then take the dump with an `AbortController`.
5. Success: compare-and-set to `complete`; if that fails (a cancel won the race), the
   attempt's files are removed, so a cancelled dump never becomes evidence. Older dumps
   for the same identity are then removed.
6. Failure: transient reasons count an attempt and schedule a retry after 1, 2 and
   4 minutes, up to four attempts; `dump_timeout`, `no_space_left` and exhausted
   retries wait for Retry. A process stop saves `pending` with `dump_interrupted`
   without counting an attempt.

One `AbortController` covers all of it, from the preconditions on. A restore or a process stop
aborts it wherever it is: during the preconditions nothing is saved and no dump starts, so a
restore never waits for a whole backup.

## Retention

At most two dumps are kept. Dumps for the identity about to run do not count and are
replaced after the new one verifies. While two others are kept, the oldest is deleted
before the start if its gated file was applied at least 14 days ago by the ledger's
`applied_at` (database clock); otherwise the dump is refused with `storage_full`, and
the page names that oldest dump. "Delete oldest upgrade backup" deletes exactly the
dump the page named (manifest first, then the dump), and never one for the pending
identity. Reclaimable bytes count toward disk admission.

## Disk admission and the time bound

Free space is statfs `bavail × bsize` of the directory, or of its parent before it
exists. Needed: `ceil(databaseBytes × 1.2) + 1 GiB`. Time limit:
`max(10 min, ceil(databaseBytes / 2 MiB) s)`, at most 60 minutes, applied to the dump
and to each verification tool run. A full disk reported by `pg_dump` or by a write is
`no_space_left`.

## Attestation

Offered only while the row is failed with one of these reasons (`isDumpAttestableReason`):

- the dump cannot run here: `platform_unsupported`, `pg_dump_missing`,
  `pg_dump_older_than_server`, `role_cannot_read_all_tables`, `connection_unsupported` or
  `storage_unavailable`;
- it reached its time limit: `dump_timeout`;
- it kept failing: a transient reason after its automatic retries.

Not for a cancel, a full disk or full retention: those are for the administrator to clear. The
administrator types `I HAVE A BACKUP`. The attestation (`classifarr.pre-contract-attestation.v1`:
id, time, held file, ledger digest and count, build revision, user id and name, the
unavailable reason and the fixed statement) is stored in the work row, which becomes
`complete` with evidence `attestation`, and logged to the container log. It is checked
by `isAttestationValidForContract` with the same identity and freshness rules as a dump.

Storage choice: the backup directory is often exactly what cannot be created where an
attestation is needed, and upgrade maintenance keeps its logs off the database, so the
row is the durable record and the log line the audit trail. A database restore that
removes the row also changes the ledger, which would invalidate the attestation anyway.
P0-9 reads it with `attestationFromWorkRow(readPreContractDumpWork(...))`.

## Routes

`POST /api/upgrade/backup/cancel`, `/retry`, `/delete-oldest` and `/attest` on the
upgrade router: the API-key refusal and sign-in gate, a 10-a-minute limiter counted
before authentication, an administrator access session, the CSRF check every `/api`
change needs, `no-store`, no query parameters, and a body of exactly
`{ workKind: 'pre_contract_dump', workKey, revision }` plus `dumpId` or
`confirmation`. Answers follow the pause and resume routes, plus 400
`UPGRADE_BACKUP_CONFIRMATION_REQUIRED`. See [the API](../api/system.md#post-apiupgradebackupcancel-retry-delete-oldest-and-attest).

## Readiness checks for P0-12

`readiness.mjs` exports `probeDumpTools`, `assessDumpConnection`, `readDumpCatalog`,
`assessDumpTools` and `checkPreContractDumpReadiness`, which runs all of them plus the
storage and disk checks without taking a dump. The catalog read is one literal query:
server version, database size, base tables, relations the role cannot `SELECT`,
row-secured tables it does not own, and schemas without `USAGE`.

## UI

The upgrade page gains "Database backup for this update": the live progress line,
where backups are kept in plain words with the unencrypted note, the reason in fixed
copy, needed and free disk space, Cancel backup and Retry, a two-step "Delete oldest
upgrade backup" that names the backup and states the consequence, and, where the dump
cannot run or did not complete, the cause and the attestation form with the typed phrase. Unavailable
actions keep their explanation in the Actions section.

## Ownership

The new modules run only literal SQL on `schema_upgrade_work`, `schema_migrations` and
the catalog; no protected ingestion relation, no non-literal SQL and no `EXECUTE`. No
ownership review entry is needed.
