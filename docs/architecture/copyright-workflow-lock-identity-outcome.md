# Copyright Compliance workflow lock identity outcome

Qualified the single-workflow lock on December 2, 2026. GitHub's
checksum-verified `gh-actions-lock` `v0.5.1` generated the same bytes as
the disposable pilot. The committed lockfile SHA-256 is
`6108c815ae6933559534217559bb509ac53482e227c10c4371ca8e69ac03bead`.
Its only workflow entry is Copyright Compliance. The official online
verifier accepted it with the two expected `sha-as-ref` warnings.
[Design and tradeoffs](copyright-workflow-lock-identity-design.md) ·
[Verified publisher release](https://github.com/github/gh-actions-lock/releases/tag/v0.5.1)

The independent check verified both repository identities against live
GitHub API metadata using the existing workflow SHAs and a fixed numeric
baseline. Both actions use owner ID `44036562`. The reviewed repository
IDs are `197814629` for checkout and `189476904` for setup-node. Astra
verified those values separately. The job runs the check with its
step-scoped `contents: read` token and checkout credential persistence
disabled.
[Checkout metadata](https://api.github.com/repos/actions/checkout) ·
[Setup Node metadata](https://api.github.com/repos/actions/setup-node)

## Local evidence

- `node scripts/verify-copyright-workflow-lock.mjs` verified the actual
  lock and public GitHub metadata. In a disposable checkout layout, the
  independent checker exited nonzero for an incorrect owner ID and for
  duplicate YAML keys.
- All 20 focused verifier tests and all nine workflow contracts passed.
  The refusal cases cover tampered identities or commits, missing or
  extra scope, and untrustworthy or unavailable GitHub responses.
- `actionlint`, Copyright Compliance headers, and the ingestion
  ownership gate passed.
- The full tooling dependency suite passed 154 checks. Its Linux-only
  WASI check was skipped on Windows.

Draft PR #601 was the sole open candidate. Its unchanged diff contains
one design document for a separate Runbrace release handoff. The preceding
pilot's local Markdown and link checks still apply to its exact head
`d07254f94e84e15bf49b0b38bb39dea0ecaf0693`. GitHub listed no open
Dependabot PRs.
[Draft PR #601](https://github.com/cloudbyday90/Classifarr/pull/601)
