# v0.49.6-beta changelog review

Reviewed on 2026-12-13 from main at
`e5cdf11c38e62152979d96c6e9849b9a756bd0ea`. The comparison starts at the
previous published tag, `v0.49.5-beta`. It spans 157 commits and 751
changed files before release preparation.

## Archive fidelity

- The [development archive](../changelog/CHANGELOG-2026-12-pre-release-0.49.6.md)
  retains the complete original Unreleased section. Its normalized section
  SHA-256 is `d346f48b37b3a27c4bc8c0f4dafba957978a54e38d39e41f1bf07b95653a7aa0`.
- The [November release archive](../changelog/CHANGELOG-2026-11-release-0.49.4.md)
  retains the complete v0.49.4-beta block. Its normalized section SHA-256 is
  `ea7ed0cb7b65f27bcce98c8d18b3225311c6376a12ba2252a4aa3de1812bb4e5`.
- Both sections were compared against the Git blob after trimming trailing
  blank section separators. Historical references retain their repository-root
  interpretation. The v0.49.5-beta section stays in the root changelog
  unchanged.

## Coverage review

| Changed system | Operator-facing result retained |
| --- | --- |
| Scheduler and background work | Bounded concurrent scheduled tasks, no pool hold-and-wait stalls, enrichment retry wake-ups armed outside the caller's lock scope |
| Logs and diagnostics | Error log rows saved from closed or lost lock scopes, fixed RAG log cause IDs, saved comparison incident deferred notice |
| Native policy reconciliation | Classified connection failures, repaired control writes and the offset schedule |
| Exact IDs | Queue, History, Discord, backup and policy-lifecycle IDs kept exact above the JavaScript safe-integer limit; History detail and profile IDs refused with 400 when malformed |
| Rollback and backup provenance | Retained local rollback evidence and restore provenance |
| Release and registry tooling | Publisher, receipt and OCI custody rehearsals only; production publishing, packages and grants unchanged |
| Dependencies and CI | Server HTTP, WebSocket and development security updates; action pins, CodeQL, Copyright Compliance hardening and tooling updates |
| Runtime image, migrations and deployment | No Dockerfile, Compose, Unraid or database migration change since v0.49.5-beta |

The root summary uses four standard categories in order and links to the
original record. Intermediate proposals are preserved there. The release
candidate needs its own source, image and publication evidence.
