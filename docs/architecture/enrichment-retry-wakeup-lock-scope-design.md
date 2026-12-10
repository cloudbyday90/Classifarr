# Enrichment retry wake-up lock scope

## Decision

`EnrichmentRetryService` keeps one coalesced, unref'd timer for "process
again soon" hints (next page, provider wait, maintenance continuation). The
every-minute `enrichment-retry-queue` scheduled task runs
`triggerProcessing()` inside `withSessionAdvisoryLock`, which runs the handler
in a `databaseLockScope` `AsyncLocalStorage` scope. Hints raised during that
pass are applied in `triggerProcessing()`'s `finally`, still inside the lock
callback, so `setTimeout` captured the lock-scope store. When the timer fired,
the callback had returned and the scope was marked closed. The wake's first
database call (`db.withTransaction` in `recoverStaleProcessingRetries`)
threw `database_lock_scope_closed` before any SQL was sent.

The local test instance logged 9,561 such errors from 2026-09-30, the day after
the wake-up helper landed, to 2026-12-10, every one with the stack ending in
`Timeout._onTimeout (enrichmentRetryWakeup.mjs)`. Every continuation armed from
the cron path failed, so backlogs, provider-wait hints and maintenance
continuations ran one bounded pass per minute instead of when they were due.
No data was lost: the failed wake sent no SQL and the next minute repeated the
work. Because the logger's own `error_log` INSERT ran in the same closed
context, these errors reached stdout and the pino files but never the Logs UI.

Fix: the service owns a neutral `AsyncResource('EnrichmentRetryWakeup')`,
created in its constructor, and `scheduleEnrichmentRetryWakeup` creates the
timer, and only the timer, inside `wakeContext.runInAsyncScope(...)`. This is
the same remedy `queueStartupPerformanceReceiptService` already uses for the
same defect class (see the
[startup telemetry follow-up](startup-telemetry-lock-scope-follow-up.md)).
`utils/databaseLockScope.mjs` and `config/database.mjs` are not edited.

Two adjacent changes, approved with the fix:

1. `schedulerExecutionReceiptService` arms its delayed flush timer the same way.
   Its only caller records after `withSessionAdvisoryLock` has returned, so it
   is not failing today; the guard removes the latent case.
2. `SchedulerService.resetState()`, which graceful shutdown calls, also calls
   `enrichmentRetryService.cancelScheduledProcessing()`, so a pending wake does
   not start a dispatch after shutdown begins.

## Why the wake is legitimately outside the lock

Wakes armed from HTTP routes or queue workers never held
`ENRICHMENT_RETRY_QUEUE`. Per-row claims (`claim_token`, `claim_until`,
`FOR UPDATE SKIP LOCKED`) and per-request quota reservations are the ownership
authority; the scheduler lock only keeps two replicas from sweeping at the same
minute. In-process overlap is excluded by `processingInProgress`. A wake is a
new, independent dispatch, not detached work of the lock holder, so the
closed-scope guard was catching an accidental context inheritance, not
protecting an ownership boundary.

The guard itself stays intact. Work genuinely detached from a lock callback
(a promise created inside the callback that resumes after it returned) still
fails with `database_lock_scope_closed`. Unit and PostgreSQL tests pin that
next to the new behaviour.

## Prerequisites and when no work is necessary

None. No setting, migration, route or schema changes. A wake that finds nothing
due does nothing; on a fresh install no hint is raised and no timer is created.

## Outcomes

| Outcome | Before | After |
| --- | --- | --- |
| Wake armed inside the lock scope, fires after it closed | Throws `database_lock_scope_closed`, no SQL, one ERROR on stdout, no `error_log` row | Runs one bounded dispatch outside any inherited scope |
| Wake armed outside any scope (HTTP, queue worker) | Runs | Unchanged |
| Wake armed inside a scope whose lease failed | Fails with the connection error | Runs: the wake no longer inherits the failed lease |
| Detached lock-holder work after the scope closed | Rejected | Unchanged: rejected |
| Cancelled wake (`cancelScheduledProcessing`, `resetState`, scheduler shutdown) | Timer cleared | Unchanged; also triggered by `SchedulerService.resetState()` |

## Admission scope and bounds

Unchanged. At most one timer per service, delay clamped to 1 s to 300 s, the
earliest due time wins, and hints raised during processing are applied once in
`finally` unless the wake epoch changed. Each wake runs one bounded dispatch
(`enrichmentRetryDispatch.mjs`). The wake uses plain pool clients for short
statements and holds no session-lock client, so it adds no hold-and-wait to the
[scheduler admission](scheduler-task-admission-design.md) invariant. It is not
counted by the scheduler gate and never was.

Behaviour that becomes real: continuations that have not run since 2026-09-30
now run, at most one dispatch per second while a backlog or a full waiting page
exists. Each chain ends when a page is short, a provider wait is reached, or
maintenance has no full batch. A steady set of waiting rows does not form a
self-sustaining 1 Hz loop: the cursor scan reads the head page, then the short
second page, and then waits for the provider hint or the minute cron. A unit and
an integration test bound the number of wakes for that shape.

## Crash, restart and shutdown

The timer is memory only and unref'd; it never keeps the process alive. A wake
lost to a crash or restart is replaced by the minute cron, which is the durable
trigger. Due times, cooldowns and claims are durable, so a repeated dispatch is
safe.

`SchedulerService.resetState()` now calls
`enrichmentRetryService.cancelScheduledProcessing()` after stopping the cron
tasks. `cancelScheduledProcessing()` is chosen over `resetState()` because it
clears the timer and advances `retryWakeEpoch`, so an in-flight pass neither
schedules a new hint nor re-arms from `finally`, while leaving
`processingInProgress` intact. `resetState()` would clear
`processingInProgress` during an active pass and allow an overlapping dispatch
to start. The service is not stopped: HTTP or queue work still draining during
shutdown can arm a new wake; that timer is unref'd and bounded by the 10 s forced
exit, and an interrupted claim is recovered through `claim_until`.

There is no import cycle: `scheduler.mjs` already imports
`schedulerOperationalTasks.mjs`, which imports `enrichmentRetryService.mjs`, and
nothing in the retry service's import graph imports the scheduler.

## Construction constraint

The resource captures the async context current at construction. The singleton
is created at module evaluation from the static import graph during bootstrap,
which is outside every request, task and lock scope. A service constructed
inside a scope would keep that scope (tests only today). The receipt services
carry the same documented constraint. The resource lives as long as the service;
`emitDestroy()` is not called from `cancelScheduledProcessing()` or
`resetState()`, which are used mid-life.

## Redaction

No new log fields. The `triggerProcessing()` and `schedulerOperationalTasks`
catch blocks are unchanged in this change.

## Options considered

| Option | Decision |
| --- | --- |
| (a) Neutral `AsyncResource` owned by the service | Chosen. Two small edits, same as the reviewed receipt-service precedent; drops every inherited store (lock scope, media-sync scope, Ollama task scopes) at once. |
| (b) `AsyncLocalStorage.exit` or a `detached()` helper exported from `databaseLockScope` | Rejected. Adds a general way out of the ownership guard to the most shared module, whose digest is pinned for ownership review; `exit()` is experimental and leaves other stores inherited. Revisit only if three or more services need it. |
| (c) Let closed scopes pass for work started after closure | Rejected. The guard cannot tell an independent wake from detached lock-holder work; any rule admitting one admits the other. |
| (d) Arm the timer after the runner returns (task returns a hint) | Rejected. Fixes only the cron path and changes the scheduler contract. |
| (e) Remove the scheduler lock from `enrichment-retry-queue` | Rejected. Loses cross-replica sweep exclusion; the defect returns with the next scoped caller. |
| (f) Drop timer wake-ups and rely on the minute cron | Rejected. Makes every continuation and provider-wait hint dead code. |

## Same pattern elsewhere

| Instance | Status |
| --- | --- |
| `enrichmentRetryWakeup.mjs` | Fixed here. |
| `schedulerExecutionReceiptService.mjs` delayed flush | Guarded here; latent only. |
| `queueStartupPerformanceReceiptService.mjs` | Already fixed with `AsyncResource`; the precedent. |
| Logger `error_log` persistence (`loggerShim.mjs`) | Fixed separately: the fixed INSERT runs in a neutral `AsyncResource` created at module evaluation, not in `setDb()`. See the [logger persistence lock-scope design](logger-persistence-lock-scope-design.md). |
| `imageEmbeddingRequestQueue.mjs` (`SimpleRateLimiter.drain`) and `utils/rateLimiter.mjs` | Deferred, latent and unobserved. The drain timer and `void this.run(item)` can run one caller's queued work in the async context of whichever caller triggered the drain. Whether any lock-scoped caller reaches them was not traced. No change without evidence. |
| `classificationPersistenceService.mjs` `setImmediate`, bootstrap and self-rearming timers | Not affected as traced. |
| `ragLogger.mjs` `insertErrorLog` | Not affected as traced: no caller runs in a lock scope. A refusal would leave a persisted `RAGLogger` warning. See the [error log writers follow-up](error-log-writers-lock-scope-follow-up.md). |
| `comparisonIncidentLedger.mjs` `warn` | Coupled by design: transactional with its ledger row on the lock session; must not be detached. Same follow-up. |

## Completion condition

Unit and PostgreSQL tests prove that a wake armed during a real lock-scoped
pass runs after the scope closes, that cancellation still works, that detached
lock-holder work is still rejected, and that a waiting page does not form a
1 Hz loop. In the field, after a separately authorized rebuild, a 24-hour soak
on the test instance shows zero `database_lock_scope_closed`, zero
`Error processing enrichment retry queue`, no stderr
`Classifarr log persistence unavailable` attributable to this path, and no more
than a few `Retry queue processing complete` lines per minute in steady state.

## Next deferred item

Bind the logger's fixed `error_log` INSERT to a neutral context so failures
raised in closed scopes reach the Logs UI. Done in the
[logger persistence lock-scope design](logger-persistence-lock-scope-design.md).
