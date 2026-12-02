# Classifarr GHCR signer source verification outcome

On December 2, 2026, the dedicated signer was synchronized directly on
`main` while its workflow was manually disabled. The previous GitHub tree
failed the exact-source check because its workflow and helpers differed.
After the sync, GitHub returned the complete matching tree. The source
comparison covered eight regular files and allowed only the two expected
workflow directories. A fresh read confirmed the same `main` ref and the
workflow's disabled state.
[Reviewed Classifarr source](https://github.com/cloudbyday90/Classifarr/commit/9d1bdd9e8252085103f139c38c9f8c6acf2a0f0d) ·
[Signer revision](https://github.com/cloudbyday90/classifarr-release-rehearsal/commit/75ae7649282f1698ccb98a067d0c877496a6e4e6) ·
[Signer workflow state](https://api.github.com/repos/cloudbyday90/classifarr-release-rehearsal/actions/workflows/438743809)

| Evidence | Observed result |
| --- | --- |
| Signer repository | `1481208656` |
| Signer commit | `75ae7649282f1698ccb98a067d0c877496a6e4e6` |
| Signer tree | `7e2f723182fcb71c423714a8cab67075d5e79e8a` |
| Workflow | `438743809`, manually disabled |
| Provider observation | The checked-in historical public fixture record still blocks admission. |

Astra confirmed that GitHub's documented grant procedure uses **Manage
Actions access** in the package settings. The available GitHub tools expose
no documented grant operation. The CLI credential was denied package metadata
with HTTP `403`, and the desktop browser connection failed to initialize.
The fixture grant and production exclusion therefore remain unverified for
this qualification. The hosted workflow remained disabled throughout the
sync and no fixture image was published in this batch.
[GitHub package access controls](https://docs.github.com/en/packages/learn-github-packages/configuring-a-packages-access-control-and-visibility#ensuring-workflow-access-to-your-package) ·
[Verified private baseline](classifarr-ghcr-private-bootstrap-outcome.md)

Local feedback covered the full-tree comparison, wrong repository or ref,
an enabled workflow, truncated GitHub data, missing or extra files, wrong
file modes, changed content, and a ref or state change during readback.
The command also rejected the actual earlier GitHub tree and accepted the
exact synchronized tree using read-only requests.
[Source verification design](classifarr-ghcr-signer-source-design.md) ·
[Regression tests](../../scripts/__tests__/ghcr-signer-source.test.mjs)

Draft PR #601 remained the only open PR. Its receipt contract is already on
`main`, and GitHub showed no open Dependabot PRs.
[Draft PR #601](https://github.com/cloudbyday90/Classifarr/pull/601)

The next step is to set and review the private fixture's exact package-only
`Write` grant for the signer, review production exclusion, and refresh the
grant observation. Verify the resulting signer tree before dispatching the
writer and the independent read-only job.
