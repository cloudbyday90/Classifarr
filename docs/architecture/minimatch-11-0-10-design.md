# minimatch 11.0.10 qualification

December 9, 2026 Eastern. Design assessed at `3fce965a6`.

Server and client pin exact minimatch 11.0.9 through workspace overrides.
GitHub advisory GHSA-3924-r96c-gp9w (CVE-2026-141514, low) affects 11.0.6
through 11.0.9. An options object whose `__proto__` key is a JSON-parsed own
property scores the same cache key as no options. Its copy is re-parented onto
the supplied object, so one caller can change case sensitivity for later
option-less callers of the same pattern. OSV fails every open pull request on
this finding in both development trees, and it would fail the release gate.

Version 11.0.10 creates the options copy without a prototype and reads absent
options through one shared empty object. Its dependency ranges are unchanged:
`brace-expansion` ^5.0.12 and `@isaacs/nonrecursive-glob-match` ^1.1.0. The
other published changes are coverage comments, README text and the upstream
test runner. Glob 14.0.7 accepts the version through its ^11.0.5 range.

Pin exact minimatch 11.0.10 in both workspaces. Keep glob 14.0.7, the other
overrides, the Vue compiler patch and the install script policy. Add one
control in both trees and module formats: a JSON-parsed `__proto__` option
must not change a later option-less match. Confirm that it fails on 11.0.9
before the update. Keep the existing budget, cancellation and consumer tests.

| Approach | Benefit | Cost or limit |
| --- | --- | --- |
| Qualify exact 11.0.10 | Closes the advisory with a two-line upstream fix | Requires the same consumer checks as earlier matcher updates |
| Stay on 11.0.9 | No graph change | OSV keeps failing pull requests and blocks the release gate |
| Add an OSV exception | No graph change | Accepts a fixable finding; no exception policy supports it |

Generate both locks with the pinned npm 12.2.2 and scripts disabled, then
review the record changes. Run strict installs, full trees, development-inclusive
audits, the dependency tooling suite, client lint and types, server matcher
consumers and the client build. The local Node runtime differs from the pinned
24.22.3; record it rather than changing the global installation.

## Official references

- [GHSA-3924-r96c-gp9w](https://github.com/advisories/GHSA-3924-r96c-gp9w)
- [minimatch repository](https://github.com/isaacs/minimatch)
- [npm clean install](https://docs.npmjs.com/cli/commands/npm-ci/)
