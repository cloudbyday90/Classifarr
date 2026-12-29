# Testcontainers and migration test teardown

December 29, 2026, based on `63c89366f` and [PR #620](https://github.com/cloudbyday90/Classifarr/pull/620).

The [database job](https://github.com/cloudbyday90/Classifarr/actions/runs/52558830364/job/162620322698)
reported `57P01` on an idle client already closing. The migration test expects
[`25P04` (transaction timeout)](https://www.postgresql.org/docs/18/errcodes-appendix.html)
on its separate maintenance connection. Distinguish those events before
attributing the failure to [Testcontainers 12.2.4](https://github.com/testcontainers/testcontainers-node/releases/tag/v12.2.4).

## Scope and checks

- Use the existing PostgreSQL 18 container and generated `cf_schema_` database
  only. Run one suite at a time, first on 12.2.3 and then on 12.2.4. Repeat
  with the final idle client's disconnect delayed to expose the shutdown order.
- If the [pool](https://node-postgres.com/apis/pool) finishes before PostgreSQL
  sees the disconnect, use ordinary [DROP DATABASE](https://www.postgresql.org/docs/18/sql-dropdatabase.html)
  after closing the pool. PostgreSQL can wait for the client to leave and
  report a busy database if it stays. Keep identifier validation. Never
  terminate another session, retry SQL or discard an unexpected pool error.
- Keep the one-second test budget, failure diagnostics, rollback, empty ledger
  and successful lock reacquisition checks. No change to application code,
  database migrations, live services or recovery behavior.
- Update both server development packages together. Review the regenerated
  lock, keep install policy intact and run the Testcontainers and integration
  checks. A production failure would need separate investigation.
