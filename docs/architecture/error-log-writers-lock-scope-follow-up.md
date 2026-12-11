# Follow-up: remaining `error_log` writers and the database lock scope

Date: 2026-12-10. Status: closed with documentation and a characterization
unit suite; the closure changed no runtime code. Follow-up 1 (a fixed cause ID
on the fallback warnings) then shipped; see its
[outcome](#follow-up-1-outcome-fixed-cause-id-on-the-fallback-warnings).
Follow-up 2 (the comparison incident "persistence deferred" notice saved as a
deduplicated `WARN`) shipped next; see its
[outcome](#follow-up-2-outcome-persisted-comparison-persistence-deferred-notice).
Predecessor: [logger persistence lock scope](logger-persistence-lock-scope-design.md)
("Next deferred item"), shipped in `0e274635c`.

## Verdict

| Writer | Finding | Decision |
| --- | --- | --- |
| `utils/ragLogger.mjs` `insertErrorLog` | No production caller runs inside a database lock scope, open, closed or failed. No field occurrence. Since `0e274635c` a refusal would not be silent. | Docs-only closure plus the characterization suite `ragLogger.lockScope.test.mjs`. `ragLogger.mjs` unchanged by the closure; follow-up 1 later added the cause ID. |
| `services/comparisonIncidentLedger.mjs` `warn` | Transactional with its ledger row on the lock connection by construction. The `loggerShim` remedy cannot apply to it and must not. | Stays transactional on the lock session. Documentation only. |

Nothing here is routed through the logger's private context, and the ledger
stays coupled to its transaction, as the predecessor settled.

## Evidence: `ragLogger.insertErrorLog`

### Callers traced

`insertErrorLog` has two internal callers: `logStageEvent`, only when the
resolved level is `WARN` or `ERROR`, and `logError` for the unstaged path (with a
stage it delegates to `logStageEvent`). The third write path, `logOperation`,
writes `rag_metrics` and is called from the same files.

| Call site | Method | Reached from |
| --- | --- | --- |
| `services/classificationPersistenceRagEvents.mjs` | `logStageEvent`, `logOperation` | `classificationServiceCore.classify()` |
| `services/classificationRagLoopRollout.mjs` (injected `ragLogger`) | `logStageEvent` | `evaluateRagLoopSecondPass` -> `runDecisionTree` -> `classify()` |
| `services/ragRetriever.mjs` | `logError('hybrid_search')`, `logOperation` | `hybridSearch`, from the RAG loop's pass 2 -> `classify()` |
| `services/ragRetrieverSearch.mjs` | `logError('graph_search')` | `ragRetriever.hybridSearch` only |
| `services/patternMiningService.mjs` | `logError('pattern_mining')`, `logOperation` | `discoverPatterns()`, called only from pattern and RAG diagnostics routes (HTTP request) |

Every write therefore starts from `classify()` or `discoverPatterns()`.
`classify()` has three callers: the classification HTTP route, the queue worker
(`queueWorkerLoopService.dispatchAdmittedTask`, started from
`bootstrap/initializeServices.mjs` after preflight, outside any lock callback;
the only other `startWorker()` call is the HTTP-only `clearAndResync`), and the
embedded isolation drill script, which is not the server runtime.

A lock scope is entered only by `withSessionAdvisoryLock` in
`config/database.mjs`. None of its holders (the scheduler runner for tasks with
a `lockKey`, `comparisonIncidentSession`, `automaticEvaluationWorker` and its
users, the inventory description, discovery and refresh workers, embedding
availability, manual routing checks, Ollama readiness backfill, post-upgrade,
queue maintenance and refill, reclassification, backfill helpers and the media
identity review route) calls `classify()`, `classifyQueueTask()`,
`evaluateRagLoopSecondPass()`, `hybridSearch()` or `discoverPatterns()`. The
`retry-queue` task looks like an exception and is not:
`retryClassification(id)` only inserts a `task_queue` row in a transaction; the
classification runs later in the queue worker's own context.
`automaticClassificationRecoveryService.run()` follows the same enqueue path.

After-close paths: a `hybridSearch` left running by a RAG-loop timeout reaches
`logError` detached, but its inherited context is the classification's (HTTP or
queue worker), which has no lock scope. `logStageEvent` and `logError` are
awaited at every call site and arm no timer. The latent rate limiters from the
[wake-up design](enrichment-retry-wakeup-lock-scope-design.md) never call
`ragLogger` from a queued callback. `ragLogger.mjs` is imported statically only.

### Field evidence

Read-only queries against the local test instance on 2026-12-10:

- Container log since the 19:00:57Z rebuild (8,152 lines): zero `RAGLogger`
  lines, zero `Failed to log RAG error`, `Failed to log second-pass stage event`
  or `Failed to persist rag loop stage logs`, zero `database_lock_scope_closed`
  and zero `log persistence unavailable`.
- `error_log` (1,170 rows, 2026-10-12 to 2026-12-10; 996 `WARN`, 174 `ERROR`):
  zero rows with module `RAG`, `RAGLogger`, `classificationPersistence`,
  `classificationRagLoop` or `PatternMining`, zero rows with `rag_operation`
  set and zero rows mentioning `lock_scope`.
- Same window: 982 `classification_history` rows (last 2026-12-07) with the RAG
  loop in `apply` mode, and no `WARN`/`ERROR` stage row or fallback row.
  `rag_metrics` holds 76 rows, the last on 2026-08-31.
- The predecessor's count stands: 238 `database_lock_scope_closed` errors
  matched exactly 238 stderr fallback lines, all from the enrichment wake-up.
  None is attributable to `ragLogger`.

Limits: the container log covers about 3.7 hours, since earlier logs were
discarded by the rebuild; the database covers 2026-10-12 onward. The trace is a
search over named entry points in non-test `server/src`, not a generated call
graph; scripts under `server/src/scripts` were checked only for `classify(` and
`startWorker(`. Zero RAG rows shows an absence of failures, not that the
`WARN`/`ERROR` stage path was exercised.

### What a refusal would lose

If a write were refused, the RAG row (`rag_operation`, `rag_context`,
`classification_id`, `error_stage`, `reason_code`, `correlation_id`,
`sql_state`, `duration_ms`, `recoverable`) is lost. In `logStageEvent` the
stage's stdout line is lost as well, because it is written after the INSERT,
and the caller skips the stage's `rag_metrics` row because the result is not
`logged`. A refused `WARN`/`ERROR` stage event has already recorded its
fingerprint, so the same event is suppressed for 30 s. Since follow-up 1, each
fallback row carries `failureCauseId`, one fixed ID from
`classifyDatabaseFailureCause` for the failed write; no error text is kept.

The refusal is not silent. Each of the three write paths in `ragLogger.mjs`
reports through the main logger with database persistence on:

| Path | Fallback `WARN` (module `RAGLogger`) | Metadata |
| --- | --- | --- |
| `logStageEvent` | `Failed to log second-pass stage event` | `stage`, `reason_code: rag_stage_log_failed`, `failureCauseId` |
| `logError` | `Failed to log RAG error` | `reason_code: rag_error_log_failed`, `failureCauseId` |
| `logOperation` | `Failed to log RAG operation` | `operation`, `reason_code: rag_operation_log_failed`, `failureCauseId` |

The caller `classificationPersistenceRagEvents.mjs` has its own catch, `Failed
to persist rag loop stage logs` (`reasonCode: rag_stage_log_persist_failed`,
plus `failureCauseId` since follow-up 1). Before `0e274635c` a closed or failed
scope refused these fallback rows too; since then they persist. A scoped caller
would appear in the Logs UI as fixed `RAGLogger` `WARN` rows: on the stage path
at most one per stage fingerprint per 30 s, because `logStageEvent` records its
fingerprint before the INSERT, and on `logError` (unstaged) and `logOperation`
one per failed write, because neither path is throttled and the main logger
dedupes only calls that pass a `dedupeKey`. Follow-up 1 left this unchanged on
purpose. The readers that would see fewer RAG rows, `getRecentErrors` and
`getRecentFallbackDiagnostics`, make no routing decision from the count.

## Characterization suite

`server/src/__tests__/ragLogger.lockScope.test.mjs` uses the real
`createDatabaseLockScope`, the real main logger and its `loggerShim`
persistence, and a database double supplied for `config/database.mjs` that
checks the scope before and after acquisition. Promise gates order the steps;
there are no fake timers.

1. **Closed scope.** `logStageEvent` (a `WARN` stage event), `logError` and
   `logOperation`, resumed from a promise detached inside the scope after it
   closed, return `{ logged: false, deduped: false }`, the same and `undefined`.
   No RAG `error_log` or `rag_metrics` INSERT is sent; exactly one `RAGLogger`
   `WARN` row per write persists with the `reason_code` from the table above
   and `failureCauseId: database_lock_scope_closed`; other work from the same
   promise is refused with `database_lock_scope_closed`.
2. **Failed lease, open scope.** The same three writes in the `catch` of
   lock-holder work after the lease failed give the same results, with
   `failureCauseId: database_connection` for the simulated `ECONNRESET`; work
   before and after them is refused with the lease's error. The error passed
   to `logError` is a plain `Error`, which would classify as `unclassified`, so
   this also pins that the ID describes the refused write.

Tests 1 and 2 also pin a NULL `stack_trace` on every fallback row and the
absence of both the lease's error text and the logged error's text.
3. **Control.** From a normal context the stage and unstaged rows are written
   with all 14 parameters, the `rag_metrics` row is written, and the only
   main-logger row is `logError`'s `RAG error logged`.

What it detects: if a scoped caller ever appears, the outcome is a visible
`RAGLogger` `WARN` row and not silence, and it guards the `0e274635c` mechanism
that makes this so. What it does not detect: a new scoped caller or a new scoped
route into `classify()` or `discoverPatterns()`; no static caller guard was
added. If the prepared remedy below is implemented, tests 1 and 2 flip on
purpose and are rewritten.

Verification on 2026-12-10 (Windows, Node 24.18.1):

- On the current tree: 3 of 3 tests passed.
- With only `server/src/utils/logging/loggerShim.mjs` reverted to `0e274635c^`:
  tests 1 and 2 failed, each on the missing `RAGLogger` `WARN` rows (the
  fallback rows were refused with the RAG rows), and the control passed. The
  file was then restored to `HEAD`.

## `comparisonIncidentLedger.warn` stays transactional

- **Transactional with its ledger row.** `warn` runs `BEGIN`, `SET LOCAL`
  timeouts, the `error_log` INSERT (`RETURNING error_id`), the
  `comparison_incident_ledger` upsert carrying that id in `error_ids`, an
  ownership check, then `COMMIT`; any throw runs `ROLLBACK` and rethrows. The
  warning row and its ledger membership commit or vanish together.
- **On the lock connection.** Its `query` is the `session.query` handed out by
  `withSessionAdvisoryLock`, which checks `callbackActive`, the lock scope and
  the lease, then calls `client.query` on the advisory-lock client. It never goes
  through `db.query`.
- **The `loggerShim` remedy does not apply.** Two of the three checks are
  closures, not async-context state, so an `AsyncResource` would not pass them,
  and a lost lock connection is the connection the statement needs. Detaching
  the INSERT would need a second client and could commit a warning row without
  its ledger entry: the orphan the ledger exists to prevent.
- **Existing coverage.** `server/src/__tests__/integration/comparison-durable-recovery.test.mjs`
  pins both refusal modes: "a scoped query cannot be used after its session is
  returned to the pool" (closed scope; the ledger object never escapes
  `withIncidentSession`) and "warning and ledger membership roll back together
  on owner cancellation" (failed lease or statement failure). No new test.

How a ledger failure surfaces (since follow-up 2): when a ledger step throws,
`comparisonIncidentSession` calls `defer(step, error)`, which saves one `WARN`
row, `Library comparison incident persistence deferred`, in module
`LibraryComparisonContext` with `code: comparison_resolution_deferred`, the
failed `step` and a fixed `failureCauseId`. The write is not awaited and runs on
a pooled connection outside the ledger transaction, through the logger's
neutral persistence context, so it persists even when it lands after the lock
scope closed. At the `warn` step the session then writes the same diagnostic
through `comparisonIncidentRecovery.warn` and the main logger as a version-1
incident row; that is the write `0e274635c` repaired for failed-lease scopes.
A lost lease writes no notice: it fails the scheduled task, which the scheduler
runner logs with a fixed `failureCauseId`, and that row records the cause. An
owner that is stopping writes no notice either. Details, bounds and
verification are in the
[follow-up 2 outcome](#follow-up-2-outcome-persisted-comparison-persistence-deferred-notice).

Field data: 755 `LibraryComparisonContext` `WARN` rows, all carrying
`comparisonIncident`; 121 are version 2 (ledger path, all resolved) and 634
version 1 (171 unresolved). Version 1 is also the designed path when the ledger
has no selected representation, so the split is not evidence of ledger failures.
The current log has zero `persistence deferred` lines and there are zero
`Failed scheduled task: inventory-multi-scale-context` rows. The unresolved
version-1 rows were not investigated here.

## Reopen criterion

At the next authorized test-instance build, alongside the logger's 24-hour
criterion: any persisted `error_log` row with module `RAGLogger` and
`reason_code` `rag_error_log_failed`, `rag_stage_log_failed` or
`rag_operation_log_failed` that comes from a
closed or failed lock scope reopens this item. Zero such rows is a pass. On
these rows `reason_code` is a key in `metadata`, not the `error_log.reason_code`
column, which stays NULL. Since follow-up 1 the cause is readable from
`metadata->>'failureCauseId'`: `database_lock_scope_closed` identifies a closed
scope, and `database_connection`, `database_connection_terminated` or
`database_shutdown` a lost lease.

The prepared remedy is a module-private `AsyncResource('RagLogPersistence')` in
`ragLogger.mjs`, created at module evaluation, that runs only the two fixed
`insertErrorLog` INSERT statements, with the same shape as `loggerShim`. Its
safeguards: no caller SQL, option or callback crosses the context and it is not
exported; `logOperation` and the read methods stay in the caller's context and
are still refused; the schema-compatibility fallback is decided in the caller's
context and its legacy nine-column INSERT runs in the same neutral context;
return values, levels, fingerprint dedupe and the fallback `WARN` rows are
unchanged. It edits a digest-pinned file, so it needs an ownership baseline
refresh, a `CHANGELOG` line under "Error log persistence", and unit and
PostgreSQL suites that fail on the unfixed file.

## Follow-up 1 outcome: fixed cause ID on the fallback warnings

Date: 2026-12-10.

### What shipped

- `server/src/utils/ragLogger.mjs`: the three write-path catches bind the
  caught value as `writeFailure` and add
  `failureCauseId: classifyDatabaseFailureCause(writeFailure)` to the existing
  metadata. The binding is not called `error`, because `logError`'s first
  parameter is the operation's error being logged; the ID must describe why
  the log write failed. Messages, levels, `reason_code` values, return values
  and the two-argument, un-awaited `logger.warn` calls are unchanged.
- `server/src/services/classificationPersistenceRagEvents.mjs`: `Failed to
  persist rag loop stage logs` gains `failureCauseId` the same way, keeping its
  camelCase `reasonCode`. Because `ragLogger` swallows its own write failures,
  this catch realistically sees only `internal_*` or `unclassified`.
- `server/src/services/databaseFailureCause.mjs`: the exact message
  `database_connection_lost`, which `databaseClientLease.mjs` substitutes when
  a pg client emits a non-Error, now maps to `database_connection` (previously
  `unclassified`). It sits beside `database_lock_scope_closed` as a
  Classifarr-owned message; no cause ID was added and the allowlist is
  unchanged. Every consumer sees the change: the scheduler runner's
  `failureCauseId`, and native-intent reconciliation, where
  `database_connection` is promoted to `transient_database` like the other
  connection losses. No existing test asserted the old `unclassified` result.
  The driver-drift test needs no change, since the message is not a driver
  constant.

Resulting metadata:

| Path | Metadata |
| --- | --- |
| `logStageEvent` | `{ stage, reason_code: 'rag_stage_log_failed', failureCauseId }` |
| `logError` | `{ reason_code: 'rag_error_log_failed', failureCauseId }` |
| `logOperation` | `{ operation, reason_code: 'rag_operation_log_failed', failureCauseId }` |
| `persistRagLoopStageEvents` | `{ classificationId, reasonCode: 'rag_stage_log_persist_failed', failureCauseId }` |

Typical IDs: `database_lock_scope_closed` (closed scope);
`database_connection`, `database_shutdown` or `database_connection_terminated`
(lost lease); `database_pool_acquire_timeout`; `database_schema`,
`database_permission`; `internal_type_error` and its siblings, which mean a
code defect inside the `try` rather than a database fault; otherwise
`unclassified`. On the two `error_log` paths a `42xxx` failure is usually
absorbed by the legacy nine-column retry, and the ID then describes the retry's
failure. The value is one member of the frozen allowlist; no error message,
SQL, SQLSTATE, `cause` or stack is added, and `stack_trace` stays NULL. Dedupe
is unchanged; the cause ID is metadata only and is part of no fingerprint.

### Ownership review

`ragLogger.mjs` is digest-pinned as `analysis_debt`. Source digest refreshed
after review from `c2fd0603...bd37` to `f04394da...6732`; analysis digest
unchanged (`93d6e3fa...0c08`: operations `[]`, gaps
`["indirect_query_argument"]`, dependency `false`). The diff adds one import
and three catch-block metadata keys, no SQL, no query target and no change to
the indirect-query gap, so the existing review reason is still accurate. No
other pinned file changed; `databaseFailureCause.mjs` and
`classificationPersistenceRagEvents.mjs` are not pinned.

### Verification

Run on Windows with Node 24.18.1 on 2026-12-10.

- Fails before: with the new and amended tests and the three source files
  restored to `HEAD`, 18 of 242 tests in the six touched suites failed, each on
  the missing `failureCauseId` or the missing `database_connection_lost`
  mapping: lock-scope tests 1 and 2, the amended `22003` stage expectation, the
  ten new `ragLogger.test.mjs` cause cases, the new persistence test, and the
  four classifier, native-intent and lease cases for `database_connection_lost`.
  The lock-scope control passed.
- Passes after: 242 of 242 in the same suites.
- Focused suites (`ragLogger|databaseFailureCause|classificationPersistence|scheduler|nativeIntent|logging/|inventoryOwnership`):
  89 suites, 939 tests passed. Regression suites importing `ragLogger` or the
  lease (`ragRetriever|patternMining|classification|databaseClientLease|database-client-ownership`):
  121 suites, 2,087 tests passed.
- `npm run inventory:ownership:check`: before the digest refresh exactly one
  failure, `changed_review_source` for `ragLogger.mjs`; after it, no failures.
- Server lint, typecheck, Knip (default and production) and `npm run lint:docs`:
  passed.

## Follow-up 2 outcome: persisted comparison "persistence deferred" notice

Date: 2026-12-10.

### What shipped

`server/src/services/comparisonIncidentSession.mjs` only. Its four catches
bind the caught error and call `defer(step, error)`, which replaces the
stdout-only `INFO` with a persisted `WARN` through the injected `log`.
`comparisonIncidentRecovery.mjs`, `comparisonIncidentLedger.mjs`,
`databaseFailureCause.mjs` and the logger are unchanged. No SQL, API, client or
migration change.

| Field | Value |
| --- | --- |
| Level | `WARN`, unresolved until an operator resolves it. `repository.resolve` matches only the comparison warning message, so automatic recovery never touches it. |
| Module | `LibraryComparisonContext` (the injected `log`) |
| Message | `Library comparison incident persistence deferred` (unchanged) |
| `metadata.code` | `comparison_resolution_deferred` |
| `metadata.step` | `ledger_open`, `prepare`, `warn` or `recover` |
| `metadata.failureCauseId` | `classifyDatabaseFailureCause(error)`: one member of the frozen allowlist |
| `stack_trace` | NULL (`persistStack: false`) |
| Options | `dedupeKey: comparison-incident-deferred:<step>:<failureCauseId>`, `dedupeWindowMs: 3600000` |

No error message, SQL, SQLSTATE, `cause`, scope ID, episode ID or stack is
stored, and there is no correlation field. Adjacent timestamps in the same
module are the correlation with a following version-1 row.

| Step | What failed | Effect for this refresh |
| --- | --- | --- |
| `ledger_open` | `createComparisonIncidentLedger` (ledger read transaction) | No ledger; every warning goes version 1 |
| `prepare` | `ledger.prepare` (fingerprint, upsert on change) | Ledger unavailable; same as above |
| `warn` | `ledger.warn` (`error_log` INSERT and ledger upsert) | The diagnostic is written as a version-1 row after the notice |
| `recover` | `ledger.recover` (resolution UPDATE and ledger upsert) | Version-2 rows stay open until the next verified refresh |

Typical cause IDs: `database_schema` (the likeliest persistent fault),
`database_query_cancelled` (3-second statement timeout),
`database_lock_unavailable` (1-second lock timeout; the row-lock case),
`database_permission`, `database_capacity`, `database_connection_terminated`,
`internal_type_error` and its siblings for a code defect inside the step,
otherwise `unclassified`. SQLSTATE `25P04`, believed to be what the 5-second
`transaction_timeout` raises (not verified here), is not mapped and reports
`unclassified`. It was left unmapped on purpose: mapping it would also change
scheduler and native-intent cause IDs.

### Bounds and suppression

- **Not awaited.** `defer` stays synchronous and swallows both a synchronous
  throw and a rejected promise from `log.warn`, so reporting never alters the
  refresh. The row needs a pooled connection while the session holds the lock
  connection; awaiting it would add a hold-and-wait on the pool inside every
  failing step. The write can land after the lock scope closed and still
  persists, through the logger's neutral persistence context (`0e274635c`).
- **Suppressed, checked first.** Neither case writes or sets the latch:
  - `session.signal.aborted` (lost lease): the session rethrows, the task fails
    and the scheduler runner's `ERROR` names the same cause. At `warn` the
    version-1 row is still written.
  - `isCurrent()` false (the scheduler is stopping): an orderly shutdown, not a
    fault.
- **Latch.** One per session factory, so one per runtime. The first reported
  deferral sets it. It is cleared when a run opens and prepares the ledger
  cleanly, since the ledger is then available for that run, and, as before,
  when a version-2 warning or resolution commits. The scheduler calls
  `prepare` before `recover` and `warn`, so a fault later in the same run is
  still reported; a second fault in that run is not. A persistent
  `ledger_open` or `prepare` fault never clears it, so it reports once per
  process start.
- **Dedupe.** Fingerprint `(module, WARN, dedupeKey, message)`, one-hour
  window, in memory. After a re-arm, the same step and cause within the hour is
  suppressed, including its stdout line; another step or cause persists. At
  most 4 x 17 keys, so at worst 24 rows a day per step and cause. As for every
  deduplicated `WARN`, the fingerprint is recorded before the INSERT, so a row
  whose INSERT fails is lost for that window.
- **Residual.** A query that rejects with `Connection terminated unexpectedly`
  before the lease flags the loss writes a notice with
  `database_connection_terminated`, and the scheduler `ERROR` may follow: one
  extra accurate row, bounded by the dedupe key.

| Situation | Rows before | Rows after |
| --- | --- | --- |
| `ledger_open` or `prepare` fails, refresh healthy | none | notice |
| `ledger_open` or `prepare` fails, refresh has a diagnostic | version-1 `WARN` | notice and version-1 `WARN` |
| `warn` fails, lease intact | version-1 `WARN` | notice and version-1 `WARN` |
| `recover` fails, lease intact | none | notice |
| Any step, lease lost | scheduler `ERROR` (and version-1 `WARN` at `warn`) | unchanged |
| Any step, scheduler stopping | none | unchanged |

### Ownership review

None of the changed files is digest-pinned. `npm run inventory:ownership:check`
passed with no failures and no baseline change.

### Verification

Run on Windows with Node 24.18.1 on 2026-12-10.

- New unit suite `server/src/__tests__/services/comparisonIncidentSession.test.mjs`,
  12 tests, with the real lock scope, ledger, version-1 fallback and
  `LoggerShim` persistence over database doubles: one case per step (exact row,
  metadata, NULL stack, no error text; version-1 row after the notice at
  `warn`), re-arm after a clean open and prepare with a fault later in the same
  run, dedupe within and after the hour, lost-lease and stopping-scheduler
  suppression (no row, latch unset, next run reports), the closed-scope write,
  a throwing or rejecting logger, a healthy control, and the unchanged
  version-1 fallback and its resolution-deferred `INFO`.
- `comparison-durable-recovery.test.mjs`: the two `log.info` assertions now
  expect the `WARN` call (`recover` / `database_lock_unavailable`;
  `ledger_open` / `unclassified`, with the no-`PRIVATE` check and the single
  call kept). A new test with the real `LoggerShim` and PostgreSQL row lock
  persists exactly one notice (`step: recover`, `failureCauseId:
  database_lock_unavailable`, NULL stack, unresolved), deduplicates a repeat
  within the hour, and the later verified refresh resolves the incident row
  without touching the notice.
- Fails before: with `comparisonIncidentSession.mjs` restored to `HEAD`, 11 of
  12 unit tests failed (all but the healthy control; the lost-lease and
  stopping cases only on the next run that must report) and 3 of 17
  integration tests failed (the two amended and the new one).
- With only `loggerShim.mjs` reverted to `0e274635c^`, 8 of 12 unit tests
  failed, including the closed-scope case. In the double the un-awaited notice
  lands after the scope closed whenever nothing else keeps the session busy, so
  the `ledger_open`, `prepare` and `recover` cases, re-arm, dedupe and the
  stopping case failed too; the lost-lease case failed on its refused
  version-1 row. The file was restored to `HEAD` (empty diff, same blob).
- Passes after: focused unit suites
  (`comparison|liveMultiScale|logging/|databaseFailureCause`) 60 suites,
  1,016 tests; integration (`comparison-durable-recovery|logging-persistence`)
  3 suites, 22 tests; `codeHealth` passed.
- Server lint, typecheck, Knip (default and production), `npm run lint:docs`
  and `npm run inventory:ownership:check`: passed.

## Next items

1. Done: see the
   [follow-up 1 outcome](#follow-up-1-outcome-fixed-cause-id-on-the-fallback-warnings).
   The three fallback `WARN` rows in `ragLogger.mjs` and the
   `classificationPersistenceRagEvents.mjs` catch carry a fixed
   `failureCauseId`.
2. Done: see the
   [follow-up 2 outcome](#follow-up-2-outcome-persisted-comparison-persistence-deferred-notice).
   `comparisonIncidentSession`'s `persistence deferred` notice is a persisted,
   deduplicated `WARN` with its step and a fixed cause ID.
3. Not planned: `comparisonIncidentRecovery.mjs` still writes the version-1
   `Library comparison warning resolution deferred until the next verified
   refresh` notice as a stdout-only `INFO` (`code:
   comparison_resolution_deferred`, with `episodeId` and `scopeId`), once per
   episode. Giving it the same treatment is a separate behaviour change and
   needs its own planning round.
