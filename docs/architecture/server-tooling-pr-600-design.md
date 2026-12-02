# Server tooling PR 600 qualification design

Reviewed December 2, 2026. After allocating PR #598 to its scheduled
CodeQL qualification, PR #600 was the only remaining open candidate.
Its reviewed head is `f37aa42348514216b019c6d46e54c894a97eff46`, one
commit ahead of the current `main`. Both open Dependabot branches apply
without conflicts. Dependabot closed its earlier PR #599 after adoption.
[PR #600](https://github.com/cloudbyday90/Classifarr/pull/600) ·
[PR #599](https://github.com/cloudbyday90/Classifarr/pull/599)

The PR updates the server development pins from ESLint `10.15.0` to
`10.16.0` and Knip `6.48.0` to `6.49.0`. ESLint updates its config array.
Knip updates its parser to `oxc-parser` `0.160.0`, with the matching
platform packages, and updates formatter and shell analysis dependencies.
The changed resolutions are development-only. Registry metadata contains
no new `preinstall`, `install`, or `postinstall` hooks for those tarballs.
The versions accept the pinned Node `24.22.3`.
[ESLint release](https://github.com/eslint/eslint/releases/tag/v10.16.0) ·
[Knip release](https://github.com/webpro-nl/knip/releases/tag/knip%406.49.0)

| Option | Benefit | Cost |
| --- | --- | --- |
| Adopt the exact reviewed patch after qualification | Updates two installed tools and keeps the supported parser set aligned | Native parser and analyzer changes require real cross-platform execution and output comparison |
| Retain the installed pins if qualification fails | Preserves the established lint and dependency findings | Defers the upstream fixes |

Review the complete lock delta, peer ranges, and registry integrities.
Install under strict script policy. Check the installed tools, both Knip
modes, the lint and dependency contracts, ownership, and the full and
production audit scopes. Exercise the native parser on Windows and in an
isolated Linux environment. Apply only if those checks and existing gates
pass under the same rules. Commit separately from the workflow change.
[npm clean installs](https://docs.npmjs.com/cli/npm-ci/)

## Ownership parser review

PR #600 remained the sole open candidate at base
`4180cc37f58d590f818e662bf0faff339d5ebdd9`. The head and package diff
match the earlier review. The original hosted and local gates refused
the parser version because the inventory uses ESLint's `Linter` API.
Its version is a separate input from Knip's Oxc dependency.
[ESLint Node.js API](https://eslint.org/docs/latest/integrate/nodejs-api) ·
[ESLint 10.16.0 release notes](https://eslint.org/blog/2026/11/eslint-v10.16.0-released/)

| Option | Benefit | Cost |
| --- | --- | --- |
| Take the exact PR and advance the reviewed parser version | Preserves the version gate and qualifies the combined tooling update | Requires a complete comparison and refusal tests on the current source |
| Keep the current tool versions | Leaves the reviewed parser and inventories aligned | Defers the ESLint and Knip updates |
| Manage the ownership parser as a separate package | Could isolate future review cycles | Adds another toolchain dependency and a second update path |

Use the first option only if full reports on the same source are equal
after removing the explicit parser identity. Compare all per-file
digests, statement locations, candidates, guard evidence, and gaps.
Reproduce refusal with the original review before advancing only
`parser.version` from `10.15.0` to `10.16.0`. The saved revision, review
entries, classifications, and evaluator retain their existing meaning.

Verify the exact lock, strict installers, both Knip modes, server lint
and tests, the ownership gate and refusal tests, and npm and OSV scans.
Associate the source commit, parser versions, lock digest, and report
digests with the result using the W3C provenance model.
[W3C PROV-DM](https://www.w3.org/TR/prov-dm/)

The separate workflow lockfile pilot can then start with Copyright
Compliance and assess transitive coverage under its read-only token.
[GitHub workflow dependency lockfiles](https://docs.github.com/en/actions/concepts/security/workflow-dependency-lockfiles)
