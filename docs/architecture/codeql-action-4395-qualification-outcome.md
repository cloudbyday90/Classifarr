# CodeQL Action 4.39.5 qualification outcome

The reviewed candidate uses the upstream CodeQL Action `v4.39.5`
commit `915412ff23e8b7659517e607487dbeae018f2934`. The exact head of
PR #598 changes four references in `codeql.yml` and `trivy.yml`.
Local comparison verified that the tracked file contents match the PR
head. `actionlint` 1.7.12 passed for the extracted files
and the full repository with the candidate applied.

The PR's hosted CodeQL analysis and Trivy scans passed. GitHub also
reported failures in the PR's server-test step and release acceptance
readout. The public job log was inaccessible. The local server run
with the exact patch reproduced a failing gate in
`securityScanWorkflows.test.mjs`. The test expects the reviewed
`4.39.3` commit, while the PR updates the workflows without updating
that assertion. The current base pipeline had passed at intake.
[PR #598](https://github.com/cloudbyday90/Classifarr/pull/598) ·
[PR server-test job](https://github.com/cloudbyday90/Classifarr/actions/runs/46379318080/job/141714335782) ·
[Base pipeline](https://github.com/cloudbyday90/Classifarr/actions/runs/46144733514)

Both Dependabot branches had the current `main` as their base at intake.
The candidate was applied and tested locally, then its workflow edits
were reversed. The unpublished candidate needs the exact-SHA contract
updated together with the four workflow pins. The newly reported tooling
advisories are an independent blocker for the full repository scan.
All eight workflow-contract tests passed with the retained pins.

## Follow-up

Qualify the tooling fixes across both workspaces. Recheck the CodeQL
pins and their exact-SHA assertion together after those fixes. GitHub
also documents workflow dependency lockfiles that pin transitive
workflow dependencies. Evaluate that separately from this patch.
[GitHub workflow dependency lockfiles](https://docs.github.com/en/actions/concepts/security/workflow-dependency-lockfiles)

[Design, sources, and tradeoffs](codeql-action-4395-qualification-design.md)

## Adoption on December 2, 2026

The GitHub Actions job log became available through GitHub's connector.
It confirms that the exact-SHA assertion was the server-test failure on
the original PR. Applying the two workflow files unchanged from head
`3296773ae511e2905bcce0424a0e07a04cbe4d36` reproduced the same failure
locally. Advancing the expected SHA to the verified `4.39.5` revision
made all eight workflow contracts pass. `actionlint` `1.7.12` accepted
every workflow. The change retains the exact SHA check, four-reference
count, permissions, scan configuration, and SARIF categories.
[Original hosted server-test job](https://github.com/cloudbyday90/Classifarr/actions/runs/46379318080/job/141714335782) ·
[Verified upstream release](https://github.com/github/codeql-action/releases/tag/v4.39.5)

The two December tooling advisories were resolved before adoption.
The prior updated base passed the hosted CI/CD Pipeline and OSV scan.
The separately assessed PR #600 was held at the ownership review gate.
[Base CI](https://github.com/cloudbyday90/Classifarr/actions/runs/46887698556) ·
[Base OSV scan](https://github.com/cloudbyday90/Classifarr/actions/runs/46887698541) ·
[PR #600 outcome](server-tooling-pr-600-outcome.md)

On the retained dependency set, the local server gate passed all 1,959
suites, with 65,051 tests passing and one skipped. Fresh statement
coverage measured 89.29%. The coverage ratchet passed using that report
and the prior client report after verifying the client inputs and its
SHA-256. Preflight, migration, policy, lint, and ESM checks passed.
Full and production-only npm audits and the OSV scan found zero
advisories across all three locks.
