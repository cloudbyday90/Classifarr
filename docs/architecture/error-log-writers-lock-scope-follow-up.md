# Follow-up: remaining `error_log` writers and the database lock scope

Date: 2026-12-10. Status: closed with documentation and a characterization
unit suite; no runtime code changed. Predecessor:
[logger persistence lock scope](logger-persistence-lock-scope-design.md)
("Next deferred item"), shipped in `0e274635c`.

## Verdict

| Writer | Finding | Decision |
| --- | --- | --- |
| `utils/ragLogger.mjs` `insertErrorLog` | No production caller runs inside a database lock scope, open, closed or failed. No field occurrence. Since `0e274635c` a refusal would not be silent. | Docs-only closure plus the characterization suite `ragLogger.lockScope.test.mjs`. `ragLogger.mjs` unchanged. |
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
fingerprint, so the same event is suppressed for 30 s. The catches are bare, so
the cause is not recorded.

The refusal is not silent. Each of the three write paths in `ragLogger.mjs`
reports through the main logger with database persistence on:

| Path | Fallback `WARN` (module `RAGLogger`) | `reason_code` |
| --- | --- | --- |
| `logStageEvent` | `Failed to log second-pass stage event` | `rag_stage_log_failed` |
| `logError` | `Failed to log RAG error` | `rag_error_log_failed` |
| `logOperation` | `Failed to log RAG operation` | `rag_operation_log_failed` |

The caller `classificationPersistenceRagEvents.mjs` has its own catch, `Failed
to persist rag loop stage logs` (`rag_stage_log_persist_failed`). Before
`0e274635c` a closed or failed scope refused these fallback rows too; since then
they persist, so a scoped caller would appear in the Logs UI as one fixed
`RAGLogger` `WARN` row per dedupe window. The readers that would see fewer RAG
rows, `getRecentErrors` and `getRecentFallbackDiagnostics`, make no routing
decision from the count.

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
   `WARN` row per write persists with the `reason_code` from the table above;
   other work from the same promise is refused with
   `database_lock_scope_closed`.
2. **Failed lease, open scope.** The same three writes in the `catch` of
   lock-holder work after the lease failed give the same results; work before
   and after them is refused with the lease's error.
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

How a ledger failure surfaces: `comparisonIncidentSession` calls `defer()`,
which writes one `INFO` line, `Library comparison incident persistence
deferred` (`code: comparison_resolution_deferred`), per deferral episode. `INFO`
is stdout only and the cause is discarded. The session then writes the same
diagnostic through `comparisonIncidentRecovery.warn` and the main logger as a
version-1 incident row; that is the write `0e274635c` repaired for failed-lease
scopes. A lost lease also fails the scheduled task, which the scheduler runner
logs with a fixed `failureCauseId`. The operator-facing diagnostic and the task
failure are recorded; only the reason the ledger path was skipped is
stdout-only.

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
closed or failed lock scope reopens this item. Zero such rows is a pass.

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

## Next items

Two separate follow-ups are approved, in this order:

1. Add a fixed `failureCauseId`, from `classifyDatabaseFailureCause(error)`, to
   the three fallback `WARN` rows in `ragLogger.mjs` (`rag_stage_log_failed`,
   `rag_error_log_failed`, `rag_operation_log_failed`), so a scoped caller names
   its cause in the Logs UI. A separate change: it edits the digest-pinned
   `ragLogger.mjs`, so it needs an ownership baseline refresh and a `CHANGELOG`
   line.
2. Persist `comparisonIncidentSession`'s `persistence deferred` notice as a
   deduplicated `WARN` with a fixed cause id instead of a stdout-only `INFO`.
   This is a behaviour change to another module and needs its own planning
   round.
