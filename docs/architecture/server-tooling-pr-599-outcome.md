# Server tooling PR 599 qualification outcome

Qualified the patch from GitHub head
`44417aee2890e3598d6840f0e4bef221397cb4df` on December 2, 2026 against
the patched December dependency baseline. The local patch had the same
Git patch ID as the upstream diff. A parsed comparison found only three
changed package entries and the corresponding development declarations.
[PR #599](https://github.com/cloudbyday90/Classifarr/pull/599) ·
[Design](server-tooling-pr-599-design.md)

| Package | Installed version | Role |
| --- | --- | --- |
| `@types/node` | `24.19.4` | Node 24 declarations shared with production dependency installations |
| `eslint-plugin-n` | `18.6.0` | Server development lint rules |
| `knip` | `6.48.0` | Server development dependency analysis |

Engine.IO, `@types/cors`, and Discord's `@types/ws` dependency use the
shared declaration package. The production dependency listing confirmed
that only the declaration artifact moved. The reviewed patch leaves
executable production dependencies and install policy intact.

## Local qualification

- Node `24.22.3` and npm `12.2.2` installed the server from scratch under
  the repository's strict lifecycle policy. `npm ls --all` accepted all
  three installed trees.
- Server typecheck and both lint passes succeeded. Both Knip modes matched
  the baseline with zero findings, using the existing configuration.
  The real lint and Knip contracts passed all 31 checks.
- Both isolated PostgreSQL restore suites passed all 11 checks. Testcontainers
  used the installed archive stack to load the schema into the disposable
  fixture before running the backup and mapping cases.
- Full and production-only npm audits found zero advisories in the final
  trees. OSV Scanner `2.7.1` returned zero findings with all three locks.
- Full server CI passed all 1,959 suites, with 65,051 tests passing and one
  skipped. Fresh statement coverage measured 89.29%. The client and server
  coverage ratchet passed. The final dependency suite passed 134 checks and
  skipped the Linux-only WASI check on Windows.

The combined `server/package-lock.json` SHA-256 is
`97d16c850f7816d8a7cdc93b1f86c77ecafe5007bca51171cc3cb4bf4b3123e2`.
The root and client lock digests match the
[security patch outcome](development-tooling-security-december-2026-outcome.md).

Qualify the separate CodeQL update next. Its workflow action pins and the
exact-SHA assertion need to advance together before acceptance.
[CodeQL qualification outcome](codeql-action-4395-qualification-outcome.md)
