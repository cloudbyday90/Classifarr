# Documented npm commands, December 29, 2026

> **Phase 2 snapshot.** These counts and line numbers describe the
> [baseline revision](https://github.com/cloudbyday90/Classifarr/blob/e6e4f31a06316481a0426b7fb7fe86cf914ce78c/docs/architecture/documented-npm-inventory.md).
> See the [Phase 3 comparison](documented-npm-corrections.md) for the corrected examples.

Six commands in two Bash guides fail if the reader runs each block from
top to bottom. All six work individually from the repository root.
The other findings concern historical commands and unclear starting
directories. No additional script name was missing from the three packages.

## What the scan counted

The baseline covers 3,026 Markdown files at
[`d5cfb01f2`](https://github.com/cloudbyday90/Classifarr/commit/d5cfb01f24a17650b779205c2830a2c0d3664bc6).
Adding this report brings the selection to 3,027 without adding a command.
The root, server and client manifests declare 137, 45 and 19 scripts respectively.
The scan counts each occurrence, including repeated examples and mirrored files.

| Outside changelogs | Occurrences | Evidence |
| --- | ---: | --- |
| Valid script in the selected package | 680 | 360 root, 179 server, 141 client |
| Known retired script | 61 | All 21 names and all 32 documents matched the retirement record |
| Working directory changes the result | 36 | 6 Bash commands and 30 commands in plain-text checklists |
| Unclear package in the example alone | 10 | All have contextual or historical explanations below |
| Other missing or renamed scripts | 0 | No unmatched missing name |
| Wrong explicit package independent of directory changes | 0 | The [original example](web-search-provider-usage-retention.md#validation) now resolves |
| **Named script references** | **787** | **686 explicit runs, 100 test shortcuts and 1 start shortcut** |

The other 244 occurrences comprise 240 CLI operations unrelated to script
lookup and four mentions without a script to validate. Three describe command
syntax and one is prose about a test. Together the 1,031 occurrences span
358 documents. Separately, six of 22 changelog files contain 61 occurrences
(46 valid, two ambiguous, 12 other CLI operations and one syntax mention).
These changelog occurrences are independent of the 61 retired references.

## Confirmed directory failures

In a shell, a successful `cd` persists after the command following `&&`.
Neither `server/client` nor `server/server` exists in this checkout.

| Source at the baseline revision | What happens when pasted as a block |
| --- | --- |
| [Coverage guide](../testing/coverage.md), lines 14 and 26 | The previous line of commands entered `server`. The client command tries to enter `server/client`. |
| [Coverage guide](../testing/coverage.md), lines 35, 38 and 39 | Line 32 entered `server`. Each later command tries to enter `server/server`. |
| [Queue and database plan](../implementation_plan_queue_db_hardening.md#verification-commands), line 2170 | The first targeted check entered `server`. The repeated directory change fails and the final prefix resolves to `server/server`. |

This is a static finding about copying examples. The scan did not run the
commands or assess whether the underlying tests would pass.

## Reconciling the 26 lint warnings

The [lint rules](documented-npm-commands.md) reported 26 advisories covering
44 individual references. Four are the explicit runs in the coverage guide.
The other two confirmed failures above use the test shortcut, outside the
lint rule. The inventory separately recognizes 116 additional references
(101 lifecycle shortcuts, 12 commands with environment assignments and
three wrapped inline examples). Of those, 114 resolve and two have the
directory conflicts described above.

Twelve advisories each cover one plain-text validation checklist in
`docs/architecture/policy-*-module-cutover.md`. The lists mix root and
server commands. All 30 resolve independently, but would fail sequentially.
Unlike a Bash block, a text list does not establish a shared shell.

| Module in the file name | Affected lines |
| --- | --- |
| automation-decision-contract | 99, 100, 102 |
| engine-completion-audit | 110, 111, 113 |
| library-policy-rebuild | 103, 104, 106 |
| migration-verifier-rollback | 114, 115, 117 |
| native-schema-contract | 115 |
| native-sql-migration-coverage | 112 |
| native-storage-operational-safety | 115 |
| request-time-learning | 98, 99, 101 |
| runtime-completion-audit | 113, 114, 116 |
| runtime-metrics-trace | 122, 123, 125 |
| runtime-question-reduction | 101, 102, 104 |
| runtime-rebuild-test-reset | 114, 115, 117 |

The remaining ten warnings do not establish broken instructions.

- [Server knip checks](server-knip-quality-gates.md), lines 11, 14, 40 and 41,
  identify the server in surrounding prose.
- [Security review](../SECURITY_REVIEW.md), lines 785 and 851, describes
  the server lint step in [CI](../../.github/workflows/ci.yml).
- [Library matching](current-library-semantic-self-match-exclusion-outcome.md)
  line 21, [cohort simulation](policy-cohort-simulator-outcome.md) line 57
  and [UUID upgrade](uuidv7-upgrade-readiness-outcome.md) line 86 record
  server test results.
- [Release notes](../../RELEASE_NOTES.md) line 2816 explicitly says a separate
  integration test invocation is unnecessary.

## Retired migration scripts

A separate comparison of the root manifest before and after
[`1bfeffa14`](https://github.com/cloudbyday90/Classifarr/commit/1bfeffa146f40a4e42516d456c8b59203b088151)
confirmed that the December 25 change removed all 21 scripts and their
runner files. An independent text search for those names in unqualified
invocations found the same 61 locations as the Markdown scan. No allowance
in the [historical counts](../../scripts/markdownlint/historical-npm-references.json)
was unused. None of the 32 documents changed between retirement and the
baseline. Their latest change was August 22.

The historical references differ in how they read today.

| Wording | Count | Example |
| --- | ---: | --- |
| Copyable commands | 25 | [Maintenance runner](policy-compatibility-deletion-evidence-maintenance-runner.md#operational-contract), lines 114 and 123. There are 19 Bash, four PowerShell and two text examples. |
| Present-tense availability or mixed guidance | 20 | [Policy roadmap](policy-builder-intent-model-roadmap.md), including lines 9755 and 9824. The roadmap accounts for 16. |
| Design or naming decisions | 10 | [Closure evidence design](policy-storage-closure-evidence-run.md), line 157 |
| Explicit past-tense outcomes | 6 | [Current closure audit](policy-storage-current-closure-audit-module-cutover.md), line 115 |

The first 45 can look usable today. The other 16 record design or implementation
history. These are judgments about wording, with no evidence of actual use.
A bare script identifier without an invocation is outside the command totals.

## Reproducing the inventory

The [inventory tool](../../scripts/inventory-documented-npm.mjs) emits JSON to
standard output with relative paths, one-based source positions, manifest
selection and classification. The developer entry point is
`node scripts/inventory-documented-npm.mjs`. The report contains no script
bodies or forwarded arguments. The scan uses the existing file selection and
32-file batches. It ignores inline lint suppressions and counts missing names
before comparing them with the historical list. The output separates
changelogs and reports unused historical allowances.

The scan uses the repository's pinned Node 24.22.3 and npm 12.2.2 semantics
for [script arguments](https://docs.npmjs.com/cli/v12/commands/npm-run/),
[prefixes](https://docs.npmjs.com/cli/v12/using-npm/config/#prefix),
[test](https://docs.npmjs.com/cli/v12/commands/npm-test/) and
[start](https://docs.npmjs.com/cli/v12/commands/npm-start/).
It cannot establish author intent, expand dynamic shell expressions or
verify runtime dependencies. An unparsed script-shaped mention is a review
candidate. The scanner does not change lint severity or rewrite documentation.
