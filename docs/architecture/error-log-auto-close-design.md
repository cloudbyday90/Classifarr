# Closing recovered error log entries

Date: 2026-12-26. Status: implemented. Scope: open entries in Settings → Logs.
Retention, the cards and the export are unchanged.

## Problem

Every warning and error stayed open until somebody resolved it by hand. After a
short outage the list was full of problems that no longer existed, and the few
that still needed attention were hard to find.

## Decision

An entry closes by itself only when a later event proves that its problem has
recovered. Without proof it stays open. That a scheduled task ended without an
error is not proof: handlers also return early when they are not due, cooling
down, busy or deferred, and some catch their own errors.

| Entries | Proof |
| --- | --- |
| "Failed scheduled task" for seven background tasks | The same task reports that it finished its work |
| "Description refresh unavailable" | The description refresh reports that it is up to date |
| Library comparison is being retried | A comparison is verified; see [comparison warning recovery](comparison-incident-recovery-design.md#update-2026-12-26-older-warnings-close-too) |
| "Library sync skipped source items" | A full sync of the same library skips nothing |
| "Scheduled Ollama preflight failed" | A scheduled check passes for the same host, port and model |

A new warning about skipped items also closes the older ones of the same
library, because it replaces them. Its note says that the problem is not fixed.

Everything else stays open. This includes other scheduled tasks, failed queue
tasks and classification problems, because nothing proves their recovery.

## Rules

- **Only older entries close.** The cut-off is the start of the proving run, by
  the clock of the database.
- **Frequent failures keep one entry open.** With three or more matching entries
  in the 24 hours before the proving run, the newest stays open and the older
  ones close. It closes once fewer than three fall into that time. This applies
  to scheduled tasks, the description refresh and Ollama checks. Comparison
  warnings are never held.
- **No evidence is lost.** A close sets the resolved fields with a fixed note
  and adds the metadata key `automaticRecovery` with the kind, the proof, the
  number of entries in the day before and the time. An entry that somebody
  already resolved is not touched.
- **Closing is optional work.** No task, sync or check waits for it or fails
  with it. A failed close writes one debug line, never a warning or an error,
  because that would be a new open entry.
- **At most one look an hour for each problem.** The first proof after a restart
  looks at once, and so does the first one after a new failure. The later looks
  pick up entries that were written late or held back.

## Mechanism

`errorLogAutoClose.mjs` holds the statement and the times of the next look.
`schedulerTaskRecovery.mjs` lists the tasks and the reports that prove a
recovery. The task runner, the reporter for skipped items and the Ollama check
call them.

- The statement runs in its own short transaction (3 seconds for a statement, 1
  second for a lock, 5 seconds in total), skips entries that another session
  holds, and closes at most 500 entries at a time, eight times in one call.
- It runs in its own async context, as the log writer does. A library sync holds
  a database lock, and nobody waits for the close. Without this, the end of the
  lock would refuse it.
- Waiting for a free connection does not move the cut-off.
- The filter goes through the same projection as the stored metadata, so an
  Ollama check without a model still finds its entries.
- The database module is loaded with the first close. Importing the reporter or
  the runner creates no connection pool.

## Logs screen

The list opens on Unresolved. The two pre-filtered views, the handoff from AI
Settings and the Retry Audit Trail, show every status, and clearing them returns
to Unresolved. A status that the operator picks inside such a view stays until
the view is cleared. The details of a resolved entry show when it was resolved
and the note.

## Update of an installation

There is no migration and no setting, and nothing closes at startup. Entries
that are open at the update close at the first proof afterwards, by the same
rules. Entries whose task, library, host or model never proves a recovery stay
open until somebody resolves them or retention removes them.

## Limits

- In the hour that repeats when clocks go back, an entry can close one look
  late. With two server processes, a failure that the other process writes just
  after a proving run began could close.
- An entry that is held because of frequent failures has no special mark.
- How often comparison is deferred is visible only in the 24-hour and 7-day
  cards and in the metadata of the closed entries.
- Resolving an entry by hand from a window that was opened before it closed
  replaces the automatic note.
- A recovery of TMDb observations has an exact proof too and can be added later.
