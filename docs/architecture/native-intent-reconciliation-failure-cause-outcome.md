# Native-intent reconciliation failure cause outcome

A reconciliation pass that cannot get a pooled PostgreSQL connection is now
recorded as `transient_database`, with a fixed `failureCauseId` such as
`database_pool_acquire_timeout` in the log and bug report. Previously it was an
`unexpected_execution_failure` with no cause. When the stage precedes every
reconciliation write, the record is a persisted WARN. All other failures stay
ERROR. The pass runs at minutes 3, 13, 23, 33, 43 and 53, outside the shared
five-minute task burst. The status page's next-attempt time follows the same
offset. See the [design and tradeoffs](native-intent-reconciliation-failure-cause-design.md).

The regression test also exposed a defect present since the control plane was
introduced. Every write to the reconciliation control was rejected by the
table's CHECK constraints, because absent timestamps were normalized to the
Unix epoch. Classified system failures were never counted, the circuit could
not open, and the UI emergency stop failed. The control contract now keeps
absent timestamps `NULL`. The code allowlists are unchanged.

No ledger column, migration, route, status contract or client change shipped.
`database.mjs`, pool size, timeouts and retries are unchanged.

## Verification

Run on Windows with Node 24.18.1. The repository pins 24.22.3, and the engine
warning is expected.

Before the change, the scratch reproduction matched the production record
field for field for 13 exception types at the restore-gate read, including
both codeless pg-pool timeouts. Against real pg-pool with an exhausted pool,
acquisition failed after three attempts in 1,405 ms at a 200 ms timeout. At
production defaults the same arithmetic gives 15,750 ms.

The new tests failed first for the expected reasons: missing exports and
module, missing `causeId`, the old cron, epoch control timestamps and
constraint violations. A transition script reported a violated constraint for
every persisted control transition before the fix and none after it:
emergency stop, resume, first failure, recovery claim and completion,
administrator reset and failure clearing. With the one-line fix temporarily
removed, the PostgreSQL tests reproduced the defect. The failed run logged
`control failure recording failed`, and the emergency stop violated
`circuit_shape_chk`. With the fix restored, both passed.

After the change:

- Focused suites (failure cause, attribution, execution, service, lifecycle,
  control contract and service, status, schedule, scheduler): 10 suites, 187
  tests passed.
- `npm --prefix server run test:unit`: 1,957 of 1,961 suites and 65,182 of
  65,244 tests passed, with one existing skip. The 61 failures are
  environmental. Three suites (60 tests) need `openssl` on `PATH` and passed
  when rerun with OpenSSL added. The remaining test,
  `node24SecurityRuntime` DNS NUL rejection, imports only Node built-ins. It
  checks the pinned Node 24.22.3 runtime, and the local Node is 24.18.1.
- PostgreSQL integration, `native-intent-reconciliation` pattern: 3 suites, 5
  tests passed in a disposable Testcontainers database. The pool-exhaustion
  test uses the real database wrapper with three clients, holds the other two
  in open transactions during the gate read, and checks the full outcome: a
  WARN with `database_pool_acquire_timeout`, one failed run header with zero
  outcomes, no intent, state or hold rows, and a closed control with one
  counted failure. It also checks that advisory lock `2008` is released. The
  next run applies the fixture policy and clears the count.
- `npm --prefix server run typecheck`, `npm --prefix server run lint` and
  `npm run lint:docs`: passed.
- Scratch reproduction re-run: the codeless pool timeout logs WARN with
  `transient_database` and `database_pool_acquire_timeout`. The real-pool run
  shows the same payload. `57014`, `42501`, `Query read timeout`, the lock-scope
  sentinel and `TypeError` stay ERROR and `unexpected_execution_failure`, each
  with its cause ID. The script's leak check flags the lock-scope case only
  because its sentinel message is identical to its fixed cause ID.

## Limitations

Production stdout for the original incident was never obtained. The
attribution to pool exhaustion rests on the matching signature, timing and the
local test instance. Exact-message matching depends on pg-pool and pg wording;
the driver-drift test guards it. The constraints rejected every affected write,
so no stored control row holds epoch values and no cleanup is needed. The
repeated-failure notification is unchanged.

## Next recommendation

The scheduler-wide admission below is now addressed by
[scheduler task admission](scheduler-task-admission-design.md), which also
moved this classifier into the neutral `databaseFailureCause.mjs`.

Design scheduler-wide admission for lock-holding tasks. Each such task keeps
one pooled client for its session lock and takes a second from the same pool,
while about twenty tasks start in the same millisecond. Options include
bounded admission of lock-holding tasks or running a task's reads on its lock
session. Do not raise `POSTGRES_POOL_MAX`, timeouts or retry counts instead.
With the circuit now able to count, review the 15-minute failure window
against the 10-minute cadence: three consecutive scheduled failures can never
fall inside one window.
