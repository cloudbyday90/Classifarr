# ws and glob security update outcome

December 30, 2026 Eastern. Implementation of the
[design](ws-glob-december-2026-security-design.md).

The server installs `ws` 8.23.4. Both workspaces install `glob` 15.0.20 and
`minimatch` 11.0.31 for development tools. The locks also move `path-scurry`
from 3.0.0 to 4.1.8 and drop `minipass` and the extra copy of `lru-cache` in
the server, which `glob` no longer needs. No other package changed and none of
the changed packages has an install script. The locks were generated with npm
12.2.2 and scripts disabled.

The client's inactive `ws` override moved from 8.20.1 to 8.23.4. The client lock
still contains no `ws`.

## Review of the ws change

The complete difference in `ws/lib` between 8.23.1 and 8.23.4 was read. The
receiver copies the parts of an unfinished message, ignores data after an error
and no longer shifts a long array for every piece. Decompression ends when the
limit is exceeded. The client now also rejects a handshake with an unexpected
intermediate response or invalid compression parameters. Classifarr uses `ws`
only through `@discordjs/ws`, which sets a handshake timeout and nothing else.

## Controls

Six new cases reproduce advisories. All of them fail on the old versions and
pass on the new ones.

| Advisory | Observation with the old version | With the new version |
| --- | --- | --- |
| GHSA-rx28-c24h-x234 | One counted byte keeps 65,536 bytes alive | 1 byte |
| GHSA-w7p6-25gg-jppr | The parser continues after an error and reports a second message | Later data is ignored |
| GHSA-8862-65x6-997w | The decompressor reads the whole 82,683-byte frame | It stops before half of it |
| GHSA-25qv-j4h4-x525 | 200,000 pieces block the process for 10 to 18 seconds | About 10 milliseconds |
| GHSA-ph72-6qx5-m2gq | Files of the directory `x[y]` leak and `xy` disappears | Exact result |
| GHSA-w4g8-mp59-hhc3 | A pattern that starts in an excluded directory returns its files | No files |

GHSA-c2rc-mfgr-7g6v and GHSA-hp5p-9wvv-f553 need special root paths and have no
control of their own. The compatibility test for `glob` now uses the iterator
functions in place of the removed stream functions.

## Verification

- Strict clean installs and the full package trees passed for server and client.
  `npm audit` reports no findings for root, server and client, development
  packages included. OSV reports none for the new versions.
- 67,050 server unit tests passed, with 4 skipped. 8,785 client tests in 522
  files passed, with 2 skipped. The client build, both type checks, all linters,
  the dependency checks and 30 browser tests passed.
- 5,565 database tests passed, with 3 skipped. Two failed while other work on
  the same computer kept the processor and Docker busy.
  - The ingestion safeguard repair test passed three times out of three alone. It
    waits behind a lock that ends after 5 seconds.
  - The gateway cleanup test lost its database connection. Run side by side, it
    failed three times out of three with the previous packages and two out of
    three with the new ones. Repeated without that comparison, it passed three
    times out of six, including the last two. Two runs reached the time limit and
    one lost its connection.
- The first client run had one timeout: a linter test did not start within 10
  seconds. Its first start took too long with the previous packages too. Both
  versions need about 2 seconds afterwards, and the complete second run passed.
- The dependency tooling suite passed 323 tests with one skip. One Windows shell
  test fails on this computer, and it fails the same way without this change.
- The production image contains `ws` 8.23.4 and no `glob`. The zlib, schema,
  query statistics, startup, monitor, lifecycle, shutdown and queue checks passed
  with it, and so did the installation and upgrade acceptance check.

No version, tag, release or deployment is part of this change. An installation
receives the new `ws` with its next image update.
