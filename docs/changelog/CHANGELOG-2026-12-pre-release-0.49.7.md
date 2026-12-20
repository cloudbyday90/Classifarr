# Changelog Archive: December 2026 v0.49.7 Development

> Original Unreleased entries from `23c54209da1e9319f09c1626e965ba4220d8ab6e`
> preserved on 2026-12-20 before consolidation for release review.

[Root changelog](../../CHANGELOG.md) | [Changelog review](../architecture/release-0.49.7-beta-changelog-review.md)

## [Unreleased]

### Changed

- **Code scanning** — Update all four CodeQL Action pins to `4.39.7` and
  advance the exact revision asserted by the workflow tests.
- **Server dependencies** — Update helmet to `9.0.0`, express-rate-limit to
  `8.7.6` and js-yaml to `5.6.0`. Verify that the application and restore
  security headers are unchanged in every header configuration.
- **Server tooling** — Update `@types/node` to `24.19.5` and Knip to `6.55.0`.
- **Rate limiting** — Use express-rate-limit's named `rateLimit` export, which
  removes its default-export deprecation warning. Lint rejects the default
  export, including a dynamic import. Limits and responses are unchanged.
- **Test reliability** — Server and client tests that start a separate Node
  process share one helper. It ends a stuck process and every process it
  started after a fixed 60 seconds, and reports the command, elapsed time and
  end of the error output. Tests no longer fail when a busy machine starts
  processes slowly. A check rejects new tests that start Node directly.
- **History status** — History shows a Status column. The record detail shows
  the status, its reason and links to the retry task or the newer record. The
  detail heading reads "Final Outcome" only for a final result.
- **Slow-query warnings** — Each warning names the operation that ran the
  query: the scheduled task, the queue task type or the API route pattern. It
  never includes query values, addresses or query strings. Setting
  `POSTGRES_SLOW_QUERY_THRESHOLD_MS` to `0` now turns the warnings off, as
  documented, instead of logging every query. A value that is not a whole
  number keeps the `500` ms default.
- **Needs Attention** — The count matches the list, with no seven-day limit.
  The panel shows the last automatic re-run of waiting decisions: when it ran
  and how many decisions it re-ran, skipped or could not re-run.

### Removed

- **Prompt queue endpoints** — `GET /api/prompts/pending`,
  `GET /api/prompts/batch` and `POST /api/prompts/:id/respond` return `410`
  with directions to the Command Center. `GET /api/prompts/:id` is unchanged.

### Fixed

- **Slow queue refill** — The scheduled search for items that still need
  metadata took two to four seconds every few minutes on libraries of a few
  thousand items, because the database compared every item with every item on
  the page. It now reads each page once and checks queued work in a single
  pass, so its cost grows with the page, not with the page times the library.
  The items it finds are unchanged.
- **Records stuck waiting** — On upgrade, every History row that earlier
  versions left waiting is repaired, and the waiting status is retired. A row
  with a newer record for the same item is marked as replaced by it. A row
  whose task is still running links to that task. A row whose task ended, or
  whose outcome is unknown, becomes failed with a manual Retry Classification
  action. Rows are never deleted, each repair is noted on the row, and their
  unread notifications are marked read.
- **Retried records that never showed their result** — When a classification
  task started from a History row finishes, the row now links to the record
  the task saved and shows "Replaced by newer record". A task that finishes
  without saving a record shows "Re-run found nothing to record". A task that
  saved a record and then failed links to that record. Before tasks are removed
  from the queue, including by the automatic cleanup, their History rows are
  updated. A daily check updates any row left over, including rows from earlier
  versions, using only exact evidence; a row with no evidence left shows
  "Re-run finished; result not linked". The Command Center shows the check's
  last result.
- **Stale decisions** — The daily re-run of unanswered decisions no longer
  leaves a History row in `pending`. It uses the classification retry path: the
  original row becomes reclassified with a link to its new task, a duplicate
  live task is not created, and its in-app notification is removed. Each item
  is re-run automatically at most once, including items re-run by earlier
  versions.
- **Retry tasks that end without a result** — When a classification task
  started from a History row fails for good, is cancelled or is dismissed, the
  row is reopened as failed with a Retry Classification action. Retrying the
  task from the queue restores the original link. A new task column records
  which History row each retry task came from.

### Security

- **Version parsing** — Update every semver copy in both workspaces to address
  GHSA-rfgr-cjwv-66j6: `7.8.6` for jsonwebtoken and the development tooling,
  and `6.3.2` for the server's remaining 6.x tooling copy.
- **Client build tooling** — Update the exact Vite pin to `8.3.7` to address
  GHSA-p4f5-76q4-ffq7. Verify the production build, production policy route
  assets and client tests.
