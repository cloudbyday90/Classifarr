# Documented npm command corrections

The [Phase 2 inventory](documented-npm-inventory.md) found six commands
that failed when pasted in sequence. The [coverage guide](../testing/coverage.md)
and [queue verification guide](../implementation_plan_queue_db_hardening.md#verification-commands)
now keep the shell at the repository root. The 12 cutover checklists follow
the same convention. See the [authoring guide](documented-npm-commands.md#writing-commands)
for examples.

## December 29, 2026 comparison

Both scans used the [same inventory tool](../../scripts/inventory-documented-npm.mjs),
selection rules and three manifests. The baseline is
[`e6e4f31a0`](https://github.com/cloudbyday90/Classifarr/commit/e6e4f31a06316481a0426b7fb7fe86cf914ce78c).
This report adds one Markdown file.

| Measure | Before | After |
| --- | ---: | ---: |
| Markdown files selected | 3,027 | 3,028 |
| Command lint advisories (CFNPM002) | 26 | 0 |
| Sequential directory failures in Bash | 6 | 0 |
| Directory conflicts in text checklists | 30 | 0 |
| Unclear package references | 10 | 0 |
| Missing scripts outside the historical list | 0 | 0 |
| Wrong explicit packages | 0 | 0 |
| Historical allowances used | 61 | 16 |
| Unused allowances | 0 | 0 |
| Valid script references | 680 | 738 |
| All named script references | 787 | 754 |
| Other CLI operations | 240 | 240 |
| Syntax or prose mentions | 4 | 4 |
| Total occurrences outside changelogs | 1,031 | 998 |

The 738 valid references resolve to the root (381), server (210) and client
(147). The totals count examples, not unique commands. Several old examples
were consolidated, some focused checks now call the Node wrapper directly,
and several Node examples now use package scripts. Four mentions have no
script to resolve. Three describe syntax in the [authoring guide](documented-npm-commands.md)
and [evaluation profile](ai-classification-evaluation-policy-profile.md).
One describes a test in the [VM removal outcome](study-vm-removal-reproduction-outcome.md).
The separate changelog inventory is unchanged, including its two ambiguous
references and one syntax mention.

## What changed

- The coverage guide now points to the report under `server/coverage/`.
  The queue checks and the [profile refresh audit](policy-native-profile-refresh-recovery-retention-completion-audit.md#verification)
  select the unit or integration script directly. All five direct Jest
  examples now use the repository's [ESM runner](../../server/scripts/run-jest.mjs).
- All [12 checklists](documented-npm-inventory.md#reconciling-the-26-lint-warnings)
  keep the naming and documentation checks at the root. Their original test
  selections are linked for comparison. The current filters name suites that
  still exist. Nine checklists use the standard two-worker unit script for the
  full run. Seven other focused examples use the [root wrapper](../../scripts/run-jest.mjs)
  for serial execution. This resolves all 16 combinations of conflicting
  [Jest worker options](https://jestjs.io/docs/cli#--runinband).
- The ten contextual findings covered the Knip checks (four), security review
  (two), historical test results (three) and release notes (one). The records
  distinguish root equivalents from the commands originally run. Recorded
  test results, including earlier failures, are unchanged.
- The [math plan](../implementation_plan_math_scoring_hardening.md#6-test-plan)
  keeps the original test names in the execution record. Its rerun instructions
  use current filenames. The [Phase 5 plan](policy-builder-phase-5-implementation.md#validation)
  separates remaining tests from removed preview checks.

## Retired policy migration scripts

[Commit `1bfeffa14`](https://github.com/cloudbyday90/Classifarr/commit/1bfeffa146f40a4e42516d456c8b59203b088151)
removed 21 root scripts and their runners on December 25, 2026.
These names identify historical tooling. Rebuilding a container or changing
the working directory cannot restore those commands. The removal applies
to the listed scripts only.

| Retired script | Historical record |
| --- | --- |
| `policy:compatibility-deletion-current-inventory` | [Policy inventory](policy-compatibility-deletion-current-inventory.md) |
| `policy:compatibility-deletion-execution-plan-artifact` | [Execution plan](policy-compatibility-deletion-execution-plan-artifact.md) |
| `policy:compatibility-deletion-execution-plan-evidence` | [Evidence bundle](policy-compatibility-deletion-execution-plan-evidence-bundle.md) |
| `policy:compatibility-deletion-maintenance-evidence` | [Maintenance evidence](policy-compatibility-deletion-evidence-maintenance-runner.md) |
| `policy:compatibility-deletion-preflight-evidence` | [Preflight checks](policy-compatibility-deletion-preflight-evidence-collection.md) |
| `policy:compatibility-deletion-release-review-artifact` | [Release review](policy-compatibility-deletion-release-review-artifact.md) |
| `policy:compatibility-removal-completion-audit` | [Completion audit](policy-compatibility-removal-completion-audit-artifact-exporter.md) |
| `policy:compatibility-removal-evidence` | [Evidence regeneration](policy-compatibility-removal-evidence-regeneration.md) |
| `policy:controlled-compatibility-removal-batch` | [Removal batch](policy-controlled-compatibility-removal-batch-artifact.md) |
| `policy:next-batch-authorization` | [Batch authorization](policy-next-compatibility-removal-batch-authorization-artifact-exporter.md) |
| `policy:post-removal-verification` | [Runtime verification](policy-post-removal-runtime-verification-artifact-exporter.md) |
| `policy:storage-closure-evidence` | [Closure run](policy-storage-closure-evidence-run.md) |
| `policy:storage-closure-evidence-launcher` | [Launcher](policy-storage-closure-evidence-launcher.md) |
| `policy:storage-closure-final-removal-audit` | [Removal audit](policy-storage-closure-final-removal-audit.md) |
| `policy:storage-closure-instance-evidence` | [Instance evidence](policy-storage-instance-closure-evidence-assembly.md) |
| `policy:storage-closure-path-state-evidence` | [Path snapshot](policy-storage-closure-path-state-evidence.md) |
| `policy:storage-closure-requirement-audit` | [Requirement audit](policy-storage-closure-requirement-audit.md) |
| `policy:storage-closure-validation-evidence` | [Validation evidence](policy-storage-closure-validation-evidence.md) |
| `policy:storage-completion-checkpoint` | [Checkpoint](policy-storage-completion-checkpoint-artifact-exporter.md) |
| `policy:storage-current-closure-audit` | [Closure audit](policy-storage-current-closure-audit.md) |
| `policy:storage-final-closure-readout` | [Final readout](policy-storage-final-closure-readout.md) |

The 41 original pages include nine that mentioned only names or runner
files. Archived links preserve the original 25 npm examples and one direct
Node example. Twenty statements about availability now describe past
behavior. The [remaining exceptions](../../scripts/markdownlint/historical-npm-references.json)
cover ten design decisions and six implementation outcomes. Each allowance
matches one unqualified name in its original document. The regression test
checks that all 16 mentions remain inline. Together they refer to 13 retired
names. No rule, severity or exclusion changed.

## Verification

Use the [inventory procedure](documented-npm-inventory.md#reproducing-the-inventory)
to repeat the static scan. The [regression tests](../../scripts/__tests__/npm-command-rule.test.mjs)
use the [Node test runner](https://nodejs.org/download/release/v24.22.3/docs/api/test.html)
to check the selected documents against the three manifests. No command is executed
from Markdown. Separate Jest discovery checks verified the current test
selections without starting the integration environment.

The commands follow npm 12's [package selection](https://docs.npmjs.com/cli/v12/using-npm/config/#prefix)
and [argument forwarding](https://docs.npmjs.com/cli/v12/commands/npm-run/)
rules. The existing [markdownlint custom rule](https://github.com/DavidAnson/markdownlint/blob/v0.42.2/doc/CustomRules.md)
and the same [CI checks](../../.github/workflows/ci.yml) run on documentation
changes, consistent with [GitHub's content linting workflow](https://docs.github.com/en/contributing/collaborating-on-github-docs/using-the-content-linter).
