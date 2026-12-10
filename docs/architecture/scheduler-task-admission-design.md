# Scheduler task admission

## Decision

At second 0 of every minute eight to ten scheduled tasks start within a few
milliseconds; on every fifth minute about fifteen start. Twelve of them take a
PostgreSQL session advisory lock through `withSessionAdvisoryLock`, which keeps
one pooled client checked out for the whole task. Their statements then go
through module-level `db.query` or `db.withTransaction`, which take a second
client from the same fifteen-client pool. Three paths nest a second session
lock and need a third client. When the held clients reach the pool size,
every holder waits for a client that only another waiter can release. Nothing
progresses until pg-pool's acquisition timeout. `database.mjs` tries three
times (5 s + 250 ms + 5 s + 500 ms + 5 s = 15.75 s), so every waiter fails
together about 16 s after the boundary. That is hold-and-wait.

Production records on 2026-12-04 and 2026-12-06 show this event from three
callers: `Failed scheduled task: reclassification-move-recovery` with the raw
pg-pool text `timeout exceeded when trying to connect`, a native-intent
`lifecycle_eligibility` failure (already moved off the boundary), and the queue
worker's `Failed to dequeue task`. The queue worker and web requests hold
nothing; they starve because scheduler tasks own the pool.

Bound how many scheduled task bodies run at once in a process:

1. A pure module, `schedulerTaskAdmission.mjs`, provides strict FIFO admission
   with a fixed slot count and a bounded wait. It has no database import,
   persistence or retry.
2. `schedulerTaskExecutionRunner.mjs` acquires a slot after the in-process name
   guard and before the task's advisory lock, its `Starting scheduled task`
   log and its duration clock. It releases the slot in `finally`.
3. `SchedulerService` builds one gate in its constructor, sized from
   `db.pool.options.max`, and logs the slot count once per `init()`.
4. The runner's failure log replaces raw `error.message` with a fixed
   `failureCauseId` and an optional fixed `taskFailureCode`, and stops
   persisting the logger call-site stack.

Every cron fire and every delayed initial run passes through the runner, so the
gate needs no per-task declaration and a new task cannot bypass it. No lock
key, cron expression, handler, pool setting, timeout or retry changes.

## Slots and wait bound

```text
slots = clamp(floor((poolMax - 3) / 3), 1, 4)
```

Three clients per task cover two nested session locks and one working client.
Three reserved clients cover web requests, the queue worker and log
persistence. A missing or non-finite pool size resolves to 4.

| Pool max | Slots | Scheduler-held lock clients at most |
| --- | --- | --- |
| 15 (default) | 4 | 8 |
| 12 | 3 | 6 |
| 9 | 2 | 4 |
| 8 or fewer | 1 | 2 |

A waiter gets at most 15 s (`SCHEDULER_TASK_ADMISSION_MAX_WAIT_MS`), below the
shortest scheduler period of 30 s. The values are code constants. There is no
environment variable; `POSTGRES_POOL_MAX` already drives the slot count.

## Prerequisites and when no work is necessary

Nothing new runs. The gate adds no query, connection, persistence or recurring
timer. A waiter owns one unref'd timer only while queued. On a fresh install or
any minute with four or fewer tasks due, every task is admitted immediately and
behaves exactly as before.

## Outcomes

| Outcome | Meaning | Behavior |
| --- | --- | --- |
| Admitted | A slot was free, or handed over in FIFO order | The task runs unchanged. `startedAt`, logs, lock and receipt follow admission. |
| Deferred (transient) | `scheduler_admission_wait_expired`: no slot within 15 s | The task did not start: no lock, statement or side effect. One persisted WARN, deduplicated over five minutes, with `taskName`, `reasonId`, `waitedMs` and `slots`. No receipt. The next cron tick is the retry. |
| Stopped (cancelled) | `scheduler_admission_stopped`: `resetState()` drained the queue | The task did not start. Debug log only, no receipt. |
| Unknown | None | `acquire()` resolves and never rejects. |

A deferred one-shot initial run starts at its next cron tick. For daily tasks
that equals today's behavior when an initial run fails.

## Admission scope and bounds

The scope is the process. Each replica has its own pool and its own gate,
which is the correct scope because the pool is per process. Cross-process
ownership is still decided by each task's advisory lock, which is taken after
admission with unchanged try-lock semantics and the unchanged
`advisory_lock_held` outcome.

| Bound | Value |
| --- | --- |
| Concurrent task bodies | `slots` (4 at defaults) |
| Wait | 15 s, then skip the tick |
| Attempts | One per tick; the gate never retries |
| Cooldown | None; each task's durable due times and cooldowns are unchanged |
| Response size | Not applicable; no route or payload |

The ordering is strict FIFO. `release()` hands a freed slot to the oldest
waiter synchronously, so a later arrival cannot overtake. `release()` is
idempotent.

Long tasks use the same single lane. Multi-scale context (up to 150 s),
library-sync (62 s or more), source-pair (30 s) and representative refresh
(36 s) each occupy a slot. Three of the four are mutually exclusive through the
inventory discovery lock, so the realistic worst case is two or three busy
slots and a queue of a few seconds. The deferral WARN and `snapshot()` counters
measure it; a reserved short-task lane is deferred until evidence requires it.

## Pool-safety invariant

Session-lock clients held by scheduled tasks never exceed `2 x slots`, 8 of 15
at defaults. At least seven clients are always idle or running a statement
that will finish, so scheduler waiters cannot own the whole pool.

The invariant depends on a nesting depth of at most two session locks per
scheduled task. That depth is audited, not enforced. A unit test pins the
three known nested paths:

| Path | Outer lock | Inner lock |
| --- | --- | --- |
| `gap-analysis` | scheduler lock 2001 | metadata refill owner 2023 |
| Automatic evaluation with discovery admission (`evidence-gap-audit`, `purpose-evaluation`, `automatic-source-pair-evaluation`) | evaluation lock | `INVENTORY_DISCOVERY_LOCK` |
| `reclassification-batch-coordinator` with a claimed item | 2022 | 2021 |

If a third level is added, that test fails and
`SCHEDULER_TASK_ADMISSION_CLIENTS_PER_TASK` must be revisited.

## Crash, restart and shutdown

The gate holds no durable state and is rebuilt empty at start-up. A crash
loses only queued, not-yet-started ticks. `resetState()` already stops
workers, cron tasks and initial timers; the runner's `reset()` now also drains
the gate with `scheduler_admission_stopped`, so no queued task starts after
shutdown began. Running tasks keep their slots until they release; each
worker's own `stop()` owns task cancellation. Nothing new is awaited during
shutdown.

## Ownership fencing and evidence to retry

Advisory locks, lock keys and task transaction locks are unchanged. A deferred
or stopped task never started, so repeating it is always safe. Skipping a tick
was already a normal outcome (cron overlap, lock held elsewhere). The in-process
name guard and node-cron `noOverlap` behave as before; a waiting task counts as
running for both, so a delayed initial run for the same name still records
`in_process_overlap`.

## Failure log

The runner's catch logs:

```text
Failed scheduled task: <name> { failureCauseId, taskFailureCode?, ...bounded readers }
```

- `failureCauseId` comes from `databaseFailureCause.mjs`, the classifier
  formerly private to native-intent reconciliation. It maps fixed SQLSTATE and
  network codes, exact pg-pool and pg messages, Classifarr's own fixed
  `database_lock_scope_closed` and `database_connection_lost` messages, and
  built-in error types to a frozen allowlist; anything else is `unclassified`.
  The native-intent module keeps its exports and IDs by delegating to it.
  (`database_connection_lost`, which `databaseClientLease.mjs` substitutes when
  a client emits a non-Error, maps to `database_connection` since the RAG
  logger cause-ID follow-up; before that it was `unclassified`.)
- `taskFailureCode` is the top-level `error.message` only when it is a code
  matching `/^[a-z][a-z0-9_]{2,79}$/`, optionally followed by one `:` and a
  reason matching `/^[a-z][a-z0-9_]{1,39}$/`. That keeps fixed codes
  such as `automatic_destination_evaluation_unavailable`, and the source-pair
  task's `automatic_source_pair_evaluation_unavailable:<reason>` with its fixed
  reason suffix, while free text never matches. It is read defensively.
- The description-refresh, representative-refresh and source-pair readers
  still add their bounded fields.
- `{ persistStack: false }`: the stored stack was the logger call site and
  misled triage.

The level stays ERROR. With admission in place, an acquisition timeout inside a
scheduled task is again unexpected.

## Redaction

New log fields are fixed IDs, counts and durations. Task names are code
constants and were already logged. No error text, SQL, stack or arbitrary error
property is logged by the runner. `snapshot()` returns numbers only.

## Tradeoffs

| Option | Benefit | Cost and decision |
| --- | --- | --- |
| Runner-level admission (chosen) | Restores a real bound without touching lock semantics, task code, SQL or `database.mjs`; waits happen before task deadlines start | Depends on audited nesting depth; long tasks occupy a slot; non-scheduler lock holders are not gated |
| Run statements on the lock session | Removes hold-and-wait at the root | Explicit threading through about 13 tasks is a cross-cutting refactor; implicit routing through `AsyncLocalStorage` changes semantics for every lock holder. Deferred, one heavy task at a time. |
| Stagger or jitter boundaries | Cheap | No guarantee: long tasks and initial runs still overlap, and every new task needs a free offset. Not needed with the gate. |
| Separate pool for session locks | Lock holders stop consuming query clients | Adds connections, recreates hold-and-wait for nested locks, needs its own lease and shutdown handling. Rejected. |
| Gate inside `withSessionAdvisoryLock` | Also covers HTTP and worker lock holders | Turns a prompt try-lock into a queue, needs a re-entrancy rule, edits the most central file. Fallback if stalls appear off the cron boundary. |
| Raise pool size, timeouts or retries | Trivial | Moves the cliff; the wait graph can still close. Rejected. |

## Completion condition

A 48-hour soak on the test instance, after a separately authorized rebuild,
shows zero `Transient database connection failure - retrying acquisition`,
zero `timeout exceeded when trying to connect`, no `[SLOW QUERY]` line with
`poolWait` above 2,000 ms on a `:00` or `:05` boundary, zero
`Failed to dequeue task`, and a recorded count of
`scheduler_admission_wait_expired` (expected zero).

## Scheduled task inventory at the burst

Second 0 of every five-minute boundary: `gap-analysis` (2001, nested 2023),
`retry-queue` (2003), `held-out-semantic-study-lifecycle-reaudit` (2016),
`reclassification-move-recovery` (inner 2021), `library-watchdog`,
`library-observation-history`, `event-loop-delay-observation`,
`queue-metadata-recovery` (random delay up to 5 s).

Second 0 of every minute: `enrichment-retry-queue` (2004),
`policy-profile-refresh-outbox` (2011), `automatic-destination-evaluation`,
`evidence-gap-audit` and `purpose-evaluation` (own lock, nested discovery
lock), `automatic-source-pair-evaluation` (readiness slot, own lock, nested
discovery lock), `inventory-description-refresh` (cache lock when due),
`discord-deferred-delivery`, `manual-routing-check` (2028 when due, random
delay up to 5 s), `reclassification-batch-coordinator` (seconds 0 and 30;
2022, nested 2021 when claimed).

Daily tasks join one burst each (library-sync four times a day). The gate
applies to all of them regardless of what they hold.

## Next deferred item

Move the heaviest holders' statements onto their lock session, one task at a
time, starting with `gap-analysis` and the evaluation workers. Non-scheduler
session-lock holders (manual reclassification, manual routing check, media
identity review, embedding probe, backfill helpers, post-upgrade tasks, queue
maintenance) are not gated; no boundary-aligned evidence implicates them.
Tasks that swallow their own failures still report `completed`.
