# Logger persistence lock scope outcome

Errors and warnings logged from a closed database lock scope, or from the
`catch` of lock-holder work after its lock connection was lost, now persist
their `error_log` row and reach the Logs UI. Before, the wrapper's lock-scope
guard refused the logger's own INSERT, the row was lost and only the
rate-limited stderr fallback line remained. The logger now runs its one fixed
INSERT in a module-private `AsyncResource('LogPersistence')` created at module
evaluation. The lock-scope guard is unchanged for all other work. See the
[design and trade-offs](logger-persistence-lock-scope-design.md).

## What shipped

| File | Change |
| --- | --- |
| `server/src/utils/logging/loggerShim.mjs` | `persistenceContext = new AsyncResource('LogPersistence')` at module scope; only the fixed `INSERT INTO error_log ... RETURNING error_id` call runs inside `persistenceContext.runInAsyncScope(...)` |
| `server/src/__tests__/logging/persistenceLockScope.test.mjs` | New unit suite, 8 tests, real async context |
| `server/src/__tests__/integration/logging-persistence-lock-scope.test.mjs` | New PostgreSQL suite, 4 tests, real wrapper |

`utils/databaseLockScope.mjs` and `config/database.mjs` are unchanged. The
context is not exported, is not created in `setDb()` or per call, and accepts no
SQL or callback. Row preparation, `setDb`, the `_db` guard, the `try`/`catch`,
the fallback reporter and its fixed text, `error()`, `warn()`, `info()`,
`debug()`, dedupe and `persistToDb`'s signature are unchanged. No migration,
route, client, setting, log field, lock key or ownership baseline changed.
`ragLogger.insertErrorLog` and `comparisonIncidentLedger.warn` are documented as
deferred, with no code change.

## Verification

Run on Windows with Node 24.18.1 on 2026-12-10. The repository pins 24.22.3, and
the engine warning is expected.

- Scratch reproduction (real `database.mjs` with pg-pool and a fake socket, real
  lock scope, real logger), "today" mode exercising the real `loggerShim`:
  - Before: closed scope `error`, `warn` and `persistToDb` LOST with 0 INSERTs;
    failed-lease scope `error` and `warn` LOST, work refused with 0 work
    statements; deduped WARN first attempt LOST and the clean repeat suppressed.
  - After: all of those PERSISTED (3, 2 and 1 INSERTs); the failed-lease work is
    still refused with 0 work statements; non-log work from both contexts is still
    refused with 0 statements; the transaction cases still write the row on a
    separate client with `ROLLBACK` only on the transaction client; the
    unreachable database still makes exactly 3 connect attempts and ends LOST;
    the normal caller is still invoked synchronously, keeps its request context,
    stack frame and own store after `await`, but its store is no longer visible
    inside the wrapper query. The one fallback line printed now comes from the
    genuine-outage case only. The emulated "fix" mode and the anti-pattern case
    (a context captured inside a scope loses later rows) are unchanged, as
    expected.
- New unit suite `logging/persistenceLockScope.test.mjs` (8 tests; promise
  gates, no fake timers): closed scope persists `error`, `warn` and
  `persistToDb` with redacted metadata while detached work is refused; a failed
  lease's `catch` persists while `query` and `withTransaction` (real transaction
  helper) are refused and send nothing; a scope that closes while the row waits
  for its client no longer refuses it; a deduplicated WARN from a closed scope
  persists once and the clean repeat is suppressed; a row inside a rolled-back
  transaction is kept on another client, also inside an open scope; a normal
  caller keeps synchronous invocation, the seven parameters, its request context
  and its own store, while the query sees no caller store; a database registered
  inside a scope keeps persisting after the scope closes (capture point); and an
  unreachable database behind the real wrapper (fake pool, two retries) ends in
  `null` after three bounded attempts per row from both a closed scope and a
  normal context, with exactly one fixed fallback line and nothing derived from
  the failure.
- Against the unfixed `loggerShim.mjs` the unit suite failed 6 of 8 tests:
  closed scope, failed lease, closing during the write and deduped WARN as
  required, plus the normal-caller test (the query saw the caller's store) and
  the outage test (the closed-scope row was refused instantly, 3 instead of 6
  connect attempts). The transaction and capture-point tests pass either way.
- New PostgreSQL suite `logging-persistence-lock-scope` (4 tests, disposable
  Testcontainers database, real `createDatabaseModule` registered with `setDb`):
  - A row logged from a promise detached inside `withSessionAdvisoryLock`
    persists with the expected level, module, message and redacted metadata;
    an INSERT from the same promise rejects with `database_lock_scope_closed`
    and writes nothing; the advisory lock is released and every pool client is
    idle.
  - Inside the callback the lock backend's pid is read through the scoped
    `query` and terminated with `pg_terminate_backend` on the fixture pool. After
    the lease signal aborts, `db.query`, `db.withTransaction` and a nested
    `db.withSessionAdvisoryLock` reject with the lease's connection error and
    write nothing to a fixture table; `logger.error` in the `catch` returns an id
    whose row exists; the outer call rejects with the same error; both locks are
    gone and the wrapper's pool serves `SELECT 1` again.
  - A row logged inside a `withTransaction` that throws is present; the
    transaction's own fixture insert is absent.
  - A second real wrapper connected through a local TCP relay acquires and
    releases a lock; the relay is then closed. A row from the closed scope and a
    row from a normal context both resolve `null` within 5 s, with exactly one
    fixed fallback line, no row and a healthy fixture pool.
  - Against the unfixed `loggerShim.mjs` the first two tests failed (id `null`,
    no row) as required. The outage test also failed in the full run only
    because the first test's refusal had already consumed the shared 60 s
    fallback interval (0 lines instead of 1); run alone on the unfixed tree it
    passed. The rollback test passes either way.
  - Passed in three runs after the change.
- Focused PostgreSQL suites `logging-persistence-lock-scope`,
  `logging-persistence-fallback`, `logging-data-projection`, `logs-lifecycle`,
  `requestIdentityDiagnostics`, `queue-startup-performance-receipt`,
  `enrichment-retry-wakeup-lock-scope`, `comparison-incident-recovery`,
  `automatic-source-pair-evaluation`, `description-refresh-attribution`,
  `representative-refresh-attribution` and
  `inventory-refresh-readiness-diagnostics`: 12 suites, 88 tests passed.
- Focused unit suites (logging, logger, logs and log routes, log data
  projection, database client ownership, startup receipt lifecycle, scheduler
  receipt, enrichment retry wake-up and service, scheduler family, startup
  preflight, error handler, bug report): 44 suites, 582 tests passed.
- `npm --prefix server run test:unit`: 1,962 of 1,966 suites and 65,374 of
  65,436 tests passed, with one existing skip. The 61 failures are
  environmental: three suites (60 tests) need `openssl` on `PATH` and passed
  when rerun with OpenSSL added, and one `node24SecurityRuntime` test (DNS NUL
  input error code) checks the pinned Node 24.22.3 runtime.
- `npm --prefix server run lint` (no warnings), `npm --prefix server run
  typecheck`, `npx knip` (default, and `--production --dependencies`),
  `npm run lint:docs` and `npm run inventory:ownership:check`: passed. The
  ownership gate needed no refresh; neither logger file has a review entry.

## Limitations

The observation criterion in the design has not run; it needs a separately
authorized build of the test instance after the current soak. With the database
actually down, a log call from a lost-lock scope now waits for the wrapper's
bounded connect retry (about 16 s worst case with defaults) instead of being
refused at once. `error_log` row counts rise by the rows that were previously
lost; this includes the embedded isolation drill's zero startup `ERROR` rows
probe, which runs only in its container drill and is not part of the normal
suites; a red result there would be a real error. Rows from closed or failed
scopes carry their error text and stack into the Logs UI and bug reports under
the existing projection rules. `ragLogger.insertErrorLog` and
`comparisonIncidentLedger.warn` still write in the caller's context. A log call
inside a transaction or lock callback still needs a second pool client.

## Next recommendation

After the current soak, include this change in the next authorized test-instance
build and observe it for 24 hours against the design's criterion. Revisit
`ragLogger.insertErrorLog` only with evidence of a scoped caller. The remaining
writers are closed in the
[error log writers follow-up](error-log-writers-lock-scope-follow-up.md), which
adds the `RAGLogger` reopen criterion to that observation and lists the next
items.
