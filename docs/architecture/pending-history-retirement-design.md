# Retire the History status `pending`

## Decision — 2026-12-19

The [stale decision re-run lifecycle](stale-decision-rerun-lifecycle-design.md)
stopped every writer of the History status `pending`. Rows that earlier
versions left in `pending` still exist on upgraded installs. No process owns
them, and nothing can move them out of that status.

This change finishes the work in three steps:

1. One startup migration repairs every `pending` row on every install. Rows
   are never deleted.
2. The same migration removes `pending` from the status CHECK. Runtime code
   no longer reads that value.
3. History shows each row's status, its reason and its links. The Needs
   Attention count matches the Needs Attention list. The daily re-run of week-old
   decisions saves its last result, and the Command Center shows that result.

Discord message retirement is a separate change and is not part of this one.
The [stale classification handoff](stale-classification-handoff-design.md)
`metadata.stale_cleanup` receipt keeps its meaning.

This is the contract step of an expand, migrate and contract change. The
writers stopped first. The data moves next. The status value is removed only
after no row uses it.

## Repair contract

**Scope.** The repair covers every row with `status = 'pending'`, whatever
wrote it. Earlier versions left these kinds of rows:

- The first stale cleanup had no eligibility filter. Its rows can have a
  NULL or zero TMDb ID, a NULL `pending_identity_key`, or non-object metadata.
  Their reason is `Re-queued after stale awaiting_decision (>7 days)`, and they
  have no task link.
- The atomic handoff wrote `...; task N`. These rows have
  `metadata.stale_cleanup.queue_task_id`, and the task has a matching
  `source_classification_id`.
- A row of unknown origin may exist with neither marker.

**Linked task.** A row's task is linked only if both of these hold:

- The canonical positive bigint in `metadata.stale_cleanup.queue_task_id`
  names a `classification` task.
- That task's `source_classification_id` equals the row ID.

Requiring both IDs keeps the link exact. Terminal propagation follows the
column, so a task without the column could never close the row.

**Successor.** A successor is the earliest other History row for the same
item that comes after this one:

- **Same item.** Match `(media_type, tmdb_id)` when `tmdb_id > 0`. Otherwise
  match a non-NULL `pending_identity_key`. A row with neither has no
  successor.
- **Comes after.** Compare `(created_at, id)`. If either `created_at` is NULL,
  compare `id` alone.

Newer `pending` rows count as successors. Titles are never used.

**Rules, evaluated in this order:**

| Rule | Predicate | Result |
| --- | --- | --- |
| `superseded` | A successor exists | `reclassified`, using the pending-decision supersede convention (below) |
| `task_live` | No successor; the linked task is `pending` or `processing` | `reclassified`, with the `retried` outcome link the retry handoff writes |
| `task_ended` | No successor; the linked task is `failed` or `cancelled` | `failed`, in the reopened-row shape that terminal propagation writes |
| `outcome_unknown` | Every other row: no link, task missing or completed, or link mismatch | `failed`, with a manual-only Retry |

**What each result writes.**

- **`superseded`** follows the convention in
  `classificationPendingDecisionLifecycleService`:
  - `clarification_status = 'superseded'`;
  - `policy_question = NULL`;
  - the fixed reason `Superseded by a newer decision for the same media item`;
  - `metadata.pending_decision_lifecycle = {version, state: 'superseded',
    superseded_by_classification_id, superseded_at}`.

  The successor ID is a JSON number up to 2^53−1 and a decimal string above.
- **`task_live`** clears `pending_reason`. It merges this outcome link into
  `classification_details.outcome_link`:

  ```text
  {type: 'retried', source: 'stale_decision_rerun', actor: 'scheduler',
   purged_learning: false, replacement_task_id: '<task id>',
   correlation_id: null, route: 'scheduler:stale-awaiting-cleanup',
   recorded_at, updated_at}
  ```

  That is the link the retry handoff writes. Terminal propagation and revival
  then apply to the task.
- **`task_ended`** writes the same link, the same reopen reason by state, and
  `retry_task_outcome = {version, task_id, state, code, ended_at}`.
  - The code is `task_cancelled`, or the failed task's `task_[a-z0-9_]` code,
    or `task_processing_failed`.
  - The existing `retry_task_ended` recovery applies.
  - Metadata recovery can revive a `task_metadata_not_found` task. Revival
    restores the row to `reclassified`.
- **`outcome_unknown`** writes a fixed reason: `This record was left waiting by
  an earlier version and never saved a result.` It does not invent an outcome
  link.

**Audit note.** Every repaired row gets this key:

```text
metadata.pending_status_repair = {
  version: 'classification.pending_status_repair.v1',
  rule, repaired_at, previous_pending_reason,
  successor_classification_id, task_id,
  task_status   // live status, 'unavailable', or null when no link was recorded
}
```

**Metadata shape.**

- NULL metadata and JSON `null` start from `{}`.
- Arrays and scalars are kept under `legacy_metadata` inside a new object.
  Their content is never discarded.
- `method`, `library_id`, `error_message`, the retry counters,
  `pending_identity_key` and `recorded_at` are not changed.

**Once-per-item markers.** The stale re-run eligibility check treats an item as
already re-run in either of these cases:

- any of its rows has a `metadata.stale_cleanup` key;
- any of its rows has a `pending_reason` that starts with
  `Re-queued after stale awaiting_decision`.

The repair overwrites `pending_reason`, so it must keep the first marker:

- A row that already has the key keeps it unchanged.
- A row that has only the legacy reason gets
  `stale_cleanup = {queue_task_id: null, admitted_at: null, source: 'legacy_pending_reason'}`.
- A row with neither marker gets no marker, because no automatic re-run of that
  item is known.

**Notifications.** For every repaired ID, unread in-app `awaiting_decision`
notifications are marked read. This uses the predicate from the supersede
convention. Nothing is deleted. Discord messages are not changed.

**Recovery.**

- `task_ended` rows reuse `retry_task_ended`.
- `outcome_unknown` rows get the additive reason code
  `legacy_pending_unresolved`. `getRetryRecovery` reports it while all of these
  hold:
  - the row is `failed`;
  - its repair note has rule `outcome_unknown`, or rule `task_ended` with no
    ended-task recovery (an inherited link already names a replacement);
  - its outcome link is not a `retried` link written after the repair. A link
    the repair inherited never hides the Retry.

  After a History Retry, the retry handoff and its terminal propagation
  describe the row instead.
- `getRetryRecovery` checks in this order: ended task, then unresolved legacy
  row, then exhausted AI failure. Only `manual_retry` accepts these reason
  codes.
- Automatic provider recovery excludes every row that has
  `pending_status_repair`. Both its candidate SQL and its locked eligibility
  check enforce this.

**Bounds and atomicity.**

- The startup runner owns the transaction. The migration sets
  `lock_timeout = '5s'` and `statement_timeout = '300s'`.
- It locks `task_queue` in SHARE mode and then `classification_history` in
  ACCESS EXCLUSIVE mode. This is the same task-before-History order as every
  propagation statement. A task therefore cannot end between planning and the
  CHECK change.
- The CHECK change needs that History lock anyway.
- One data-modifying statement plans every row, updates it once, and marks
  notifications read. It matches successors with set-based joins, so no query
  runs once per row.
- If any step fails, the whole file rolls back and startup reports it.

**Idempotency.**

- Each update requires `status = 'pending'`. A second run finds no rows.
- The constraint and index steps run only when their current definition still
  names `pending`. A replay therefore changes no data and rebuilds nothing.
- A fresh install, or an install with no `pending` rows, applies the file as
  a no-op.

## Status retirement

The same file then:

- replaces `classification_history_status_check` with the eight remaining
  values;
- drops `idx_classification_history_pending`, which is
  `btree(status) WHERE status = 'pending'`;
- rebuilds `idx_classification_history_canonical_outcome` without `pending`.

The History route's ranking expression must match that index exactly.
Rebuilding it takes a SHARE lock while it scans History once at upgrade.

`task_queue` and other tables also have a `pending` status. Those values stay.

**Runtime reads removed.**

- History canonical ranking.
- Evidence coverage, where `pending_events` now counts only
  `awaiting_decision`. The field and its "Pending decision" label are kept.
- Discord pending-answer intake status admission.
- Web-search provider outcome feedback, in both its JavaScript and SQL forms.
- The `/api/prompts` queries and `promptResponseService`.
- The image-index study fixture script writes `failed`.

**`/api/prompts` audit.** No bundled UI, Discord path or script calls any
prompt endpoint. The client wrapper is reached only through the `admin.js`
spread, and nothing imports it from there.

| Endpoint | Reads | After retirement | Decision |
| --- | --- | --- | --- |
| `GET /pending` | `pending` rows only | always empty | `410`, `prompt_queue_retired` |
| `GET /batch` | `pending` rows only | always empty | `410`, `prompt_queue_retired` |
| `POST /:id/respond` | requires `pending` | always `409` | `410`, `prompt_response_retired`, after `requireAdmin` |
| `GET /:id` | any History row, read-only | unchanged | Keep: a historical read |

All three retired endpoints follow the
[clarification retirement](legacy-http-clarification-retirement-design.md):

- the JSON error envelope with a fixed code;
- `Cache-Control: no-store`;
- directions to the Command Center;
- no redirect, no domain lookup and no request validation once the existing
  middleware admits the request.

The deletions are:

- `promptResponseService`, `promptResponseInput` and
  `PromptBuilder.buildBatchSummary`, because nothing else uses them;
- the client `promptsApi` and its spread in `admin.js`.

The `prompt` intake value on feedback receipts stays, because historical
receipts carry it.

## History presentation

Rows from `/history` and `/history/:id` gain an additive `status_summary`:

```text
{state_id, final, retry_task_id, replacement_classification_id}
```

IDs follow the existing number-or-string convention. `state_id` is set as
follows:

- **Final states.** `completed`, `routed`, `verified` and `corrected` map to
  themselves with `final: true`.
- **Open decisions.**
  - `awaiting_decision` maps to `needs_decision`.
  - `pending_retry` maps to `retry_scheduled`.
- **`reclassified` rows** map to one of:
  - `replaced`, when a successor is recorded in the outcome link, the
    supersede lifecycle or the repair note, or when `clarification_status` is
    `superseded`;
  - `rerun_no_result` or `rerun_not_linked`, when the outcome link is
    `retried` and a current re-run result note says so (added by the
    [retry completion linking design](retry-completion-linking-design.md));
  - `rerun_requested`, when the outcome link is `retried`;
  - `reclassified` otherwise.
- **`failed` rows** map to `failed`. They carry `retry_task_id` when the ended
  task marker matches the current link.
- **Anything else** maps to `unknown`.

**Client labels.** Operators never see a raw status string.

| `state_id` | Label |
| --- | --- |
| `completed` | Completed |
| `routed` | Added to library |
| `verified` | Verified |
| `corrected` | Corrected |
| `needs_decision` | Needs decision |
| `retry_scheduled` | Retry scheduled |
| `rerun_requested` | Re-run requested |
| `rerun_no_result` | Re-run found nothing to record |
| `rerun_not_linked` | Re-run finished; result not linked |
| `replaced` | Replaced by newer record |
| `reclassified` | Reclassified |
| `failed` | Did not finish |
| `unknown` | Status unavailable |

**Where they appear.**

- The History list gains a Status column.
- The detail shows a status summary:
  - the label;
  - the server-authored `pending_reason`, when present;
  - "Task #N", linked to the Command Center processing panel;
  - "Open record #M", which loads that History row into the same dialog.
- The detail heading reads "Final Outcome" only when `final` is true.
  Otherwise it reads "Classification Details".
- In the lifecycle, the "Final outcome" badge appears only on final states.
  The canonical row otherwise shows "Current record".
- Each other event can be opened.

A repaired or reopened row can be hidden behind an older final row in the
canonical list. It is still reachable from that row's lifecycle, and its Retry
is available there.

## Needs Attention count and re-run status

**Count.** `clarificationPendingQueries` exports one predicate:
`status IN ('awaiting_decision', 'pending_retry')`.

- `/pending` uses it.
- `/pending/count` uses it too, and no longer applies the seven-day window.
- The Command Center badge already counts the list.

**Saved re-run result.** `schedulerExecutionReceipt` cannot hold this result.
By design it keeps anonymous aggregates by task class, and it does not keep
task names, counts or last-run times.

The design copies `profile_refresh_worker_progress`:

- **Storage.** A singleton, count-only `stale_decision_rerun_progress` row
  holds:
  - `last_run_at`;
  - `outcome_id`: `completed`, `no_candidates`, `partial_failure` or `failed`;
  - selected, queued, skipped and failed counts.
- **Writing.** `cleanupStaleAwaitingDecisions` records the row from a `finally`
  block on every run. A failed write is logged and never fails the run.
- **Reading.** `GET /pending` adds
  `automatic_rerun: {threshold_days, last_run}`. `last_run` is that row, or
  `null` before the first run. A failed read makes `automatic_rerun` `null` and
  never fails the list.
- **Display.** The Command Center polls that endpoint already. The Needs
  Attention panel shows one line with fixed wording.

## Options considered

| Option | Benefit | Cost / risk | Decision |
| --- | --- | --- | --- |
| Delete stuck rows | Simple | Destroys audit history and once-per-item markers | Reject |
| Mark every row `failed` | One rule | Hides successful re-runs; leaves live tasks with no owner | Reject |
| Ordered rules with an audit note | Each row gets an honest state | Larger migration SQL | **Choose** |
| Repair in a startup JavaScript job | Reuses services | Not atomic with the CHECK change; runs on every boot | Reject |
| Keep `pending` in the CHECK | No DDL | An invalid status could return unnoticed | Reject |
| Leave the dead `pending` literal in ranking | No index rebuild | Runtime code would still read a retired status | Reject |
| Retire all `/api/prompts` endpoints | Smallest surface | Removes a read-only historical endpoint | Reject |
| Add a status column to `schedulerExecutionReceipt` | No new table | Breaks its privacy contract and coalescing | Reject |
| Store the run result in `settings` | No new table | Configuration restore would bring back an old result | Reject |
| Add a new `/pending` field and a Command Center line | Reuses existing polling | One singleton table | **Choose** |

## Sources — consulted 2026-12-19

- [PostgreSQL 18 ALTER TABLE](https://www.postgresql.org/docs/18/sql-altertable.html).
  - Adding a CHECK takes ACCESS EXCLUSIVE and scans the table to verify
    existing rows.
  - `NOT VALID` skips the scan only until a later validation, so it adds
    nothing inside a single transaction.
- [PostgreSQL 18 explicit locking](https://www.postgresql.org/docs/18/explicit-locking.html).
  - `CREATE INDEX` takes SHARE mode.
  - SHARE conflicts with the ROW EXCLUSIVE lock that task writers take.
  - ACCESS EXCLUSIVE conflicts with every mode.
- [Parallel Change](https://martinfowler.com/bliki/ParallelChange.html).
  - The pattern is expand, migrate, then contract, and the old form is removed
    only once no clients use it.
  - Here the writers stopped first, and this migration moves the data before
    the value is removed.
- [Compensating Transaction pattern](https://learn.microsoft.com/en-us/azure/architecture/patterns/compensating-transaction).
  - Compensation should be idempotent and correlated with the original
    operation.
  - High-impact recovery goes to a human, here through a manual-only Retry.
- [HTTP Semantics, 410 Gone](https://www.rfc-editor.org/rfc/rfc9110.html#section-15.5.11)
  and the [clarification retirement precedent](legacy-http-clarification-retirement-design.md).
  - Permanent removal uses a terminal response at the existing URL.
