# v0.49.7-beta changelog review

Reviewed on 2026-12-20. The range starts at published v0.49.6-beta,
`4fbb9de9cfc207d0cd9980944f7379770dc8eee4`, and ends at
`23c54209da1e9319f09c1626e965ba4220d8ab6e` on main. Before preparation,
`git rev-list --count v0.49.6-beta..HEAD` reported 13 commits and
`git diff --shortstat v0.49.6-beta HEAD` reported 253 changed files.

## Archive fidelity

The [development archive](../changelog/CHANGELOG-2026-12-pre-release-0.49.7.md)
preserves the original Unreleased heading and all entries from the Git blob.
The comparison includes one final LF and excludes the blank separator before
the next heading. SHA-256 is
`18768d8c079f82ea76d2a61e70681717f57bc87382728fa4680c68d88b9772ef`.

Both published entries remain in the [root changelog](../../CHANGELOG.md)
so their relative links still resolve. From the v0.49.6-beta heading through
the end of v0.49.5-beta the bytes are unchanged, SHA-256
`203992bd50eb0404e155b765678ed496d220a9e1bda20cbc2fbb96878c46353f`.
The new archive appears in the archive list and under Unreleased. Earlier
archives remain linked. The summary uses Changed, Removed, Fixed and Security
once each in order. The archive and published blocks passed the comparisons
above. The local link check resolved 43 references across the five documents,
including the pending answers anchor. Markdown lint, product language and
whitespace checks passed. These checks cover documentation only.

## Comparison with the changed files

| Area | Outcome retained in the summary |
| --- | --- |
| History list, details and API | Status, reasons, final results, exact task and replacement links, manual retry eligibility |
| Command Center and pending decisions | Count and list share age scope. Saved counts cover automatic re-runs and result checks. Eligible week-old decisions use the existing retry transaction once per item, including old markers. |
| Queue and recovery | Link saved results even after a late failure, distinguish no record from missing proof, reopen failed or cancelled work for manual recovery and restore links on queue retry. Check before deletion and in bounded daily maintenance. |
| Waiting status and notifications | Preserve and annotate legacy rows, mark matching alerts read, link a successor or live task, otherwise offer manual recovery. Discord decisions, feedback and evidence queries stop treating the retired status as actionable. |
| Prompt API and client | Authenticated queue and batch reads and administrator response return 410. Keep recorded detail reads. Direct callers to the current answer contract. |
| Metadata and database diagnostics | Single-pass refill with unchanged selection. Operation labels omit request values. Zero disables warnings and invalid input retains 500 ms. |
| Runtime and developer tooling | Helmet, express-rate-limit, js-yaml, named import enforcement, Node types, Knip, shared child-process deadlines and diagnostics |
| Security and CI | semver 7.8.6 and 6.3.2, Vite 8.3.7, both advisory IDs, CodeQL 4.39.7 including Trivy uploads, release procedure updates |
| Deployment | No Dockerfile, Compose or Unraid template changes. Database upgrade and API compatibility still require operator attention. |

## Database scope

The four [startup migrations](../../database/migrations/) dated 20261219 are
`120000` (typed History source on queue tasks), `150000` (repair and remove
waiting status), `150100` (automatic re-run counts) and `180000` (result check
indexes and counts). The last migration leaves older retries to daily
maintenance. It cannot recover expired evidence by guessing. The schema and
ownership review changed in this range. Fresh container verification remains
a gate in the [release design](release-0.49.7-beta-design.md).
