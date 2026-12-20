# Queue startup read performance design

## Decision

The queue-health read and metadata-refill reader use different bounded query
shapes because they answer different questions.

The worker-health read separates active work from recently completed work. Two
stable, partial indexes cover those predicates, and a single read combines the
two aggregates. The completed-work index starts with `completed_at`, because
the one-hour horizon is a runtime value and therefore cannot be the predicate
of a PostgreSQL partial index.

The metadata-refill reader captures a fixed upper ID at the start of a pass,
then reads one ordered, 5,000-ID page of supported media types before it loads
any large media payload.
It returns scan progress with every result. A page with no candidates advances
to the next page automatically; a short source page finishes the pass and the
next cycle starts a new snapshot.

Both designs work from the persisted item and queue schema. They make no
assumption about a particular media library, provider, or operator-defined
configuration. Provider checks remain eligibility signals, and no query can
route media, create a policy cohort, label an item, or change a policy.

## Measured problem

On the local September 2026 database, `task_queue` had 59,459 rows. The former
worker-health aggregate performed a sequential scan of 9,114 heap pages to
inspect 229 relevant recent rows. The former refill read loaded and sorted up
to 6,651 wide JSON rows to provide a 5,000-item page; the sort spilled 5 MB to
temporary storage.

The execution plans were collected with `EXPLAIN (ANALYZE, BUFFERS, SETTINGS)`.
PostgreSQL documents that `ANALYZE` executes the statement and that `BUFFERS`
reports cache and I/O use, so this is the appropriate evidence for an
indexing decision rather than an assumption about table size or configuration.

## Design

### Queue worker health

`queueWorkerHealthRead.mjs` owns the read contract. It uses two materialized
aggregate inputs:

1. Active `pending` and `processing` tasks provide counts and their latest
   start time.
2. `completed` tasks from the last hour provide a recent activity time.

The service combines the two timestamps without changing the health endpoint's
response shape or degraded-state rule. The migration adds these indexes:

| Index | Predicate and columns | Reason |
| --- | --- | --- |
| `idx_task_queue_health_active` | active status, then `started_at DESC` | Counts and activity read only active tasks. |
| `idx_task_queue_health_completed` | completed tasks, `completed_at DESC`, including `started_at` | The moving one-hour range is a bounded index range; `started_at` is available for an index-only read when visibility permits. |

### Metadata refill

`queueRefillCandidates.mjs` now has three explicit phases in one SQL statement:

1. `scan_bounds` freezes the high-water ID for the pass.
2. `scan` materializes only ordered movie and TV IDs, bounded by
   `REFILL_QUEUE_BATCH_LIMIT`.
3. The lateral candidate read loads media fields for the ID range the page
   covers, `(after, last page ID]`, with the page's own type and library
   filters, and applies existing provider, source-conflict, active-task, and
   observation rules. It never joins the page back to `media_server_items` by
   ID; see the December 2026 section below.

`scan_progress` always produces one row. The JavaScript reader treats a null
candidate as progress metadata, never as a media item. It advances only when a
full raw ID page was scanned and the frozen bound has not been reached. A
failed enqueue restores the previous cursor, preserving the existing retry
guarantee. The reader orders the already-bounded candidate array by ID after
the database read. That keeps queue behavior deterministic without restoring a
database sort of wide media payloads.

### December 2026: candidate read without an ID join

The first refill page took 2.7 s in production and 4.1 s locally, with 7,626
movie and TV items. `ANALYZE` was current; the misestimate is structural. When
every `library_ingestion_state` row is complete, the planner still expects the
cross-column `OR` and `IS DISTINCT FROM` filter to match every row. It
therefore estimates one row for the anti-join of `media_server_items` against
that table. With one outer row expected, joining the materialized 5,000-ID page
back to `media_server_items` as a nested loop looks free. In practice it
rescanned the page once per item: `Rows Removed by Join Filter: 38125000`.
Later pages could use an index nested loop, so the plan depended on the page.

The candidate read now selects the page's rows directly as the ID range
`(after, last page ID]`, which the `scan_progress` row already carries. The
same statement snapshot, type filter and library filter make that range hold
exactly the page's movie and TV rows. The page is no longer joined back to
`media_server_items`, and the range runs once because `scan_progress` always has
one row. The ID page stays narrow. Materializing whole rows in it read
`media_server_items` once but sorted wide rows to disk, and measured slower.

Joins remain in the candidate read, and the planner still chooses their order.
Each one is bounded by the range or by a small table:

- The ingestion-state anti-join reads `library_ingestion_state`, which has one
  row per library. Locally it is a hash anti-join that reads the table once.
  With a nested loop it would rescan that small table, not the page.
- The source-conflict anti-join probes `media_source_observations` by its
  primary key, `(library_id, media_server_id, external_id)`. That is one index
  lookup per range row.
- The `LEFT JOIN` to `libraries` matches by primary key against a table with
  one row per library.
- The active-task exclusion is `NOT (msi.id::text IN (SELECT ...))` over active
  `metadata_enrichment` tasks. PostgreSQL does not convert this form to a
  join. It reads the active tasks once into a hashed subplan and checks each
  range row against that set. `tq.payload->>'itemId' IS NOT NULL` keeps the
  result equal to the former `NOT EXISTS`, because a null in the set would make
  `NOT IN` reject every row. The planner hashes the subplan when it expects the
  set to fit in `hash_mem` (`work_mem` times `hash_mem_multiplier`, 8 MB with
  default settings). If it expects a larger active set, it falls back to an
  unhashed subplan that rescans the set for each range row. That needs an
  active queue estimated larger than that memory budget.

The former `NOT EXISTS` lookup was correlated. With stale `task_queue`
statistics (analyzed with no active tasks, then 5,000 tasks queued), the
planner read `task_queue` 1,667 times for one page. A correlated `LIMIT 1`
point lookup also stayed per item, and took 3.7 s in the independent review.

Locally, the first page went from about 4.1 s to about 0.43 s of execution.
Most of what remains is JSON decompression of `metadata` for the candidate
filters and output. Results are identical row for row, including progress
columns, for first, later, library-scoped and empty pages.

`queue-refill-candidate-plan.test.mjs` reproduces the ingestion-state
misestimate. Under default and forced join strategies it checks that each
`media_server_items` read and page read runs once, and that the work of every
plan node stays linear. Its stale-statistics case queues 5,000 active tasks
after `task_queue` was analyzed with none. It checks that `task_queue` is read
once and node work stays linear. `queue-refill-candidate-branches.test.mjs`
compares paged results with a whole-table reading of the same rules. It covers
every branch: missing analysis, TMDb due with an inactive library and the
attempt, retry and lease windows, ingestion holds, source conflicts, retry
ownership and active tasks.

## Alternatives

| Option | Advantages | Costs | Decision |
| --- | --- | --- | --- |
| Keep the aggregate `OR` query | Smallest code change | Reads historic queue rows on every health check | Rejected. |
| Add one broad `(status, completed_at)` index | One schema object | Does not express the active versus recent-completed access patterns; adds write cost to every row | Rejected. |
| Separate indexed health reads | Small, stable partial indexes; preserves endpoint contract | Two aggregate inputs and two index writes on status changes | Selected. |
| Filter then sort a candidate page | Existing behavior | Sorts wide payloads and can rescan an empty candidate set | Rejected. |
| ID-first keyset page with progress receipt | Bounded memory/I/O, deterministic pass boundary, automatic progress | A qualifying page can contain fewer than 5,000 candidates | Selected. |
| Use library- or provider-specific selection | May optimize one deployment | Couples correctness and performance to operator configuration | Rejected. |

## Security and accessibility

The new SQL has only fixed identifiers and bound values. The source-conflict
retention placeholder continues to be validated by
`sourceConflictAuthorityExclusionForMediaServerItem`, and no new API field is
introduced. This keeps the existing narrow response contract intact, consistent
with OWASP's guidance to expose only properties needed by an API operation.

The existing status surface remains unchanged. If these metrics later appear in
the UI, use a programmatically determinable status message so non-visual users
receive changes without focus being moved.

## Research basis

- [PostgreSQL: Using EXPLAIN](https://www.postgresql.org/docs/current/using-explain.html)
  describes using actual plans and buffer information to assess scans and I/O.
- [PostgreSQL: Examining Index Usage](https://www.postgresql.org/docs/current/indexes-examine.html)
  advises inspecting real workload and statistics before choosing indexes.
- [PostgreSQL: Multicolumn Indexes](https://www.postgresql.org/docs/current/indexes-multicolumn.html)
  explains why leading columns must match the query's constrained access path.
- [W3C Data on the Web Best Practices](https://www.w3.org/TR/dwbp/) supports
  preserving quality and provenance information that makes automated data
  processing understandable and trustworthy.
- [W3C WCAG 2.2 Status Messages](https://www.w3.org/WAI/WCAG22/Understanding/status-messages)
  defines the accessible status-message behavior for any future UI exposure.
- [OWASP API3:2023](https://owasp.org/API-Security/editions/2023/en/0xa3-broken-object-property-level-authorization/)
  recommends returning the minimum required properties and explicitly
  controlling response shapes.
