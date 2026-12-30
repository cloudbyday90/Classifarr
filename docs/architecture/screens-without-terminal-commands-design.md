# Screens without terminal commands

Date: 2026-12-29. Status: implemented.

## Problem

Three screens asked an operator to run a command in the container:

- The help for AI-response capture on the Command Center showed a status command. Its guide asked for a second one
  that checks the AI model.
- The migration report named a script when the report could not be read.
- The Graph page showed a command for its backfill. It assumed a container name and a wrong path, and named a file
  that does not exist, so it never worked.

A command assumes one kind of installation and gives access to the container. It also leaves the operator alone with
raw output.

## What changed

**Capture status.** The Command Center already showed everything that matters from the status command except the next
check. `readEvaluationActivity` now also reads `next_check_at`. The page shows it only while capture is on, and only
as the earliest time, because the worker still waits for idle time and its safeguards.

**Check AI model.** `POST /api/stats/evaluation-workload/model-check` uses the function behind the old command,
`readAdjudicationProviderStatus`. It reads the settings in a read-only transaction and then asks the Ollama server for
`/api/tags` and `/api/show`. It never generates text, loads a model, writes data or changes a limit.

- It needs an administrator, like the settings beside it, and allows six checks a minute.
- It ends after 15 seconds, or when the browser goes away.
- It is a `POST`, although it changes nothing, because it contacts another server. A page load, a prefetch or a
  repeated read must not do that.
- The answer holds only the time and a fixed status. The page has the plain text for each status. Server addresses
  and raw errors stay on the server.

**Migration report.** The text now says what to do in the app. The button becomes "Try again", and a link leads to
the GitHub issues.

**Graph page.** The command is gone. There is no button to run the backfill again, because the backfill already runs
at every start and a second run finds nothing new. The text says that rows without saved details stay empty.

**A check for the future.** `server/src/__tests__/screenCommands.test.mjs` reads the source of all screens and of the
server without comments, and fails when a text contains a terminal command. The command line tools in
`server/src/scripts` are left out.

## What stays

- The command line options `--source-pair-ai-budget-status`, `--source-pair-ai-provider-status` and
  `--configure-source-pair-ai-budget` of `runOperatorCorrectionPolicyEvaluation.mjs`, and
  `readMigrationDiagnostics.mjs`, for development and tests. No screen or operator guide needs them.
- The Docker Compose example on the SSL page. It shows a part of a configuration file, not a command.

## Limits

The check knows a list of common tools. It does not recognise a new tool, or a command that is put together from
several strings. It does not read the guides that a screen links to.
