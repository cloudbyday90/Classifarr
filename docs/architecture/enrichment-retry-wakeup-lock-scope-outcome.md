# Enrichment retry wake-up lock scope outcome

Enrichment retry wake-ups requested during the every-minute scheduled pass now
run after the pass releases its advisory lock. Before, each such wake inherited
the pass's closed `databaseLockScope` context and threw
`database_lock_scope_closed` before sending any SQL, so continuations ran one
bounded pass per minute. The service now arms its timer in a neutral
`AsyncResource` created at construction. The lock-scope guard is unchanged.
See the [design and tradeoffs](enrichment-retry-wakeup-lock-scope-design.md).

## What shipped

| File | Change |
| --- | --- |
| `server/src/services/enrichmentRetryService.mjs` | Constructor creates `wakeContext = new AsyncResource('EnrichmentRetryWakeup')` |
| `server/src/services/enrichmentRetryWakeup.mjs` | Creates the timer, and only the timer, inside `wakeContext.runInAsyncScope(...)`; clamp, coalescing, cancel and unref unchanged |
| `server/src/services/schedulerExecutionReceiptService.mjs` | Delayed flush timer armed in its own `AsyncResource('SchedulerExecutionReceipt')`; latent only, its caller records after the lock returns |
| `server/src/services/scheduler.mjs` | `resetState()` calls `enrichmentRetryService.cancelScheduledProcessing()` |
| `server/src/scripts/inventoryWriterCompatibility/ownershipReview.json` | Source digests for the two retry files refreshed after review; analysis digests unchanged, no SQL or ownership boundary changed, existing review reasons still accurate |

`utils/databaseLockScope.mjs`, `config/database.mjs` and `utils/logging/loggerShim.mjs`
are unchanged. No migration, route, client, setting, log field, lock key or cron
expression changed. The `triggerProcessing()` and `schedulerOperationalTasks`
catch blocks still log `error.message` and `stack`.

Shutdown uses `cancelScheduledProcessing()` rather than the retry service's
`resetState()`: it clears the timer and advances the wake epoch, so an in-flight
pass does not re-arm, without clearing `processingInProgress` and admitting an
overlapping dispatch. There is no import cycle; `scheduler.mjs` already reached
the retry service through `schedulerOperationalTasks.mjs`.

## Verification

Run on Windows with Node 24.18.1 on 2026-12-10. The repository pins 24.22.3, and
the engine warning is expected.

- Scratch reproduction (real `database.mjs` with pg-pool and a fake socket, real
  service, wake-up helper and `persistToDb`):
  - Before: case 1 (armed in the lock scope, fires after it closed) logged
    `database_lock_scope_closed` from `databaseLockScope.mjs:11` with
    `Timeout._onTimeout` in the stack, sent 0 statements, persisted no
    `error_log` row and printed the stderr fallback line. Both coalescing cases
    (a poisoned timer absorbing a clean request; a clean timer replaced by a
    poisoned one) failed the same way.
  - After: case 1 runs with no error and 20 statements; both coalescing cases
    run with no error; case 4 (armed outside any scope) is unchanged; case 6
    still shows detached lock work rejected and cancellation effective.
  - Case 3 (scope open, lease lost before the timer fires) changed: the wake no
    longer inherits the failed lease and succeeds. The spec expected it to be
    unchanged; the new result is the intended one for an independent dispatch.
  - One stderr fallback line remains in the after run. It comes from case 1's
    now-working wake still running when the script ends that case's pool
    (`Cannot use a pool after calling end on the pool`), a harness timing
    artifact, not a lock-scope failure.
- New unit suite `enrichmentRetryWakeupContext.test.mjs` (6 tests, real timers):
  a wake armed from `finally` inside a real lock scope runs after it closes and
  repeats the pass's statements, while a promise detached inside the scope is
  still rejected; the timer is created with no caller store and the caller keeps
  its own; a direct arm (queue-worker shape) works; cancel and reset still clear
  a scoped wake and the context is reusable; a page of 60 waiting rows produces
  exactly one 1 s wake and then a wait longer than 60 s, not a 1 Hz loop; a
  service constructed inside a scope keeps it (construction constraint).
- `schedulerExecutionReceipt.test.mjs` gained a real-timer test: a receipt
  recorded inside a lock scope flushes after it closes, the timer sees no
  caller store, and detached work is still refused. `scheduler.test.mjs` gained
  a test that `resetState()` cancels a pending wake, advances the epoch and
  leaves `processingInProgress` intact.
- All of the above except the construction-constraint test fail with the
  runtime files reverted to `HEAD` (8 failures across the three suites); the
  constraint test only applies once the service owns a context.
- Focused unit suites (enrichment retry, wake-up context, batch plans, scheduler
  family, receipt, database ownership, startup receipt lifecycle, failure cause,
  ownership gate, runtime lifecycle): 33 suites, 533 tests passed.
- PostgreSQL integration in a disposable Testcontainers database, new suite
  `enrichment-retry-wakeup-lock-scope` (3 tests) with the real wrapper:
  - 51 due OMDb rows, one pass through
    `withSessionAdvisoryLock(ENRICHMENT_RETRY_QUEUE, triggerProcessing)`: 50
    complete inside the lock, the 51st completes from the wake without another
    call; no ERROR; the advisory lock is released and every pool client is idle.
    With the runtime files reverted it fails: the wake logs
    `Error processing enrichment retry queue` with `database_lock_scope_closed`.
  - 60 waiting web-search rows: exactly two dispatches in 5 s (the scheduled
    pass and one wake), then a wait longer than 60 s; rows unchanged. Fails
    unfixed with the same error.
  - A statement issued through `db.query` from a promise detached inside the
    lock callback rejects with `database_lock_scope_closed` and changes nothing.
  - Passed in two additional runs.
- Integration suites `enrichment-retry-*` (scheduling, maintenance, ownership,
  wake-up), `legacy-enrichment-retry-recovery`, `cache-aware-retry-dispatch`,
  `credential-scoped-retry-wait`, `omdb-preclaim-admission`,
  `omdb-shared-pacing`, `provider-recovery-probes`,
  `provider-credential-recovery`, `scheduler-lifecycle`,
  `scheduler-pool-admission` and `native-intent-reconciliation-scheduler`:
  14 suites, 191 tests passed.
- Ownership review gate (`--check-ownership`): failed on the two changed
  source digests as expected, passed after the reviewed refresh.
- `npm --prefix server run test:unit`: 1,961 of 1,965 suites and 65,359 of
  65,421 tests passed, with one existing skip. The 61 failures are
  environmental: three suites (60 tests) need `openssl` on `PATH` and passed
  when rerun with OpenSSL added, and one `node24SecurityRuntime` test checks
  the pinned Node 24.22.3 runtime.
- `npm --prefix server run lint` (one existing warning in an unchanged file),
  `npm --prefix server run typecheck`, `npx knip` (default, and
  `--production --dependencies`) and `npm run lint:docs`: passed.

## Limitations

The 24-hour soak in the design's completion condition has not run; it needs a
separately authorized test-instance rebuild. Wakes now do real work, so expect
more `Retry queue processing complete` info lines while a backlog or a full
waiting page exists. The retry service is not stopped at shutdown: HTTP or queue
work still draining can arm a new unref'd wake, bounded by the 10 s forced exit.
Log calls made in a closed or failed lock scope lost their `error_log` row and
left only the rate-limited stderr fallback line; the
[logger persistence lock-scope outcome](logger-persistence-lock-scope-outcome.md)
fixes that separately. The rate limiters in
`imageEmbeddingRequestQueue.mjs` and `utils/rateLimiter.mjs` can still run one
caller's queued work in another caller's async context; no scoped caller has
been traced to them and nothing has been observed.

## Next recommendation

Run the 24-hour soak and record zero `database_lock_scope_closed` and zero
`Error processing enrichment retry queue`. The logger's fixed `error_log` INSERT
now runs in a neutral context created at module evaluation of `loggerShim.mjs`,
not in `setDb()` as first suggested here; see the
[logger persistence lock-scope design](logger-persistence-lock-scope-design.md).
Leave the two rate limiters documented until evidence shows a scoped caller.
