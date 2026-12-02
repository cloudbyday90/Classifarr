# Server tooling PR 600 qualification outcome

Held the exact reviewed patch at
`f37aa42348514216b019c6d46e54c894a97eff46` on December 2, 2026. Both the
GitHub-hosted Build and Test job and the local ownership gate reported
`parser_review_changed` as the sole ownership failure.
[PR #600](https://github.com/cloudbyday90/Classifarr/pull/600) ·
[Hosted Build and Test job](https://github.com/cloudbyday90/Classifarr/actions/runs/46888171085/job/143484753549) ·
[Design](server-tooling-pr-600-design.md)

Astra confirmed that ingestion ownership uses ESLint's `Linter.verify`
and records `Linter.version`. The reviewed manifest names ESLint
`10.15.0`. This PR installs `10.16.0`, so the ownership gate requires an
explicit parser review. Knip's Oxc parser is a separate dependency.
The local gate reported zero database connections, provider requests,
and writes. The review manifest was preserved.

## Candidate checks

- Registry metadata and integrity matched all 29 changed or added
  development records. There were three additions and zero removals.
  The production lock entries are equal to the base entries.
- The strict install passed on Windows and in a disposable Linux amd64
  Alpine container using the repository's pinned Node image. The exact
  ESLint and Knip versions ran. Oxc parsed an ordinary ESM fixture using
  the native Windows and Linux musl bindings.
- Server lint, both Knip modes, and 31 lint and analyzer contracts passed.
  The candidate's full and production-only npm audits returned zero
  advisories. OSV Scanner `2.7.1` reported zero findings on all three locks.
- The complete offline ownership reports agreed after excluding the
  parser identity. Both scanned 3,593 files and recorded 151 candidates,
  383 gaps, and 897 review entries. The comparison included all candidate
  and gap locations and the source fingerprint. It did not modify the
  reviewed parser version or the existing manifest entries.

Tested candidate server lock SHA-256 was
`79585c73389c540b23fb289a1935e9b43e8564a10507f136a5094db12eec79a0`.
The local candidate was reversed after testing. Both Dependabot branches
applied cleanly at intake, so neither required a rebase.

Qualify a follow-up that advances the reviewed parser version alongside
the tool update. Repeat the full comparison on that batch's source,
verify the ownership gate and its refusal tests, and retain the review
entries and classifications. The comparison above supports that review
for the source measured here.

## Adoption with the reviewed parser version

Requalified the same PR head on December 2, 2026 from base
`4180cc37f58d590f818e662bf0faff339d5ebdd9`. It was the only open PR and
applied cleanly. All 29 changed or added development lock records still
match registry metadata. The parsed production lock records are equal.
The server lock SHA-256 is the same as in the original
qualification.

| Ownership evidence | Value |
| --- | --- |
| Source fingerprint | `9bfc025187eb7adf9a31b3e065e531e9b526507f67f6e5d22d8d654c59a32a4b` |
| ESLint 10.15.0 full report SHA-256 | `d0155f3f6acab92c8f5026854a09ee5db9c0901ad4295bb4f5d39c15a551481d` |
| ESLint 10.16.0 full report SHA-256 | `4a1cc03fc21cef502ebe4b84cdb7b20be1f1bc40ab6c5e0eef4dc1169270c2ab` |

The baseline gate passed. The candidate with the original review refused
with exactly `parser_review_changed`. The full reports were equal after
removing the explicit parser identity, including 3,593 files, 151
candidates, 383 gaps, and 897 review entries. Astra independently
repeated the comparison and exercised the gate with both manifests.
Only `parser.version` changed in the committed review. The review
contains 19 owned, 365 separately coordinated, and 513 unresolved
entries. The scanner made zero database connections, provider requests,
or writes.

Strict installs on Windows and disposable Linux amd64 Alpine ran
ESLint `10.16.0`, Knip `6.49.0`, and both platform-native Oxc controls.
Both platforms passed an ordinary ESLint `Linter` fixture as well.
Full and production-only npm audits and the OSV scan reported zero
findings across all three locks on December 2, 2026.

The amended manifest passed the real ownership gate. All 88 focused
ownership, writer inventory, lint, and analyzer tests passed, including
the existing refusal controls. Preflight, both Knip modes, server lint,
migration checks, and policy and ESM checks passed. The dependency
suite passed 134 checks and skipped its Linux-only WASI case on Windows.
The full server gate passed all 1,959 suites, with 65,051 tests passing
and one skipped. Fresh server statement coverage was 89.29%. The
coverage ratchet passed with the prior client report after its SHA-256
and unchanged client inputs were verified.

The next batch can pilot a workflow dependency lockfile for Copyright
Compliance in a disposable checkout. The lock can record transitive
action identities and commits. Its generation and review add maintenance
work, and reusable workflow calls keep their own pinning rules.
[GitHub workflow dependency lockfiles](https://docs.github.com/en/actions/concepts/security/workflow-dependency-lockfiles)
