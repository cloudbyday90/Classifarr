# Stale decision re-run lifecycle

## Decision — 2026-12-19

The daily stale handoff (`stale-awaiting-cleanup`, 04:00) no longer writes the
History status `pending`. That status had no owner: a successful re-run wrote a
new row and left the source `pending`; a failed task left it `pending` too.
Weekly re-runs of the same item stacked up more `pending` rows. This design
supersedes the `pending` contract in the
[atomic stale-classification handoff](stale-classification-handoff-design.md).
Its eligibility rules, bounds and `metadata.stale_cleanup` receipt still apply.

A stale `awaiting_decision` row is handed off through the classification retry
transaction that manual, scheduler, provider-recovery and route-safety retries
already use. The source becomes `reclassified` with a `retried` outcome in the
same commit as its replacement task. Each item is re-run automatically at most
once. When a task created from a History row ends without a result, the source
row is reopened as `failed` in the same statement, so an operator can see it
and retry it. A typed `task_queue.source_classification_id` column links each
such task to its source row.

The status `pending`, any repair of existing `pending` rows, History status
presentation and Discord message retirement are not changed here. The
[pending History retirement design](pending-history-retirement-design.md)
covers the repair of existing `pending` rows, the History status summary and
the retirement of the `pending` status.

## Contract

**Task source.** `stale_decision_rerun` (`STALE_DECISION_RERUN_TASK_SOURCE`)
belongs to the retry family (`RETRY_LINEAGE_SOURCES`). The worker treats it like
other retries: lineage proof and transfer apply, request-import destination
admission does not, and queue identity repair does not apply. Before this
change, stale tasks were stored with the default source `webhook`.

**Handoff, per History row.**
- The repository selects at most 100 candidate IDs, oldest first. The selection
  takes no locks and has a 10 s statement timeout.
- Each candidate goes through `ClassificationRetryService.retrySingle` in its own
  transaction, with `SET LOCAL statement_timeout = '10s'` and
  `lock_timeout = '1s'`.
- The order inside that transaction is: identity advisory lock, then the row's
  `FOR UPDATE`, then eligibility checks under the lock, then the check for a
  duplicate active task, then lineage capture and proof, then artifact and
  enrichment cleanup, then the task INSERT, then the receipt, then
  `reclassified` (with `pending_reason` cleared), then the `retried` outcome.
- If a row is locked or refused, that row's transaction rolls back and the row
  stays `awaiting_decision` for the next scheduled run. Other rows are not
  affected. There is no drain loop.

**Eligibility.** A row qualifies only if it is `awaiting_decision` and older than
`STALE_AWAITING_DECISION_DAYS`. It must be a movie or TV row with `tmdb_id > 0`, a
title that is not blank, and object or NULL metadata. It must have no
`stale_cleanup` key, and its item must not have been re-run before. The
selection checks this and the retry transaction checks it again under the row
lock. The title is never used to guess identity.

**Once per item.** An item is identified by `(media_type, tmdb_id)`. Every
candidate has a positive TMDb ID, so this is the same as its
`pending_identity_key` (`tmdb:<type>:<id>`), and it also covers rows whose key
is NULL. An item has already been re-run if any other History row for it has a
`metadata.stale_cleanup` key (current and earlier receipts) or a `pending_reason`
that starts with `Re-queued after stale awaiting_decision` (legacy runs before
the receipt). History rows are kept for good; only Clear & Resync deletes them,
and it deletes tasks at the same time. So the rule cannot be lost through task
retention.

**Budget.** Stale re-runs carry the History retry budget forward, as scheduler
retries do. `classification_recovery_attempts` copies the row's value, and the
task gets five queue attempts. The priority is 2, the same as every retry. The
old handoff used 5, which put background re-runs ahead of manual retries.

**Typed link.** Every retry-service INSERT sets `source_classification_id`.
The column is nullable BIGINT with `CHECK (> 0)` and has no FK, because History
and queue retention are independent. A partial index covers non-NULL values. The
backfill copies only canonical positive bigint strings from
`payload.source_classification_id`, which only the earlier stale handoff wrote.
Reprocess-completed tasks are not linked, because they never take ownership of
their source row.

**Terminal propagation.** The link is followed in the same SQL statement that
ends the task:
- the acknowledgement fail path, when the task becomes `failed`;
- cancel and cancel-all, when a task becomes `cancelled`;
- dismiss and clear-failed, when the row is deleted.

A source row is reopened only if all of these hold:
- its status is `reclassified`;
- its `outcome_link.type` is `retried`;
- its `outcome_link.replacement_task_id` equals the ending task's ID;
- it has no `replacement_classification_id`;
- no other History row for the same item was created at or after the task's
  `created_at`.

The item match is by `(media_type, tmdb_id)` when a TMDb ID exists, otherwise by
`pending_identity_key`. A source with neither has no newer-row check and is
reopened.

Reopening sets `status = 'failed'` and a fixed `pending_reason`, and writes
`metadata.retry_task_outcome` as
`{version, task_id, state: failed|cancelled|dismissed, code, ended_at}`.
`method`, `library_id`, the retry counters, `retry_failure_code` and
`error_message` are left unchanged. `outcome_link` is kept, so a revived task
can still prove its lineage.

**Revival.** Three operations can bring a failed task back to `pending`: queue
Retry, Retry all, and metadata recovery. Each one restores its source row to
`reclassified` in the same statement, removes `retry_task_outcome` and clears
`pending_reason`. It does this only while the row is still `failed` and both
`retry_task_outcome.task_id` and `replacement_task_id` match the revived task.
A row that is `failed` while its task runs again is never observable.

Metadata recovery can only revive tasks whose payloads have no `media` key, and
every retry payload has one. Its restore is therefore defensive. It covers
future payload changes and legacy stale tasks, and for legacy stale tasks it is
a no-op because their source rows are `pending`.

**Operator recovery.** A reopened row gets `retry_recovery = {eligible: true,
reasonCode: 'retry_task_ended'}`. This additive projection comes from
`getRetryRecovery`. Only `manual_retry` accepts it: a server-side recheck under
the row lock, a fresh budget, and the duplicate-task check.

Automatic provider recovery still accepts only the original `retry_exhausted`
shape, and it excludes any row whose `retry_task_outcome.task_id` matches its
current `outcome_link.replacement_task_id`. The candidate SQL and the locked
eligibility check both apply this marker check. An exhausted AI row that an
operator retried and whose task then ended still looks exhausted, but the marker
keeps it out of automatic recovery. `getRetryRecovery` reports
`retry_task_ended` for it. Every retry handoff removes `retry_task_outcome` in
the same `reclassified` update, so the marker always describes the current
handoff. A row that is later exhausted again without its task ending through the
queue is eligible for automatic recovery again.

**Invariants.**
- New code never writes `pending`.
- At most one live task exists per item handoff.
- At most one automatic stale re-run per item.
- Every non-success end of a linked task either leaves a newer History row for
  the item or a visible, retryable `failed` source.
- Every conditional update is a no-op when replayed.

**Notifications.** The retry transaction already deletes in-app notifications
that reference the source ID (`DELETE_RETRY_CLASSIFICATION_NOTIFICATIONS_SQL`).
Stale re-runs now get the same behaviour; the old handoff did nothing.

Discord messages are not edited. Their controls are refused at interaction time
for rows that are no longer awaiting a decision, because
`clarificationPolicyResolution` locks only `awaiting_decision` rows. Retiring
those messages is separate work.

## Races and idempotency

- Ack fail versus replay: the update matches on the claim token, so a replay
  updates no task, and propagation has no input.
- Propagation versus a History Retry of the reopened row: both lock the History
  row. Whichever runs second sees a status or `replacement_task_id` that no
  longer matches and does nothing.
- Revival versus a History Retry: the restore needs `failed` and a matching
  `replacement_task_id`. After a History Retry neither holds, so restore does
  nothing. The revived task can still run. If it has lineage, its transfer is
  refused (`source_relationship`). Duplicate live tasks after a queue-level
  revive are existing behaviour.
- Propagation versus an uncommitted newer row: the statement snapshot cannot
  see that row, so the source may be reopened beside it. This is harmless.
  `failed` is not an active pending status, so the unique index cannot conflict.
- Within the stale batch, each row's transaction commits before the next starts.
  A second row for the same item is then refused by the once-per-item check
  under lock and by the duplicate-task check.
- Lock order is task row before History row in every propagation and restore
  statement. The retry transaction takes the advisory lock, then the History
  row, and only inserts tasks, so no cycle exists.

## Residual cases (not handled in this change)

- A task that completes without writing History (for example the
  `unsupported_media_type` skip) leaves the source `reclassified`. Retry
  payloads from stale candidates always have a movie/TV type and a TMDb ID.
  Since 2026-12-19 the
  [retry completion linking design](retry-completion-linking-design.md)
  settles this case: completion records "Re-run found nothing to record".
- Retry tasks created before the upgrade have no link. Pending ones will not
  propagate when they end. Already-failed ones are the same kind of stuck row
  as the existing `pending` rows. Since 2026-12-19 the removal statements and
  the daily re-run result check find those sources by their outcome link and
  settle them (see the retry completion linking design).
- Repairing the existing stuck `pending` rows must keep their once-per-item
  markers. The [pending History retirement design](pending-history-retirement-design.md)
  does this repair and records a `stale_cleanup` marker for each item.
- A row that the retry transaction refuses every time, such as a lineage
  refusal, is selected again on each run. If at least 100 such rows exist, they
  can take every slot in the batch.

## Options considered

| Option | Benefit | Cost / risk | Decision |
| --- | --- | --- | --- |
| Keep `pending`, close it on task success | Small change | A second status with no owner; needs a new completion hook | Reject |
| Copy the retry SQL into the stale repository | One batch transaction | Two handoff implementations drift apart; lineage refusal aborts the batch | Reject |
| Per-row retry transaction with a bounded admission mode | One shared core; failures isolated to one row | Up to 100 short transactions per day | **Choose** |
| Make reopened rows look like exhausted AI failures (`queued_for_retry`) | No eligibility change | Rewrites provenance; wrong recovery copy; opens automatic recovery loops | Reject |
| Separate `retry_task_ended` recovery shape, manual only | Honest state; bounded | Additive API value and client copy | **Choose** |
| Propagate a metadata-not-found failure only after recovery is exhausted | Avoids flip-flopping | Queue Retry revives tasks regardless; the source row is hidden for about 39 days | Reject |
| Restore the source when its task is revived | One uniform rule for all revivers | One CTE at each of three sites | **Choose** |
| Separate transaction or trigger for propagation | Decoupled | Not atomic with the queue change, or hidden coupling | Reject; use data-modifying CTEs |

## Research — retrieved 2026-12-19

- [PostgreSQL 18, data-modifying statements in WITH](https://www.postgresql.org/docs/18/queries-with.html):
  sub-statements share one snapshot and communicate only through `RETURNING`.
  Avoid modifying the same row twice; here the CTEs touch different tables.
- [PostgreSQL 18 client settings](https://www.postgresql.org/docs/18/runtime-config-client.html):
  `lock_timeout` applies to every row, table and advisory lock acquisition,
  which bounds each per-row transaction.
- [PostgreSQL 18 ALTER TABLE](https://www.postgresql.org/docs/18/sql-altertable.html):
  a nullable column with no default needs no rewrite. A CHECK constraint needs
  only a scan, and `task_queue` is capped by retention.
- [Compensating Transaction pattern](https://learn.microsoft.com/en-us/azure/architecture/patterns/compensating-transaction):
  compensate for the completed step rather than restoring the original state
  blindly. Make compensation idempotent, correlate it with the original
  operation, and send high-impact recovery to a human. Reopening as `failed`
  with a manual-only Retry follows this.
