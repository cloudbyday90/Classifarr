# Link each re-run to the record it saved

## Decision — 2026-12-19

A History Retry, a scheduled retry, provider recovery, a route-safety refresh
and the daily re-run of week-old decisions all hand a History row to a new
`classification` task. The row becomes `reclassified` with a `retried`
outcome link that names the task (`outcome_link.replacement_task_id`).

When that task ends without a result, the
[stale decision re-run lifecycle](stale-decision-rerun-lifecycle-design.md)
reopens the row. When the task succeeds, nothing records which History row it
saved. Only a retry with request or webhook references gets the link, through
the retry-lineage transfer. Every other re-run row reads "Re-run requested"
for good, even long after its task finished.

This change closes that gap for every install:

1. **Completion link.** When a re-run task completes, the same statement that
   marks it complete links its source row to the History row it saved. The
   operator's manual classification of a queued task does the same in its own
   transaction. The link is write-once and can never fail or delay completion.
2. **Distinct no-record outcome.** A task that completes without saving a
   record (for example, an unsupported media type) leaves its source
   `reclassified` with a fixed outcome: "Re-run found nothing to record".
3. **Link after a late failure.** A task can save its record and then fail on a
   later step. When its own evidence names that record, its source is linked
   instead of being left waiting. Otherwise the existing reopen applies.
4. **Settle before removal.** Every statement that deletes a task (the daily
   retention purge, the row-cap trim, Clear completed, Dismiss and Clear
   failed) settles the task's source row in the same statement, while the
   evidence still exists.
5. **Daily result check.** A bounded, idempotent check runs inside the daily
   queue maintenance and settles source rows whose task has ended or is gone.
   Its first run after an upgrade settles rows left by earlier versions, so no
   separate repair migration is needed. It saves its last result, and the
   Command Center shows it next to the automatic re-run line.
6. **Explicit "not linked".** When no exact evidence remains, the row is never
   guessed. It reads "Re-run finished; result not linked" and keeps an audit
   note.

History keeps reading the stored state. It does not join live tasks.
A stored "Re-run requested" can be out of date until the next daily
check.

This reverses the earlier decision in the
[retry lineage producer design](retry-lineage-producer-design.md), which kept
`replacement_classification_id` off re-runs without references. That document
now points here. Lineage proofs are unchanged and are not written by this
change.

## Contract

### Anchors and evidence

**Source anchor.** A source row anchors task T when all of these hold:

- `status = 'reclassified'` and `metadata` is a JSON object;
- `metadata.classification_details.outcome_link` is an object with
  `type = 'retried'`;
- the text of `outcome_link.replacement_task_id` is the canonical decimal
  of T;
- `outcome_link.replacement_classification_id` is absent or JSON `null`.

The anchor is exact by construction: the retry hand-off writes the task ID
returned by the INSERT, in the same transaction. Tasks created by earlier
versions have no `task_queue.source_classification_id`, and upgraded installs
have retained rows like that. Paths that run when a task completes or fails
use the typed column, as the lifecycle design does. Paths that delete a task,
and the daily check, find the source by the anchor through a new partial
index. When the typed column is set, it must name the same row. The daily
check does not select a task whose typed column names a different row, so
such a row is never retried as a perpetual deferral.

**Evidence, in fixed order.** The first evidence present decides. A later
source of evidence never overrides an earlier one.

1. `task_queue.payload.result.classification_id`. Completed tasks only.
   The manual path records it too (below).
2. `task_queue.routing_classification_id`.
3. `classification_intake_receipts.classification_id` for the task. The
   receipt has no foreign key and survives task deletion for 30 days. Its
   upsert keeps the latest ID the task saved.

Witness rows are not read directly. They cascade with the task. The receipt
link step of the same maintenance run already copies the latest witness onto
the receipt.

**Validation.** Evidence names replacement R only if all of these hold:

- R exists and is not the source row;
- `R.media_type` equals the source's media type;
- the item matches:
  - when the source has `tmdb_id > 0`, `R.tmdb_id` equals it;
  - otherwise, when the source has a `pending_identity_key`, `R` has the same
    key;
  - otherwise (no identity), the media type match is enough, because the
    link comes from the task's own record;
- `R.created_at` is at or after the hand-off time. That is the task's
  `created_at`, or the receipt's `queued_at` once the task is gone.

Exact evidence that fails validation is never replaced by a guess.

### Outcomes

| Outcome | When | Source row after |
| --- | --- | --- |
| `linked` | Evidence names a valid R | `reclassified`; R in `outcome_link`; reason cleared |
| `no_record` | Completed; no evidence; result is the `unsupported_media_type` skip | `reclassified`; fixed reason |
| `reopened` | Failed or cancelled; no valid R; no newer record for the item since the hand-off | `failed` with the existing reopen shape and its manual Retry |
| `not_linked` | Task ended or gone; none of the above | `reclassified`; fixed reason |

**Where each outcome can be written.**

| Path | Lookup | Outcomes | History lock |
| --- | --- | --- | --- |
| Worker completion (`complete`) | typed | `linked`, `no_record` | `SKIP LOCKED` |
| Manual queue classification (tasks with the typed column only) | typed | `linked` | `SKIP LOCKED` |
| Terminal failure, Cancel, Cancel all | typed | `linked`, `reopened` | wait |
| Dismiss, Clear failed | anchor | all four | wait |
| Retention purge, row-cap trim, Clear completed | anchor | all four | wait |
| Daily result check | anchor | all four | `SKIP LOCKED` |

Completion never writes `not_linked`. A completed task without usable evidence
is left for the daily check. This keeps the hot path small.

**Unchanged.** `status` stays `reclassified` except on reopen. `method`,
`library_id`, the retry counters, `retry_failure_code`, `error_message` and
`recorded_at` are never written.

### What `linked` writes

The patch matches what `ClassificationOutcomeService.recordOutcome` writes for
`{replacement_classification_id}`, the patch the lineage transfer uses. The
difference is that SQL computes it from the row's current version, under the
row lock.

- `outcome_link.replacement_classification_id` = R, and
  `outcome_link.updated_at` = now. `recorded_at` is kept.
- `outcome_path`, only when the last element of `transitions` is an object
  with `type = 'retried'` and the same `replacement_task_id`:
  - that transition gets the same two keys;
  - `latest_outcome` becomes the updated transition;
  - `first_outcome` also becomes it when it is the only transition;
  - `latest_updated_at` = now.

  Counts, types and sources do not change.

  While `outcome_link.type` is `retried`, the last transition is the retried
  one. `recordOutcome` appends a transition only for a new type, and that type
  would also replace `outcome_link.type`. So "last" equals "latest matching".
  Any other shape leaves `outcome_path` unchanged. `outcome_link` is what
  readers use.
- `rag_loop_summary.linked_outcome_updated_at` = now, only when
  `outcome_path` was updated and the summary is an object. Its other
  `linked_outcome_*` fields cannot change, because type, source and count are
  unchanged.
- `pending_reason` = NULL.
- `retry_task_resolution`. This is the audit note below.

R is a JSON number up to 9007199254740991 and a decimal string above. Ids
never pass through a JavaScript `Number`.

### What `no_record` and `not_linked` write

- `pending_reason`, fixed:
  - `no_record`: "The re-run finished without saving a new record for this
    item."
  - `not_linked`: "The re-run ended, but its result could not be matched to a
    record."
- `retry_task_resolution` (below). `outcome_link` is not touched.

Neither outcome offers a Retry. `getRetryRecovery` requires `failed`. A
retry would hit the same skip. For a row that is not linked, the newer records
stay listed in its lifecycle and can be opened.

### `reopened`

`reopened` is the existing reopen, unchanged: `status = 'failed'`,
`pending_reason` by state, and

```text
retry_task_outcome = {version: 'classification.retry_task_outcome.v1',
  task_id, state: failed|cancelled|dismissed, code, ended_at}
```

The reopen also removes `retry_task_resolution`, so a reopened row never keeps
an earlier note for the same task.

Dismiss and Clear failed use the state `dismissed`. Automatic removal and the
daily check use the task's own status. Recovery, revival and automatic-recovery
exclusion behave as before.

**Revival of a task without the typed column.** The removal statements and the
daily check can reopen a row through the anchor alone, for tasks created by
earlier versions. Queue Retry, Retry all failed and metadata recovery restore
those rows too. The restore has two branches: the typed branch matches
`history.id = task.source_classification_id`; the legacy branch runs only when
that column is NULL. Both require `status = 'failed'`,
`retry_task_outcome.task_id` equal to the revived task and
`outcome_link.replacement_task_id` equal to the same task. A second partial
index, `idx_classification_history_ended_retry_task` on
`metadata #>> '{retry_task_outcome,task_id}'` for failed rows with a
`retry_task_outcome`, keeps the legacy branch an index lookup.

### Audit note

```text
metadata.retry_task_resolution = {
  version: 'classification.retry_task_resolution.v1',
  task_id: '<decimal string>',
  outcome: 'linked' | 'no_record' | 'not_linked',
  task_state: 'completed' | 'failed' | 'cancelled' | 'removed',
  evidence: 'task_result' | 'task_routing' | 'intake_receipt' | null,
  replacement_classification_id: <number | decimal string | null>,
  reason_code: null | 'task_completed_without_result'
    | 'task_result_unavailable' | 'replacement_check_failed',
  resolved_by: 'task_completion' | 'manual_classification' | 'task_end'
    | 'queue_removal' | 'scheduled_check',
  resolved_at: '<ISO-8601 UTC>',
  previous?: <the earlier note for the same task, without its own previous>
}
```

The note says what was concluded, from which evidence, by which path and when.
It follows the provenance shape of W3C PROV: an entity, the activity that
produced it, and the time. `no_record` reports evidence `task_result`.

**Write-once.** `replacement_classification_id` is set only while it is
absent or `null`. It is never overwritten. Lineage transfers that already
linked a row make every path here a no-op.

A note can be superseded only by `linked`. That happens when a failed task
later found `not_linked` is revived and completes. The earlier note is kept
under `previous`. `no_record` and `not_linked` are written once per task.

Every retry hand-off removes `retry_task_resolution` together with
`retry_task_outcome`, so the note always describes the current hand-off.

### History presentation

`status_summary.state_id` gains two values for `reclassified` rows:

| `state_id` | When | Label |
| --- | --- | --- |
| `replaced` | A replacement ID is recorded (unchanged) | Replaced by newer record |
| `rerun_no_result` | `retried` link, and a current note says `no_record` | Re-run found nothing to record |
| `rerun_not_linked` | `retried` link, and a current note says `not_linked` | Re-run finished; result not linked |
| `rerun_requested` | Any other `retried` link (unchanged) | Re-run requested |

A note is current when its `version` matches and its canonical `task_id`
equals the canonical `outcome_link.replacement_task_id`. In both new states,
`retry_task_id` and `replacement_classification_id` are `null`. The task has
ended and may already be gone, so the detail shows the server's reason instead
of a Command Center link. Both labels use the informational badge. `final`
stays `false`.

### Daily result check

**When it runs.** The check runs inside `runScheduledCleanup`: at 03:15 and 5
minutes after startup. It runs under the existing maintenance advisory lock,
in this order:

1. intake receipt reconcile, link and decision recovery;
2. **the result check**;
3. intake receipt prune;
4. correction-evidence expiry;
5. retention purge and row-cap trim.

The check therefore runs before both the receipts and the tasks it reads are
deleted. The worker-startup drain does not run the check. Its deletes settle
through the removal statements.

**Candidates.** A source row is a candidate when all of these hold:

- it has an open anchor with a canonical task ID;
- it has no note for that task;
- `clarification_status` is not `superseded`, since those rows already read
  "Replaced by newer record";
- its task is gone, or is a `classification` task in `completed`, `failed` or
  `cancelled`.

Live tasks (`pending`, `processing`) are never selected.

**Batch.** Each batch runs in its own transaction with:

- `statement_timeout = '10s'`;
- `lock_timeout = '1s'`;
- `idle_in_transaction_session_timeout = '10s'`;
- `transaction_timeout = '15s'`.

It runs three statements:

1. Read up to 100 candidates after the last source ID, without locks.
2. Lock the present terminal tasks with `FOR SHARE SKIP LOCKED`. A task that
   is locked or no longer terminal is deferred to the next run.
3. Run one settle statement for the locked tasks and the tasks that were gone
   at step 1, limited to the source rows selected at step 1, so a second row
   that anchors the same task (for example a superseded one) is never settled.
   It locks History rows with `FOR NO KEY UPDATE SKIP LOCKED` and
   re-checks every fence.

**Bounds.** A run stops after 20 batches or 30 seconds. It continues from the
next source ID on the next run. A failed batch rolls back only itself.

**Saved result.** The design copies `stale_decision_rerun_progress`. A
singleton, count-only `retry_result_check_progress` row holds:

- `last_run_at`;
- `outcome_id`: `completed`, `no_candidates`, `more_remaining`,
  `partial_failure` or `failed`;
- the counts selected, linked, no-record, not-linked, reopened and deferred.

The row is written from a `finally` block. A failed write is logged and never
fails maintenance.

`GET /api/classification/pending` adds `rerun_result_check: {last_run}`, where
`last_run` is `null` before the first run. A failed read, or a saved row that
is not valid, makes the field `null` and never fails the list.

**Command Center line.** It appears in the Needs Attention panel under the
automatic re-run line. The wording is fixed:

| `outcome_id` | Text |
| --- | --- |
| no run | Finished re-runs are matched to their new records daily. No check has been recorded yet. |
| `no_candidates` | Last re-run result check {time}: no finished re-runs needed matching. |
| `completed` | Last re-run result check {time}: {linked} linked to a new record, {noRecord} found nothing to record, {notLinked} not linked, {reopened} reopened for retry. |
| `more_remaining` | The `completed` text, then: More finished re-runs are checked on the next run. |
| `partial_failure` | The `completed` text, then: The check stopped early and runs again at the next scheduled time. |
| `failed` | The last re-run result check at {time} could not finish. It runs again at the next scheduled time. |

When `deferred > 0`, the line adds: "{deferred} were busy and are checked
again on the next run." ("1 was busy and is checked again on the next run."
for one). A malformed status renders nothing; only `last_run: null` shows the
no-check sentence.

**First run after an upgrade.** Rows left by earlier versions become
candidates. Rows whose task and receipt still exist are linked. Rows with no
evidence left become `not_linked`.

On the production install inspected on 2026-12-19 (read-only), this means 6
linked rows (tasks 3802188–3802193 to rows 14476–14481) and 53 not-linked
rows. No separate repair migration exists.

## Atomicity, locks and idempotency

**Atomicity.** Every write here is part of a statement that already changes
the task: the completion UPDATE, the fail UPDATE, the cancel UPDATE, or the
removal DELETE. The settle step is a data-modifying CTE in that statement, so
the task change and the History change commit or roll back together. The
manual path runs in the manual-classification transaction. Each check batch is
one transaction.

**Never fails or delays completion.**

- **Guarded SQL.** Every cast sits behind a shape check in a nested `CASE`.
  The extraction operators return NULL on a mismatch. `jsonb_set`, `||` and
  `jsonb_array_length` run only on values checked to be objects or arrays.
- **No waits.** The History row is locked with `FOR NO KEY UPDATE SKIP LOCKED`,
  the lock the UPDATE itself takes, so a foreign-key check's `FOR KEY SHARE`
  never makes the row look busy. A busy row is
  left for the daily check.
- **Index lookups only.** The typed source is found by primary key. R and the
  receipt are found by primary key.
- **Fallback.** If the combined completion statement still raises an error,
  `complete()` logs the fixed reason `retry_source_link_deferred` and runs the
  previous plain completion. The failed statement changed nothing, and the
  claim token still fences the retry.
- **Manual path.** The link statement runs inside a savepoint. An error rolls
  back only the link, never the manual classification. It runs only when the
  task has the typed column; a task from an earlier version is left to the
  daily check, which reads the result the manual path records on the task.

**Lock order.** The task row is locked before the History row on every path:

- **Completion.** The UPDATE locks the task. The History lock CTE can only
  read its output.
- **Manual.** `FOR UPDATE` on the task comes first.
- **Fail and cancel.** The UPDATE locks the task first.
- **Removal.** The DELETE locks the task first.
- **Daily check.** Statement 2 locks the task, then statement 3 locks History,
  without waiting.
- **Revival** keeps its order (task, then History). Queue Retry and Retry all
  failed first lock the failed tasks with `FOR NO KEY UPDATE` in their own
  transaction, then run the revive statement. Metadata recovery already locks
  its task first.
- **The retry hand-off** locks History and only inserts tasks, so no cycle
  exists.

**Races.**

- **Check versus revive.** The revive's task lock waits for the check's
  `FOR SHARE`. The revive statement runs after the check commits, so its
  snapshot sees the row the check reopened and restores it as before. A single
  revive statement would not: its snapshot predates the check's commit, and the
  restore would miss the reopened row. A row the check linked or found not
  linked is left to the revived task's own completion.
- **Check versus Dismiss or Clear.** The DELETE waits. Its own settle step then
  finds the row already settled and does nothing.
- **Completion versus anything.** A processing task is never selected by the
  check or by removal, so their writes cannot conflict.
- **Concurrent removal.** Under Read Committed, the History UPDATE re-checks
  its fence on the newest row version. A row settled by another statement is
  skipped.

**Idempotency.**

- Every update requires an open anchor for that task.
- Non-link outcomes also require no note for the task.
- A replayed acknowledgement matches no claim and so settles nothing.
- A second check run finds no candidates and changes no row.

## Bigint handling

- **SQL.** IDs stay `bigint` in SQL. The anchor is compared as canonical text
  with `= task_id::text`. Text from JSON becomes `bigint` only through a guard:
  length 1–19, `^[1-9][0-9]{0,18}$` under `COLLATE "C"`, and at most
  9223372036854775807.
- **JSON output.** R, as written to JSON, is a number up to 9007199254740991
  and a decimal string above. `task_id` in the note is always a string.
- **JavaScript.** The check reads IDs with `::text` and passes them back as
  `bigint[]` parameters. The manual path converts the inserted ID with
  `normalizeDatabaseBigintId` before serializing it. History status uses
  `canonicalDatabaseBigintId` and `normalizeDatabaseBigintId`.

## Reader impact

- **Historic route-safety refresh reports.** They follow `outcome_link`
  chains up to 8 links deep, so they now resolve re-runs to their replacement
  rows. This is accepted.
- **Retry eligibility.** `getEndedRetryTaskRecovery`, the legacy repair
  recovery and the automatic-recovery SQL read only `failed` rows, so they are
  unchanged. Linked rows can never reopen, because the reopen requires no
  replacement.
- **The reopen.** The reopen now lives in the shared settle statement with
  the same predicates, sentences and shape. Because each source gets exactly
  one outcome, a link and a reopen can never update the same row in one
  statement.
- **Lineage.** Prepare and lock require no replacement. The transfer runs
  before completion, so the completion step finds a linked row and does
  nothing. Proofs are not read or written.
- **Replacement readers.** `historyReplacementReferenceReadModel` and
  `classificationOutcomeReplacementReferences` already accept numbers and
  decimal strings.
- **History status** gains two state IDs. The Needs Attention count and list
  are unchanged.

## API and documentation

- `docs/api/classification.md`:
  - the two new `state_id` values;
  - `metadata.retry_task_resolution`;
  - the `rerun_result_check` field of `GET /pending`.
- The [retry lineage producer design](retry-lineage-producer-design.md)
  records the reversal.
- The [stale decision re-run lifecycle](stale-decision-rerun-lifecycle-design.md)
  residual for tasks that complete without a record points here.
- The [pending History retirement design](pending-history-retirement-design.md)
  label table gains the two states.

## Options considered

| Option | Benefit | Cost / risk | Decision |
| --- | --- | --- | --- |
| Link only on lineage transfer (status quo) | No new writes | 59 of 59 production re-runs stay "Re-run requested" | Reject |
| Link in the classification transaction that inserts R | Closest to the write | Couples every classifier path to the source row; the task can still fail afterwards | Reject |
| Link in the completion statement, fenced, with a daily backstop | Atomic with completion; covers crashes and older versions | One shared settle statement | **Choose** |
| Separate transaction after completion | Simple | Not atomic; a crash between the two steps loses the link | Reject |
| Derive the label from the live task in History | Always current | Joins the queue on every History read; facts are lost at task removal | Reject |
| Reuse `retry_task_outcome` for the new outcomes | No new key | That key means "ended without a result" and drives Retry recovery and revival | Reject; add `retry_task_resolution` |
| Mark no-evidence rows linked to the newest record for the item | Fewer "not linked" rows | A guess; another task or webhook could have written that record | Reject |
| One-off repair migration for existing rows | Runs once | Duplicates the check, and does not cover tasks that end after the upgrade | Reject; the first daily run repairs |
| Look up the source by the anchor on every path | Covers older tasks everywhere | Changes the typed-link contract on the busy completion and fail paths | Anchor only for removal and the check |

## Sources — consulted 2026-12-19

- [River: transactional job completion](https://riverqueue.com/docs/transactional-job-completion).
  `JobCompleteTx` completes a job in the same transaction as the job's own
  work. "A successful commit guarantees that the job will never rerun." Here
  the task's completion and its source link commit together.
- [pg-boss: jobs API](https://github.com/timgit/pg-boss/tree/master/docs).
  `complete` accepts a caller's database connection, so completion can run
  inside the work's transaction. This comes from the change research and was
  not re-fetched; the documentation site now redirects to `pgboss.io`.
- [PostgreSQL 18: Read Committed](https://www.postgresql.org/docs/18/transaction-iso.html#XACT-READ-COMMITTED).
  An UPDATE that meets a concurrently updated row waits. It then re-evaluates
  its WHERE clause on the updated version and skips the row if it no longer
  matches. Here every fence is repeated in the UPDATE.
- [PostgreSQL 18: locking clause](https://www.postgresql.org/docs/18/sql-select.html#SQL-FOR-UPDATE-SHARE).
  `SKIP LOCKED` skips rows that cannot be locked at once. Completion and the
  daily check never wait on a History row.
- [PostgreSQL 18: data-modifying statements in WITH](https://www.postgresql.org/docs/18/queries-with.html#QUERIES-WITH-MODIFYING).
  The sub-statements share one snapshot and pass data only through
  `RETURNING`. Each source row is updated by at most one CTE.
- [PostgreSQL 18: JSON functions](https://www.postgresql.org/docs/18/functions-json.html).
  The extraction operators return NULL rather than failing on a structure
  mismatch. `->` and `jsonb_set` accept negative array indexes.
- [Apache Airflow: task instance states](https://airflow.apache.org/docs/apache-airflow/stable/core-concepts/tasks.html).
  `skipped` is a terminal state separate from `success` and `failed`. Here
  "found nothing to record" is separate from "replaced" and "did not finish".
- [Oban: job states](https://oban.hexdocs.pm/Oban.Job.html). `completed`,
  `cancelled` and `discarded` are distinct terminal states.
- [Kubernetes API conventions: conditions](https://github.com/kubernetes/community/blob/master/contributors/devel/sig-architecture/api-conventions.md).
  A condition's status is `True`, `False` or `Unknown`, and an unknown
  outcome is stated rather than guessed. "Result not linked" is this
  design's explicit unknown.
- [W3C PROV-O](https://www.w3.org/TR/prov-o/). Derivation records which
  activity generated an entity, from what, and when. The audit note records
  the task, its evidence, the deciding path and the time.
- [Martin Fowler: Audit Log](https://martinfowler.com/eaaDev/AuditLog.html).
  Keep a record of changes that later writes do not erase. Here the link is
  write-once, and a superseded note is kept under `previous`.
