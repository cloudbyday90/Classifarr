# Copyright Compliance workflow lockfile pilot outcome

On December 2, 2026, the disposable pilot generated a one-workflow
lockfile from Classifarr commit `8d767f03b415897575d647d4dc344a7d8aea35d5`.
It used GitHub's immutable `gh-actions-lock` `v0.5.1` release at
`d68b1a345a0aa02cf870cd0e0d78418d492d280d` and verified the published
Windows amd64 binary SHA-256 before execution. At intake, GitHub listed
zero open PRs and showed PR #600 closed after its local adoption.
[Design and tradeoffs](copyright-workflow-lockfile-pilot-design.md) ·
[Tool release](https://github.com/github/gh-actions-lock/releases/tag/v0.5.1) ·
[PR #600](https://github.com/cloudbyday90/Classifarr/pull/600)

| Evidence | SHA-256 |
| --- | --- |
| Publisher executable | `24377e9ed1f53d131157649741ac003fd563f0b4d21b4a7a978881f67a412888` |
| Workflow fixture | `526da107bace2eb65c0f2b5e9dc79b77928ffe43fba6f74f3d721a0c34b0e332` |
| Generated lockfile | `6108c815ae6933559534217559bb509ac53482e227c10c4371ca8e69ac03bead` |

Generation, a fresh regeneration, and regeneration with an existing
lockfile all produced identical `v0.0.3` lockfile bytes. The tool added
only the disposable `actions.lock` and preserved the YAML bytes and
both commit pins with `--no-narrow`. The lockfile records the two exact
release tags alongside the original SHA keys. GitHub's repository and
commit APIs confirmed both identities and verified release commits.
Inspection of both pinned action manifests confirmed two direct Node
actions without declared nested action steps. This workflow therefore
measured identity recording and generated-file maintenance.

| Published action tag | Commit | Repository ID | Owner ID |
| --- | --- | --- | --- |
| `actions/checkout@v7.0.1` | `3d3c42e5aac5ba805825da76410c181273ba90b1` | `197814629` | `44036562` |
| `actions/setup-node@v7.1.0` | `949feb2413d6458794dcd2491c4babbbce0c15c1` | `189476904` | `44036562` |

[Checkout manifest](https://github.com/actions/checkout/blob/3d3c42e5aac5ba805825da76410c181273ba90b1/action.yml) ·
[Setup Node manifest](https://github.com/actions/setup-node/blob/949feb2413d6458794dcd2491c4babbbce0c15c1/action.yml)

## Verification boundaries

The initial read-only report flagged both missing lock entries. Both
verification modes accepted the generated lock with two `sha-as-ref`
warnings. The GitHub CLI initially received HTTP 401 from an environment
credential. Clearing the token overrides inside the pilot process let
the tool authenticate with the valid stored GitHub login.

| Disposable control | Offline verification | Online verification |
| --- | --- | --- |
| Generated file | Passed | Passed |
| Missing workflow pin | Rejected | Outside this control |
| Incorrect repository ID | Passed | Rejected |
| Incorrect owner ID | Passed | Passed |

The pinned online verifier deliberately treats repository ID as the
identity in its parity check. Its regression test accepts an owner-only
change.
The incorrect owner-ID control therefore limits what this CLI version
can establish on its own. The independent GitHub metadata comparison
confirmed both owner IDs in the generated file and rejected both
incorrect-identity fixtures. GitHub documents that
the hosted runner uses the numeric identities when it runs a locked
workflow. Hosted enforcement was outside this disposable pilot.
[Pinned parity implementation](https://github.com/github/gh-actions-lock/blob/v0.5.1/internal/pipeline/parity.go) ·
[Pinned parity tests](https://github.com/github/gh-actions-lock/blob/v0.5.1/internal/pipeline/parity_test.go#L122-L142) ·
[Hosted lockfile semantics](https://docs.github.com/en/actions/concepts/security/workflow-dependency-lockfiles)

The restored lock passed online verification again. The repository
workflow contracts passed all eight tests, and `actionlint` passed.

## Recommendation

Keep the existing full-SHA workflow references and their current tests.
Before adopting this lockfile on `main`, qualify a check that compares
owner and repository IDs with GitHub metadata, then verify the single
locked workflow on its exact hosted revision. This adds a second identity
check while the current tool accepts owner-ID drift. Keep the pilot
limited to Copyright Compliance until hosted evidence supports expansion.

## Pull request check

Draft PR #601 opened during the pilot and was the sole open candidate.
Its exact head `d07254f94e84e15bf49b0b38bb39dea0ecaf0693` contains one
document proposing a cross-repository release handoff. The exact draft
passed local Markdown lint and all three relative links resolved at that
commit. The release handoff remains a separate design for Classifarr and
Runbrace. GitHub listed zero open Dependabot PRs.
[Draft PR #601](https://github.com/cloudbyday90/Classifarr/pull/601)
