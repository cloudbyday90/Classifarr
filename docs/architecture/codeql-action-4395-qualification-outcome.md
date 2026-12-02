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
