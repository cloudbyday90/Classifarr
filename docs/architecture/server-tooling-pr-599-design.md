# Server tooling PR 599 qualification

On December 2, 2026, a random draw from PRs #598 and #599 selected
#599. Its immutable head was `44417aee2890e3598d6840f0e4bef221397cb4df`.
Both Dependabot branches were two days old, three commits behind, and
conflict-free against `main` at intake.
[PR #599](https://github.com/cloudbyday90/Classifarr/pull/599)

Qualify the reviewed server-dev update as a separate commit from the
advisory fixes. The manifest and lock diff moves `@types/node` to
`24.19.4`, `eslint-plugin-n` to `18.6.0`, and Knip to `6.48.0`. The
types stay on the Node 24 line. The two executable packages support
the repository's Node version and introduce no lifecycle decisions.
The selected PR keeps the transitive package metadata intact.
[ESLint plugin release](https://github.com/eslint-community/eslint-plugin-n/releases/tag/v18.6.0) ·
[Knip release](https://github.com/webpro-nl/knip/releases/tag/knip%406.48.0)

Compare the reviewed package entries against npm registry integrity
and the local patch. Check the server type graph, policies and lint,
and both Knip modes against the real repository. Compare analyzer
findings with the baseline. Adopt locally only if the exact patch
preserves the expected gates and requires no exception or baseline
change. Keep the existing Dependabot PR separate from the local work.

| Option | Benefit | Cost |
| --- | --- | --- |
| Apply the reviewed three-package update after qualification | Keeps supported Node types and updates the analyzers together | Analyzer behavior can change even when the lock diff is small |
| Keep the current pins | Gives future analyzer changes their own investigation | Defers a supported tooling update |

The CodeQL candidate from PR #598 remains a separate qualification.
It needs its exact-SHA assertion changed alongside the scanner pins.
