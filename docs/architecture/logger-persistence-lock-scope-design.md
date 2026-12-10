# Logger persistence lock scope

Date: 2026-12-10. Status: implemented; see the separate
[outcome](logger-persistence-lock-scope-outcome.md). Predecessors:
[enrichment retry wake-up lock scope](enrichment-retry-wakeup-lock-scope-design.md)
and the [startup telemetry follow-up](startup-telemetry-lock-scope-follow-up.md).

## Decision

`LoggerShim.error`, `LoggerShim.warn` and the exported `persistToDb` write
their `error_log` row with the fixed `INSERT INTO error_log ... RETURNING
error_id` statement. They now run that one statement, and only that statement,
inside a module-private `AsyncResource('LogPersistence')` created when
`utils/logging/loggerShim.mjs` is evaluated. The row no longer inherits the
caller's async context, so a closed or failed database lock scope can no longer
refuse the row that reports it.

`utils/databaseLockScope.mjs` and `config/database.mjs` are not edited. Every
other wrapper operation issued from a closed or failed scope is still refused.

## Mechanism and evidence

- Bootstrap registers the `config/database.mjs` wrapper with `setDb()` once,
  after migrations and outside every lock scope (`startupPreflight.mjs`). The
  queue recovery handoff CLI does the same; tests register doubles, raw pools or
  `null`.
- `persistEntry` prepares every row value synchronously in the caller's context
  (error extraction, projected metadata, system context, request context from an
  explicit `req`, stack), then calls `db.query(...)` synchronously, awaits it and
  returns `error_id`. Any failure ends in the shared fixed stderr fallback
  (`Classifarr log persistence unavailable; check logging and database health.`,
  at most one line per 60 s) and `null`.
- The wrapper's `query` begins with `lockScope.assertHealthy()` and checks again
  after pool acquisition. The lock scope is an `AsyncLocalStorage` array of
  `{ lease, closed }`; any closed entry or failed lease throws.
- Before this change the INSERT ran in the caller's context. Two modes lost the
  row: a continuation, timer or handler created inside a
  `withSessionAdvisoryLock` callback that logs after the callback settled
  (`database_lock_scope_closed`), and the ordinary `catch` of lock-holder work
  after the lock connection dropped (the lease's connection error). A third
  variant, the scope closing while the INSERT waits for a pool client, failed at
  the second check.
- A deduplicated WARN records its fingerprint before persistence, so a refused
  first attempt left nothing in `error_log` for the whole dedupe window.
- The local test instance logged 238 `database_lock_scope_closed` errors and
  exactly 238 fallback lines before `545955ad7`; none reached `error_log`. The
  enrichment wake-up defect stayed out of the Logs UI for ten weeks for this
  reason. No field occurrence of the failed-lease mode was found, and no known
  code path produces the closed-scope mode after `545955ad7`. This is a
  diagnostic-integrity fix for the next defect of this class and for any real
  lock-connection loss.
- A scratch reproduction with the real wrapper (pg-pool and a fake socket), the
  real lock scope and the real logger confirmed both modes and the dedupe
  amplification, and confirmed that rows written inside a transaction already
  used a separate autocommitting client.

Not defects: the INSERT never joins a caller's transaction (the wrapper's
`query` always checks out its own client and `withTransaction` stores nothing in
async context), and nothing under `utils/logging/` reads an
`AsyncLocalStorage`. Request context reaches the logger only through the
explicit `options.req` argument; there is no request or correlation store. A
fully neutral context therefore drops nothing the row needs.

## Why a log row is not lock-holder work

The guard exists to "stop subsequent wrapper operations after an enclosing
session lock is lost": work that assumed exclusive ownership must not continue
once ownership is gone. An `error_log` row is not that work. It is append-only,
reads and changes no lock-protected state, and no decision depends on its
absence. It already runs on its own autocommitting pool client, outside the
caller's transaction. The same write is allowed from a healthy open scope, so
the change removes a context-dependent refusal of an existing write rather than
adding a new kind of write. The refused row is the report of the refusal or of
the lock loss, so the refusal defeated the guard's own observability.

Logs from failed-lease open scopes persist as well as logs from closed scopes.
The handler's `catch` after a lock-connection loss is the most useful row, and
telling the modes apart would require the logger to inspect the private scope.

## Capture point

The resource captures the async context current at construction. It is created
at module evaluation of `loggerShim.mjs`, never lazily, never per call and never
in `setDb()`. `config/database.mjs` statically imports the logger, so the
logger module is evaluated before `createDatabaseLockScope()` can run; no
database lock scope can exist at that moment. The other async-context owners
(`mediaSyncDatabaseScope`, the Ollama scopes) import the database module, and
therefore the logger, first as well.

Creating the resource in `setDb()` (the earlier recorded suggestion) would make
correctness depend on where `setDb` is called. A resource captured inside a scope
keeps that scope, and once it closes every later row, including rows from clean
callers, is lost silently. `setDb` is also called from a CLI script and from test
bodies, so module evaluation removes the constraint instead of documenting it. A
unit test registers the database inside a scope and shows a clean caller still
persists after it closes.

## Invariants

- **Lock-scope guard unchanged.** `db.query`, `db.withTransaction` and
  `db.withSessionAdvisoryLock` issued by callback work from a closed or failed
  scope are refused as before. Unit and PostgreSQL tests pin this next to the new
  behaviour.
- **No general bypass.** The context is module-private and not exported. The
  only code that runs in it is the registered database's `query` for one literal
  statement with seven bound parameters. No option, caller-supplied SQL or
  callback crosses it.
- **No retry, replay, queue or spool.** The write is still one attempt, as the
  [fallback design](logging-persistence-fallback-design.md) requires. The
  wrapper's bounded acquisition retry is the only retry, as today.
- **Genuine unavailability stays a fallback.** Connection, statement and schema
  failures still return `null` with the fixed, rate-limited stderr line. Its text
  and interval are unchanged.
- **Transaction independence unchanged.** The row is still written on its own
  autocommitting client and survives the caller's rollback.
- **Call timing and return value.** `db.query` is still invoked synchronously
  within `error()` and `warn()`; `runInAsyncScope` returns the callback's
  promise and rethrows a synchronous throw into the same `catch`. Levels,
  `skipDbPersist`, `persistStack`, dedupe and the returned `error_id` are
  unchanged.
- **Row content and redaction.** Values are prepared exactly as before in the
  caller's context. No column, field or log line is added.
- **Authorization, admission, cancellation.** No route, permission, lock key,
  scheduler admission rule or operator action changes.

Lifecycle: the resource lives as long as the module. `emitDestroy()` is not
called and `setDb(null)` does not reset it; it holds no reference to the
database object.

## Trade-offs and behaviour that becomes real

- **Outage latency in lost-lock scopes.** With the database actually down, a log
  call from a failed-lease scope was refused at once. It now attempts a pool
  connection through the wrapper's bounded retry: three attempts with 250 ms and
  500 ms backoff, and with the default 5 s connection timeout a silent network
  drop can take about 16 s before `null`. Most call sites do not await the
  logger; the eight that do already have this latency in every unscoped context.
  Each floating call is one pending acquisition, bounded by the pool's queue and
  timeout.
- **One pool client per row.** A log call from a closed scope now uses one pool
  client briefly, as from any healthy context. A log call inside a transaction
  or lock callback still needs a second client while the caller holds the first;
  that hold-and-wait shape is unchanged and outside this change.
- **Rising `error_log` counts.** Consumers that count rows
  (`aiProviderCapabilityMetrics*Repository`, `classificationRagLoopRollout`, the
  embedded isolation drill's zero startup `ERROR` rows probe) now see rows that
  previously went missing. That is the correct count; a drill that turns red
  because of it has found a real error.
- **Newly visible content.** Messages produced in closed or failed scopes,
  typically `database_lock_scope_closed` or a pg connection error text plus a
  stack, now appear in the Logs UI and bug-report exports under the existing
  projection rules. They contain nothing beyond what stdout already carries; no
  new redaction rule is needed.
- **Other stores dropped.** The INSERT runs with no caller store at all, not only
  without the lock scope. Nothing on that path reads another store today; a
  future wrapper feature that attributes queries to a caller store would not see
  it for log rows.

## Options considered

| Option | Decision |
| --- | --- |
| (a) Neutral `AsyncResource` created at module evaluation, wrapping only the fixed INSERT | Chosen. One file, a few lines; the reviewed precedent of the receipt services and the retry wake-up; works for every registered object; no state, timer or queue. |
| (a2) Same, created in `setDb()` | Rejected. Correctness would depend on where `setDb` runs; a capture inside a scope silently loses every later row. |
| (b) Lock-scope-specific exit exported from `databaseLockScope` or `database.mjs` | Rejected. Edits the two most shared, digest-pinned modules and adds a public general bypass; `exit()` is experimental. |
| (c) Dedicated diagnostic write in `database.mjs` that skips the check | Rejected. Same blast radius as (b) and a knowledge cycle with the logger. |
| (d) Async queue drained from a neutral context | Rejected. Breaks the returned `error_id` and synchronous-call contracts and needs ordering, bounds and a shutdown flush; the fallback design excludes it. |
| (e) Write through `db.pool.query` | Rejected. Silently changes the write path and depends on the registered object's shape. |
| (f) Fix call sites | Rejected. Unbounded and unenforceable; the `catch` inside the callback is the natural place to log. |
| (g) Accept the stderr fallback | Rejected. One fixed line per 60 s cannot say what was lost and is not visible in the UI. |

## Not covered

- `utils/ragLogger.mjs` `insertErrorLog` and
  `services/comparisonIncidentLedger.mjs` `warn` write `error_log` rows through
  their own queries and keep the caller's context. The ledger write is
  intentionally transactional with its ledger row on the lock session and must
  not be detached. `ragLogger` has no scoped caller as traced and no observed
  occurrence; routing it through this context would need the context exported,
  which would weaken "module-private". Both are closed in the
  [error log writers follow-up](error-log-writers-lock-scope-follow-up.md).
- The fallback line still cannot say what was lost, and dedupe still consumes its
  window before persistence; that is harmless once the first attempt is no longer
  refused.
- The rate limiters named as latent in the wake-up design remain documented only.

## Completion condition

Unit tests with real async context and PostgreSQL tests with the real wrapper
prove that rows from closed scopes, failed-lease scopes and scopes that close
during the write persist; that non-log work from those contexts is still
refused; that transaction rollback and normal callers are unchanged; and that a
genuine outage still ends in `null` and one fixed fallback line. After a
separately authorized build is running, the observation criterion is: no stderr
fallback line while the database is healthy, a matching `error_log` row for any
`database_lock_scope_closed` or lock-connection-loss `ERROR` on stdout, and no
new slow-query or pool-wait pattern attributable to log INSERTs. Zero such events
is also a pass.

## Next deferred item

Decide, with evidence, whether `ragLogger.insertErrorLog` needs the same
treatment. Leave `comparisonIncidentLedger` coupled to its transaction.
Closed in the [error log writers follow-up](error-log-writers-lock-scope-follow-up.md):
no scoped caller as traced, so documentation plus a characterization suite, with
a reopen criterion; the ledger stays transactional.
