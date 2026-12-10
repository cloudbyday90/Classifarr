# Native-intent reconciliation failure cause

## Decision

A scheduled reconciliation pass logged `Native intent reconciliation failed`
at stage `lifecycle_eligibility` with category `unexpected_execution_failure`
and no system category. The single restore-gate `SELECT` could not obtain a
pooled PostgreSQL connection. About twenty scheduled tasks started in the same
instant and occupied the fifteen-client pool. `database.query` tried three
times, waiting 5 s per attempt with 250 ms and 500 ms backoff, for about
15.75 s in total. pg-pool then raised
`timeout exceeded when trying to connect`. That error has no `code`, and the
reconciliation classifier recognizes only allowlisted codes. The failure was
correctly staged but carried no cause.

Make the failure diagnosable and correctly categorized without exposing error
text:

1. A pure module, `nativeIntentReconciliationFailureCause.mjs`, maps a caught
   exception to exactly one ID from a frozen allowlist. It checks a fixed
   SQLSTATE and network-code map first. It then compares the message for exact
   equality with known driver constants and recognizes built-in JavaScript
   error types. Anything else is `unclassified`. Properties are read
   defensively on the top-level error only. `cause` is never traversed.
2. The stage wrapper stores that ID in a new own field. The attribution
   re-normalizes it as `causeId`. The failed-run log and the post-apply state
   write log add `failureCauseId`. The bug report's additional data is the log
   metadata, so the cause reaches the operator without a UI change.
3. When the copied fields carry no recognized system category, the stage
   wrapper sets `failureCategory = 'transient_database'` for connection
   acquisition and availability causes:
   `database_pool_acquire_timeout`, `database_connect_timeout`,
   `database_connection_terminated`, `database_shutdown`,
   `database_capacity` and `database_connection`. The control contract already
   honors an explicit system category, so the log, the result and the circuit
   agree. The contract's code allowlist does not change.
4. A failure whose category is `transient_database` and whose stage precedes
   every reconciliation write (`control_eligibility`, `lifecycle_eligibility`,
   `candidate_input_load`) is logged at WARN instead of ERROR. WARN entries are
   still persisted. Every other failure keeps ERROR. The repeated-failure
   notification counts failed ledger runs, not log rows, so it is unchanged.
5. The schedule moves from `*/10 * * * *` to `3,13,23,33,43,53 * * * *`. The
   cadence stays ten minutes, and no `*/5` task shares the start minute.
   `getNextNativeIntentReconciliationAttemptAt` returns the next
   `3 min + k x 10 min` instant, so the status page's next-attempt time stays
   truthful.

No ledger column, migration, route, status contract or client change is made.
Operators see the cause in Logs and the bug report only.

## Control persistence defect found during implementation

The PostgreSQL regression test for item 3 showed that the reconciliation
control could not persist any transition. `normalizeTimestamp` in
`nativeIntentReconciliationControlContract.mjs` evaluated `new Date(null)`,
which is the Unix epoch. `normalizeControl` therefore turned every `NULL`
control timestamp into `1970-01-01T00:00:00.000Z`. Each transition that spreads
the normalized control wrote those values back. The table's shape constraints
reject them (SQLSTATE `23514`):

| Transition | Violated constraint |
| --- | --- |
| First system failure, successful evaluation clearing a count | `disabled_shape_chk` (and `circuit_shape_chk` when clearing) |
| Emergency stop, resume | `circuit_shape_chk` |
| Recovery probe claim and completion, administrator reset | `disabled_shape_chk` |

Production impact before this change:

- A classified system failure (for example `ECONNREFUSED`, `08006`, `55P03` or
  `42P01`) was never recorded. The service logged
  `Native intent reconciliation control failure recording failed` at ERROR,
  and the circuit could never count failures or open.
- The UI emergency stop failed with the same database error, so operators
  could not pause automatic reconciliation.
- The status endpoint reported epoch values for absent control timestamps.

Without a fix, promoting acquisition causes to `transient_database` would have
added that ERROR to every pool-timeout incident. `normalizeTimestamp` now
returns `null` for `null`, `undefined` and the empty string. Dates, valid
strings and numbers normalize as before, and invalid input still returns
`null`. The code allowlists do not change. Every caller passes a real
timestamp or the injected clock. The two window helpers treat a missing
timestamp and the epoch identically, so no caller relied on the epoch.

## Prerequisites and when no work is necessary

Nothing new runs. Fresh installs, disabled automation and healthy runs behave
as before. The classifier runs only inside the existing catch path of a stage
that already failed. It adds no query, connection or timer.

## Outcomes

| Outcome | Cause IDs | Category | Behavior |
| --- | --- | --- | --- |
| Transient | `database_pool_acquire_timeout`, `database_connect_timeout`, `database_connection_terminated`, `database_connection`, `database_shutdown`, `database_capacity`, plus `database_lock_unavailable` and `database_conflict` through the existing code allowlist | `transient_database` | One failed run header. The control counts one system failure, and the next scheduled pass retries. |
| Permanent | `database_schema` (existing `schema_incompatible`), `database_permission` | `schema_incompatible` or `unexpected_execution_failure` | Schema keeps its administrator-reset rule. Permission stays unknown to the circuit but is now named. |
| Cancelled | `database_query_cancelled`, `database_query_read_timeout`, `database_lock_scope_closed` | `unexpected_execution_failure` | Not promoted. A cancellation or a closed lock scope is not evidence of a healthy retry. |
| Unknown | `internal_type_error`, `internal_range_error`, `internal_reference_error`, `unclassified` | `unexpected_execution_failure` | Unchanged. Unknown failures never open the circuit. |

An error that never passed through a stage wrapper yields `unclassified`.

Later change: the classifier also maps Classifarr's own
`database_connection_lost` message, which `databaseClientLease.mjs`
substitutes when a pg client emits a non-Error, to `database_connection`.
Such a loss at a reconciliation stage is therefore promoted to
`transient_database` like the other connection losses; before, it was
`unclassified`. See the
[follow-up 1 outcome](error-log-writers-lock-scope-follow-up.md#follow-up-1-outcome-fixed-cause-id-on-the-fallback-warnings).

## Admission scope and resource bounds

Scope is the installation, which advisory lock `2008` and node-cron
`noOverlap` serialize. There is no new concurrency, attempt, timeout, retry
loop or response. The existing three-attempt acquisition in `database.mjs` and
the twenty-second execution budget stay as they are. `POSTGRES_POOL_MAX`,
connection timeouts and retry counts stay as they are. `database.mjs` is not
modified.

## Crash, restart and configuration

No new durable state exists. A restart loses nothing: the cause lives only in
the process's log record for that pass. No configuration revision or ownership
fence is involved. Correlation remains the ledger `run_key`.

## Evidence to retry

Every promoted cause happens before any reconciliation write. Control,
lifecycle and candidate reads either complete or throw before discovery. A
conversion runs in its own transaction, and post-apply state failures keep the
committed status. Repeating the next scheduled read is therefore safe. The
change adds no retry; the existing schedule supplies the next attempt.

## Redaction

Error text is used only as an exact-equality lookup key against fixed driver
constants and is never emitted. The result, log metadata, ledger and
notifications carry only IDs from frozen sets and `rawPayloadExposed: false`.
The wrapper still drops message, stack, `cause`, SQL, host and arbitrary
properties.

## Tradeoffs

| Option | Benefit | Cost |
| --- | --- | --- |
| Bounded cause ID plus targeted promotion (chosen) | Names the condition and fixes the category without changing the circuit contract for other callers | Exact message matching depends on driver wording |
| Cause ID only | Smallest change | The log still calls a routine, self-healing condition unexpected |
| Extend the control contract code allowlist | One place for codes | Changes circuit behavior for every classifier caller and still misses codeless errors |
| Substring or regex message matching | Survives small wording changes | Can match arbitrary text in a hostile or unrelated message |

pg-pool and pg raise codeless errors, so a message key is unavoidable. A
driver-drift test builds a real `pg.Pool` with a fake client, exhausts it and
asserts the result is still `database_pool_acquire_timeout`. A wording change
in a future driver fails that test instead of silently reverting the
category.

Scheduling at minute 3 removes reconciliation from the five-minute burst. It
does not fix the pool stall for the other tasks.

## Completion condition

A codeless pool-acquisition timeout at `lifecycle_eligibility` produces one
failed run header with `reconciliation_lifecycle_eligibility_failed` and no
policy, intent, state or hold writes. The log is a WARN with
`failureCategory: transient_database`, `systemFailureCategory:
transient_database` and `failureCauseId: database_pool_acquire_timeout`. The
control row stays `closed` with one counted failure. The next healthy pass
succeeds and clears the count. The advisory lock is released after the failed
run.

## Verification plan

Unit tests cover each mapped code and driver message, near-miss messages,
hostile inputs, the normalizer, promotion and non-promotion, attribution
redaction, the throwing lifecycle stage, the full failed-run path with WARN
and ERROR levels, the fail-closed gate row shapes, the explicit-category
contract case and the offset schedule helper. Control tests check null
timestamp normalization and every persisted transition against a mirror of the
table's CHECK constraints. PostgreSQL integration tests use the real database
wrapper with a small pool. One holds the remaining clients during the gate read
and verifies the failed run, the counted failure and the recovery. Another
persists an emergency stop and resume.

## Next deferred item

Scheduler-wide pool hold-and-wait: lock-holding tasks acquire a second client
from the same pool while about twenty tasks start in the same millisecond.
That needs its own design, such as bounded admission of lock-holding tasks or
running a task's reads on its lock session. Do not address it by raising
`POSTGRES_POOL_MAX`, timeouts or retry counts.
