# Testcontainers and migration test teardown results

December 29, 2026. See the [scope and checks](testcontainers-migration-teardown-design.md).

## What failed

The fixture pool could finish `end()` while its last idle connection was still
closing. Dropping the database with `FORCE` then caused PostgreSQL to terminate
that connection. Jest attributed the late `57P01` to the timeout test that
opened it. That test checks a different session for `25P04`.

In a local regression experiment, delaying only the final idle client's
disconnect by 150 ms reproduced the CI failure on both Testcontainers 12.2.3
and 12.2.4. Both runs showed the same idle listener and 27 uses of the client
as the failed CI job. Ordinary database removal passed with that delay.

The permanent test holds a real connection open, limits the cleanup probe to
300 ms and checks that PostgreSQL cancels the drop and the connection still
works. Restoring `FORCE` made this test fail. The probe discards its separate
administrative connection. Normal teardown keeps its original time limits.

## Local verification

- Ran the migration and Testcontainers suites three times on the original
  versions and three times with the fix on 12.2.4. All six ordinary runs passed.
- With the new regression test, 79 tests in nine PostgreSQL integration suites
  passed, including rollback, diagnostics, lock reacquisition and Docker log
  cleanup. All 209 targeted unit tests passed.
- The server lock matched [#620](https://github.com/cloudbyday90/Classifarr/pull/620).
  Only the two development packages changed. A clean install, the dependency
  tree check and a full server audit including development packages passed
  with Node 24.22.3 and npm 12.2.2. The audit reported zero vulnerabilities.
- Server lint, type checking and both Knip modes passed. The tooling suite
  passed 312 tests on Windows and skipped the Linux-only WASI check.
