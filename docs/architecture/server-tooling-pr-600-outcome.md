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
