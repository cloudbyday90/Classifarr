# Child-Process Tests: Hang Guard And Diagnostics

Server and client tests that run a Node fixture or script as a child process
use one helper:

- server: `server/src/__tests__/helpers/nodeFixtureProcess.mjs`
- client: `client/src/__tests__/helpers/nodeFixtureProcess.js`

## Why

Fixed child-process timeouts of 5–15 s failed under full-suite load, when a
fixture can take two to four times longer than it does alone. The failures
discarded elapsed time and signal, so they could not be diagnosed.

## Contract

- `runNodeFixture(args, { env, cwd, input, maxBuffer, timeoutMs, encoding })`
  runs `process.execPath` with `args` and resolves with `stdout`, `stderr`,
  `code` (`status` is the same value), `signal`, `killed`, `timedOut`,
  `maxBufferExceeded`, `stdinError` and `elapsedMs`.
- It rejects only when the process cannot be started, with
  `could not start <command>: <reason>`. An input that cannot be written
  stops the fixture at once and resolves with `killed` and `stdinError` set.
  A closed pipe (`EPIPE`, or `EOF` on Windows) is not an input failure: the
  fixture simply did not read its input.
- Output is kept up to `maxBuffer` bytes per stream and decoded once, so text
  cut at the limit never ends in a split character.
- The timeout is a **hang guard** (`NODE_FIXTURE_HANG_GUARD_MS`, 60 s), not a
  speed budget. A test that asserts speed keeps its own named budget and
  measures it, for example `BRACE_PARSER_TIME_BUDGET_MS` in
  `braceExpansionDependency.test.mjs`.
- Each test that spawns uses a runner timeout of at least
  `NODE_FIXTURE_TEST_TIMEOUT_MS` (90 s), so the guard fires before Jest or
  Vitest abandons the test.
- `assertNodeFixtureSucceeded(result)` requires exit code 0.
  `assertNodeFixtureExited(result)` accepts any exit code for tests that
  expect a failure code. Both reject a hang-guard kill, a signal or an output
  overflow.

## Reading A Failure

The assertion message has this form:

```text
Node fixture node --max-old-space-size=128 probe.mjs (+1 arguments) killed by the 60000 ms hang guard
elapsed: 60012 ms; hang guard: 60000 ms; killed: true; exit code: null; signal: SIGKILL
stdout: 0 characters
stderr tail:
...
```

- **Killed by the hang guard:** the fixture did not finish. It is a hang, not
  slowness.
- **Exited with code N:** the fixture failed. Read the stderr tail, which is
  the last 2000 characters.
- **Exceeding its output limit:** the fixture wrote more than `maxBuffer`.
- **Input could not be written:** the helper stopped the fixture because its
  `input` failed (the error code is shown).

The summary names the node options and the script file only. Options that
take a value (`--import`, `-r`, `--loader`, `--input-type`, `--env-file` and
similar) consume it. Code passed through them is masked as `<inline source>`:
`-e`/`-p` and `--eval=`/`--print=` source, and `data:` URLs given to
`--import`, `--require` or `--loader`. A module path is shown by file name and
other values as `<value>`. The summary never includes later arguments or the
environment.

## Process Cleanup

On a hang-guard kill, output overflow or input failure, the helper ends the
whole process tree:

- Windows: `taskkill /T /F` on the running child.
- POSIX: the child starts as a process-group leader, and the helper signals
  the group. The group is signalled even when the leader has already exited,
  so a grandchild that still holds the output is ended. The group is
  signalled once more when the run finishes, which ends grandchildren that
  were left running without the output.

Windows has no process groups, and `taskkill /T` cannot walk the tree from a
parent that has exited. A grandchild that outlives its parent there is not
ended by the helper.

Children still running when a test file finishes are ended in `afterAll`.
Interrupting the runner from a terminal (Ctrl+C) can still leave a POSIX
child, because the child runs in its own process group.

## Enforcement

`nodeFixtureProcessUsage.test.mjs` (server) and
`nodeFixtureProcessUsage.test.js` (client) fail when a test file uses
`child_process` and spawns Node directly.

- **Scope:** the server check scans every `__tests__` directory under
  `server/src`, matching Jest's `testMatch`. The client check scans
  `client/src/__tests__`, where Vitest collects tests. Helpers are scanned too.
- **Using `child_process`:** a named, default or namespace import,
  `require()`, or a dynamic `import()`.
- **Spawning Node:** `process.execPath`, `process.argv0` or
  `process.argv[0]`; any `fork` (named import, destructured, or a
  `childProcess.fork` member); or `spawn`/`execFile` (and their `Sync`
  forms) with `'node'` as the program. A command line inside a shell string
  is not parsed.

The allowlist is exact, and every entry states its reason. The server
allowlist covers:

- the helper and its own tests;
- a test of the Docker check runner's own timeout handling;
- integration fixtures that need IPC `fork` or a long-lived server process.

A test that passes `process.execPath` to a product runner (for example
`registryCommand` or `runRepairBackupChild`) is testing that runner's own
timeout and limits. These tests do not import `child_process`, so the check
does not flag them.
