# Scheduler task admission outcome

Scheduled task bodies now start through a process-local FIFO admission gate.
At the default pool of 15 clients, at most four task bodies run at once, so
scheduler tasks hold at most eight session-lock clients. Others wait up to
15 s and then skip the tick with one persisted, deduplicated WARN
(`scheduler_admission_wait_expired`). The runner's failure log carries a fixed
`failureCauseId` and an optional fixed `taskFailureCode` instead of raw
`error.message`, and no longer persists the logger call-site stack. See the
[design and tradeoffs](scheduler-task-admission-design.md).

## What shipped

| File | Change |
| --- | --- |
| `server/src/services/schedulerTaskAdmission.mjs` | New pure gate: slot derivation, strict FIFO with synchronous handoff, unref'd per-waiter timer, idempotent release, `reset()` drains waiters as stopped, numeric `snapshot()` |
| `server/src/services/schedulerTaskExecutionRunner.mjs` | Optional `admission`; slot acquired after the name guard and before `startedAt`, the start log and the lock; released in `finally`; `reset()` drains the gate; `getAdmissionSnapshot()`; bounded failure log |
| `server/src/services/scheduler.mjs` | Builds the gate from `db.pool.options.max`; logs `Scheduler task admission configured` with `slots` and `maxWaitMs` once per `init()` |
| `server/src/services/databaseFailureCause.mjs` | Neutral classifier moved from native-intent reconciliation. Later, the lease's `database_connection_lost` message was mapped to `database_connection` ([follow-up 1 outcome](error-log-writers-lock-scope-follow-up.md#follow-up-1-outcome-fixed-cause-id-on-the-fallback-warnings)) |
| `server/src/services/nativeIntentReconciliationFailureCause.mjs` | Same exports and IDs, delegating to the neutral module |

No migration, schema, receipt outcome, route, client, environment variable,
pool setting, timeout, retry, lock key, cron expression or handler changed.
`server/src/config/database.mjs` is unchanged.

The runner log no longer has an `error` field. Fixed codes that tasks throw on
purpose, such as `inventory_representative_refresh_unavailable`, appear as
`taskFailureCode`. The source-pair registration throws
`automatic_source_pair_evaluation_unavailable:<reason>`, where the reason is
one of three fixed values. The pattern accepts one lowercase `:reason` suffix,
so that message also appears as `taskFailureCode`, next to the existing
`failure.stage`. The spec's original pattern had no suffix and would have
dropped the reason; review widened it.

## Verification

Run on Windows with Node 24.18.1 on 2026-12-09. The repository pins 24.22.3,
and the engine warning is expected.

- Scratch reproduction before the change (real `database.mjs`, real pg-pool,
  fake socket, 200 ms acquisition timeout): 13 holders succeed; 14 holders
  succeed with one retry warning; 13 plus one nested holder lose two tasks
  with 29 retry warnings; 15 holders, 16 holders, and 14 plus one nested each
  fail every task, including the dequeue- and HTTP-shaped queries, at 647 to
  698 ms with `timeout exceeded when trying to connect`. Rerun after the change
  with the same results, as expected, because `database.mjs` is unchanged.
- Scratch reproduction after the change, through the real runner and gate (4
  slots from pool max 15): 15, 16, 18 (2 nested), 20 (2 nested) and 24 (4
  nested) holders plus two plain queries. Every task succeeded with zero retry
  warnings, zero deferrals and zero pool waiters. Plain queries took at most
  22 ms. Peak checked-out clients were 8, 8, 10, 10 and 12. Maximum admission
  wait was 239 to 419 ms.
- Focused unit suites (admission, runner and receipt, scheduler, scheduler
  start-up and service, failure cause, native-intent, nesting depth, manual
  routing background, description and representative refresh failure, batch
  coordinator): 49 suites, 533 tests passed.
- PostgreSQL integration in a disposable Testcontainers database:
  `scheduler-pool-admission` (4 tests) plus `scheduler-lifecycle`,
  `native-intent-reconciliation-scheduler`, `automatic-source-pair-evaluation`,
  `description-refresh-attribution`, `representative-refresh-attribution`,
  `inventory-refresh-readiness-diagnostics`,
  `reclassification-batch-coordinator` and `evidence-gap-audit`: 9 suites,
  89 tests passed. The new suite passed in two additional runs.
  - Without the gate (pool 6, 8 lock holders, one nested): at least one
    task fails with `database_pool_acquire_timeout`, retry warnings are logged,
    plain queries fail or wait at least one acquisition timeout, and afterwards
    no test advisory key is held and every pool client is idle.
  - With the gate (1 slot): all eight tasks plus a real
    `ReclassificationService.recoverDue()` (lock 2021, empty journal, returns
    `idle`) complete in FIFO order, with zero retry warnings, zero failures,
    plain queries under 300 ms, at most 2 pool waiters, and every advisory lock
    released.
  - Production-sized (pool 15, 20 tasks, two nested, 4 slots): all complete,
    zero retry warnings, at most 12 clients checked out.
  - Wait expiry (200 ms bound): the deferred task took no lock and ran no
    statement, logged the fixed WARN, and ran normally on the next invocation.
- `npm --prefix server run test:unit`: 1,960 of 1,964 suites and 65,340 of
  65,402 tests passed, with one existing skip. The 61 failures are
  environmental: three suites (60 tests) need `openssl` on `PATH` and passed
  when rerun with OpenSSL added, and `node24SecurityRuntime` checks the pinned
  Node 24.22.3 runtime.
- `npm --prefix server run lint`, `npm --prefix server run typecheck`,
  `npx knip` (default, and `--production --dependencies`) and
  `npm run lint:docs`: passed.

## Limitations

The 48-hour soak in the design's completion condition has not run; it needs a
separately authorized test-instance rebuild. Production stdout for the
original incidents was never available, so attribution rests on matching
signatures and timing. The two-lock nesting depth is pinned by a test, not
enforced at runtime. Non-scheduler session-lock holders are not gated. Tasks
that catch their own failures still log raw `error.message` themselves and
report `completed`. The acquisition retry warning in `database.mjs` still
carries driver text.

## Next recommendation

Run the 48-hour soak and record the `scheduler_admission_wait_expired` count.
Then move the heaviest holders' statements onto their lock session, one task at
a time, starting with `gap-analysis` and the evaluation workers.
