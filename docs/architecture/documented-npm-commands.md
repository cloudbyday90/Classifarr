# Checking npm commands in Classifarr documentation

The Markdown check in [CI](../../.github/workflows/ci.yml) runs on pull
requests to main, including changes confined to documentation or package
manifests. Contributors can run the same check with `npm run lint:docs`
from the repository root. It reads examples as text and never runs them.

## Writing commands

Start each example at the repository root. Prefer an explicit package when
a command belongs to the server or client. For example, the root wrapper
`npm run lint:server:security` invokes the same check as
`npm --prefix server run lint:security`. Mixing the root name with the
server prefix caused [issue #616](https://github.com/cloudbyday90/Classifarr/issues/616).

Within a shell block, a simple `cd server` or `cd client` changes the
working directory for later lines. Keep independent checks in the same block
at the root by using `--prefix server` or `--prefix client`. Each inline
example and new block starts independently.

For focused server tests, use the [ESM runner](../../server/scripts/run-jest.mjs)
through the package script. For example, `npm --prefix server run test:unit -- --testPathPatterns="queueService"`
forwards the filter to Jest. For a serial run, use the
[root wrapper](../../scripts/run-jest.mjs) directly from the repository root.

```bash
node scripts/run-jest.mjs --testPathPatterns="queueService" --runInBand --no-coverage
```

The unit script sets `--maxWorkers=2`, which conflicts with `--runInBand`.
Use `test:integration` for integration tests. The full server test script
runs both suites, so a filter passed to it cannot reliably select unit tests.

## What the runner checks

The [rule](../../scripts/markdownlint/npm-command-rule.mjs) uses
[markdownlint's micromark tokens](https://github.com/DavidAnson/markdownlint/blob/v0.42.2/doc/CustomRules.md)
to locate inline code, including wrapped spans, and commands in shell, console, plain
text and unlabeled fences. It shares the existing file selection, 32-file
batches and formatting checks. Its script catalog comes from three fixed
files, `package.json`, `server/package.json` and `client/package.json`.
Missing, linked, malformed or oversized manifests fail the check.

The [parser](../../scripts/markdownlint/npm-command-parser.mjs) recognizes
literal `npm run` and `npm run-script` commands, simple chains, and
`--prefix` with a space or equals sign. A
[prefix](https://docs.npmjs.com/cli/v12/using-npm/config/#prefix)
selects the package even after the script name. After the
[argument separator](https://docs.npmjs.com/cli/v12/commands/npm-run/),
a prefix belongs to the script. The checker also recognizes the
[test shortcut and aliases](https://docs.npmjs.com/cli/v12/commands/npm-test/),
`start`, `stop`, `restart` and simple leading environment assignments.
It leaves dynamic script names, optional scripts, workspace selectors,
environment overrides of npm configuration and unfamiliar options for review.
It does not expand shell expressions or verify runtime dependencies.

The [inventory](../../scripts/inventory-documented-npm.mjs) and the linter use
the [same command reader](../../scripts/markdownlint/documented-commands.mjs)
and package lookup. A wrapped span renders as one command. Diagnostics point
to the original line and column, including list indentation and front matter.
Neither tool runs commands from Markdown. The inventory counts npm references
and ignores lint suppressions so reviewers can inspect the underlying examples.

## Understanding diagnostics

- **CFNPM001** fails the check when a literal script is missing from the
  selected package. The runner suggests a replacement only when a direct
  root wrapper identifies an existing target.
- **CFNPM002** reports an unclear package without failing the check. Common
  cases include a bare script found only in a subdirectory, an unknown
  working directory, and plain-text lists that mix independent commands
  with directory changes. A missing [start script](https://docs.npmjs.com/cli/v12/commands/npm-start/)
  also needs review because npm may fall back to `server.js`.
- **CFNPM003** fails a shell example when a literal directory change leaves
  a command in the wrong package. For example, a second `cd server` from
  `server/` tries to enter `server/server`. A failed change leaves the shell
  in its last valid directory. Use root-relative prefixes for independent checks.
- **CFJEST001** fails direct Jest invocations. Use the repository wrapper
  for the [ESM setup](https://jestjs.io/docs/ecmascript-modules). A bare
  launcher name in explanatory prose can still describe an old failure.
- **CFJEST002** fails when a Jest command combines
  [serial execution and worker limits](https://jestjs.io/docs/cli#--runinband).
  The [Jest check](../../scripts/markdownlint/jest-command.mjs) considers
  the last literal server runner in the selected package script and the
  options forwarded after `--`. It also checks direct wrapper arguments.
  A checklist can have an ambiguous directory and a definite option conflict
  in its independently runnable command.

## Historical examples and exceptions

The command rules skip `CHANGELOG.md` and `docs/changelog/`. Formatting
checks still apply. The
[historical reference counts](../../scripts/markdownlint/historical-npm-references.json)
preserve 16 inline records about [migration tools](documented-npm-corrections.md#retired-policy-migration-scripts)
retired in [1bfeffa14](https://github.com/cloudbyday90/Classifarr/commit/1bfeffa14).
Each count applies to one exact, unqualified inline command in one document.
Fenced examples, extra arguments, additional occurrences and explicit package
references receive normal checks.
Reduce the count when removing a historical reference. Keep new instructions
current instead of adding them to this list.

For an intentional negative example, explain the mistake in prose and
use a narrowly scoped `markdownlint-disable-next-line CFNPM001` HTML comment
immediately before the example line. Keep ordinary examples checked.

## Validation

The [runner tests](../../scripts/__tests__/markdownlint-runner.test.mjs)
and [command tests](../../scripts/__tests__/npm-command-rule.test.mjs)
use the [Node 24 test runner](https://nodejs.org/download/release/v24.22.3/docs/api/test.html).
CI installs the locked root tools with [npm ci](https://docs.npmjs.com/cli/v12/commands/npm-ci/)
after the server and client checks. It keeps read-only permissions and
emits escaped [file and line annotations](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-commands).
The design was checked against Node 24.22.3, npm 12.2.2 and markdownlint
0.42.2 on December 29, 2026.

### Phase 4 comparison

The [Phase 3 baseline](documented-npm-corrections.md) at
[`a193cede2`](https://github.com/cloudbyday90/Classifarr/commit/a193cede21c0fd2d5b73d665ed90bd199fb23501)
contained 738 valid script references across 234 documents. The general
lint rules recognized 623. The other 115 spanned 44 documents.

| Valid examples covered by the command rules | Before | After |
| --- | ---: | ---: |
| Previously supported explicit runs | 623 | 623 |
| Test shortcuts | 0 | 99 |
| Start shortcut | 0 | 1 |
| Commands with environment assignments | 0 | 12 |
| Wrapped inline commands | 0 | 3 |
| **Total** | **623** | **738** |

To verify coverage, the same Markdown was linted against three temporary
manifests with empty script maps. All 738 original script positions produced
diagnostics, including one advisory for the start fallback. With the real
manifests, all 3,028 files passed without command advisories. The 16 historical
records still matched, with no unused allowances.

Replaying the pages as they appeared before the Phase 3 corrections caught
all six shell directory errors, five direct Jest calls and 16 worker conflicts.
The 30 directory conflicts in text lists produced one advisory per checklist
across 12 checklists. The ten contextual examples also remained advisory.
