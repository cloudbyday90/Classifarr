# ws and glob security updates, December 30, 2026

GitHub published several advisories on December 30 and 31, 2026 (UTC). The
dependency scan of `main` failed on them, and the pipeline stopped at the audit
of the server's runtime packages, before the unit tests and the image build.

## Findings

| Package | Installed | Used by | Advisories | First version without them |
| --- | --- | --- | --- | --- |
| `ws` | 8.23.1 | Discord gateway connection, part of the production image | [GHSA-rx28-c24h-x234](https://github.com/advisories/GHSA-rx28-c24h-x234), [GHSA-w7p6-25gg-jppr](https://github.com/advisories/GHSA-w7p6-25gg-jppr), [GHSA-8862-65x6-997w](https://github.com/advisories/GHSA-8862-65x6-997w), [GHSA-25qv-j4h4-x525](https://github.com/advisories/GHSA-25qv-j4h4-x525), all high | 8.23.4 |
| `glob` | 14.0.7 | Jest, coverage and Vue test tools, development only | [GHSA-c2rc-mfgr-7g6v](https://github.com/advisories/GHSA-c2rc-mfgr-7g6v), [GHSA-hp5p-9wvv-f553](https://github.com/advisories/GHSA-hp5p-9wvv-f553), [GHSA-ph72-6qx5-m2gq](https://github.com/advisories/GHSA-ph72-6qx5-m2gq), all medium, and [GHSA-w4g8-mp59-hhc3](https://github.com/advisories/GHSA-w4g8-mp59-hhc3), low | 15.0.14 |

Classifarr runs no WebSocket server. It is only the client of Discord's gateway,
so the `ws` findings need a harmful or impersonated gateway. The application
never loads `glob`.

## Changes

- Move the server's `ws` override to 8.23.4. The parent `@discordjs/ws` asks for
  `^8.17.0`, so the version is inside its range.
- Move the client's inactive `ws` override from 8.20.1 to 8.23.4. The client
  installs no `ws`; the old value would pin a vulnerable version if a package
  brought it back.
- Move both `glob` overrides to 15.0.20, the current release. Version 14 has no
  release without GHSA-ph72-6qx5-m2gq.
- Move both `minimatch` overrides to 11.0.31, because glob 15.0.20 asks for
  `^11.0.31`. `brace-expansion` stays at 5.1.6.

glob 15 removes the stream functions and needs Node 20 or 22 and later. The
packages that use it call `glob()`, `glob.sync()` and `globSync()`, which remain.
Our own compatibility test used the stream functions and moves to the iterator
functions, which replace them.

## Options

| Option | Benefit | Cost |
| --- | --- | --- |
| Update the existing overrides | Closes every finding with a small lock change | `glob` stays outside the ranges its parents declare, as before, and needs the compatibility tests |
| Update `ws` only | Unblocks the pipeline | The dependency scan stays red |
| Ignore the `glob` findings in the scanner | No major version | Hides real findings and later ones in the same package |

The first option is used.

## Verification

Generate the locks with scripts disabled, review every changed record, install
both workspaces with the strict script policy, and rerun the audits and an OSV
query. Reproduce the advisories against the old versions where that is possible
without timing, then run the complete server, client, tooling, database and
container checks.

Sources, read on December 30, 2026:
[ws releases](https://github.com/websockets/ws/releases) ·
[glob changelog](https://github.com/isaacs/node-glob/blob/main/changelog.md) ·
[minimatch changelog](https://github.com/isaacs/minimatch/blob/main/changelog.md)
