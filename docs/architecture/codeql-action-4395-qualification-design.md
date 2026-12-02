# CodeQL Action 4.39.5 qualification

Reviewed December 2, 2026. A random draw from open PRs #598 and #599
selected #598. Both Dependabot branches were based on the current
`main` at intake. The reviewed PR head is
`3296773ae511e2905bcce0424a0e07a04cbe4d36`.
[Pull request #598](https://github.com/cloudbyday90/Classifarr/pull/598)

The PR changes four references across the CodeQL and Trivy workflows.
Move CodeQL initialization, analysis, and both SARIF upload calls from
`4.39.3` to `4.39.5`. The upstream annotated tag resolves to
`915412ff23e8b7659517e607487dbeae018f2934`. Keep its full commit SHA,
existing scan configuration, triggers, and permissions. Adoption would
apply the reviewed diff on `main` as its own local commit.
[CodeQL Action changelog](https://github.com/github/codeql-action/blob/main/CHANGELOG.md) ·
[GitHub Actions secure-use guidance](https://docs.github.com/en/actions/reference/security/secure-use)

The exact candidate files passed local `actionlint` 1.7.12. The PR's
CodeQL and Trivy jobs passed, including both SARIF upload workflows.
The separate Build and Test job failed at Run server tests, and its
release readout failed. Obtain the failure detail where possible and
keep those results visible. Verify the narrowed workflow diff, final
local lint, and normal gates before adopting. Exact-source hosted CI
will show whether the final combination passes.
[PR Build and Test job](https://github.com/cloudbyday90/Classifarr/actions/runs/46379318080/job/141714335782)

| Option | Benefit | Cost |
| --- | --- | --- |
| Update all four verified pins together | Keeps analysis and upload tooling aligned with the reviewed upstream patch | The full hosted outcome still needs confirmation on the new source |
| Hold the pins | Preserves the existing scanner version while the server-test failure is investigated | Defers a narrowly scoped, qualified scanner update |

Use Dependabot's existing branch maintenance for current PRs. Review
the two branch statuses again after a push.
[Managing Dependabot pull requests](https://docs.github.com/en/code-security/how-tos/secure-your-supply-chain/manage-your-dependency-security/manage-dependabot-prs)

## Adoption after the tooling advisory fixes

On December 2, 2026, the same immutable PR head still applied cleanly
to `main` at `9f2794c4859b3af071a96ef290260e1bae75a0b1`. The full
dependency scans on that base passed. The earlier qualification traced
the local failure to the exact-SHA assertion in the workflow contract.
Update that assertion and its version comment with all four references
in one commit. Keep the explicit immutable revision, the tested action
count, the existing job permissions, both scan modes, and each SARIF
category. The published release updates the default bundle to `2.27.6`.
[Upstream release](https://github.com/github/codeql-action/releases/tag/v4.39.5) ·
[SARIF upload guidance](https://docs.github.com/en/code-security/how-tos/find-and-fix-code-vulnerabilities/integrate-with-existing-tools/upload-sarif-file)

1. Check the candidate against GitHub's signed upstream revision and
   compare the workflow file contents against PR #598. Advance the
   workflow contract alongside the four reviewed references.
2. Run actionlint and the real test contract. Run the usual preflight,
   server tests with coverage, and dependency and document checks. Use
   client coverage only after verifying its source, lock, and report.
3. Inspect the CodeQL language jobs, Trivy uploads, and OSV result on
   the pushed SHA. Record the tested source and run identity together,
   applying the W3C provenance model to the qualification record.
   [W3C PROV-DM](https://www.w3.org/TR/prov-dm/)

GitHub's workflow dependency lockfiles can pin actions used inside other
actions and check for stale resolutions. They introduce generation and
review overhead, with a separate boundary for reusable workflows.
Evaluate a read-only pilot on Copyright Compliance after this update.
It uses two direct action dependencies and a read-only token. Verify the
resolved commits and repository identities in a disposable checkout
before considering a committed lockfile. The extension is still pre-1.0,
so pin the tool and record the generated format used in that comparison.
[Workflow dependency lockfiles](https://docs.github.com/en/actions/concepts/security/workflow-dependency-lockfiles) ·
[General availability announcement](https://github.blog/changelog/2026-10-28-github-actions-workflow-lockfiles-are-generally-available/) ·
[GitHub CLI extension](https://github.com/github/gh-actions-lock)
